"""Suite de l'audit : un profil supprimé en route, une ligne de banque prise par un virement refusé, des restaurations
abîmées, des textes et des classeurs piégés."""
import io
import json
import os
import re
import sqlite3
import threading
import time
import zipfile
from datetime import date, datetime

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

import app.profile_manager as pm
from app.main import app
from app.models import Account, BankConnection, GlobalConfig, Transaction
from app.services import pin_session
from tests.test_encrypted_global_backup import _download, _marker, _restore, isolated_data, setup as _profiles  # noqa: F401
from tests.test_security_audit_lot2 import _db, _fast

DAY = date(2026, 12, 10)


@pytest.fixture
def setup(_profiles):  # noqa: F811
    from app.database import get_engine
    from app.init_data import init_db
    for pid in ("default", _profiles["secret_id"]):
        init_db(target_engine=get_engine(pid))
    return _profiles


def _session(pid):
    from sqlalchemy.orm import sessionmaker
    from app.database import get_engine
    return sessionmaker(bind=get_engine(pid))()


def _account(db, name="Courant"):
    account = Account(name=name, type="Compte courant", initial_balance=0.0)
    db.add(account)
    db.commit()
    return account.id


# ── Profil supprimé pendant une requête ──────────────────────────────

def test_request_keeps_the_profile_whose_pin_was_checked(setup, monkeypatch):
    """Sans profil nommé, le profil par défaut changeait entre le contrôle du PIN et la lecture."""
    sid = setup["secret_id"]
    db = _session(sid)
    _account(db, "Compte protégé")
    db.close()
    from app.services import profile_presence
    pm.set_active_profile("default")

    def default_changes(*_args):
        pm.set_active_profile(sid)
    monkeypatch.setattr(profile_presence, "seen", default_changes)
    res = TestClient(app).get("/api/accounts/")
    assert res.status_code == 200 and "Compte protégé" not in res.text


def test_deleted_profile_never_falls_back_on_the_default_one(setup):
    from app.request_profile import profile_scope
    from app.services import budget_ai_service
    from app.services.bank_sync import pending_store
    from app.services.chat import chat_orchestrator
    from app.services.credential_vault import VaultSessionManager
    with profile_scope("disparu"):
        for resolve in (chat_orchestrator._resolve_profile_id, budget_ai_service._resolve_profile_id,
                        pending_store._resolve_profile_id, VaultSessionManager._resolve_profile_id):
            with pytest.raises(pm.ProfileNotFoundError):
                resolve()


def test_profile_in_use_is_not_half_deleted(setup, monkeypatch):
    pid = pm.create_profile(name="Occupé")["id"]
    _marker(pid, "v1")
    monkeypatch.setattr(pm.os, "rename", lambda *_a: (_ for _ in ()).throw(PermissionError()))
    monkeypatch.setattr(time, "sleep", lambda _s: None)
    with pytest.raises(ValueError):
        pm.delete_profile(pid)
    assert pm.get_profile(pid) and _marker(pid) == "v1"


def test_deleted_profile_leaves_nothing_behind(setup):
    from app.services.bank_sync import pending_store
    from app.services.credential_vault import VaultSessionManager
    pid = pm.create_profile(name="Parti")["id"]
    VaultSessionManager.create_session("maitre", profile_id=pid)
    pending_store._PENDING_SYNC_DATA[pid] = {1: {}}
    pending_store._LAST_STATEMENT_SNAPSHOTS[pid] = {1: {}}
    pm.delete_profile(pid)
    assert VaultSessionManager.get_password(profile_id=pid) is None
    assert pid not in pending_store._PENDING_SYNC_DATA and pid not in pending_store._LAST_STATEMENT_SNAPSHOTS
    assert [n for n in os.listdir(pm.PROFILES_DIR) if pid in n] == []


def test_clear_archive_of_a_deleted_protected_profile_stays_refused(setup, tmp_path):
    from app.services.backup_archive import build_global_archive, clear_protected_profile_ids
    pid = pm.create_profile(name="Ancien")["id"]
    _marker(pid, "en clair")
    path = str(tmp_path / "ancienne.zip")
    build_global_archive(path)
    pm.set_pin(pid, "9876")
    pm.delete_profile(pid)
    assert clear_protected_profile_ids(path) == {pid}
    with pytest.raises(HTTPException) as refused:
        pm.ensure_no_other_protected_profile({pid})
    assert refused.value.status_code == 403
    pm.ensure_no_other_protected_profile({"autre"})


