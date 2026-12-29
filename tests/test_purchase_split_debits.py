"""
Achat créé depuis une capture, puis débité par la banque article par article (un débit par vendeur) : avant, les
débits devenaient de nouvelles opérations et l'achat prévu restait compté en plus. Données inventées.
"""
import json
from datetime import date, timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import Account, ActionHistory, BankConnection, Category, ChatMessage, ChatSession, GlobalConfig, Transaction
from app.services import history_service, stats_cache
from app.services.autopilot_service import process_incoming_batch
from app.services.bank_sync.pending_store import clear_all_pending_sync
from app.services.purchase_capture.split_debits import settle_split_purchases

ORDER_DAY = date.today() - timedelta(days=3)
DEBIT_DAY = date.today() - timedelta(days=1)
BANK_LABEL = "BOUTIQUE EN LIGNE PAYMENTS EUROPE"
ITEMS = [{"label": "Pompe de bassin 40 W, silencieuse", "price": "64.90"},
         {"label": "Lampe de lecture à pince", "price": "17.35"}]


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    session = sessionmaker(autocommit=False, autoflush=False, bind=engine)()
    stats_cache.invalidate()
    session.add_all([
        GlobalConfig(key="auto_pilot_enabled", value="true"),
        GlobalConfig(key="auto_reconcile_transactions", value="true"),
        GlobalConfig(key="auto_commit_incoming_transactions", value="true"),
        GlobalConfig(key="auto_reconcile_threshold", value="85.0"),
        Category(name="Maison", type="expense_var"),
        Category(name="Achats en ligne", type="expense_var"),
        BankConnection(id=1, backend="cragr", label="Banque inventée", is_active=True),
        Account(id=1, name="Compte Courant", initial_balance=1000.0),
        Account(id=2, name="Compte Joint", initial_balance=1000.0),
        ChatSession(id=1, title="Achats"),
    ])
    session.commit()
    clear_all_pending_sync(session)
    yield session
    clear_all_pending_sync(session)
    session.close()


def _captured_purchase(db, items=ITEMS, amount=None, day=ORDER_DAY, shop=""):
    """L'opération prévue créée depuis la carte d'une capture, comme le fait la fenêtre « Ajouter »."""
    total = amount if amount is not None else round(sum(float(item["price"]) for item in items), 2)
    purchase = Transaction(date_saisie=day, date_operation=day, description="Pompe de bassin 40 W, Lampe de lecture à pince",
                           amount=total, type="expense_var", category="Maison", from_account_id=1)
    db.add(purchase)
    db.flush()
    card = {"kind": "order", "status": "not_found", "shop": shop, "number": "", "capture": "", "amount": total,
            "items": items, "candidates": [], "category": "Maison"}
    db.add(ChatMessage(session_id=1, role="assistant", content="```purchase\n" + json.dumps({"cards": [card]}) + "\n```",
                       applied_actions=json.dumps([f"created_0_{purchase.id}"])))
    db.commit()
    return purchase


def _debit(db, amount, csv_id, day=DEBIT_DAY, label=BANK_LABEL, **extra):
    fields = dict(csv_id=csv_id, date_saisie=day, date_operation=day, description="Boutique en ligne",
                  raw_description=label, amount=amount, type="expense_var", category="Achats en ligne",
                  from_account_id=1, created_by="Automatisme (À venir)", confidence_score=99.0)
    tx = Transaction(**{**fields, **extra})
    db.add(tx)
    db.commit()
    return tx


def _line(amount, csv_id, day=DEBIT_DAY, label=BANK_LABEL, coming=False):
    return {"date_operation": day.isoformat(), "description": label, "raw_description": label, "amount": abs(amount),
            "raw_amount": amount, "csv_id": csv_id, "is_coming": coming, "is_reconciled": False}


def _statement(lines):
    return {"accounts": [{"account_id": 1, "account_name": "Compte Courant", "transactions": lines}]}


def _expenses(db):
    return sorted((round(tx.amount, 2), tx.description, tx.category)
                  for tx in db.query(Transaction).filter(Transaction.from_account_id == 1))


