"""Relevé où la banque demande un code SMS : même suite qu'un relevé en arrière-plan, et un seul à la fois."""
import json
import threading
import time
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
from app.models import Account, BankConnection, Notification, Transaction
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


@pytest.fixture
def running():
    stop = threading.Event()
    statement = InteractiveStatement("essai", "Banque Exemple")
    assert statement.start(threading.Thread(target=stop.wait, daemon=True))
    assert is_interactive_statement_running("essai")
    yield statement
    stop.set()
    auto_sync._ACTIVE_BACKGROUND_THREADS.pop("essai", None)
    auto_sync._INTERACTIVE.pop("essai", None)


def test_closing_the_window_before_the_code_drops_the_statement(running):
    running.awaits_code(True)
    running.close_window(cancelled=False)
    assert running.dropped and not running.begin_filing()
    assert not is_background_sync_running("essai")


def test_closing_the_window_while_the_bank_app_approves_keeps_the_statement(running):
    """Sur un téléphone, passer sur l'appli de la banque pour valider ferme la page."""
    running.close_window(cancelled=False)
    assert not running.dropped and is_background_sync_running("essai")
    running.awaits_code(True)  # un code demandé ensuite n'aura pas de réponse
    assert running.dropped and not is_background_sync_running("essai")


def test_closing_the_window_after_the_code_lets_the_statement_finish(running):
    """Page rechargée pendant la lecture : abandonner ferait redemander un code. Le bouton suit la fin du relevé."""
    running.awaits_code(False)
    running.close_window(cancelled=False)
    assert is_background_sync_running("essai") and not is_interactive_statement_running("essai")
    assert running.begin_filing()


def test_cancelling_after_the_code_stops_the_statement(running):
    running.awaits_code(False)
    running.close_window(cancelled=True)
    assert not running.begin_filing() and not is_background_sync_running("essai")


def test_closing_the_window_during_filing_keeps_the_slot(running):
    assert running.begin_filing()
    running.close_window(cancelled=True)
    assert is_background_sync_running("essai")


def test_cancelled_statement_leaves_the_connection_as_it_was(world):
    done = threading.Event()

    def cancel():
        while not done.wait(0.05):
            for session_id in list(_TWOFA_SESSIONS):
                if session_id.startswith("sync_1_"):
                    deliver_2fa_response(session_id, {"response_type": "cancel"})
                    return
    threading.Thread(target=cancel, daemon=True).start()
    TestClient(app).get(URL, headers=STREAM)
    done.set()
    world.expire_all()
    assert world.get(BankConnection, 1).last_sync_status == "2fa_required"
    assert world.query(Notification).count() == 0


def test_silent_stream_sends_pings(world, monkeypatch):
    monkeypatch.setattr("app.routers.bank_sync.STREAM_PING_SECONDS", 0.02)
    slow = FakeBank.iter_history
    monkeypatch.setattr(FakeBank, "iter_history", lambda self, account: (time.sleep(0.3), slow(self, account))[1])
    autopilot_on(world)
    with mock.patch.dict(_TWOFA_SESSIONS):
        threading.Timer(0.3, lambda: [deliver_2fa_response(s, {"response_type": "otp_code", "value": "1"}) for s in list(_TWOFA_SESSIONS)]).start()
        text = TestClient(app).get(URL, headers=STREAM).text
    assert ": ping" in text and "event: statement_filed" in text


def test_report_does_not_name_the_connection(world):
    from app.services.diagnostic_service import get_diagnostic_report
    world.add(Notification(type="bank_sync_error", title="Échec relevé Banque Exemple", content="Erreur de Banque Exemple : délai dépassé"))
    world.add(Notification(type="bank_sync_error", title="Échec relevé Compte de Camille", content="Erreur",
                           link_data=json.dumps({"conn_label": "Compte de Camille"})))
    world.commit()
    alerts = json.dumps(get_diagnostic_report(world)["recent_alerts"], ensure_ascii=False)
    assert "Banque Exemple" not in alerts and "Camille" not in alerts and "[fake]" in alerts
