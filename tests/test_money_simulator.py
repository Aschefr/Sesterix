"""Chaque ligne de la banque compte une fois et une seule, quoi que fasse l'utilisateur.

Les scénarios au hasard viennent de tests/money_simulator.py (les rejouer : python -m tests.money_simulator <numéro>).
Les autres tests sont les défauts qu'il a trouvés, un par un."""
from datetime import timedelta
from types import SimpleNamespace

import pytest

from app.models import Account, ActionHistory, AutopilotDecisionLog, BankConnection, Transaction
from app.services import autopilot_service, history_service
from app.services.bank_sync.sync_service import LineFingerprints
from app.services.bank_sync import transfer_pairing
from app.services.bank_sync.transfer_pairing import LONE_HALF_USER
from tests.money_simulator import World, play


@pytest.mark.parametrize("seed", [*range(12), 1025, 1063, 1103, 2019, 2103, 6055, 7024, 8042, 33461, 47207, 51027, 52022,
                                  60023, 480001, 510009, 910029, 925054, 960025, 1015053, 1040034, 1530084, 1900114, 2015009])  # les derniers ont perdu de l'argent un jour
def test_every_bank_line_counts_once(seed):
    play(seed)


@pytest.fixture(params=[True, False], ids=["autopilote", "a_la_main"])
def world(request):
    w = World(autopilot=request.param)
    w.day += timedelta(days=30)
    yield w
    w.close()


def _transfers(w):
    return w.db.query(Transaction).filter(Transaction.from_account_id.isnot(None), Transaction.to_account_id.isnot(None)).all()


def _plan(w, **fields):
    tx = Transaction(**{"description": "Vers livret", "amount": 40.0, "type": "transfer", "category": "Épargne",
                        "date_operation": w.day, "from_account_id": 1, "to_account_id": 2, **fields})
    w._save(tx)
    return tx


def test_a_transfer_keeps_its_two_bank_lines(world):
    out, back = (world.day, 1, -40.0, "VIREMENT VERS LIVRET"), (world.day, 2, 40.0, "VIREMENT DE COURANT")
    _plan(world)
    world.lines.append(out)
    world.statement(everything=True)
    world.lines.append(back)
    world.statement(everything=True)
    world.check()
    transfer, = _transfers(world)
    assert {transfer.csv_id, transfer.mirror_csv_id} == {"woob_" + world.fingerprint(*out), "woob_" + world.fingerprint(*back)}


def test_a_card_purchase_is_not_half_of_a_transfer(world):
    world.lines.append((world.day, 2, 40.0, "VIREMENT RECU"))
    world.statement(everything=True)
    world.lines.append((world.day, 1, -40.0, "CB EPICERIE DU LAC"))
    world.statement(everything=True)
    world.check()
    assert not _transfers(world)


def test_a_card_purchase_does_not_settle_a_planned_transfer(world):
    planned = _plan(world)
    world.lines.append((world.day, 1, -40.0, "CB STATION NORD"))
    world.statement(everything=True)
    assert planned.reconciliation_date is None


def test_a_planned_purchase_is_not_settled_by_money_received_elsewhere(world):
    planned = _plan(world, description="Assurance", type="expense_fixed", to_account_id=None)
    world.lines.append((world.day, 2, 40.0, "VIREMENT RECU"))
    world.statement(everything=True)
    world.check()
    assert planned.reconciliation_date is None and planned.to_account_id is None


def test_an_announced_line_does_not_link_two_accounts(world):
    world.coming.append((world.day, 1, -40.0, "VIREMENT VERS LIVRET"))
    world.lines.append((world.day, 2, 40.0, "VIREMENT DE COURANT"))
    world.statement()
    world.day += timedelta(days=3)
    world.statement(everything=True)
    world.statement(everything=True)
    world.check()


def test_two_received_transfers_do_not_share_one_planned(world):
    _plan(world, description="Virement reçu", from_account_id=None, cross_profile_status="pending",
          cross_profile_link_id="cp_1", cross_profile_id="autre")
    world.lines += [(world.day, 2, 40.0, "VIREMENT RECU"), (world.day + timedelta(days=2), 2, 40.0, "VIREMENT RECU")]
    world.statement(everything=True)
    world.check()


def test_two_identical_purchases_the_same_day_both_count(world):
    ticket = (world.day, 1, -1.9, "CB TICKET DE BUS")
    world.lines += [ticket, ticket]
    world.statement(everything=True)
    world.check()
    world.statement(everything=True)
    world.check()
    world.lines.append(ticket)  # un troisième, vu plus tard
    world.statement(everything=True)
    world.check()


def test_a_line_sent_twice_by_the_bank_counts_once():
    ids = LineFingerprints("fake", "0001")
    row = SimpleNamespace(id="A1")
    first = ids.next(row, "2026-01-05", -1.9, "TICKET")
    assert first and ids.next(row, "2026-01-05", -1.9, "TICKET") is None
    assert ids.next(SimpleNamespace(id="A2"), "2026-01-05", -1.9, "TICKET") not in (None, first)