def test_debits_of_one_statement_take_the_items_and_the_planned_purchase_goes(db):
    purchase_id = _captured_purchase(db).id

    process_incoming_batch(db, conn_id=1, preview_data=_statement(
        [_line(-64.90, "woob_coming_test_1", coming=True), _line(-17.35, "woob_coming_test_2", coming=True)]))

    assert db.get(Transaction, purchase_id) is None
    # Le nom donné au débit reste devant les articles : c'est lui qui nomme les prochains débits de la boutique
    assert {(amount, category) for amount, _, category in _expenses(db)} == {(17.35, "Maison"), (64.90, "Maison")}
    assert [label.split(" : ")[1] for _, label, _ in _expenses(db)] == ["Lampe de lecture à pince", "Pompe de bassin 40 W"]
    # Le libellé de la banque reste sur chaque débit
    assert {tx.raw_description for tx in db.query(Transaction)} == {BANK_LABEL}


def test_debits_already_known_are_repaired_at_the_next_statement(db):
    purchase_id = _captured_purchase(db).id
    first, second = _debit(db, 64.90, "woob_coming_test_1"), _debit(db, 17.35, "woob_coming_test_2")

    process_incoming_batch(db, conn_id=1, preview_data=_statement([]))

    assert db.get(Transaction, purchase_id) is None
    assert (first.description, first.category) == ("Boutique en ligne : Pompe de bassin 40 W", "Maison")
    assert (second.description, second.category) == ("Boutique en ligne : Lampe de lecture à pince", "Maison")
    assert sum(amount for amount, _, _ in _expenses(db)) == pytest.approx(82.25)


def test_one_undo_puts_everything_back(db):
    purchase_id = _captured_purchase(db).id
    first, second = _debit(db, 64.90, "woob_test_1"), _debit(db, 17.35, "woob_test_2")
    assert settle_split_purchases(db, [1]) == 1
    db.commit()

    history_service.undo_entry(db, db.query(ActionHistory).order_by(ActionHistory.id.desc()).first())

    db.commit()
    db.expire_all()
    assert db.get(Transaction, purchase_id).amount == pytest.approx(82.25)
    assert (first.description, first.category) == ("Boutique en ligne", "Achats en ligne")
    assert (second.description, second.category) == ("Boutique en ligne", "Achats en ligne")

    # L'utilisateur a dit non : les relevés suivants ne recommencent pas, même pour une commande aux mêmes prix
    twin = _captured_purchase(db, day=ORDER_DAY + timedelta(days=1)).id
    process_incoming_batch(db, conn_id=1, preview_data=_statement([]))
    db.expire_all()
    assert db.get(Transaction, purchase_id) is not None and db.get(Transaction, twin) is not None
    assert first.description == second.description == "Boutique en ligne"

    # Les vrais débits de l'achat arrivent ensuite : ceux-là sont bien les siens
    _debit(db, 64.90, "woob_test_3", day=ORDER_DAY), _debit(db, 17.35, "woob_test_4", day=ORDER_DAY)
    assert settle_split_purchases(db, [1]) == 1
    db.commit()
    assert db.get(Transaction, purchase_id) is None and db.get(Transaction, twin) is not None


def test_undo_leaves_what_the_bank_did_since(db):
    """Débits annoncés, réunis à l'achat, puis passés en banque : « Annuler » rend les noms, pas l'annonce."""
    purchase_id = _captured_purchase(db).id
    process_incoming_batch(db, conn_id=1, preview_data=_statement(
        [_line(-64.90, "woob_coming_test_1", coming=True), _line(-17.35, "woob_coming_test_2", coming=True)]))
    process_incoming_batch(db, conn_id=1, preview_data=_statement(
        [_line(-64.90, "woob_test_passed_1"), _line(-17.35, "woob_test_passed_2")]))
    pointed = lambda: sorted((tx.csv_id, tx.reconciliation_date is not None) for tx in db.query(Transaction) if tx.csv_id)
    assert pointed() == [("woob_test_passed_1", True), ("woob_test_passed_2", True)]

    merge = db.query(ActionHistory).filter(ActionHistory.action_type == "DELETE",
                                           ActionHistory.entity_id == purchase_id).one()
    assert history_service.undo_entry(db, merge) == (True, None)
    db.commit()
    db.expire_all()

    assert pointed() == [("woob_test_passed_1", True), ("woob_test_passed_2", True)]
    assert db.get(Transaction, purchase_id) is not None
    assert all(" : " not in tx.description and tx.category != "Maison" for tx in db.query(Transaction) if tx.csv_id)

    assert history_service.redo_entry(db, merge) == (True, None)
    db.commit()
    db.expire_all()
    assert pointed() == [("woob_test_passed_1", True), ("woob_test_passed_2", True)]
    assert db.get(Transaction, purchase_id) is None


