"""
Une ligne déjà lue que la banque renomme ou redate reste la même opération. Relevés joués en entier : banque simulée,
lecture, rapprochement, Auto-Pilote. Données inventées.
"""
import json
from datetime import date, timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import Account, BankConnection, Category, GlobalConfig, Transaction
from app.services import stats_cache
from app.services.autopilot_service import process_incoming_batch
from app.services.bank_sync import sync_service
from app.services.bank_sync.pending_store import clear_all_pending_sync
from app.services.credential_vault import CredentialVault
from app.services.finance_engine import calculate_balances
from tests.autopilot_helpers import autopilot_on

DAY = date.today() - timedelta(days=14)
ONE = timedelta(days=1)
OUT, IN, SHOP = "VIR WEB VERS LIVRET A", "WEB M. DUPONT JEAN", "CARTE BOUTIQUE DU PORT"


class _Obj:
    def __init__(self, **kwargs):
        self.__dict__.update(kwargs)


class _FakeBackend:
    config = {}

    def __init__(self, lines, fails):
        self.lines, self.fails = lines, fails

    def iter_accounts(self):
        return [_Obj(id=remote, label=remote, balance=0.0) for remote in self.lines]

    def iter_history(self, account):
        for day, amount, label in sorted(self.lines[account.id], reverse=True):
            yield _Obj(date=day, amount=amount, label=label)
        if self.fails:
            raise RuntimeError("lecture interrompue")

    def iter_coming(self, account):
        return []


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    session = sessionmaker(autocommit=False, autoflush=False, bind=engine)()
    session.add_all([
        Account(id=1, name="Compte Courant", type="Compte courant", initial_balance=1000.0),
        Account(id=2, name="Livret A", type="Livret", initial_balance=5000.0),
        Category(name="Virement interne", type="transfer"),
        BankConnection(id=1, backend="fake", label="Banque", account_mapping=json.dumps({"0001": 1, "0002": 2})),
        GlobalConfig(key="auto_pilot_enabled", value="true"),
        # Opérations anciennes : ces relevés ne sont pas les premiers des comptes
        Transaction(description="Ancienne", amount=1.0, type="income", to_account_id=1, csv_id="woob_fake_0001_ancienne",
                    date_operation=DAY - 60 * ONE, reconciliation_date=DAY - 60 * ONE),
        Transaction(description="Ancienne", amount=1.0, type="income", to_account_id=2, csv_id="woob_fake_0002_ancienne",
                    date_operation=DAY - 60 * ONE, reconciliation_date=DAY - 60 * ONE),
    ])
    session.commit()
    autopilot_on(session)
    clear_all_pending_sync(session)
    yield session
    clear_all_pending_sync(session)
    session.close()


@pytest.fixture
def statement(db, monkeypatch):
    def run(courant, livret, fails=False):
        backend = _FakeBackend({"0001": courant, "0002": livret}, fails)
        monkeypatch.setattr(sync_service, "_get_woob", lambda: _Obj(load_backend=lambda *a, **k: backend))
        monkeypatch.setattr(sync_service, "_get_woob_storage", lambda: None)
        monkeypatch.setattr(sync_service, "_apply_hotfixes", lambda *a, **k: None)
        monkeypatch.setattr(sync_service, "_safe_unload_backend", lambda *a, **k: None)
        monkeypatch.setattr(CredentialVault, "has_credentials", staticmethod(lambda db, cid: True))
        monkeypatch.setattr(CredentialVault, "retrieve_credentials", staticmethod(lambda db, cid, pw: {"login": "x"}))
        connection = db.query(BankConnection).first()
        preview = sync_service.BankSyncService.fetch_preview_transactions(
            db=db, connection=connection, master_password="x", defer_ai=True, since_days=30)
        process_incoming_batch(db, connection.id, preview, profile_id="default")
        db.commit()
        stats_cache.invalidate()
        balances = calculate_balances(db, only_reconciled=True)
        rows = db.query(Transaction).filter(Transaction.date_operation >= DAY - ONE).order_by(Transaction.id)
        return [r.type for r in rows], round(balances[1] - 1001.0, 2), round(balances[2] - 5001.0, 2)
    return run


@pytest.mark.parametrize("out_line, in_line", [
    ((DAY, -200.0, OUT), (DAY, 200.0, "VIR RECU DUPONT")),
    ((DAY, -200.0, OUT), (DAY + 3 * ONE, 200.0, IN)),
    ((DAY, -200.0, "VIREMENT EMIS LIVRET"), (DAY, 200.0, IN)),
    ((DAY + ONE, -200.0, "VIREMENT EMIS LIVRET"), (DAY + ONE, 200.0, "VIR RECU DUPONT")),
], ids=["crédit renommé", "crédit redaté", "débit renommé", "les deux"])
def test_transfer_with_a_renamed_side_is_counted_once(statement, out_line, in_line):
    assert statement([(DAY, -200.0, OUT)], [(DAY, 200.0, IN)]) == (["transfer"], -200.0, 200.0)
    for _again in range(2):
        assert statement([out_line], [in_line]) == (["transfer"], -200.0, 200.0)
    # La banque revient à l'ancien libellé, puis un vrai second virement arrive
    assert statement([(DAY, -200.0, OUT)], [(DAY, 200.0, IN)]) == (["transfer"], -200.0, 200.0)
    assert statement([(DAY, -200.0, OUT), (DAY + 2 * ONE, -200.0, OUT)],
                     [(DAY, 200.0, IN), (DAY + 2 * ONE, 200.0, IN)]) == (["transfer", "transfer"], -400.0, 400.0)


@pytest.mark.parametrize("gap", [1, 3, 10])
def test_second_transfer_is_never_taken_for_a_renamed_line(statement, gap):
    second = DAY + gap * ONE
    statement([(DAY, -200.0, OUT)], [(DAY, 200.0, IN)])
    for _again in range(2):
        assert statement([(DAY, -200.0, OUT), (second, -200.0, "VIREMENT EMIS LIVRET")],
                         [(DAY, 200.0, IN), (second, 200.0, "VIR RECU DUPONT")]) == (["transfer", "transfer"], -400.0, 400.0)


def test_ordinary_expense_renamed_is_counted_once(statement):
    statement([(DAY, -31.5, SHOP)], [])
    for _again in range(2):
        assert statement([(DAY + ONE, -31.5, "PAIEMENT CB BOUTIQUE")], []) == (["expense_var"], -31.5, 0.0)


def test_another_purchase_of_the_same_amount_is_kept(statement):
    statement([(DAY, -31.5, SHOP)], [])
    assert statement([(DAY, -31.5, SHOP), (DAY, -31.5, "CARTE LIBRAIRIE")], [])[1] == -63.0


def test_refund_of_the_same_amount_is_not_the_renamed_line(statement):
    statement([(DAY, -31.5, SHOP)], [])
    types, courant, _livret = statement([(DAY + ONE, 31.5, "REMBOURSEMENT BOUTIQUE")], [])
    assert len(types) == 2 and courant == 0.0


def test_interrupted_statement_proves_nothing(statement, db):
    """Lecture coupée en route : l'absence d'une ligne ne veut rien dire."""
    statement([(DAY, -31.5, SHOP)], [])
    before = db.query(Transaction.csv_id).order_by(Transaction.id.desc()).first()[0]
    statement([(DAY + ONE, -31.5, "CARTE LIBRAIRIE")], [], fails=True)
    assert db.query(Transaction).filter(Transaction.csv_id == before).count() == 1