def test_undoing_an_automatic_pairing_gives_back_both_lines():
    w = World(autopilot=True)
    w.day += timedelta(days=30)
    w.lines += [(w.day, 1, -40.0, "VIREMENT VERS LIVRET"), (w.day, 2, 40.0, "VIREMENT DE COURANT")]
    w.statement(everything=True)
    assert len(_transfers(w)) == 1
    entry = next(a for a in iter(lambda: history_service.last_undoable(w.db), None))
    while "Liaison Virement" not in (entry.user_name or ""):
        history_service.undo_entry(w.db, entry)
        entry = history_service.last_undoable(w.db)
    history_service.undo_entry(w.db, entry)
    assert not _transfers(w)
    w.check()
    w.close()


def test_a_transfer_taken_back_is_not_settled_by_the_other_account():
    w = World(autopilot=True)
    w.day += timedelta(days=30)
    _plan(w)
    w.lines.append((w.day, 1, -40.0, "VIREMENT VERS LIVRET"))
    w.statement(everything=True)
    decision = w.db.query(autopilot_service.AutopilotDecisionLog).filter_by(decision_type="reconciliation").one()
    autopilot_service.rollback_autopilot_decision(w.db, decision.id, profile_id="default")
    w.lines.append((w.day, 2, 40.0, "VIREMENT DE COURANT"))
    w.statement(everything=True)
    for tx in w.db.query(Transaction).filter(Transaction.needs_review == True).all():  # noqa: E712
        autopilot_service.validate_review_transaction(w.db, tx.id, profile_id="default")
    w.check()
    w.close()


def test_a_bank_line_is_never_linked_to_the_other_direction():
    w = World(autopilot=False)
    received = _plan(w, description="Remboursement", type="income", from_account_id=None, to_account_id=1)
    paid = _plan(w, description="Epicerie", type="expense_var", to_account_id=None, needs_review=True, csv_id="woob_fake_0001_x",
                 raw_description="CB EPICERIE", reconciliation_date=w.day)
    assert received.id not in {c["id"] for c in autopilot_service.list_link_candidates(w.db, paid.id)}
    with pytest.raises(ValueError, match="même sens"):
        autopilot_service.link_review_transaction(w.db, paid.id, received.id, profile_id="default")
    w.close()


def _pair(w):
    """Deux mouvements sans rapport, du même montant, que l'Auto-Pilote réunit en un virement."""
    w.lines += [(w.day, 1, -250.0, "VIREMENT VERS LIVRET"), (w.day, 2, 250.0, "VIREMENT RECU")]
    w.statement(everything=True)
    return w.db.query(Transaction).filter(Transaction.mirror_csv_id.isnot(None)).one()


@pytest.mark.parametrize("change", [{"to_account_id": None, "type": "expense_var"}, {"from_account_id": None, "type": "income"},
                                    {"to_account_id": 3}])
def test_correcting_a_wrong_transfer_gives_back_the_other_line(change):
    from app.models import Account
    from app.routers.transactions import update_transaction
    from app.schemas.api_schemas import TransactionUpdate
    w = World(1, autopilot=True)
    w.db.add(Account(id=3, name="Autre", type="Livret", initial_balance=0.0))
    w.db.commit()
    update_transaction(_pair(w).id, TransactionUpdate(**change), db=w.db)
    for _ in range(2):
        w.statement(everything=True)
    w.check()


@pytest.mark.parametrize("target", [None, 2])
def test_a_skipped_operation_debited_anyway_counts(world, target):
    from app.routers.transactions import toggle_skip
    tx = _plan(world, amount=50.0, from_account_id=1, to_account_id=target, type="transfer" if target else "expense_fixed",
               description="Vers livret" if target else "Assurance Exemple")
    toggle_skip(tx.id, world.db)
    world.lines.append((world.day, 1, -50.0, "VIREMENT VERS LIVRET" if target else "PRLV ASSURANCE EXEMPLE"))
    if target:
        world.lines.append((world.day, 2, 50.0, "VIREMENT DE COURANT"))
    for _ in range(2):
        world.statement(everything=True)
    world.check()


def test_a_new_operation_never_takes_the_number_of_a_deleted_one():
    from app.routers.transactions import delete_transaction
    w = World(1, autopilot=True)
    w.lines.append((w.day, 2, 12.5, "VIREMENT RECU"))
    w.statement(everything=True)
    last = w.db.query(Transaction).order_by(Transaction.id.desc()).first().id
    delete_transaction(last, db=w.db)
    assert _plan(w, amount=12.5, to_account_id=2, type="income", description="Autre").id > last


@pytest.mark.parametrize("seed", [*range(20000, 20008), 43031])
def test_every_bank_line_counts_once_with_several_sources(seed):
    play(seed)


def test_undoing_a_pairing_of_two_files_gives_each_account_its_line():
    w = World(autopilot=True, source="fichiers")
    w.lines.append((w.day, 2, 77.7, "VIREMENT DE COURANT"))
    w.statement(everything=True)
    w.lines.append((w.day, 1, -77.7, "VIREMENT VERS LIVRET"))
    w.statement(everything=True)
    decision = w.db.query(autopilot_service.AutopilotDecisionLog).filter_by(decision_type="transfer_link").one()
    autopilot_service.rollback_autopilot_decision(w.db, decision.id, profile_id="default")
    w.check()
    w.statement(everything=True)
    w.check()