def test_redo_applies_it_again(db):
    purchase_id = _captured_purchase(db).id
    _debit(db, 64.90, "woob_test_1"), _debit(db, 17.35, "woob_test_2")
    settle_split_purchases(db, [1])
    db.commit()
    last = lambda: db.query(ActionHistory).order_by(ActionHistory.id.desc()).first()
    history_service.undo_entry(db, last())
    db.commit()

    history_service.redo_entry(db, last())
    db.commit()

    db.expire_all()
    assert db.get(Transaction, purchase_id) is None
    assert sum(amount for amount, _, _ in _expenses(db)) == pytest.approx(82.25)


def test_three_items_two_debits(db):
    items = ITEMS + [{"label": "Filtre de rechange", "price": "8.00"}]
    purchase_id = _captured_purchase(db, items).id
    _debit(db, 72.90, "woob_test_1"), _debit(db, 17.35, "woob_test_2")

    assert settle_split_purchases(db, [1]) == 1
    db.commit()

    assert db.get(Transaction, purchase_id) is None
    assert _expenses(db) == [(17.35, "Boutique en ligne : Lampe de lecture à pince", "Maison"),
                             (72.90, "Boutique en ligne : Pompe de bassin 40 W, Filtre de rechange", "Maison")]


# Libellés des deux débits quand ils ne viennent pas de la même boutique, ou ne la nomment pas
FIRST_LABELS = {"same_town_only": "CB JARDINERIE DU LAC VALMONT", "short_shop_names_same_town": "CB ZOU VALMONT",
                "initials_same_town": "CB J&B VALMONT",
                "cash_withdrawals": "RETRAIT DAB 27/12 VALMONT", "card_number_only": "CARTE X1234 27/12"}
SECOND_LABELS = {"other_shop": "LIBRAIRIE DU PORT", "same_town_only": "CB LIBRAIRIE CENTRALE VALMONT",
                 "short_shop_names_same_town": "CB BIM VALMONT", "initials_same_town": "CB K&L VALMONT", "cash_withdrawals": "RETRAIT DAB 28/12 VALMONT",
                 "card_number_only": "CARTE X1234 28/12"}


@pytest.mark.parametrize("case", ["one_debit_missing", "one_debit_too_many", "other_shop", "same_town_only",
                                  "not_the_shop_of_the_capture", "other_account", "renamed_by_hand", "validated_by_hand",
                                  "changed_by_someone",
                                  "typed_by_hand", "no_bank_line", "recurring_debit", "amount_edited", "too_late",
                                  "too_early", "two_ways", "same_amount_other_items", "purchase_without_capture",
                                  "debited_in_one_go", "purchase_pointed", "purchase_skipped", "purchase_too_old",
                                  "price_missing", "free_item", "seven_items",
                                  "short_shop_names_same_town", "initials_same_town", "cash_withdrawals", "card_number_only",
                                  "which_item_in_which_debit", "two_ways_no_spare_debit", "a_refund", "skipped_debit",
                                  "purchase_is_a_transfer", "purchase_of_a_series", "purchase_is_an_income",
                                  "purchase_from_the_bank", "purchase_mirrors_a_bank_line"])
