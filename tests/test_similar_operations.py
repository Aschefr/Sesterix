"""Retraits et chèques reconnus sans IA ; une correction se propose aux opérations semblables, jamais à celles que
l'utilisateur a déjà validées, et s'annule d'un seul geste."""
from datetime import date, timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import Account, ActionHistory, Category, GlobalConfig, Transaction
from app.services import stats_cache
from app.services.autopilot_service import get_review_queue, update_review_transaction
from app.services.similar_operations import apply_to_similar, similar_operations, validate_many
from app.services.smart_label.bank_movements import cheque_number, is_cash_withdrawal
from app.services.smart_label.normalization import display_name_from_label
from app.services.smart_label.resolver import resolve_smart_labels_batch


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    s = sessionmaker(autocommit=False, autoflush=False, bind=engine)()
    s.add(GlobalConfig(key="enable_ai", value="false"))
    s.add(Account(id=1, name="Compte courant", type="Compte courant", initial_balance=0))
    s.add_all([Category(name=n, type="expense_var") for n in ("Dépenses diverses", "Courses", "Argent de poche")])
    s.commit()
    stats_cache.invalidate()
    yield s
    s.close()


def _op(db, raw, days, category="Dépenses diverses", desc=None, review=True, score=50.0, pointed=True, type_="expense_var"):
    d = date.today() - timedelta(days=days)
    tx = Transaction(description=desc or display_name_from_label(raw), raw_description=raw, amount=20.0 + days, type=type_,
                     category=category, date_operation=d, reconciliation_date=d if pointed else None, from_account_id=1,
                     needs_review=review, confidence_score=score, csv_id=f"woob_{raw}_{days}")
    db.add(tx)
    db.commit()
    return tx


def _batch(db, *labels):
    return resolve_smart_labels_batch(db, list(labels), tx_types={l: "expense_var" for l in labels}, auto_fallback_category=True)


@pytest.mark.parametrize("label,cash", [
    ("RETRAIT DAB 05/12 14H32 VILLENEUVE", True),
    ("RETRAIT 051226 CB****1234 VILLENEUVE", True),
    ("RETRAIT D'ESPECES GRANDBOURG", True),
    ("CB RETRAIT DU 05/12 GRANDBOURG", True),
    ("FRAIS RETRAIT DAB HORS RESEAU", False),
    ("RETRAIT LIVRET A", False),
    ("RETRAITE COMPLEMENTAIRE", False),
    ("CARTE ACME RETRAIT MAGASIN", False),
])
def test_cash_withdrawals(label, cash):
    assert is_cash_withdrawal(label, "expense_var") is cash
    assert is_cash_withdrawal(label, "income") is False


@pytest.mark.parametrize("label,number", [
    ("CHEQUE 1234567", "1234567"), ("CHQ N° 0000123", "0000123"), ("EMISSION DE CHEQUE 4567890", "4567890"),
    ("CHEQUES VACANCES 1234", None), ("REMISE CHEQUE 1234567", None),
])
def test_cheques(label, number):
    assert cheque_number(label) == number


def test_withdrawals_get_a_name_and_a_category_without_ai(db):
    res = _batch(db, "RETRAIT 051226 CB****1234 VILLENEUVE", "CHEQUE 1234567")
    cash = res["RETRAIT 051226 CB****1234 VILLENEUVE"]
    assert (cash["description"], cash["category"]) == ("Retrait d'espèces", "Retraits") and cash["confidence"] >= 0.85
    assert res["CHEQUE 1234567"]["description"] == "Chèque 1234567" and res["CHEQUE 1234567"]["smart_is_fallback"]


def test_a_town_shared_with_a_shop_does_not_name_a_withdrawal(db):
    _op(db, "CB BOULANGERIE VILLENEUVE", 3, category="Courses", desc="Villeneuve", review=False, score=100.0)
    assert _batch(db, "RETRAIT DAB 05/12 VILLENEUVE")["RETRAIT DAB 05/12 VILLENEUVE"]["category"] != "Courses"