@pytest.mark.parametrize("autopilot", [True, False])
def test_an_unpointed_transfer_takes_its_second_line(autopilot):
    from app.routers.transactions import toggle_reconciliation
    w = World(autopilot=autopilot, source="deux banques")
    planned = _plan(w, amount=77.7)
    w.lines.append((w.day, 1, -77.7, "VIREMENT VERS LIVRET"))
    w.statement(everything=True)
    toggle_reconciliation(planned.id, db=w.db)
    w.lines.append((w.day, 2, 77.7, "VIREMENT DE COURANT"))
    for _ in range(2):
        w.statement(everything=True)
    w.check()


@pytest.mark.parametrize("autopilot", [True, False])
def test_linking_a_transfer_to_a_one_account_forecast_keeps_the_right_line(autopilot):
    w = World(autopilot=autopilot, source="deux banques")
    for line in ((w.day, 2, 77.7, "VIREMENT DE COURANT"), (w.day, 1, -77.7, "VIREMENT VERS LIVRET")):
        w.lines.append(line)
        w._sync(w._connection_of(line[1]))
        w.save_statement()
    forecast = _plan(w, amount=77.7, description="Epargne du mois", to_account_id=None, type="expense_fixed")
    transfer, = _transfers(w)
    autopilot_service.link_review_transaction(w.db, transfer.id, forecast.id, profile_id="default")
    for _ in range(2):
        w.statement(everything=True)
    w.check()


def test_an_announced_line_skipped_then_debited_counts(world):
    from app.routers.transactions import toggle_skip
    planned = _plan(world, amount=33.3, description="Epicerie Du Lac", type="expense_fixed", to_account_id=None)
    line = (world.day, 1, -33.3, "CB EPICERIE DU LAC")
    world.coming.append(line)
    world._sync(world.db.query(BankConnection).first())
    world.db.refresh(planned)
    toggle_skip(planned.id, db=world.db)
    for _ in range(2):
        world.statement(everything=True)
    world.check()


# ── Virement saisi après l'annonce du débit, premier relevé d'un compte ajouté ──────────────

@pytest.mark.parametrize("seed", [30008, 30017, 30036, 30054, 30061, 30074, 30076, 30133, 30251, 30300])
def test_every_bank_line_counts_once_with_a_new_account(seed):
    play(seed)


def _announce_then_type(w, label="VIREMENT VERS LIVRET", **fields):
    w.source = "deux banques"
    line = (w.day, 1, -40.0, label)
    w.coming.append(line)
    w._sync(w._connection_of(1))
    w.save_statement()
    return line, _plan(w, **fields)


@pytest.mark.parametrize("first", ["credit", "debit"])
def test_a_transfer_typed_after_its_announce_counts_once(world, first):
    w = world
    announced, transfer = _announce_then_type(w)
    w._connection_of(2)
    for side in (first, "debit" if first == "credit" else "credit"):
        if side == "debit":
            w.coming.remove(announced)
            w.lines.append(announced)
        else:
            w.lines.append((w.day, 2, 40.0, "VIREMENT DE COURANT"))
        w._sync(w._connection_of(1 if side == "debit" else 2))
        w.save_statement()
    w.check()
    assert [t.id for t in _transfers(w)] == [transfer.id]
    assert w.db.query(Transaction).filter(Transaction.amount == 40.0).count() == 1


@pytest.mark.parametrize("label, fields", [
    ("MARCHAND DU LAC", {}),                                     # rien ne parle d'un virement
    ("CB LIVRET EXEMPLE", {}),                                   # une carte
    ("VIREMENT VERS LIVRET", {"amount": 41.0}),
    ("VIREMENT VERS LIVRET", {"from_account_id": 2, "to_account_id": 1}),
])
def test_an_announced_line_that_is_not_the_transfer_stays(world, label, fields):
    from app.services.bank_sync.transfer_pairing import merge_announced_transfers
    _announce_then_type(world, label, **fields)
    assert merge_announced_transfers(world.db) == 0
    assert world.db.query(Transaction).filter(Transaction.csv_id.like("woob_coming_%")).count() == 1


def test_two_possible_transfers_leave_the_announce_alone(world):
    from app.services.bank_sync.transfer_pairing import merge_announced_transfers
    _announce_then_type(world)
    _plan(world)
    assert merge_announced_transfers(world.db) == 0


def test_undoing_the_merge_gives_the_announce_back(world):
    from app.services.bank_sync.transfer_pairing import merge_announced_transfers
    _, transfer = _announce_then_type(world)
    assert merge_announced_transfers(world.db) == 1
    history_service.undo_entry(world.db, history_service.last_undoable(world.db))
    world.db.expire_all()
    assert world.db.get(Transaction, transfer.id).csv_id is None
    assert world.db.query(Transaction).filter(Transaction.csv_id.like("woob_coming_%")).count() == 1