def test_leftover_folder_does_not_come_back_with_an_archive(setup):
    pid = pm.create_profile(name="Reste")["id"]
    _marker(pid, "v1")
    archive = _download(TestClient(app))
    pm.delete_profile(pid)
    secret = os.path.join(pm.PROFILES_DIR, pid, "uploads", "secret.txt")
    os.makedirs(os.path.dirname(secret))
    with open(secret, "w") as f:
        f.write("ancien")
    assert _restore(TestClient(app), archive, {}).status_code == 200
    assert _marker(pid) == "v1" and not os.path.exists(secret)


def test_old_pin_cannot_open_a_session_during_a_pin_change(setup, monkeypatch):
    from app.routers import profiles
    sid = setup["secret_id"]
    original, tokens, waiting = profiles.ensure_backup_key, [], threading.Event()

    def slow(*args):
        waiting.set()
        time.sleep(0.4)
        return original(*args)
    monkeypatch.setattr(profiles, "ensure_backup_key", slow)

    def open_with_old_pin():
        tokens.append(TestClient(app).post(f"/api/profiles/{sid}/activate", json={"pin": "4321"}).json()["session_token"])
    thread = threading.Thread(target=open_with_old_pin)
    thread.start()
    assert waiting.wait(10)
    res = TestClient(app).post(f"/api/profiles/{sid}/pin/recover", json={"recovery_code": setup["recovery"], "new_pin": "5555"})
    thread.join()
    assert res.status_code == 200
    assert not pin_session.is_valid(tokens[0], sid) and pin_session.is_valid(res.json()["session_token"], sid)


# ── Virements entre profils ──────────────────────────────────────────

def _refused(db, account_id, status="rejected", **extra):
    tx = Transaction(date_operation=DAY, date_saisie=DAY, description="Virement reçu", amount=250.0, type="transfer",
                     to_account_id=account_id, cross_profile_status=status, cross_profile_link_id="lien",
                     cross_profile_id="autre", **extra)
    db.add(tx)
    db.commit()
    return tx


def test_refused_transfer_never_takes_a_bank_line(setup):
    from app.services.reconciliation_engine import check_reconciliation
    db = _db()
    courant, livret = _account(db), _account(db, "Livret")
    tx = _refused(db, courant)
    assert check_reconciliation(db, DAY, 250.0, account_id=courant, bank_label="VIREMENT RECU") is None
    assert check_reconciliation(db, DAY, -250.0, account_id=livret, bank_label="CHEQUE 12") is None
    tx.cross_profile_status = "pending"
    db.commit()
    assert check_reconciliation(db, DAY, 250.0, account_id=courant, bank_label="VIREMENT RECU")["id"] == tx.id
    assert check_reconciliation(db, DAY, -250.0, account_id=livret, bank_label="CHEQUE 12") is None
    db.close()


def _bank_credit(db, account_id, autopilot, coming=False):
    from app.services.autopilot_service import process_incoming_batch
    for key in ("auto_pilot_enabled", "auto_reconcile_transactions", "auto_commit_incoming_transactions"):
        db.query(GlobalConfig).filter_by(key=key).delete()
        db.add(GlobalConfig(key=key, value="true" if autopilot else "false"))
    db.commit()
    line = {"date_operation": DAY.isoformat(), "description": "Virement reçu", "raw_description": "VIREMENT RECU",
            "amount": 250.0, "raw_amount": 250.0, "csv_id": "woob_coming_7" if coming else "woob_7", "is_coming": coming}
    from app.services.bank_sync.import_engine import re_evaluate_preview_data
    data = re_evaluate_preview_data(db, {"accounts": [{"account_id": account_id, "transactions": [line]}]})
    return data, process_incoming_batch(db, conn_id=1, preview_data=data)


