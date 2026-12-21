"""
Deux virements internes du même montant entre les mêmes comptes. Quand le second arrivait dans un relevé suivant, son
crédit était pris pour celui du premier : l'opération restait une dépense et le compte qui reçoit manquait du montant.
Données inventées.
"""
import json
from datetime import date, timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import Account, AutopilotDecisionLog, BankConnection, Category, GlobalConfig, Transaction
from app.services import stats_cache
from app.services.autopilot_service import process_incoming_batch
from app.services.bank_sync.import_engine import re_evaluate_preview_data
from app.services.bank_sync.pending_store import clear_all_pending_sync
from app.services.finance_engine import calculate_balances

DAY = date.today() - timedelta(days=14)
COURANT, LIVRET = 1, 2


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    session = sessionmaker(autocommit=False, autoflush=False, bind=engine)()
    session.add_all([
        GlobalConfig(key="auto_pilot_enabled", value="true"),
        GlobalConfig(key="auto_reconcile_transactions", value="true"),
        GlobalConfig(key="auto_commit_incoming_transactions", value="true"),
        GlobalConfig(key="auto_reconcile_threshold", value="85.0"),
        Category(name="Virement interne", type="transfer"),
        Category(name="Courses", type="expense_var"),
        BankConnection(id=1, backend="cragr", label="Banque inventée", is_active=True),
        Account(id=COURANT, name="Compte Courant", initial_balance=1000.0),
        Account(id=LIVRET, name="Livret A", initial_balance=5000.0),
    ])
    session.commit()
    clear_all_pending_sync(session)
    yield session
    clear_all_pending_sync(session)
    session.close()


def _line(desc, amount, csv_id, day):
    return {"date_operation": day.isoformat(), "description": desc, "raw_description": desc, "amount": abs(amount),
            "raw_amount": amount, "csv_id": csv_id, "is_coming": False, "is_reconciled": False}


def _out(n, day, desc="VIR WEB VERS LIVRET A"):
    return _line(desc, -200.0, f"woob_cragr_00011122233_aaaaaaaaaaa{n}", day)


def _in(n, day, desc="WEB M. DUPONT JEAN"):
    return _line(desc, 200.0, f"woob_cragr_00011122244_bbbbbbbbbbb{n}", day)


def _statement(db, courant, livret, livret_first=False):
    accounts = [{"account_id": COURANT, "account_name": "Compte Courant", "transactions": courant},
                {"account_id": LIVRET, "account_name": "Livret A", "transactions": livret}]
    preview = {"accounts": accounts[::-1] if livret_first else accounts}
    process_incoming_batch(db, conn_id=1, preview_data=re_evaluate_preview_data(db, preview))
    db.commit()


def _transfer(db, day, **kw):
    values = dict(description="Épargne", amount=200.0, type="transfer", category="Virement interne",
                  from_account_id=COURANT, to_account_id=LIVRET, date_operation=day, reconciliation_date=date.today(),
                  csv_id=_out(1, day)["csv_id"], raw_description="VIR WEB VERS LIVRET A")
    values.update(kw)
    db.add(Transaction(**values))
    db.commit()


def _assert_transfers(db, *days):
    rows = db.query(Transaction).order_by(Transaction.date_operation).all()
    assert [(r.date_operation, r.type, r.from_account_id, r.to_account_id) for r in rows] == \
        [(d, "transfer", COURANT, LIVRET) for d in days]
    stats_cache.invalidate()
    balances = calculate_balances(db, only_reconciled=True)
    assert (balances[COURANT], balances[LIVRET]) == (1000.0 - 200.0 * len(days), 5000.0 + 200.0 * len(days))


@pytest.mark.parametrize("livret_first", [False, True])
@pytest.mark.parametrize("separate", [False, True])
@pytest.mark.parametrize("gap", [1, 3, 5, 7, 8, 10, 12])
def test_both_accounts_receive_each_transfer(db, gap, separate, livret_first):
    second = DAY + timedelta(days=gap)
    if separate:
        _statement(db, [_out(1, DAY)], [_in(1, DAY)], livret_first)
    for _again in range(3):
        _statement(db, [_out(2, second), _out(1, DAY)], [_in(2, second), _in(1, DAY)], livret_first)
        _assert_transfers(db, DAY, second)