def test_nothing_changes_without_a_single_certain_answer(db, case):
    items = ITEMS
    if case == "price_missing":
        items = [ITEMS[0], {"label": "Lampe de lecture à pince", "price": None}]
    if case == "free_item":
        items = ITEMS + [{"label": "Échantillon offert", "price": "0.00"}]
    if case == "seven_items":
        items = [ITEMS[0]] + [{"label": f"Ampoule {n}", "price": "2.00"} for n in range(5)] + [{"label": "Douille", "price": "7.35"}]
    if case == "which_item_in_which_debit":     # 10 + 10 + 20 débités 10 et 30 : le 10 est A ou B ?
        items = [{"label": "Article A", "price": "10.00"}, {"label": "Article B", "price": "10.00"},
                 {"label": "Article C", "price": "20.00"}]
    if case == "two_ways_no_spare_debit":       # 10 + 20 + 30 débités 10, 50, 30 et 30 : deux commandes possibles
        items = [{"label": "Article A", "price": "10.00"}, {"label": "Article B", "price": "20.00"},
                 {"label": "Article C", "price": "30.00"}]
    if case == "same_amount_other_items":   # 30 + 30 : lequel est « A, B », lequel est « C » ?
        items = [{"label": "Article A", "price": "10.00"}, {"label": "Article B", "price": "20.00"},
                 {"label": "Article C", "price": "30.00"}]
    if case == "two_ways":      # 10 + 20 + 30 débités 10, 20, 30 et 30 : trois débits ou deux, impossible à dire
        items = [{"label": "Article A", "price": "10.00"}, {"label": "Article B", "price": "20.00"},
                 {"label": "Article C", "price": "30.00"}]
    purchase = _captured_purchase(db, items, shop="Jardin du Lac" if case == "not_the_shop_of_the_capture" else "",
                                  amount=82.25 if case == "price_missing" else None,
                                  day=date.today() - timedelta(days=70) if case == "purchase_too_old" else ORDER_DAY)
    if case == "same_amount_other_items":
        _debit(db, 30.00, "woob_test_1"), _debit(db, 30.00, "woob_test_2")
    elif case == "which_item_in_which_debit":
        _debit(db, 10.00, "woob_test_1"), _debit(db, 30.00, "woob_test_2")
    elif case == "two_ways_no_spare_debit":
        for n, amount in enumerate((10.00, 50.00, 30.00, 30.00)):
            _debit(db, amount, f"woob_test_{n}")
    elif case == "purchase_too_old":
        _debit(db, 64.90, "woob_test_1", day=purchase.date_operation), _debit(db, 17.35, "woob_test_2", day=purchase.date_operation)
    elif case == "two_ways":
        for n, amount in enumerate((10.00, 20.00, 30.00, 30.00)):
            _debit(db, amount, f"woob_test_{n}")
    else:
        first = _debit(db, 64.90, None if case == "no_bank_line" else "woob_test_1",
                       label=FIRST_LABELS.get(case, BANK_LABEL),
                       **({"type": "income", "from_account_id": None, "to_account_id": 1} if case == "a_refund" else {}),
                       **({"is_skipped": True} if case == "skipped_debit" else {}),
                       **({"from_account_id": 2} if case == "other_account" else {}),
                       **({"created_by": None} if case == "typed_by_hand" else {}),
                       **({"day": ORDER_DAY + timedelta(days=16)} if case == "too_late" else {}),
                       **({"day": ORDER_DAY - timedelta(days=2)} if case == "too_early" else {}))
        if case == "renamed_by_hand":       # comme la fenêtre « Modifier » : le score passe à celui de l'utilisateur
            first.description, first.confidence_score = "Cadeau pour Camille", 100.0
        if case == "validated_by_hand":
            first.confidence_score = 100.0
        if case == "changed_by_someone":    # mode Organisation
            first.modified_by = "Camille"
        if case == "recurring_debit":
            first.recurrence_id = 7
        if case != "one_debit_missing":
            _debit(db, 17.35, "woob_test_2", label=SECOND_LABELS.get(case, BANK_LABEL))
    if case == "one_debit_too_many":
        _debit(db, 17.35, "woob_test_3")
    if case == "amount_edited":
        purchase.amount = 80.0
    if case == "purchase_without_capture":
        db.query(ChatMessage).delete()
    if case == "debited_in_one_go":
        _debit(db, 82.25, "woob_test_4")
    if case == "purchase_pointed":
        purchase.reconciliation_date = date.today()
    if case == "purchase_skipped":
        purchase.is_skipped = True
    if case == "purchase_is_a_transfer":
        purchase.to_account_id = 2
    if case == "purchase_of_a_series":
        purchase.recurrence_id = 7
    if case == "purchase_is_an_income":
        purchase.type = "income"
    if case == "purchase_from_the_bank":
        purchase.csv_id = "woob_test_9"
    if case == "purchase_mirrors_a_bank_line":
        purchase.mirror_csv_id = "woob_test_9"
    db.commit()
    before = _expenses(db)

    assert settle_split_purchases(db, [1]) == 0
    db.commit()

    assert _expenses(db) == before


def test_what_others_did_to_these_operations_does_not_count_as_a_refusal(db):
    """Seule une fusion déjà faite (annulée ou non) retient un débit, pas un autre geste."""
    _captured_purchase(db)
    first, _ = _debit(db, 64.90, "woob_test_1"), _debit(db, 17.35, "woob_test_2")
    snapshot = history_service.snapshot_entity
    history_service.record_action(db, "transaction", first.id, "UPDATE", snapshot(first), snapshot(first), user_name="Automatisme (Écriture)")
    db.commit()

    assert settle_split_purchases(db, [1]) == 1