def _new_account(w):
    """Le compte 2 vient d'être créé depuis une autre banque : il a déjà un mois d'opérations, jamais relevées."""
    w.source = "deux banques"
    w._connection_of(2)
    w.db.query(Transaction).filter(Transaction.to_account_id == 2).delete()
    w.lines += [(w.day - timedelta(days=20), 2, -300.0, "CB EPICERIE DU LAC"), (w.day - timedelta(days=12), 2, -80.0, "CB STATION NORD")]


def _statement(w, account):
    w._sync(w._connection_of(account))
    w.save_statement()


@pytest.mark.parametrize("arrival", ["avant le relevé", "après le relevé"])
def test_a_transfer_confirmed_first_does_not_double_the_new_account(world, arrival):
    w = world
    _new_account(w)
    _plan(w)
    w.lines.append((w.day, 1, -40.0, "VIREMENT VERS LIVRET"))
    _statement(w, 1)
    credit = (w.day, 2, 40.0, "VIREMENT DE COURANT")
    if arrival == "avant le relevé":
        w.lines.append(credit)
    w.db.get(Account, 2).initial_balance = w.expected(2)
    w.db.commit()
    _statement(w, 2)
    if arrival == "après le relevé":
        w.lines.append(credit)
        _statement(w, 2)
    w.check()


def test_the_opening_balance_moves_only_at_the_first_statement(world):
    """Un livret qui ne reçoit que des virements : son solde de départ, corrigé par l'utilisateur, n'est plus touché."""
    w = world
    w.source = "deux banques"
    w._connection_of(2)
    w.db.query(Transaction).filter(Transaction.to_account_id == 2).delete()
    _plan(w)
    w.lines += [(w.day, 1, -40.0, "VIREMENT VERS LIVRET"), (w.day, 2, 40.0, "VIREMENT DE COURANT")]
    _statement(w, 1)
    _statement(w, 2)
    w.db.get(Account, 2).initial_balance = 123.0
    w.db.commit()
    _statement(w, 2)
    w.db.expire_all()
    assert w.db.get(Account, 2).initial_balance == 123.0


def test_the_lines_of_a_first_file_wait_when_a_second_file_is_done():
    from app.services.bank_sync.pending_store import CSV_IMPORT_CONN_ID, clear_pending_sync_for_connection, get_all_pending_sync, save_pending_sync_data
    w = World(autopilot=True)
    files = [{"accounts": [{"account_id": a, "account_name": str(a), "transactions": [
        {"csv_id": f"csv_{a}_0", "date_operation": str(w.day), "description": "CB EXEMPLE", "amount": 9.0, "raw_amount": -9.0}]}]} for a in (1, 2)]
    for file in files:
        save_pending_sync_data(w.db, CSV_IMPORT_CONN_ID, file)
    clear_pending_sync_for_connection(w.db, CSV_IMPORT_CONN_ID, accounts=files[1]["accounts"])
    assert [acc["account_id"] for acc in get_all_pending_sync(w.db)["accounts"]] == [1]
    clear_pending_sync_for_connection(w.db, CSV_IMPORT_CONN_ID, accounts=files[0]["accounts"])
    assert not get_all_pending_sync(w.db)["accounts"]
    w.close()


def test_a_bank_that_gives_only_the_balance_keeps_the_last_word(world):
    """Prêt, plan d'épargne : aucune ligne, seulement un solde, qui contient déjà le virement."""
    w = world
    w.source = "deux banques"
    w._connection_of(2)
    w.db.query(Transaction).filter(Transaction.to_account_id == 2).delete()
    w.db.get(Account, 2).initial_balance = w.expected(2)
    w.db.commit()
    lines, bank = w.lines, w._bank

    def balance_only():
        found = bank()
        history = found.iter_history
        found.iter_history = lambda account: [] if account.id == "0002" else history(account)
        return found
    w._bank = balance_only
    for n in range(3):
        _plan(w, amount=40.0 + n)
        lines += [(w.day, 1, -40.0 - n, "VIREMENT VERS LIVRET"), (w.day, 2, 40.0 + n, "invisible")]
        _statement(w, 1)
        _statement(w, 2)
        w.day += timedelta(days=2)
    w.check()


def _waiting(w, account):
    from app.services.bank_sync.pending_store import get_all_pending_sync
    return [tx for acc in get_all_pending_sync(w.db)["accounts"] if acc["account_id"] == account for tx in acc["transactions"]]


def _save_line(w, tx, account):
    from app.services.bank_sync.pending_store import remove_committed_from_pending
    from app.services.bank_sync.sync_service import BankSyncService
    BankSyncService.commit_reviewed_transactions(w.db, 1, [{**tx, "account_id": account}])
    remove_committed_from_pending(w.db, [tx["csv_id"]])


def _balance(w, account):
    from app.services.finance_engine import calculate_balances
    w.db.expire_all()
    return round(calculate_balances(w.db, only_reconciled=True)[account], 2)