@pytest.mark.parametrize("gap", [3, 10])
def test_only_the_new_lines_come_back(db, gap):
    """Relevé court ou fichier : la ligne du premier virement n'y est plus, le journal dit qu'il l'a déjà."""
    second = DAY + timedelta(days=gap)
    _statement(db, [_out(1, DAY)], [_in(1, DAY)])
    _statement(db, [_out(2, second)], [_in(2, second)])
    _assert_transfers(db, DAY, second)


@pytest.mark.parametrize("gap", [1, 5, 12])
def test_accounts_read_one_after_the_other(db, gap):
    second = DAY + timedelta(days=gap)
    _statement(db, [_out(1, DAY)], [])
    _statement(db, [], [_in(1, DAY)])
    _statement(db, [_out(1, DAY), _out(2, second)], [])
    _statement(db, [], [_in(1, DAY), _in(2, second)])
    _assert_transfers(db, DAY, second)


@pytest.mark.parametrize("gap", [3, 10])
def test_first_transfer_validated_by_hand(db, gap):
    """Sans Auto-Pilote, rien au journal : la ligne la plus proche garde le premier virement."""
    second = DAY + timedelta(days=gap)
    _transfer(db, DAY)
    _statement(db, [_out(2, second), _out(1, DAY)], [_in(2, second), _in(1, DAY)])
    _assert_transfers(db, DAY, second)


@pytest.mark.parametrize("gap", [1, 5, 10])
def test_a_transfer_already_lost_is_repaired(db, gap):
    """Base d'avant la correction : le second virement y est une simple dépense. Le relevé suivant le complète."""
    second = DAY + timedelta(days=gap)
    _statement(db, [_out(1, DAY)], [_in(1, DAY)])
    _transfer(db, second, type="expense_var", category="Courses", to_account_id=None, csv_id=_out(2, second)["csv_id"])
    for _again in range(2):
        _statement(db, [_out(2, second), _out(1, DAY)], [_in(2, second), _in(1, DAY)])
        _assert_transfers(db, DAY, second)


@pytest.mark.parametrize("in_journal", [False, True])
def test_planned_transfer_executed_late_is_not_duplicated(db, in_journal):
    """Prévu dix jours avant son passage en banque, puis lié : la ligne du livret arrive ensuite et le retrouve."""
    planned = DAY - timedelta(days=10)
    _transfer(db, planned, reconciliation_date=DAY + timedelta(days=1))
    if in_journal:
        db.query(Transaction).update({Transaction.reconciliation_date: date.today()})
        db.add(AutopilotDecisionLog(batch_id="x", decision_type="reconciliation", action="LINKED_MANUAL",
                                    entity_type="transaction", entity_id=db.query(Transaction).one().id,
                                    raw_snapshot=json.dumps({"bank_tx": _out(1, DAY)})))
        db.commit()
    for _again in range(2):
        _statement(db, [_out(1, DAY)], [_in(1, DAY + timedelta(days=1))])
        _assert_transfers(db, planned)


def test_one_sided_transfer_does_not_absorb_the_next_debit(db):
    second = DAY + timedelta(days=2)
    _transfer(db, DAY, to_account_id=None)
    _statement(db, [_out(1, DAY), _out(2, second)], [])
    assert db.query(Transaction).count() == 2


def test_unrelated_expense_of_the_same_amount_stays_an_expense(db):
    """Un achat et un crédit du même montant, sans virement répété entre ces comptes : rien n'est réuni après coup."""
    _statement(db, [_out(3, DAY, "CARTE SUPERMARCHE")], [])
    _statement(db, [_out(3, DAY, "CARTE SUPERMARCHE")], [_in(3, DAY + timedelta(days=2), "VIR REMBOURSEMENT")])
    assert sorted(r.type for r in db.query(Transaction)) == ["expense_var", "income"]


def test_undone_decision_is_ignored(db):
    _statement(db, [_out(1, DAY)], [_in(1, DAY)])
    db.query(AutopilotDecisionLog).update({AutopilotDecisionLog.is_undone: True})
    db.commit()
    _statement(db, [_out(1, DAY)], [_in(1, DAY)])
    _assert_transfers(db, DAY)