def test_autopilot_never_ties_a_bank_credit_to_a_refused_transfer(setup, caplog):
    from app.services.autopilot_service import find_candidate_forecasts_for_tx, link_review_transaction
    from app.services.finance_engine import calculate_balances
    db = _db()
    account = _account(db)
    refused = _refused(db, account)
    _bank_credit(db, account, autopilot=True)
    credit = db.query(Transaction).filter_by(csv_id="woob_7").one()
    assert credit.id != refused.id and "Doublon" not in caplog.text
    assert calculate_balances(db)[account] == 250.0
    assert find_candidate_forecasts_for_tx(db, credit) == []
    # Écran chargé avant le refus : la liaison demandée à la main garde l'argent
    credit.needs_review = True
    db.commit()
    link_review_transaction(db, credit.id, refused.id)
    db.expire_all()
    assert refused.cross_profile_status is None and calculate_balances(db)[account] == 250.0
    db.close()


@pytest.mark.parametrize("coming, status", [(False, "accepted"), (True, "pending")])
def test_bank_credit_accepts_a_transfer_still_waiting(setup, coming, status):
    from app.services.finance_engine import calculate_balances
    db = _db()
    account = _account(db)
    waiting = _refused(db, account, status="pending")
    _bank_credit(db, account, autopilot=True, coming=coming)
    db.expire_all()
    assert waiting.cross_profile_status == status and db.query(Transaction).count() == 1
    assert calculate_balances(db)[account] == (0.0 if coming else 250.0)
    db.close()


def test_one_click_reconciliation_keeps_the_money(setup):
    from app.services.finance_engine import calculate_balances
    db = _db()
    account = _account(db)
    refused = _refused(db, account)
    assert TestClient(app).post(f"/api/bank-sync/reconcile-fast/{refused.id}").status_code == 200
    db.expire_all()
    assert calculate_balances(db)[account] == 250.0
    db.close()


def test_refusing_a_transfer_already_on_the_statement_keeps_the_money(setup):
    from app.services.finance_engine import calculate_balances
    db = _db()
    account = _account(db)
    tx = _refused(db, account, status="pending", reconciliation_date=DAY)
    assert TestClient(app).post("/api/cross-profile/validate/lien", json={"action": "reject"}).status_code == 200
    db.refresh(tx)
    assert tx.cross_profile_status is None and tx.cross_profile_link_id is None
    assert calculate_balances(db)[account] == 250.0
    db.close()


def test_migration_repairs_only_the_transfers_brought_by_the_bank(setup):
    from app.database import get_engine
    from app.migrations.runner import run_migrations
    db = _db()
    account = _account(db)
    hidden = _refused(db, account, csv_id="woob_1", reconciliation_date=DAY)
    refused = _refused(db, account)
    announced = _refused(db, account, csv_id="woob_coming_1")
    sent = Transaction(date_operation=DAY, description="Envoi", amount=10.0, type="transfer", from_account_id=account,
                       cross_profile_status="rejected", reconciliation_date=DAY)
    db.add(sent)
    db.query(GlobalConfig).filter_by(key="schema_version").one().value = "39"
    db.commit()
    assert run_migrations(get_engine("default")) == 43
    db.expire_all()
    assert [t.cross_profile_status for t in (hidden, refused, announced, sent)] == [None] + ["rejected"] * 3
    db.close()


def test_sender_cannot_cancel_an_accepted_transfer(setup):
    db = _db()
    account = _account(db)
    tx = Transaction(date_operation=DAY, description="Envoi", amount=10.0, type="transfer", from_account_id=account,
                     cross_profile_status="accepted", cross_profile_link_id="lien")
    db.add(tx)
    db.commit()
    client = TestClient(app)
    assert client.put(f"/api/transactions/{tx.id}", json={"cross_profile_status": "pending"}).status_code == 200
    db.refresh(tx)
    assert tx.cross_profile_status == "accepted"
    tx.cross_profile_status = "pending"
    db.commit()
    assert client.post("/api/cross-profile/validate/lien", json={"action": "reject"}).status_code == 404
    db.close()


def test_refused_transfer_is_in_no_table_nor_export(setup):
    db = _db()
    _refused(db, _account(db))
    db.close()
    assert "Virement reçu" not in TestClient(app).get("/api/csv/export").text


# ── Coffre et sauvegardes ────────────────────────────────────────────

