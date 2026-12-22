"""Chaque ligne de la banque compte une fois et une seule, quoi que fasse l'utilisateur.

Les scénarios au hasard viennent de tests/money_simulator.py (les rejouer : python -m tests.money_simulator <numéro>).
Les autres tests sont les défauts qu'il a trouvés, un par un."""
from datetime import timedelta
from types import SimpleNamespace

import pytest

from app.models import BankConnection, Transaction
from app.services import autopilot_service, history_service
from app.services.bank_sync.sync_service import LineFingerprints
from tests.money_simulator import World, play


@pytest.mark.parametrize("seed", [*range(12), 1025, 1063, 1103, 2019, 2103, 6055, 7024, 8042])  # les derniers ont perdu de l'argent un jour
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


@pytest.mark.parametrize("seed", range(20000, 20008))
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
