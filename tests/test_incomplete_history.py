"""Un historique que la banque n'a pas donné se dit ; une connexion sans compte associé guide au lieu d'échouer."""
import json
from datetime import date, timedelta

import pytest

from app.models import Account, BankConnection, Notification
from app.services.bank_sync import auto_sync, sync_service
from app.services.credential_vault import CredentialVault
from tests.test_bank_sync_catchup_reconciliation import _FakeBackend, _Obj, bank, db  # noqa: F401  (fixtures)


class CutBank(_FakeBackend):
    """Trois comptes : lu en entier, coupé en route, refusé d'emblée."""

    def __init__(self):
        super().__init__([(date.today() - timedelta(days=d), -5.0 - d, f"ACHAT {d}") for d in range(1, 4)], 100.0)
        self.broken = True

    def iter_accounts(self):
        return [_Obj(id=rid, label=rid, balance=self.balance) for rid in ("0001", "0002", "0003")]

    def iter_history(self, account):
        if self.broken and account.id == "0003":
            raise AssertionError()
        yield from super().iter_history(account)
        if self.broken and account.id == "0002":
            raise RuntimeError("403 Client Error: Forbidden")


@pytest.fixture
def cut_bank(db, bank, monkeypatch):  # noqa: F811
    bank([])
    backend = CutBank()
    monkeypatch.setattr(sync_service, "_get_woob", lambda: _Obj(load_backend=lambda *a, **k: backend))
    db.add_all([Account(id=2, name="Livret", type="Livret", initial_balance=0), Account(id=3, name="Joint", type="Compte courant", initial_balance=0)])
    connection = db.query(BankConnection).first()
    connection.account_mapping = json.dumps({"0001": 1, "0002": 2, "0003": 3})
    db.commit()
    return backend


def statement(db):  # noqa: F811
    return auto_sync.execute_auto_sync_for_connection(db, db.query(BankConnection).first(), "x", profile_id="default")


def notices(db):  # noqa: F811
    return [n for n in db.query(Notification).filter(Notification.is_archived == False)  # noqa: E712
            if json.loads(n.link_data or "{}").get("action") == "history_incomplete"]


def test_missing_history_is_told_once_then_cleared(db, cut_bank):  # noqa: F811
    statement(db)
    notice, = notices(db)
    link = json.loads(notice.link_data)
    assert (link["empty"], link["partial"]) == (["Joint"], ["Livret"])
    assert "« Joint »" in notice.content and "Courant" not in notice.content
    notice.is_read = True
    db.commit()

    statement(db)  # même situation : rien de nouveau à dire
    assert [n.id for n in notices(db)] == [notice.id]

    cut_bank.broken = False
    statement(db)
    assert notices(db) == []


def test_account_whose_bank_gives_no_history_is_not_an_incident(db, cut_bank, monkeypatch):  # noqa: F811
    def no_history(account):
        raise NotImplementedError()
    monkeypatch.setattr(cut_bank, "iter_history", no_history)
    statement(db)
    assert notices(db) == []


def test_statement_without_linked_account_is_explained(db, monkeypatch):  # noqa: F811
    monkeypatch.setenv("OMNIBANK_ENABLE_TEST_BACKGROUND_SYNC", "1")
    monkeypatch.setattr(auto_sync, "env", lambda *a, **k: "1")
    db.query(BankConnection).update({"account_mapping": None})
    db.commit()
    result = auto_sync.trigger_manual_auto_sync(master_password="x", force=True, db=db)
    assert result["ok"] is False and "Associer" in result["detail"]


def test_first_linked_accounts_clear_the_earlier_failure(db):  # noqa: F811
    from app.routers.bank_sync import update_connection
    from app.schemas.bank_sync_schemas import BankConnectionUpdate
    connection = db.query(BankConnection).first()
    connection.account_mapping, connection.last_error, connection.last_sync_status = None, "Échec", "error"
    db.add(Notification(type="bank_sync_error", title="Échec", content="Échec", link_data=json.dumps({"conn_id": 1, "error": "x"})))
    db.commit()
    update_connection(1, BankConnectionUpdate(account_mapping={"0001": 1}), db)
    assert (connection.last_error, connection.last_sync_status) == (None, None)
    assert db.query(Notification).filter(Notification.is_archived == False).count() == 0  # noqa: E712


def test_first_statement_of_an_empty_profile_searches_nothing(db, monkeypatch):  # noqa: F811
    from app.services import reconciliation_engine as engine
    monkeypatch.setattr(engine, "check_reconciliation", lambda *a, **k: pytest.fail("recherche inutile"))
    line = {"date_operation": "2026-11-05", "raw_amount": -5.0, "raw_description": "ACHAT", "csv_id": "woob_fake_1_a"}
    assert engine.match_statement_lines(db, [line] * 3, 1, set()) == [None] * 3