def test_vault_is_out_of_reach_of_the_settings(setup):
    db = _db()
    db.add(GlobalConfig(key="bank_vault_1_data", value="chiffre"))
    db.commit()
    client = TestClient(app)
    assert "bank_vault_1_data" not in client.get("/api/config/").json()
    assert client.post("/api/config/", json={"bank_vault_1_data": "autre", "base_currency": "EUR"}).status_code == 200
    db.expire_all()
    assert db.query(GlobalConfig).filter_by(key="bank_vault_1_data").one().value == "chiffre"
    db.close()


def test_background_statement_counts_wrong_master_passwords(setup):
    from app.routers.bank_sync_vault import unlock_attempts
    from app.services.credential_vault import CredentialVault
    db = _db()
    conn = BankConnection(label="Banque", backend="faux", is_active=True)
    db.add(conn)
    db.commit()
    CredentialVault.store_credentials(db, conn.id, {"login": "x"}, "bon")
    db.commit()
    db.close()
    client = TestClient(app)
    try:
        codes = [client.post("/api/bank-sync/trigger-auto-sync", json={"force": True, "master_password": "faux"}).status_code
                 for _ in range(6)]
    finally:
        unlock_attempts.reset_all()
    assert codes == [401] * 5 + [429]


def _with_database(archive: bytes, name: str, content: bytes) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(archive)) as src, zipfile.ZipFile(out, "w") as dst:
        for item in src.namelist():
            dst.writestr(item, content if item == name else src.read(item))
    return out.getvalue()


def test_broken_global_archive_replaces_nothing(setup):
    client = TestClient(app)
    other = pm.create_profile(name="Autre")
    archive = _download(client)
    for profile in (other, pm.get_profile("default")):  # une base saine parmi d'autres serait restaurée
        archive = _with_database(archive, pm.profile_paths(profile)[0], b"abime" * 500)
    _marker("default", "default-v2")
    res = _restore(client, archive, {})
    assert res.status_code == 400 and _marker("default") == "default-v2"
    assert not [n for n in os.listdir(pm.DATA_DIR) if n.startswith(".restauration_")]


@pytest.mark.parametrize("route", ["global", "profil"])
def test_restore_does_not_bring_back_a_removed_device(setup, route):
    from app.services import system_notifications
    client = TestClient(app)
    db = _db()
    system_notifications.create_poll_token(db, "ancien")
    db.commit()
    archive = _download(client) if route == "global" else client.get("/api/backup/download").content
    db.execute(__import__("sqlalchemy").text("DELETE FROM notification_poll_tokens"))
    db.commit()
    system_notifications.create_poll_token(db, "actuel")
    db.commit()
    db.close()
    if route == "global":
        res = _restore(client, archive, {})
    else:
        res = client.post("/api/backup/upload", files={"file": ("b.zip", archive, "application/zip")})
    assert res.status_code == 200, res.text
    con = sqlite3.connect(pm.get_profile_db_path("default"))
    rows = con.execute("SELECT * FROM notification_poll_tokens").fetchall()
    con.close()
    assert len(rows) == 1 and "actuel" in str(rows[0])


def test_restored_vault_forgets_the_bank_session_only_when_it_changes(setup, monkeypatch):
    forgotten = []
    import app.services.bank_sync.backend_names as names
    monkeypatch.setattr(names, "forget_backend_states", lambda pid, conn=None: forgotten.append(pid))
    client = TestClient(app)
    db = _db()
    db.add(GlobalConfig(key="bank_vault_1_data", value="a"))
    db.commit()
    archive = client.get("/api/backup/download").content
    send = lambda: client.post("/api/backup/upload", files={"file": ("b.zip", archive, "application/zip")})
    db.close()
    assert send().status_code == 200 and forgotten == []
    db = _db()
    db.query(GlobalConfig).filter_by(key="bank_vault_1_data").one().value = "b"
    db.commit()
    db.close()
    assert send().status_code == 200 and forgotten == ["default"]


def test_archive_larger_than_the_disk_is_refused(setup, monkeypatch):
    from collections import namedtuple
    from app.services import incoming_database
    client = TestClient(app)
    archive = _download(client)
    monkeypatch.setattr(incoming_database.shutil, "disk_usage", lambda _p: namedtuple("U", "free")(1000))
    assert _restore(client, archive, {}).status_code == 413