def test_first_statement_by_hand_line_by_line():
    """Sans Auto-Pilote : enregistrer une ligne d'un autre compte ne bouge pas celui-ci ; enregistrer une partie de son
    historique puis écarter le reste le laisse au solde de la banque, et reprendre la ligne écartée aussi."""
    from app.services.bank_sync.pending_store import dismiss_pending_transaction, remove_dismissed_transaction
    w = World(autopilot=False)
    w.day += timedelta(days=30)
    _new_account(w)
    w.lines.append((w.day, 1, -12.5, "CB BOULANGERIE SOLEIL"))
    w.db.get(Account, 2).initial_balance = w.expected(2)
    w.db.commit()
    w._sync(w._connection_of(1))
    w._sync(w._connection_of(2))
    _save_line(w, _waiting(w, 1)[0], 1)
    assert _balance(w, 2) == w.expected(2)
    kept, ignored = _waiting(w, 2)
    _save_line(w, kept, 2)
    dismiss_pending_transaction(w.db, ignored["csv_id"])
    assert _balance(w, 2) == w.expected(2)
    remove_dismissed_transaction(w.db, ignored["csv_id"])
    _save_line(w, ignored, 2)
    w.check()
    w.close()


def test_first_statement_saved_from_the_review_window_equals_the_bank():
    """Sans Auto-Pilote, « Examiner » puis « Enregistrer » sans rien toucher. La fenêtre du relevé recalcule les lignes à
    son ouverture : au premier relevé, le solde vient de la banque et est forcément conforme, ce qui ne doit pas écarter
    l'historique de plus de 15 jours. Sinon le solde de départ est recalé pour des lignes que personne n'enregistre."""
    from app.services.bank_sync.import_engine import re_evaluate_preview_data
    from app.services.bank_sync.pending_store import get_all_pending_sync, remove_committed_from_pending
    from app.services.bank_sync.sync_service import BankSyncService
    w = World(autopilot=False)
    w.day += timedelta(days=30)
    _new_account(w)
    w.lines.append((w.day, 2, -12.5, "CB BOULANGERIE SOLEIL"))
    w.db.get(Account, 2).initial_balance = w.expected(2)
    w.db.commit()
    w._sync(w._connection_of(2))
    review = re_evaluate_preview_data(w.db, get_all_pending_sync(w.db))
    sent = [{**tx, "account_id": acc["account_id"]} for acc in review["accounts"] for tx in acc["transactions"] if not tx.get("_excluded")]
    with w._clock():
        BankSyncService.commit_reviewed_transactions(w.db, 2, sent)
    remove_committed_from_pending(w.db, [tx["csv_id"] for tx in sent])
    assert _balance(w, 2) == w.expected(2)
    assert len(sent) == 3 and not _waiting(w, 2)
    w.close()


@pytest.mark.parametrize("label, merged", [("VIR DUPONT LOYER", 0), ("VIREMENT VERS LIVRET", 1)])
def test_a_skipped_transfer_takes_only_an_announce_that_names_its_account(world, label, merged):
    from app.services.bank_sync.transfer_pairing import merge_announced_transfers
    _announce_then_type(world, label, is_skipped=True)
    assert merge_announced_transfers(world.db) == merged


def test_the_merge_keeps_what_the_user_added_and_survives_a_deleted_account(world):
    from app.services.bank_sync.transfer_pairing import merge_announced_transfers
    w = world
    _, transfer = _announce_then_type(w)
    announced = w.db.query(Transaction).filter(Transaction.csv_id.like("woob_coming_%")).one()
    announced.comment, announced.attachments, transfer.attachments = "à garder", "a.pdf", "b.pdf"
    w.db.commit()
    assert merge_announced_transfers(w.db) == 0  # deux pièces jointes : rien n'est effacé
    transfer.attachments = None
    w.db.query(Account).filter(Account.id == 2).delete()
    w.db.commit()
    assert merge_announced_transfers(w.db) == 0
    w.db.add(Account(id=2, name="Livret", type="Livret", initial_balance=0.0))
    w.db.commit()
    assert merge_announced_transfers(w.db) == 1
    assert (transfer.comment, transfer.attachments) == ("à garder", "a.pdf")


def test_ignored_lines_stay_out_at_the_next_statement():
    """Auto-Pilote qui rapproche sans enregistrer : l'historique est écarté, le relevé suivant ne le recompte pas."""
    from app.models import GlobalConfig
    from app.services.bank_sync.pending_store import dismiss_pending_transaction
    w = World(autopilot=True)
    w.day += timedelta(days=30)
    _new_account(w)
    w.db.query(GlobalConfig).filter(GlobalConfig.key == "auto_commit_incoming_transactions").one().value = "false"
    w.db.get(Account, 2).initial_balance = w.expected(2)
    w.db.commit()
    w._sync(w._connection_of(2))
    lines = _waiting(w, 2)
    assert len(lines) == 2
    for tx in lines:
        dismiss_pending_transaction(w.db, tx["csv_id"])
    assert _balance(w, 2) == w.expected(2)
    w._sync(w._connection_of(2))
    assert _balance(w, 2) == w.expected(2)
    w.close()