def test_a_debit_keeps_its_bank_label_and_takes_the_kind_of_the_category(db):
    db.query(Category).filter(Category.name == "Maison").update({"type": "expense_fixed"})
    _captured_purchase(db)
    first = _debit(db, 64.90, "woob_test_1", raw_description=None, description=BANK_LABEL)
    _debit(db, 17.35, "woob_test_2")

    settle_split_purchases(db, [1])
    db.commit()

    assert (first.raw_description, first.type, first.category) == (BANK_LABEL, "expense_fixed", "Maison")


def test_a_debit_already_named_after_the_whole_purchase_is_not_one_of_its_parts(db):
    purchase_id = _captured_purchase(db).id
    _debit(db, 64.90, "woob_test_1", description="Pompe de bassin 40 W, Lampe de lecture à pince")
    _debit(db, 17.35, "woob_test_2")

    assert settle_split_purchases(db, [1]) == 0
    assert db.get(Transaction, purchase_id) is not None


def test_two_identical_items_debited_apart(db):
    items = [{"label": "Ampoule à vis", "price": "10.00"}, {"label": "Ampoule à vis", "price": "10.00"}]
    purchase_id = _captured_purchase(db, items).id
    _debit(db, 10.00, "woob_test_1"), _debit(db, 10.00, "woob_test_2")

    assert settle_split_purchases(db, [1]) == 1
    db.commit()

    assert db.get(Transaction, purchase_id) is None
    assert _expenses(db) == [(10.0, "Boutique en ligne : Ampoule à vis", "Maison")] * 2


def test_one_pair_of_debits_serves_one_purchase_only(db):
    """Deux commandes aux mêmes prix, une seule débitée : l'autre reste prévue, même aux relevés suivants."""
    first = _captured_purchase(db).id
    second = _captured_purchase(db, day=ORDER_DAY + timedelta(days=1)).id
    _debit(db, 64.90, "woob_test_1"), _debit(db, 17.35, "woob_test_2")

    assert settle_split_purchases(db, [1]) == 1
    db.commit()
    assert settle_split_purchases(db, [1]) == 0
    db.commit()

    assert db.get(Transaction, first) is None and db.get(Transaction, second) is not None
    assert sum(amount for amount, _, _ in _expenses(db)) == pytest.approx(2 * 82.25)

    # La seconde commande est débitée à son tour
    _debit(db, 64.90, "woob_test_3"), _debit(db, 17.35, "woob_test_4")
    assert settle_split_purchases(db, [1]) == 1
    db.commit()
    assert db.get(Transaction, second) is None
    assert sum(amount for amount, _, _ in _expenses(db)) == pytest.approx(2 * 82.25)


def test_the_shop_read_on_the_capture_names_the_debits_and_must_be_in_their_bank_label(db):
    purchase_id = _captured_purchase(db, shop="Boutique en ligne").id
    _debit(db, 64.90, "woob_test_1", description=BANK_LABEL), _debit(db, 17.35, "woob_test_2", description=BANK_LABEL)

    assert settle_split_purchases(db, [1]) == 1
    db.commit()

    assert db.get(Transaction, purchase_id) is None
    assert _expenses(db) == [(17.35, "Boutique en ligne : Lampe de lecture à pince", "Maison"),
                             (64.90, "Boutique en ligne : Pompe de bassin 40 W", "Maison")]


def test_a_shop_whose_name_was_given_to_many_things_is_still_a_shop(db):
    """Une place de marché dont chaque achat a reçu un nom différent ne doit pas passer pour une ville."""
    for n, name in enumerate(("Câble", "Livre de poche", "Gourde", "Tapis de souris", "Piles")):
        _debit(db, 5.0 + n, f"woob_test_old_{n}", day=ORDER_DAY - timedelta(days=40 + n), description=name)
    purchase_id = _captured_purchase(db).id
    _debit(db, 64.90, "woob_test_1"), _debit(db, 17.35, "woob_test_2")

    assert settle_split_purchases(db, [1]) == 1
    db.commit()
    assert db.get(Transaction, purchase_id) is None