def test_shared_mode_refuses_a_folder_with_other_files(setup, tmp_path_factory, monkeypatch):
    from app.routers import shared_mode
    from app.services import license_service
    monkeypatch.setattr(license_service, "is_license_active", lambda _db: True)
    monkeypatch.setattr(shared_mode, "_refuse_with_other_protected_profiles", lambda: None)
    folder = tmp_path_factory.mktemp("documents")
    (folder / "uploads").mkdir()
    (folder / "uploads" / "photo.txt").write_text("a garder")
    res = TestClient(app).post("/api/config/shared-mode", json={"mode": "custom", "custom_path": str(folder)})
    assert res.status_code == 400 and (folder / "uploads" / "photo.txt").exists()


# ── Relevé demandé par une autre page ────────────────────────────────

@pytest.mark.parametrize("headers, refused", [
    ({}, True),
    ({"Referer": "http://autre.example/page"}, True),
    ({"Referer": "http://testserver/index.html"}, False),
    ({"Sec-Fetch-Site": "same-origin"}, False),
    ({"Sec-Fetch-Site": "same-site", "Referer": "http://testserver/"}, True),
])
def test_statement_stream_needs_our_own_page(setup, headers, refused):
    res = TestClient(app).get("/api/bank-sync/connections/999/sync-stream", headers={"Accept": "text/event-stream", **headers})
    assert (res.status_code == 403) is refused


# ── Textes et classeurs démesurés ────────────────────────────────────

def _workbook(cell):
    import openpyxl
    book = openpyxl.Workbook()
    book.active["A1"], book.active[cell] = "Date", "x"
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


@pytest.mark.parametrize("cell", ["XFD500", "A1048576", "ZZ3"])
def test_tiny_workbook_that_unfolds_is_refused(setup, cell):
    send = lambda content: TestClient(app).post("/api/csv/inspect_file", files={"file": ("r.xlsx", content)})
    assert _fast(lambda: send(_workbook(cell)), 5).status_code == 413
    assert send(_workbook("C40")).status_code == 200


def test_formatted_empty_last_row_is_accepted():
    from app.utils.uploads import check_workbook

    def sheet(rows):
        out = io.BytesIO()
        with zipfile.ZipFile(out, "w") as z:
            z.writestr("xl/worksheets/sheet1.xml", f"<worksheet><sheetData>{rows}</sheetData></worksheet>")
        return out.getvalue()
    check_workbook(sheet('<row r="1"><c r="A1"/></row><row r="1048576"/>'))
    for rows in ('<row r="1048576"><c/></row>', '<row>' + "<c/>" * 501 + "</row>"):
        with pytest.raises(HTTPException) as refused:
            check_workbook(sheet(rows))
        assert refused.value.status_code == 413


@pytest.mark.parametrize("text", ["1 " * 100000, "a" * 200000, "a.a" * 60000 + "@"], ids=["montants", "lettres", "adresse"])
def test_long_error_text_does_not_block(text):
    from app.services.diagnostic_service import sanitize_text
    _fast(lambda: sanitize_text(text))


def test_masking_still_works():
    from app.services.diagnostic_service import sanitize_text
    out = sanitize_text("client@exemple.fr a payé -1 250,75 € et 4321.09 €")
    assert "exemple" not in out and "250" not in out and "4321" not in out


@pytest.mark.parametrize("text", ["<think>" * 28000, "</think>" + "<think>" * 28000, "```action " * 20000], ids=["ouverts", "ferme_avant", "actions"])
def test_repeated_thinking_tags_do_not_block(text):
    from app.services.chat.chat_compression import clean_for_replay
    from app.services.chat.thinking import split_thinking, without_thinking
    _fast(lambda: (without_thinking(text), split_thinking(text), clean_for_replay(text)), 3)


def test_thinking_is_still_removed():
    from app.services.chat.thinking import THINK_RE, without_thinking
    text = "a <think>x</think> b <THINK>y</THINK>\nc <think>z"
    assert without_thinking(text) == "a b c <think>z"
    assert without_thinking(text, unclosed=True) == "a b c "
    old = re.compile(r'<think>[\s\S]*?</think>\s*', re.IGNORECASE)
    for sample in (text, "", "rien", "</think> seul", "<think>a<think>b</think>c"):
        assert THINK_RE.sub('', sample) == old.sub('', sample)
        assert THINK_RE.split(sample) == old.split(sample) and THINK_RE.findall(sample) == old.findall(sample)


