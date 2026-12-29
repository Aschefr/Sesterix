"""Empreinte de carte : la banque annonce le montant bloqué, puis débite moins et retire l'annonce. Une seule dépense,
au montant débité. Données inventées."""
from datetime import date, timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import Account, GlobalConfig, Transaction
from app.services import stats_cache
from app.services.autopilot_service import link_review_transaction, list_link_candidates, process_incoming_batch, set_autopilot_enabled
from app.services.bank_sync import pending_store
from app.services.finance_engine import calculate_balances

TODAY = date.today()
SHOP = "X1111 MEDIVISIO VILLE"


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    s = sessionmaker(autocommit=False, autoflush=False, bind=engine)()
    s.add(GlobalConfig(key="enable_ai", value="false"))
    s.add(Account(name="Compte courant", type="Compte courant", initial_balance=1000))
    s.commit()
    set_autopilot_enabled(s, True, preset="full")
    stats_cache.invalidate()
    pending_store._LAST_STATEMENT_SNAPSHOTS.clear()
    yield s
    pending_store._LAST_STATEMENT_SNAPSHOTS.clear()
    s.close()


def _line(ago, amount, label, ref, coming=False):
    day = (TODAY - timedelta(days=ago)).isoformat()
    return {"date_operation": day, "date": day, "amount": amount, "raw_amount": -amount, "description": label, "raw_description": label,
            "csv_id": f"woob_coming_{ref}" if coming else f"woob_{ref}", "account_id": 1, "account_name": "Compte courant",
            "is_coming": coming, "is_reconciled": False, "already_reconciled": False, "matched_db_id": None}


def _statement(db, *lines):
    process_incoming_batch(db, conn_id=1, preview_data={"connection_id": 1, "accounts": [
        {"account_id": 1, "account_name": "Compte courant", "transactions": list(lines)}]})
    db.expire_all()


def _rows(db):
    return sorted((t.amount, t.reconciliation_date is not None) for t in db.query(Transaction))


def test_the_debit_replaces_the_withdrawn_hold(db):
    _statement(db, _line(5, 90.0, SHOP, "a_1", coming=True))
    assert _rows(db) == [(90.0, False)]
    _statement(db, _line(0, 67.0, SHOP, "a_2"))
    assert _rows(db) == [(67.0, True)]
    assert calculate_balances(db)[1] == 933.0


@pytest.mark.parametrize("second", [
    [_line(0, 67.0, SHOP, "a_2"), _line(5, 90.0, SHOP, "a_1", coming=True)],          # toujours annoncée : deux achats
    [_line(0, 67.0, "X1111 LIBRAIRIE VILLE", "a_2")],                                   # autre commerçant
    [_line(0, 95.0, SHOP, "a_2")],                                                      # plus que le montant bloqué
    [_line(0, 67.0, SHOP, "a_2"), _line(1, 20.0, SHOP, "a_3")],                         # deux débits possibles
])
def test_a_doubt_keeps_both_operations(db, second):
    _statement(db, _line(5, 90.0, SHOP, "a_1", coming=True))
    _statement(db, *second)
    assert (90.0, False) in _rows(db) and len(_rows(db)) == 1 + sum(not l["is_coming"] for l in second)


def test_a_hold_debited_later_in_full_is_counted_too(db):
    """L'annonce avait seulement disparu un jour : quand son débit arrive quand même, il est compté."""
    _statement(db, _line(5, 90.0, SHOP, "a_1", coming=True))
    _statement(db, _line(1, 67.0, SHOP, "a_2"))
    _statement(db, _line(1, 67.0, SHOP, "a_2"), _line(0, 90.0, SHOP, "a_9"))
    assert _rows(db) == [(67.0, True), (90.0, True)]


def _two_separate(db, announced):
    """Les deux lignes déjà inscrites séparément, comme avant cette règle."""
    db.add_all([Transaction(description="Medivisio", raw_description=SHOP, amount=amount, type="expense_var", from_account_id=1,
                            date_operation=TODAY, csv_id=csv, reconciliation_date=recon, needs_review=bool(recon))
                for amount, csv, recon in ((90.0, "woob_coming_a_1", None), (67.0, "woob_a_2", TODAY))])
    db.commit()
    lines = [_line(0, 67.0, SHOP, "a_2")] + ([_line(5, 90.0, SHOP, "a_1", coming=True)] if announced else [])
    pending_store.save_last_statement_snapshot(db, 1, {"updated_at": "2026-01-01", "accounts": [{"account_id": 1, "transactions": lines}]})
    db.commit()
    hold, debit = (db.query(Transaction).filter(Transaction.amount == a).one().id for a in (90.0, 67.0))
    return hold, debit


def test_linking_by_hand_leaves_one_operation(db):
    hold, debit = _two_separate(db, announced=False)
    assert [c["holds_bank_line"] for c in list_link_candidates(db, debit)] == [False]
    link_review_transaction(db, debit, hold)
    db.expire_all()
    assert _rows(db) == [(67.0, True)] and db.query(Transaction).one().csv_id == "woob_a_2"


def test_linking_to_a_live_announcement_still_swaps(db):
    hold, debit = _two_separate(db, announced=True)
    assert [c["holds_bank_line"] for c in list_link_candidates(db, debit)] == [True]
    link_review_transaction(db, debit, hold)
    db.expire_all()
    assert _rows(db) == [(67.0, True), (90.0, False)]


def test_undoing_the_link_gives_both_back(db):
    from app.routers.history import undo_action_endpoint
    from app.models import ActionHistory
    hold, debit = _two_separate(db, announced=False)
    link_review_transaction(db, debit, hold)
    last = db.query(ActionHistory).order_by(ActionHistory.id.desc()).first()
    undo_action_endpoint(last.id, db=db)
    db.expire_all()
    assert _rows(db) == [(67.0, True), (90.0, False)]