def test_announced_and_passed_debits_of_the_same_shop_go_together(db):
    purchase_id = _captured_purchase(db).id
    _debit(db, 64.90, "woob_test_1", label="PAIEMENT PAR CARTE X1234 BOUTIQUE EN LIGNE PAYMENTS EUROPE 29/12")
    _debit(db, 17.35, "woob_coming_test_2")

    assert settle_split_purchases(db, [1]) == 1
    db.commit()
    assert db.get(Transaction, purchase_id) is None


def test_budget_comment_and_capture_follow_the_purchase(db):
    purchase = _captured_purchase(db)
    purchase.budget_id, purchase.comment, purchase.attachments = 7, "Pour le bassin", "uploads/captures/exemple.png"
    db.commit()
    first, second = _debit(db, 64.90, "woob_test_1"), _debit(db, 17.35, "woob_test_2")

    settle_split_purchases(db, [1])
    db.commit()

    for debit in (first, second):
        assert (debit.budget_id, debit.comment, debit.attachments) == (7, "Pour le bassin", "uploads/captures/exemple.png")


def test_what_a_debit_already_has_is_kept(db):
    purchase = _captured_purchase(db)
    purchase.budget_id, purchase.comment, purchase.attachments = 7, "Pour le bassin", "uploads/captures/exemple.png"
    db.commit()
    first = _debit(db, 64.90, "woob_test_1", budget_id=3, comment="Déjà noté", attachments="uploads/facture.pdf")
    _debit(db, 17.35, "woob_test_2")

    settle_split_purchases(db, [1])
    db.commit()

    assert (first.budget_id, first.comment) == (3, "Déjà noté")
    assert first.attachments == "uploads/facture.pdf,uploads/captures/exemple.png"


def test_a_card_that_cannot_be_read_does_not_stop_the_others(db):
    broken = _captured_purchase(db, [ITEMS[0], {"label": None, "price": "17.35"}], amount=82.25, day=ORDER_DAY - timedelta(days=1))
    db.add(ChatMessage(session_id=1, role="assistant", content="```purchase\n[1, 2]\n```",
                       applied_actions=json.dumps([f"created_0_{broken.id}"])))
    good = _captured_purchase(db, [{"label": "Arrosoir", "price": "15.00"}, {"label": "Gants", "price": "5.50"}]).id
    _debit(db, 15.00, "woob_test_1"), _debit(db, 5.50, "woob_test_2")

    assert settle_split_purchases(db, [1]) == 1
    db.commit()

    assert db.get(Transaction, good) is None and db.get(Transaction, broken.id) is not None


def test_a_failure_half_way_leaves_nothing_half_done(db, monkeypatch):
    purchase_id = _captured_purchase(db).id
    first, second = _debit(db, 64.90, "woob_test_1"), _debit(db, 17.35, "woob_test_2")
    real = history_service.record_action

    def fails_on_the_purchase(db, entity_type, entity_id, action_type, *args, **kwargs):
        if action_type == "DELETE":
            raise RuntimeError("panne inventée")
        return real(db, entity_type, entity_id, action_type, *args, **kwargs)
    monkeypatch.setattr(history_service, "record_action", fails_on_the_purchase)

    assert settle_split_purchases(db, [1]) == 0
    db.commit()

    db.expire_all()
    assert db.get(Transaction, purchase_id) is not None
    assert first.description == second.description == "Boutique en ligne"
    assert db.query(ActionHistory).count() == 0


def test_the_card_stays_created_and_points_at_a_debit(db):
    purchase_id = _captured_purchase(db).id
    first, _ = _debit(db, 64.90, "woob_test_1"), _debit(db, 17.35, "woob_test_2")

    settle_split_purchases(db, [1])
    db.commit()

    from app.services.purchase_capture.creation import live_actions
    message = db.query(ChatMessage).one()
    assert live_actions(db, json.loads(message.applied_actions)) == [f"created_0_{first.id}"]
    assert f"created_0_{purchase_id}" in json.loads(message.applied_actions)


def test_auto_pilot_off_leaves_everything_to_the_user(db):
    db.query(GlobalConfig).filter(GlobalConfig.key == "auto_pilot_enabled").update({"value": "false"})
    purchase_id = _captured_purchase(db).id
    _debit(db, 64.90, "woob_test_1"), _debit(db, 17.35, "woob_test_2")

    process_incoming_batch(db, conn_id=1, preview_data=_statement([]))

    assert db.get(Transaction, purchase_id) is not None