def test_an_opening_balance_corrected_by_the_user_is_not_moved_again():
    from app.services.bank_sync.pending_store import dismiss_pending_transaction
    w = World(autopilot=False)
    w.day += timedelta(days=30)
    _new_account(w)
    w._sync(w._connection_of(2))
    kept, ignored = _waiting(w, 2)
    _save_line(w, kept, 2)
    account = w.db.get(Account, 2)
    account.initial_balance += w.expected(2) - _balance(w, 2)
    w.db.commit()
    dismiss_pending_transaction(w.db, ignored["csv_id"])
    assert _balance(w, 2) == w.expected(2)
    w.close()


def test_a_line_ignored_before_the_first_save_can_be_taken_back():
    from app.services.bank_sync.pending_store import dismiss_pending_transaction, remove_dismissed_transaction
    w = World(autopilot=False)
    w.day += timedelta(days=30)
    _new_account(w)
    w.db.get(Account, 2).initial_balance = w.expected(2)
    w.db.commit()
    w._sync(w._connection_of(2))
    kept, ignored = _waiting(w, 2)
    dismiss_pending_transaction(w.db, ignored["csv_id"])
    _save_line(w, kept, 2)
    assert _balance(w, 2) == w.expected(2)
    remove_dismissed_transaction(w.db, ignored["csv_id"])
    _save_line(w, ignored, 2)
    w.check()
    w.close()


@pytest.mark.parametrize("order", ["DC", "D,DC", "C,DC"])
@pytest.mark.parametrize("label", ["PRLV SEPA BANQUE EN LIGNE", "CB RECHARGE DUBLIN"])
def test_a_planned_transfer_paid_by_debit_or_card_counts_once(world, label, order):
    """Le virement est prévu, mais la banque le montre comme un prélèvement : un seul débit."""
    line = {"D": (world.day, 1, -40.0, label), "C": (world.day, 2, 40.0, "VIREMENT RECU")}
    _plan(world)
    for step in order.split(","):
        world.lines.extend(x for c in step if (x := line[c]) not in world.lines)
        world.statement(everything=True)
    world.check()


@pytest.mark.parametrize("typed_after", [True, False])
def test_money_from_someone_else_does_not_double_the_users_transfer(world, typed_after):
    """Une autre personne verse 40 € sur le livret, puis l'utilisateur y vire 40 € : trois lignes, chacune une fois."""
    if not typed_after:
        _plan(world)
    world.lines.append((world.day, 2, 40.0, "VIREMENT RECU CAMILLE"))
    world.statement(everything=True)
    if typed_after:
        _plan(world)
    for line in ((world.day, 1, -40.0, "VIREMENT VERS LIVRET"), (world.day, 2, 40.0, "VIREMENT DE COURANT")):
        world.lines.append(line)
        world.statement(everything=True)
    world.statement(everything=True)
    world.check()


def test_undoing_the_joined_half_is_respected():
    w = World(autopilot=True)
    w.day += timedelta(days=30)
    _plan(w)
    w.lines += [(w.day, 1, -40.0, "PRLV SEPA BANQUE EN LIGNE"), (w.day, 2, 40.0, "VIREMENT RECU")]
    w.statement(everything=True)
    transfer, = _transfers(w)
    assert transfer.csv_id and transfer.mirror_csv_id and transfer.needs_review
    entry = w.db.query(ActionHistory).filter(ActionHistory.entity_id == transfer.id,
                                             ActionHistory.user_name == LONE_HALF_USER).one()
    history_service.undo_entry(w.db, entry)
    w.db.commit()
    apart = w.db.query(Transaction).count()
    w.statement(everything=True)
    assert w.db.query(Transaction).count() == apart
    w.check()  # séparés pour de bon : le virement ne garde que sa ligne, le débit ne compte pas deux fois
    w.close()


def test_a_failed_join_leaves_the_statement_filed(monkeypatch):
    w = World(autopilot=True)
    w.day += timedelta(days=30)
    _plan(w)
    w.lines += [(w.day, 1, -40.0, "PRLV SEPA BANQUE EN LIGNE"), (w.day, 2, 40.0, "VIREMENT RECU")]
    with monkeypatch.context() as patch:
        # échoue au milieu : le virement tient déjà la ligne de l'autre opération
        patch.setattr(transfer_pairing, "action_group", lambda: 1 / 0)
        w.statement(everything=True)
    assert w.db.query(Transaction).filter(Transaction.csv_id.like("woob_%"), Transaction.mirror_csv_id.is_(None)).count() == 2
    w.statement(everything=True)
    w.check()
    w.close()


@pytest.mark.parametrize("late", [0, 3, 4])
@pytest.mark.parametrize("old", [0, 28])
def test_the_join_follows_the_day_of_the_bank_not_the_plan(world, late, old):
    """Virement prévu le 1er et passé le 5, ou relevé lu un mois plus tard : toujours un seul débit."""
    day = world.day
    _plan(world, date_operation=day - timedelta(days=late))
    world.lines += [(day - timedelta(days=30), 1, -3.0, "CB PAIN"), (day - timedelta(days=30), 2, 3.0, "INTERETS"),
                    (day, 1, -40.0, "PRLV SEPA BANQUE EN LIGNE"), (day, 2, 40.0, "VIREMENT RECU")]
    world.day += timedelta(days=old)
    world.statement(everything=True)
    world.check()


