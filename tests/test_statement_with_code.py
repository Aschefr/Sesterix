"""Relevé où la banque demande un code SMS : même suite qu'un relevé en arrière-plan, et un seul à la fois."""
import json
import threading
from datetime import date, timedelta
from types import SimpleNamespace
from unittest import mock

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from woob.exceptions import BrowserQuestion
from woob.tools.value import Value

from app.database import Base, get_db
from app.main import app
from app.models import Account, BankConnection, Transaction
from app.services.bank_sync import auto_sync, sync_service
from app.services.bank_sync.auto_sync import InteractiveStatement, _start_in_slot, is_background_sync_running, is_interactive_statement_running
from app.services.bank_sync.twofa_manager import _TWOFA_SESSIONS, deliver_2fa_response
from app.services.credential_vault import CredentialVault, VaultSessionManager
from tests.autopilot_helpers import autopilot_on

URL = "/api/bank-sync/connections/1/sync-stream"
STREAM = {"Accept": "text/event-stream", "Referer": "http://testserver/"}


class FakeBank:
    """Demande un code à la première lecture, puis donne un compte et une opération."""

    def __init__(self):
        self.asked = False
        self.browser = SimpleNamespace(is_interactive=True)
        self.config = {"code": SimpleNamespace(set=lambda value: None)}

    def iter_accounts(self):
        if not self.asked:
            self.asked = True
            raise BrowserQuestion(Value("code", label="Code reçu par SMS"))
        return [SimpleNamespace(id="0001", label="Courant", balance=980.0)]

    def iter_history(self, account):
        return [SimpleNamespace(date=date.today() - timedelta(days=2), amount=-20.0, label="CB EPICERIE DU LAC")]

    def iter_coming(self, account):
        return []


@pytest.fixture
def world(monkeypatch):
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    db = Session()
    old = date.today() - timedelta(days=60)
    db.add_all([
        Account(id=1, name="Courant", type="Compte courant", initial_balance=999.0),
        Transaction(description="Ancienne", amount=1.0, type="income", to_account_id=1, date_operation=old, reconciliation_date=old),
        BankConnection(id=1, backend="fake", label="Banque Exemple", is_active=True, last_sync_status="2fa_required",
                       account_mapping=json.dumps({"0001": 1})),
    ])
    db.commit()

    def override():
        session = Session()
        try:
            yield session
        finally:
            session.close()
    app.dependency_overrides[get_db] = override
    monkeypatch.setattr("app.database.get_engine", lambda *a, **k: engine)
    monkeypatch.setattr(CredentialVault, "has_credentials", staticmethod(lambda *a: True))
    monkeypatch.setattr(CredentialVault, "retrieve_credentials", staticmethod(lambda *a: {"login": "x"}))
    fakes = {"_get_woob": lambda: SimpleNamespace(load_backend=lambda *a, **k: FakeBank()), "_get_woob_storage": lambda: None,
             "_apply_hotfixes": lambda *a, **k: None, "_safe_unload_backend": lambda *a, **k: None}
    VaultSessionManager.lock_session(profile_id="default")
    VaultSessionManager.create_session("MotDePasseInvente1!", profile_id="default")
    with mock.patch.multiple(sync_service, **fakes):
        yield db
    app.dependency_overrides.clear()
    VaultSessionManager.lock_session(profile_id="default")
    auto_sync._ACTIVE_BACKGROUND_THREADS.pop("default", None)
    auto_sync._INTERACTIVE.pop("default", None)
    db.close()


def _run_statement():
    """Lance le relevé et répond au code dès qu'il est demandé. Rend les noms des événements reçus."""
    done = threading.Event()

    def answer():
        while not done.wait(0.05):
            for session_id in list(_TWOFA_SESSIONS):
                if session_id.startswith("sync_1_"):
                    deliver_2fa_response(session_id, {"response_type": "otp_code", "value": "123456"})
                    return
    helper = threading.Thread(target=answer, daemon=True)
    helper.start()
    try:
        response = TestClient(app).get(URL, headers=STREAM)
    finally:
        done.set()
    assert response.status_code == 200
    return [line[7:] for line in response.text.splitlines() if line.startswith("event: ")]


def test_autopilot_files_the_statement_after_the_code(world):
    autopilot_on(world)
    events = _run_statement()
    assert "2fa_required" in events
    assert events[-1] == "statement_filed" and "preview_ready" not in events
    world.expire_all()
    created = world.query(Transaction).filter(Transaction.amount == 20.0).all()
    assert len(created) == 1 and created[0].reconciliation_date
    # Plus en attente d'une validation : le prochain clic ne redemande pas de code
    assert world.get(BankConnection, 1).last_sync_status == "auto_checked"


def test_without_autopilot_the_review_still_opens(world):
    events = _run_statement()
    assert events[-1] == "preview_ready"
    world.expire_all()
    assert world.query(Transaction).filter(Transaction.amount == 20.0).count() == 0


def test_second_statement_is_refused_while_one_runs(world):
    stop = threading.Event()
    assert _start_in_slot("default", threading.Thread(target=stop.wait, daemon=True))
    try:
        response = TestClient(app).get(URL, headers=STREAM)
        events = [line[7:] for line in response.text.splitlines() if line.startswith("event: ")]
        assert events == ["error"]
        assert is_background_sync_running("default") and not is_interactive_statement_running("default")
    finally:
        stop.set()


def test_closing_the_window_frees_the_slot_and_files_nothing():
    stop = threading.Event()
    statement = InteractiveStatement("essai", "Banque Exemple")
    try:
        assert statement.start(threading.Thread(target=stop.wait, daemon=True))
        assert is_interactive_statement_running("essai")
        statement.drop()
        assert not is_background_sync_running("essai")
        assert not statement.begin_filing()
    finally:
        stop.set()


def test_closing_the_window_during_filing_keeps_the_slot():
    stop = threading.Event()
    statement = InteractiveStatement("essai", "Banque Exemple")
    try:
        assert statement.start(threading.Thread(target=stop.wait, daemon=True))
        assert statement.begin_filing()
        statement.drop()
        assert is_background_sync_running("essai")
    finally:
        stop.set()
        auto_sync._ACTIVE_BACKGROUND_THREADS.pop("essai", None)
        auto_sync._INTERACTIVE.pop("essai", None)