def test_correcting_one_withdrawal_reaches_the_others_and_the_next_ones(db):
    first = _op(db, "RETRAIT 051226 CB****1234 VILLENEUVE", 2)
    others = [_op(db, f"RETRAIT 0{i}1126 CB****1234 {town}", 10 + i) for i, town in enumerate(["GRANDBOURG", "MORVANCE", "VILLENEUVE"], 1)]
    automatic = _op(db, "RETRAIT DAB 05/10 LAC", 60, category="Retraits", review=False, score=90.0)
    validated = _op(db, "RETRAIT DAB 05/09 LAC", 90, category="Courses", desc="Marché", review=False, score=100.0)
    shop = _op(db, "CB ACME VILLENEUVE", 5)

    update_review_transaction(db, first.id, description="Argent liquide", category="Argent de poche")
    offer = similar_operations(db, first.id)
    assert offer["checked"] and {i["id"] for i in offer["items"]} == {t.id for t in others} | {automatic.id}

    left_out = others[2]
    ids = [i["id"] for i in offer["items"] if i["id"] != left_out.id] + [validated.id, shop.id]
    assert apply_to_similar(db, first.id, ids)["updated"] == 3   # ni l'opération validée, ni le commerce
    db.expire_all()
    for t in (*others[:2], automatic):
        assert (t.description, t.category, t.needs_review, t.confidence_score) == ("Argent liquide", "Argent de poche", False, 100.0)
    assert left_out.needs_review and validated.description == "Marché" and shop.category == "Dépenses diverses"

    nxt = _batch(db, "RETRAIT 010127 CB****1234 HAUTERIVE")["RETRAIT 010127 CB****1234 HAUTERIVE"]
    assert (nxt["description"], nxt["category"]) == ("Argent liquide", "Argent de poche")


def test_a_name_with_the_town_or_the_cheque_number_stays_on_its_operation(db):
    a = _op(db, "RETRAIT DAB 05/12 VILLENEUVE", 2)
    b = _op(db, "RETRAIT DAB 05/11 GRANDBOURG", 32, desc="Retrait d'espèces")
    update_review_transaction(db, a.id, description="Retrait Villeneuve", category="Argent de poche")
    b_id = b.id
    db.query(Transaction).filter(Transaction.id == b_id).update({"description": "Retrait d'espèces"})
    db.commit()
    apply_to_similar(db, a.id, [b_id])
    db.refresh(b)
    assert (b.description, b.category) == ("Retrait d'espèces", "Argent de poche")

    c1, c2 = _op(db, "CHEQUE 1234567", 3), _op(db, "CHEQUE 7654321", 4)
    update_review_transaction(db, c1.id, category="Courses")
    offer = similar_operations(db, c1.id)
    assert offer["checked"] is False and [i["description"] for i in offer["items"]] == ["Chèque 7654321"]


def test_a_shop_is_recognised_from_town_to_town_and_generalists_are_not_ticked(db):
    for i, shop in enumerate(["ACME SPORT", "BRICOLO", "FRESHMART"]):
        _op(db, f"CB {shop} VILLENEUVE", 40 + i)
        _op(db, f"CB {shop} GRANDBOURG", 50 + i)
    keys = {i["raw_description"]: i["similar_key"] for i in get_review_queue(db)}
    assert keys["CB ACME SPORT VILLENEUVE"] == keys["CB ACME SPORT GRANDBOURG"] != keys["CB BRICOLO VILLENEUVE"]

    first = _op(db, "CB CARREFOUR 1234", 1)
    _op(db, "CB CARREFOUR 5678", 2)
    update_review_transaction(db, first.id, description="Carrefour", category="Courses")
    offer = similar_operations(db, first.id)
    assert len(offer["items"]) == 1 and offer["checked"] is False


def test_paypal_and_possible_duplicates_are_left_alone(db):
    first = _op(db, "PayPal Europe S.a.r.l. et Cie S.", 2)
    _op(db, "PayPal Europe S.a.r.l. et Cie S.", 5)
    update_review_transaction(db, first.id, description="Apple", category="Courses")
    assert similar_operations(db, first.id)["items"] == []

    shop = _op(db, "CB ACME SPORT", 3)
    waiting = _op(db, "CB ACME SPORT", 6, pointed=False)   # doublon possible d'une prévision
    update_review_transaction(db, shop.id, description="Acme", category="Courses")
    assert waiting.id not in [i["id"] for i in similar_operations(db, shop.id)["items"]]


def test_a_batch_is_one_action_in_the_history(db):
    import json
    from app.services.history_service import GROUP_KEY
    ids = [_op(db, "CB ACME SPORT", i, category="Courses", score=80.0).id for i in range(1, 4)]
    before = db.query(ActionHistory).count()
    assert validate_many(db, ids + ids[:1] + [9999])["updated"] == 3
    rows = db.query(ActionHistory).order_by(ActionHistory.id).all()[before:]
    assert len(rows) == 3 and len({json.loads(r.new_state)[GROUP_KEY] for r in rows}) == 1
    assert get_review_queue(db) == []
