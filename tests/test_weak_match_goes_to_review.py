"""
Une ligne de la banque arrivée avec une correspondance trop faible (un PayPal de 9,99 € face à un abonnement de 2,67 €
payé par PayPal) restait en attente sans apparaître dans « À vérifier ». Données inventées.
"""
from datetime import date, timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.models import Account, BankConnection, Base, RecurrenceTemplate, Transaction
from app.services import stats_cache
from app.services.autopilot_service import get_review_queue, process_incoming_batch, validate_review_transaction
from app.services.bank_sync import pending_store
from app.services.finance_engine import calculate_balances
from tests.autopilot_helpers import autopilot_on

DAY = date.today() - timedelta(days=1)
LINE = "woob_bank_0001_paypal"
LABEL = "PayPal Europe S.a.r.l. et Cie S."


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    session = sessionmaker(autocommit=False, autoflush=False, bind=engine)()
    stats_cache.invalidate()
    pending_store._PENDING_SYNC_DATA.clear()
    session.add_all([Account(id=1, name="Courant", type="Compte courant", initial_balance=1000.0),
                     BankConnection(id=1, backend="bank", label="Banque", is_active=True)])
    tpl = RecurrenceTemplate(id=5, description="Vidéo Club", amount=2.67, type="expense_fixed", category="Loisirs",
                             frequency="Monthly", day_of_month=15, from_account_id=1)
    session.add(tpl)
    for n in (1, 2):
        session.add(Transaction(description="Vidéo Club", amount=2.70, type="expense_fixed", category="Loisirs", recurrence_id=5,
                                date_operation=DAY - timedelta(days=30 * n), reconciliation_date=DAY - timedelta(days=30 * n),
                                from_account_id=1, raw_description=LABEL, csv_id=f"woob_bank_0001_old{n}"))
    session.add(Transaction(id=50, description="Vidéo Club", amount=2.67, type="expense_fixed", category="Loisirs",
                            date_operation=DAY + timedelta(days=3), from_account_id=1, recurrence_id=5))
    autopilot_on(session, commit=False)
    session.commit()
    yield session
    session.close()
    pending_store._PENDING_SYNC_DATA.clear()


def _statement(score=45, amount=9.99, collision=False):
    return {"accounts": [{"account_id": 1, "account_name": "Courant", "transactions": [{
        "csv_id": LINE, "date_operation": DAY.isoformat(), "raw_amount": -amount, "amount": amount,
        "raw_description": LABEL, "description": LABEL, "is_reconciled": True, "already_reconciled": False,
        "matched_db_id": 50, "match_score": score, "match_rule": "changed_amount", "is_amount_deviant": True,
        "original_forecast_amount": 2.67, "category": "Loisirs", "db_category": "Loisirs", "db_description": "Vidéo Club",
        "collision_detected": collision}]}]}


def _created(db):
    return db.query(Transaction).filter(Transaction.csv_id == LINE).one_or_none()


def test_a_weak_match_is_created_to_review_and_leaves_the_forecast_alone(db):
    before = calculate_balances(db, only_reconciled=True)[1]
    result = process_incoming_batch(db, conn_id=1, preview_data=_statement())
    created, forecast = _created(db), db.get(Transaction, 50)
    assert created is not None and created.id != 50
    assert created.needs_review and created.amount == 9.99 and created.category != "Loisirs"
    assert [item["id"] for item in get_review_queue(db)] == [created.id]
    assert (forecast.amount, forecast.reconciliation_date, forecast.csv_id) == (2.67, None, None)
    assert result["pending"] == 0
    validate_review_transaction(db, tx_id=created.id)  # pointée une fois la réponse donnée
    assert calculate_balances(db, only_reconciled=True)[1] == pytest.approx(before - 9.99)
    assert db.get(Transaction, 50).reconciliation_date is None
    # Le relevé suivant ne la recrée pas
    process_incoming_batch(db, conn_id=1, preview_data=_statement())
    assert db.query(Transaction).filter(Transaction.amount == 9.99).count() == 1


def test_a_sure_match_is_still_linked(db):
    process_incoming_batch(db, conn_id=1, preview_data=_statement(score=95, amount=2.70))
    forecast = db.get(Transaction, 50)
    assert forecast.csv_id == LINE and forecast.reconciliation_date is not None


def test_two_equal_forecasts_and_ignored_lines_still_wait(db):
    process_incoming_batch(db, conn_id=1, preview_data=_statement(collision=True))
    assert _created(db) is None
    pending_store.dismiss_pending_transaction(db, LINE)
    process_incoming_batch(db, conn_id=1, preview_data=_statement())
    assert _created(db) is None


def test_the_grouped_button_leaves_an_unsure_match_to_the_review(db):
    from app.routers.bank_sync_pending import reconcile_all_matched_pending
    pending_store.save_pending_sync_data(db, 1, _statement())
    pending = pending_store.get_all_pending_sync(db)
    assert pending["total_matches"] == 1 and pending["total_confirmed_matches"] == 0
    assert pending["matches_by_tx_id"] == {}
    assert pending["accounts"][0]["transactions"][0]["match_unsure"] is True
    assert reconcile_all_matched_pending(db)["reconciled_count"] == 0
    assert db.get(Transaction, 50).reconciliation_date is None