def test_a_statement_that_stops_before_the_transfer_joins_nothing(world):
    """La banque ne remonte plus jusqu'au virement : sa seconde ligne est peut-être hors du relevé, rien n'est repris."""
    transfer = _plan(world, date_operation=world.day - timedelta(days=11), csv_id="woob_fake_0001_ancienne",
                     reconciliation_date=world.day - timedelta(days=11))
    world.db.add(Transaction(description="Camille", amount=40.0, type="income", to_account_id=2, csv_id="woob_fake_0002_recu",
                             date_operation=world.day - timedelta(days=9), reconciliation_date=world.day - timedelta(days=9)))
    world.db.commit()
    accounts = [{"account_id": 2, "read_since": str(world.day - timedelta(days=days)), "transactions": []} for days in (10, 20)]
    with world._clock():
        assert transfer_pairing.join_lone_halves(world.db, accounts[:1]) == 0
        assert transfer_pairing.join_lone_halves(world.db, accounts[1:]) == 1
    assert transfer.mirror_csv_id == "woob_fake_0002_recu"


def test_an_operation_the_user_knows_waits_for_the_real_second_line(world):
    """Un achat renommé par l'utilisateur, au même montant que son virement dont le débit arrive deux jours après."""
    world.lines.append((world.day, 1, -40.0, "CB EPICERIE DU LAC"))
    world.statement(everything=True)
    bought = world.db.query(Transaction).filter(Transaction.amount == 40.0).one()
    before = history_service.snapshot_entity(bought)
    bought.description = "Cadeau"
    history_service.record_action(world.db, "transaction", bought.id, "UPDATE", before, history_service.snapshot_entity(bought))
    _plan(world)
    world.lines.append((world.day, 2, 40.0, "VIREMENT DE COURANT"))
    world.statement(everything=True)
    world.day += timedelta(days=2)
    world.lines.append((world.day, 1, -40.0, "VIREMENT VERS LIVRET"))
    world.statement(everything=True)
    world.check()
    assert world.db.query(Transaction).filter(Transaction.description == "Cadeau", Transaction.to_account_id.is_(None)).count() == 1


@pytest.mark.parametrize("label", ["PRLV SEPA BANQUE EN LIGNE", "CB RECHARGE DUBLIN"])
def test_a_whole_cycle_undone_then_read_again_counts_once(label):
    w = World(autopilot=True)
    w.day += timedelta(days=30)
    _plan(w)
    w.lines += [(w.day, 1, -40.0, label), (w.day, 2, 40.0, "VIREMENT RECU")]
    w.statement(everything=True)
    batch = w.db.query(AutopilotDecisionLog.batch_id).filter(AutopilotDecisionLog.batch_id.isnot(None)).first()[0]
    autopilot_service.rollback_autopilot_cycle(w.db, batch)
    w.statement(everything=True)
    w.statement(everything=True)
    w.check()
    w.close()


@pytest.mark.parametrize("gap", [1, 3])
def test_the_first_line_of_a_quiet_account_is_still_joined(world, gap):
    """Le débit est la toute première ligne de son compte, un peu après le virement : il vient d'être lu, il est repris."""
    _plan(world)
    world.lines += [(world.day, 2, 40.0, "VIREMENT DE COURANT"), (world.day + timedelta(days=gap), 1, -40.0, "PRLV SEPA BANQUE EN LIGNE")]
    world.day += timedelta(days=8)
    world.statement(everything=True)
    world.check()


@pytest.mark.parametrize("gap", [4, 7])
def test_a_debit_some_days_after_the_credit_is_joined(world, gap):
    """Crédit au jour prévu, débit au libellé sans « virement » passé 4 à 7 jours après."""
    _plan(world)
    world.lines += [(world.day, 2, 40.0, "VIREMENT RECU"), (world.day + timedelta(days=gap), 1, -40.0, "CB RECHARGE DUBLIN"),
                    (world.day - timedelta(days=15), 1, -3.0, "CB PAIN"), (world.day - timedelta(days=15), 2, 3.0, "INTERETS")]
    world.day += timedelta(days=9)
    for _ in range(3):
        world.statement(everything=True)
    world.check()


def test_the_other_bank_already_filed_its_line(world):
    """Une banque vient de pointer le virement ; l'autre, lue juste avant, avait déjà classé son débit à part."""
    day = world.day
    transfer = _plan(world, csv_id="woob_fake_0002_credit", reconciliation_date=day)
    world.db.add(Transaction(description="Dublin", amount=40.0, type="expense", from_account_id=1, csv_id="woob_fake_0001_debit",
                             date_operation=day + timedelta(days=1), reconciliation_date=day))
    world.db.commit()
    account = {"account_id": 2, "read_since": str(day), "transactions": []}
    with world._clock():
        assert transfer_pairing.join_lone_halves(world.db, [account]) == 0
        assert transfer_pairing.join_lone_halves(world.db, [{**account, "new_lines": [transfer.csv_id]}]) == 1