def test_long_labels_and_tags_do_not_block():
    from app.services.chat.text_tool_calls import extract_text_tool_calls
    from app.services.recurrence_detector import parse_fractional_signature
    from app.services.smart_label.normalization import is_probable_income_label
    _fast(lambda: is_probable_income_label("VIR" + " " * 100000))
    _fast(lambda: parse_fractional_signature("ALMA 1" + " " * 100000))
    _fast(lambda: extract_text_tool_calls(f"<tool_call {'a' * 100000}/>", ["x"]))
    assert parse_fractional_signature("ALMA 1/3") == ("ALMA", 1, 3)


def test_purchase_block_written_by_the_model_is_neutralized():
    from app.services.chat.chat_orchestrator import _without_server_blocks
    assert _without_server_blocks("```purchase\n{}```") == "```text\n{}```"


def test_restoring_an_older_backup_updates_every_profile(setup):
    """Sauvegarde d'une version précédente : le second profil doit s'ouvrir tout de suite, sans redémarrer."""
    pid = pm.create_profile(name="Second")["id"]
    client = TestClient(app)
    _as_version_39(pid)
    archive = _download(client)
    assert _restore(client, archive, {}).status_code == 200
    assert client.get("/api/transactions/", headers={"X-OmniBank-Profile": pid}).status_code == 200


def _as_version_39(pid):
    from sqlalchemy import text
    from app.database import get_engine
    with get_engine(pid).begin() as conn:
        conn.execute(text("DROP INDEX IF EXISTS ix_transactions_mirror_csv_id"))
        conn.execute(text("ALTER TABLE transactions DROP COLUMN mirror_csv_id"))
        conn.execute(text("UPDATE global_config SET value = '39' WHERE key = 'schema_version'"))


def test_an_older_restore_point_is_brought_up_to_date(setup, monkeypatch):
    """Le point gardait ses anciennes tables avec le numéro de version d'aujourd'hui : profil illisible."""
    from app.database import dispose_engine
    from app.init_data import init_db
    from app.services import restore_points as rp
    monkeypatch.setattr(rp, "DATA_DIR", pm.DATA_DIR)
    client = TestClient(app)
    path = os.path.join(pm.DATA_DIR, pm.get_profile("default")["db_path"])
    _as_version_39("default")
    dispose_engine("default")
    point = rp.create_point(path, "default", "before_batch")
    init_db()
    assert client.post(f"/api/autopilot/restore-points/{point}/restore", json={}).status_code == 200
    assert client.get("/api/transactions/").status_code == 200


def _with_damaged_receipt(archive: bytes, name: str) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(archive)) as src, zipfile.ZipFile(out, "w") as dst:
        for member in src.namelist():
            dst.writestr(member, src.read(member))
        dst.writestr(name, b"CONTENU-DU-TICKET")
    return out.getvalue().replace(b"CONTENU-DU-TICKET", b"CONTENU-DU-TICKEX", 1)


@pytest.mark.parametrize("everything", [True, False])
def test_a_damaged_receipt_replaces_nothing(setup, everything):
    client = TestClient(app)
    _marker("default", "sauvegardé")
    if everything:
        archive = _download(client)
    else:
        archive = client.get("/api/backup/download").content
    _marker("default", "depuis")
    archive = _with_damaged_receipt(archive, "uploads/ticket.txt")
    if everything:
        res = _restore(client, archive, {})
    else:
        res = client.post("/api/backup/upload", files={"file": ("b.zip", archive, "application/zip")})
    assert res.status_code == 400 and "rien n'a été remplacé" in res.json()["detail"]
    assert _marker("default") == "depuis"


def _databases(tmp_path):
    pairs = []
    for name in ("a", "b"):
        for role in ("nouvelle", "actuelle"):
            con = sqlite3.connect(tmp_path / f"{name}_{role}.db")
            con.execute("CREATE TABLE t (v)")
            con.execute("INSERT INTO t VALUES (?)", (role,))
            con.commit()
            con.close()
        pairs.append((str(tmp_path / f"{name}_nouvelle.db"), str(tmp_path / f"{name}_actuelle.db")))
    return pairs


