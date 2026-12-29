"""Historique : la même catégorie ou le même nom donnés à plusieurs opérations, en une seule action annulable."""
from datetime import date

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.models import Account, ActionHistory, Base, Category, RecurrenceTemplate, Transaction
from app.routers.transactions import bulk_update_transactions
from app.schemas.api_schemas import BulkUpdateRequest
from app.services import stats_cache
from app.services.history_service import last_undoable, next_redoable, redo_entry, undo_entry


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    session = sessionmaker(autocommit=False, autoflush=False, bind=engine)()
    stats_cache.invalidate()
    session.add_all([
        Account(id=1, name="Courant", type="Compte courant", initial_balance=1000.0),
        Account(id=2, name="Épargne", type="Livret A", initial_balance=0.0),
        Category(name="Courses", type="expense_var"), Category(name="Abonnement", type="expense_fixed"),
        Category(name="Divers", type="expense_var"), Category(name="Prime", type="income"),
        Category(name="À classer", type="neutral"),
    ])
    session.commit()
    yield session
    session.close()


def _tx(db, name="Achat", day=date(2026, 11, 5), category="Divers", typ="expense_var", **kw):
    accounts = {"to_account_id": 1} if typ == "income" else {"from_account_id": 1}
    tx = Transaction(description=name, amount=12.5, type=typ, category=category, date_operation=day, **{**accounts, **kw})
    db.add(tx)
    db.commit()
    return tx


def _bulk(db, *txs, **patch):
    return bulk_update_transactions(BulkUpdateRequest(ids=[t.id for t in txs], **patch), db=db)


def test_category_goes_to_every_expense_with_its_nature_and_undoes_at_once(db):
    a, b, untouched = _tx(db), _tx(db, category=None), _tx(db)
    res = _bulk(db, a, b, category="Abonnement")
    assert (res["updated"], res["skipped"]) == (2, 0)
    assert {(t.category, t.type) for t in (a, b)} == {("Abonnement", "expense_fixed")}
    assert untouched.category == "Divers"
    ok, _ = undo_entry(db, last_undoable(db))
    db.commit()
    assert ok and (a.category, a.type, b.category) == ("Divers", "expense_var", None)
    assert last_undoable(db) is None  # un seul appui a tout annulé
    ok, _ = redo_entry(db, next_redoable(db))
    db.commit()
    assert ok and a.category == b.category == "Abonnement"


def test_transfers_and_the_other_direction_keep_their_category(db):
    spent, pay = _tx(db), _tx(db, "Salaire", category="Salaire", typ="income")
    transfer = _tx(db, "Virement", category=None, typ="transfer", to_account_id=2)
    res = _bulk(db, spent, pay, transfer, category="Courses")
    assert (res["updated"], res["skipped"]) == (1, 2)
    assert (spent.category, pay.category, transfer.category) == ("Courses", "Salaire", None)
    assert _bulk(db, spent, pay, category="Prime")["skipped"] == 1
    assert (spent.category, pay.category, pay.type) == ("Courses", "Prime", "income")
    # Une catégorie neutre va aux deux sens sans en changer la nature
    assert _bulk(db, spent, pay, category="À classer")["updated"] == 2
    assert (spent.type, pay.type) == ("expense_var", "income")


def test_category_can_be_removed(db):
    spent, transfer = _tx(db), _tx(db, "Virement", category="Épargne", typ="transfer", to_account_id=2)
    res = _bulk(db, spent, transfer, category="")
    assert (res["updated"], res["skipped"]) == (1, 1)
    assert (spent.category, spent.type, transfer.category) == (None, "expense_var", "Épargne")
    assert db.query(Category).filter(Category.name.is_(None)).count() == 0


def test_rename_reaches_every_kind_of_operation(db):
    spent, transfer = _tx(db), _tx(db, "Virement", category=None, typ="transfer", to_account_id=2)
    assert _bulk(db, spent, transfer, description="  Vacances ")["updated"] == 2
    assert spent.description == transfer.description == "Vacances"
    assert spent.category == "Divers"


def _series(db):
    tpl = RecurrenceTemplate(description="Musique", amount=12.5, type="expense_var", category="Divers",
                             frequency="Monthly", day_of_month=5, from_account_id=1)
    db.add(tpl)
    db.commit()
    return tpl, [_tx(db, "Musique", date(2026, month, 5), recurrence_id=tpl.id) for month in (9, 10, 11, 12)]


def test_following_occurrences_change_only_on_request(db):
    tpl, txs = _series(db)
    _bulk(db, txs[1], category="Abonnement")
    assert [t.category for t in txs] == ["Divers", "Abonnement", "Divers", "Divers"] and tpl.category == "Divers"
    res = _bulk(db, txs[0], txs[2], category="Abonnement", propagate=True)
    assert res["updated"] == 2 and tpl.category == "Abonnement" and tpl.type == "expense_fixed"
    assert {(t.category, t.type) for t in txs} == {("Abonnement", "expense_fixed")}
    undo_entry(db, last_undoable(db))
    db.commit()
    assert [t.category for t in txs] == ["Divers", "Abonnement", "Divers", "Divers"] and tpl.category == "Divers"


def test_a_category_chosen_by_hand_ends_the_review_except_for_a_forecast(db):
    seen = _tx(db, needs_review=True, confidence_score=40.0, reconciliation_date=date(2026, 11, 6))
    waiting = _tx(db, needs_review=True, confidence_score=40.0)
    # Bonne catégorie déjà en place : la choisir vaut accord
    right = _tx(db, category="Courses", needs_review=True, confidence_score=40.0, reconciliation_date=date(2026, 11, 6))
    assert _bulk(db, seen, waiting, right, category="Courses")["updated"] == 2
    assert not seen.needs_review and not right.needs_review and waiting.needs_review
    undo_entry(db, last_undoable(db))
    db.commit()
    assert seen.needs_review and right.needs_review


def test_nothing_is_written_without_a_real_change(db):
    tx = _tx(db, category="Courses")
    res = _bulk(db, tx, category="Courses")
    assert res == {"updated": 0, "skipped": 0, "action_id": None} and db.query(ActionHistory).count() == 0
    with pytest.raises(HTTPException) as unknown:
        _bulk(db, tx, category="Inconnue")
    assert unknown.value.status_code == 404
    with pytest.raises(HTTPException):
        _bulk(db, tx, description="   ")
    with pytest.raises(ValidationError):
        BulkUpdateRequest(ids=[])


def test_large_selection(db):
    txs = [Transaction(description="Achat", amount=1.0, type="expense_var", category="Divers", from_account_id=1,
                       date_operation=date(2026, 1, 1)) for _ in range(1200)]
    db.add_all(txs)
    db.commit()
    assert _bulk(db, *txs, category="Courses")["updated"] == 1200
    undo_entry(db, last_undoable(db))
    db.commit()
    assert db.query(Transaction).filter(Transaction.category == "Courses").count() == 0