@pytest.mark.parametrize("autopilot", [True, False])
@pytest.mark.parametrize("gap", [-5, 0, 4])
def test_an_income_from_someone_else_does_not_take_the_debit_of_a_transfer(autopilot, gap):
    """Un proche verse la même somme le jour du virement : elle reste une rentrée, le virement garde ses deux lignes."""
    w = World(autopilot=autopilot)
    day = w.day
    _plan(w)
    w.lines += [(day - timedelta(days=15), 1, -3.0, "CB PAIN"), (day - timedelta(days=15), 2, 3.0, "INTERETS"),
                (day, 2, 40.0, "VIREMENT RECU"), (day - timedelta(days=gap), 1, -40.0, "VIREMENT VERS LIVRET"),
                (day - timedelta(days=3), 2, 40.0, "VIR SEPA MARTIN JEANNE")]
    w.day += timedelta(days=12)
    for _ in range(3):
        w.statement(everything=True)
    w.check()
    w.close()


def test_a_planned_purchase_gives_the_line_of_the_transfer_back(world):
    """Un achat prévu du même montant avait pris la ligne « virement » : il attend de nouveau la sienne."""
    day = world.day
    transfer = _plan(world, csv_id="woob_fake_0002_credit", reconciliation_date=day)
    bought = Transaction(description="Cadeau", amount=40.0, type="expense", from_account_id=1, date_operation=day)
    world._save(bought)
    history_service.record_action(world.db, "transaction", bought.id, "CREATE", None, history_service.snapshot_entity(bought))
    bought.csv_id, bought.raw_description, bought.reconciliation_date = "woob_fake_0001_debit", "VIREMENT VERS LIVRET", day
    world.db.commit()
    account = {"account_id": 1, "read_since": str(day), "transactions": [], "new_lines": ["woob_fake_0001_debit"]}
    with world._clock():
        assert transfer_pairing.join_lone_halves(world.db, [account]) == 1
    assert {transfer.csv_id, transfer.mirror_csv_id} == {"woob_fake_0002_credit", "woob_fake_0001_debit"}
    assert bought.csv_id is None and bought.reconciliation_date is None and bought.description == "Cadeau"


@pytest.mark.parametrize("name, label, kept", [
    ("Kiné", "VIR SEPA LIVRET KINE", True),          # il se reconnaît dans sa ligne : c'est bien la sienne
    ("Cadeau Paul", "VIREMENT VERS LIVRET", False),  # rien de lui dans cette ligne : c'est celle du virement
])
def test_a_purchase_that_recognises_its_line_keeps_it(world, name, label, kept):
    """Un achat saisi dont le libellé nomme l'autre compte ne cède sa ligne au virement que s'il ne s'y reconnaît pas."""
    day = world.day
    transfer = _plan(world, csv_id="woob_fake_0002_credit", reconciliation_date=day)
    bought = Transaction(description=name, amount=40.0, type="expense", from_account_id=1, date_operation=day)
    world._save(bought)
    history_service.record_action(world.db, "transaction", bought.id, "CREATE", None, history_service.snapshot_entity(bought))
    bought.csv_id, bought.raw_description, bought.reconciliation_date = "woob_fake_0001_debit", label, day
    world.db.commit()
    account = {"account_id": 1, "read_since": str(day), "transactions": [], "new_lines": ["woob_fake_0001_debit"]}
    with world._clock():
        assert transfer_pairing.join_lone_halves(world.db, [account]) == (0 if kept else 1)
    assert (bought.csv_id == "woob_fake_0001_debit") is kept and (transfer.mirror_csv_id is None) is kept


def test_a_line_the_user_never_touched_goes_first(world):
    """La vraie ligne du virement est là, intacte : c'est elle qu'il prend, pas celle d'un achat de l'utilisateur."""
    day = world.day
    transfer = _plan(world, csv_id="woob_fake_0002_credit", reconciliation_date=day)
    bought = Transaction(description="Cadeau Paul", amount=40.0, type="expense", from_account_id=1, date_operation=day)
    debit = Transaction(description="Banque en ligne", amount=40.0, type="expense", from_account_id=1, date_operation=day,
                        csv_id="woob_fake_0001_real", raw_description="PRLV SEPA BANQUE EN LIGNE", reconciliation_date=day)
    world._save(bought)
    world.db.add(debit)  # lue à la banque, jamais touchée
    world.db.flush()
    history_service.record_action(world.db, "transaction", debit.id, "CREATE", None, history_service.snapshot_entity(debit),
                                  user_name="Automatisme (Rapprochement)")
    bought.csv_id, bought.raw_description, bought.reconciliation_date = "woob_fake_0001_debit", "VIREMENT VERS LIVRET", day
    world.db.commit()
    account = {"account_id": 1, "read_since": str(day), "transactions": [],
               "new_lines": ["woob_fake_0001_debit", "woob_fake_0001_real"]}
    with world._clock():
        assert transfer_pairing.join_lone_halves(world.db, [account]) == 1
    assert {transfer.csv_id, transfer.mirror_csv_id} == {"woob_fake_0002_credit", "woob_fake_0001_real"}
    assert bought.csv_id == "woob_fake_0001_debit" and bought.reconciliation_date == day