def _content(path):
    con = sqlite3.connect(path)
    try:
        return con.execute("SELECT v FROM t").fetchone()[0]
    finally:
        con.close()


def test_databases_are_replaced_all_or_none(tmp_path, monkeypatch):
    from app.services import incoming_database as incoming
    pairs, replace = _databases(tmp_path), os.replace

    def second_in_use(src, dst):
        if src.endswith(incoming.READY) and "b_" in os.path.basename(dst):
            raise PermissionError()
        replace(src, dst)
    monkeypatch.setattr(incoming.time, "sleep", lambda _s: None)
    monkeypatch.setattr(incoming.os, "replace", second_in_use)
    with pytest.raises(incoming.DatabaseInUse):
        incoming.install(pairs, lambda: None)
    assert [_content(target) for _new, target in pairs] == ["actuelle", "actuelle"]
    monkeypatch.setattr(incoming.os, "replace", replace)
    incoming.install(pairs, lambda: None)
    assert [_content(target) for _new, target in pairs] == ["nouvelle", "nouvelle"]
    assert sorted(os.listdir(tmp_path)) == ["a_actuelle.db", "a_nouvelle.db", "b_actuelle.db", "b_nouvelle.db"]


def test_a_stop_while_copying_leaves_the_current_database(tmp_path, monkeypatch):
    from app.services import incoming_database as incoming
    pair = _databases(tmp_path)[:1]

    def cut(src, dst):
        open(dst, "wb").write(b"SQLite")
        raise KeyboardInterrupt()
    monkeypatch.setattr(incoming.shutil, "copyfile", cut)
    with pytest.raises(KeyboardInterrupt):
        incoming.install(pair, lambda: None)
    assert _content(pair[0][1]) == "actuelle"


@pytest.mark.parametrize("forgotten", [False, True])
def test_the_owner_of_a_damaged_protected_profile_can_still_restore(setup, forgotten):
    from app.database import dispose_engine
    sid, headers = setup["secret_id"], {"X-OmniBank-Profile": setup["secret_id"]}
    client = TestClient(app, raise_server_exceptions=False)

    def enter(pin):
        res = client.post(f"/api/profiles/{sid}/activate", json={"pin": pin}, headers=headers)
        assert res.status_code == 200
        return {**headers, "X-OmniBank-Session": res.json()["session_token"]}
    archive = client.get("/api/backup/download", headers=enter("4321")).content
    dispose_engine(sid)
    with open(pm.get_profile_db_path(sid), "wb") as f:
        f.write(b"x" * 50000)
    if forgotten:
        res = client.post(f"/api/profiles/{sid}/pin/recover", json={"recovery_code": setup["recovery"], "new_pin": "8642"}, headers=headers)
        assert res.status_code == 200 and res.json()["recovery_code"]
    session = enter("8642" if forgotten else "4321")
    res = client.post("/api/backup/upload", files={"file": ("b.zip", archive, "application/zip")}, headers=session)
    assert res.status_code == 200, res.text
    assert client.get("/api/transactions/", headers=session).status_code == 200


def test_connections_opened_during_the_swap_are_closed(tmp_path):
    from app.services import incoming_database as incoming
    pair, states = _databases(tmp_path)[:1], []
    incoming.install(pair, lambda: states.append(_content(pair[0][1])))
    assert states[0] == "actuelle" and states[-1] == "nouvelle"


def test_one_unreadable_profile_does_not_block_the_others(setup):
    from app.database import dispose_engine
    client = TestClient(app)
    pid = pm.create_profile(name="Abîmé")["id"]
    db = _session("default")
    _account(db, "Compte sauvegardé")
    db.close()
    dispose_engine(pid)
    with open(pm.get_profile_db_path(pid), "wb") as f:
        f.write(b"x" * 50000)
    archive = _download(client)
    db = _session("default")
    db.query(Account).delete()
    db.commit()
    db.close()
    _marker(pid, "ici")
    res = _restore(client, archive, {})
    assert res.status_code == 200 and "Abîmé" in res.json()["message"]
    assert "Compte sauvegardé" in client.get("/api/accounts/").text
    assert pm.get_profile(pid) and _marker(pid) == "ici"
