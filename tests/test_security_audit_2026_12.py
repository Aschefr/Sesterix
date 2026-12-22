"""Cloisonnement des profils : un profil sans PIN, un fichier ou un autre site n'atteignent jamais un profil protégé."""
import io
import json
import logging
import os
import threading
import zipfile

import pytest
from fastapi.testclient import TestClient

import app.main as main
import app.profile_manager as pm
import app.routers.auto_backup as auto_backup
import app.routers.shared_mode as shared_mode
from app.main import app
from app.request_profile import profile_scope
from app.services import diagnostic_service as diag
from app.services import backup_archive, backup_crypto
from tests.test_encrypted_global_backup import _download, _marker, _restore, isolated_data, setup  # noqa: F401


def _zip(members: dict, profiles: list) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("profiles.json", json.dumps({"active_profile_id": "default", "profiles": profiles}))
        for name, content in members.items():
            z.writestr(name, content)
    return buf.getvalue()


# ── PIN et origine des requêtes ──────────────────────────────────────

@pytest.mark.parametrize("host", ["x?", "localhost?", "localhost#", "localhost/x", "x/api/health?", "localhost:8434/a?"])
def test_crafted_host_never_reaches_a_locked_profile(setup, host):
    pm.set_active_profile(setup["secret_id"])
    res = TestClient(app).get("/api/accounts/", headers={"Host": host})
    assert res.status_code in (400, 401)


def test_pin_guard_reads_the_routed_path(setup, monkeypatch):
    """Même si le contrôle de Host laissait passer, la garde du PIN ne lit pas l'adresse reconstruite."""
    monkeypatch.setattr(main, "_is_allowed_host", lambda host: True)
    monkeypatch.setattr("starlette.requests.HTTPConnection.url", property(lambda self: type("U", (), {"path": ""})()))
    pm.set_active_profile(setup["secret_id"])
    assert TestClient(app).get("/api/accounts/").status_code == 401


@pytest.mark.parametrize("host,ok", [("localhost:8434", True), ("8.8.8.8", False), ("10.0.0.5:8434", True),
                                     ("[::1]:8434", True), ("tour", True), ("mon_pc:8434", True), ("a b", False)])
def test_usual_hosts_still_accepted(host, ok):
    assert main._is_allowed_host(host) is ok


@pytest.mark.parametrize("origin", ["https://evil.ts.net", "http://100.64.1.2", "http://10.0.0.20:8434", "https://x.local"])
def test_other_sites_cannot_read_nor_write(origin):
    client = TestClient(app)
    assert "access-control-allow-origin" not in client.get("/api/health", headers={"Origin": origin}).headers
    assert client.post("/api/diagnostics/clear", headers={"Origin": origin}).status_code == 403


def test_same_lan_address_still_writes():
    headers = {"Origin": "http://10.0.0.20:8434", "Host": "10.0.0.20:8434"}
    assert TestClient(app).post("/api/diagnostics/clear", headers=headers).status_code == 200


# ── profiles.json ────────────────────────────────────────────────────

def test_deleted_profile_never_falls_back_to_the_default_one(setup):
    other = pm.create_profile(name="Autre")["id"]
    pm.delete_profile(other)
    with profile_scope(other), pytest.raises(pm.ProfileNotFoundError):
        pm.get_active_profile()
    with pytest.raises(pm.ProfileNotFoundError):
        pm.get_profile_db_path(other)


def test_deleting_through_the_api_still_works(setup):
    other = pm.create_profile(name="Autre")["id"]
    res = TestClient(app).delete(f"/api/profiles/{other}", headers={"X-OmniBank-Profile": other})
    assert res.status_code == 200, res.text
    assert not pm.profile_exists(other)


def test_stored_paths_are_ignored(setup, isolated_data):
    sid = setup["secret_id"]
    data = pm.load_profiles_data()
    data["profiles"].append({**pm.default_profile(), "id": "p_evil", "db_path": f"profiles/{sid}/sesterix.db",
                             "uploads_dir": f"profiles/{sid}/uploads"})
    pm._save_profiles_data(data)
    assert sid not in pm.get_profile_db_path("p_evil")
    assert sid not in pm.get_profile_uploads_dir("p_evil")


def test_legacy_database_name_is_kept(isolated_data):
    assert pm.profile_paths({"id": "p_ab", "db_path": "profiles/p_ab/omnibank.db"})[0] == "profiles/p_ab/omnibank.db"
    assert pm.profile_paths({"id": "default", "db_path": "omnibank.db"}) == ("omnibank.db", "uploads")
    # Profil d'origine rangé dans son propre dossier : sa base reste celle ouverte, pas une autre à la racine
    own = {"id": "default", "db_path": "profiles/default/omnibank.db", "uploads_dir": "profiles/default/uploads"}
    assert pm.profile_paths(own) == ("profiles/default/omnibank.db", "profiles/default/uploads")
    assert pm.profile_paths({"id": "default", "db_path": "profiles/p_ab/omnibank.db"})[0] == "omnibank.db"


def test_damaged_profiles_file_keeps_the_pin(setup):
    with open(pm.PROFILES_FILE, "w", encoding="utf-8") as f:
        f.write('{"active_profile_id": "def')
    assert pm.has_pin(pm.get_profile(setup["secret_id"]))
    for path in (pm.PROFILES_FILE, pm.PROFILES_FILE + ".bak"):
        with open(path, "w", encoding="utf-8") as f:
            f.write("{")
    with pytest.raises(ValueError):
        pm.load_profiles_data()
    with open(pm.PROFILES_FILE, encoding="utf-8") as f:
        assert f.read() == "{"  # jamais remplacé par un profil sans PIN


def test_parallel_updates_lose_nothing(setup):
    ids = [pm.create_profile(name=f"P{i}")["id"] for i in range(3)]
    errors = []

    def rename(pid, n):
        try:
            for i in range(8):
                pm.update_profile(pid, name=f"nom-{n}-" + "x" * (i * 40))
        except Exception as e:
            errors.append(e)

    threads = [threading.Thread(target=rename, args=(pid, n)) for n, pid in enumerate(ids)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert not errors
    assert all(pm.get_profile(pid)["name"] == f"nom-{n}-" + "x" * 280 for n, pid in enumerate(ids))
    assert pm.has_pin(pm.get_profile(setup["secret_id"]))


# ── Fichiers et sauvegardes ──────────────────────────────────────────

def test_statement_import_never_copies_a_server_file(isolated_data):
    line = {"date_operation": "2026-12-01", "description": "x", "amount": -1, "attachments": "profiles.json"}
    body = {"csv_absolute_path": os.path.join(isolated_data, "x.csv"), "transactions": [line]}
    from app.init_data import init_db
    init_db()
    assert TestClient(app).post("/api/csv/save_batch", json=body).status_code == 200
    assert not [n for _r, _d, names in os.walk(pm.get_profile_uploads_dir()) for n in names if "profiles.json" in n]


def _database() -> bytes:
    """Base Sesterix valide, prise au profil d'origine."""
    with zipfile.ZipFile(io.BytesIO(_download(TestClient(app)))) as z:
        return z.read(pm.profile_paths(pm.get_profile("default"))[0])


def test_restored_profile_cannot_point_at_a_protected_one(setup):
    sid = setup["secret_id"]
    evil = {"id": "p_evil", "name": "x", "db_path": f"profiles/{sid}/sesterix.db", "uploads_dir": f"profiles/{sid}/uploads"}
    assert _restore(TestClient(app), _zip({"profiles/p_evil/sesterix.db": _database()}, [evil])).status_code == 200
    assert sid not in pm.get_profile("p_evil")["db_path"] + pm.get_profile("p_evil")["uploads_dir"]
    assert sid not in pm.get_profile_db_path("p_evil")


def test_restore_ignores_files_of_unlisted_profiles(setup, isolated_data):
    sid = setup["secret_id"]
    archive = _zip({f"profiles/{sid}/uploads/marker.txt": "pirate", "phone_devices.json": "{}",
                    "uploads/marker.txt": "restauré", "sesterix.db": _database()}, [{"id": "default", "name": "D"}])
    assert _restore(TestClient(app), archive).status_code == 200
    assert _marker(sid) == "secret-v1"
    assert _marker("default") == "restauré"
    assert not os.path.exists(os.path.join(isolated_data, "phone_devices.json"))


@pytest.mark.parametrize("bad_id", ["..", ".", "a/b", "P_ABC", "", None, "x\\y"])
def test_restore_refuses_an_id_that_is_not_a_folder_name(setup, bad_id):
    assert _restore(TestClient(app), _zip({}, [{"id": bad_id, "name": "x"}])).status_code == 400
    assert pm.has_pin(pm.get_profile(setup["secret_id"]))


def test_delete_refuses_a_path_as_id(setup, isolated_data):
    data = pm.load_profiles_data()
    data["profiles"].append({**pm.default_profile(), "id": ".."})
    pm._save_profiles_data(data)
    with pytest.raises(ValueError):
        pm.delete_profile("..")
    assert os.path.isfile(pm.PROFILES_FILE)


def test_clear_archive_made_before_the_pin_is_refused_to_others(isolated_data, monkeypatch, tmp_path):
    other = pm.create_profile(name="Autre")["id"]
    _marker(other, "avant le PIN")
    monkeypatch.setattr(auto_backup, "BACKUPS_DIR", str(tmp_path))
    name = "auto_backup_all_profiles_20261201_020000.zip"
    backup_archive.build_global_archive(os.path.join(str(tmp_path), name))
    client = TestClient(app)
    assert client.get(f"/api/backup/auto/download/{name}").status_code == 200
    pm.set_pin(other, "4321")
    assert client.get(f"/api/backup/auto/download/{name}").status_code == 403
    # Une archive faite depuis le PIN reste téléchargeable : le profil y est chiffré
    backup_archive.build_global_archive(os.path.join(str(tmp_path), name))
    assert client.get(f"/api/backup/auto/download/{name}").status_code == 200


def test_old_secrets_do_not_open_new_backups(setup):
    """Changer de PIN, puis encore : les anciens secrets n'ouvrent plus la clé, l'archive d'avant reste lisible."""
    sid, client = setup["secret_id"], TestClient(app)
    first_key = pm.get_backup_key_entry(pm.get_profile(sid))["id"]
    before = _download(client)
    pm.set_pin(sid, "5555", unlock_secret="4321")
    pm.set_pin(sid, "6666", unlock_secret="5555")
    entry = pm.get_backup_key_entry(pm.get_profile(sid))
    assert entry["id"] != first_key
    assert not any(backup_crypto.unwrap_entry(entry, s) for s in ("4321", "5555", setup["recovery"]))
    _marker(sid, "secret-v2")
    assert _restore(client, before, {sid: {"secret": "6666"}}).status_code == 200
    assert _marker(sid) == "secret-v1"


def test_shared_mode_refused_while_another_profile_is_protected(setup, monkeypatch, tmp_path):
    monkeypatch.setattr("app.services.license_service.is_license_active", lambda db: True)
    monkeypatch.setattr(shared_mode, "_programdata_dir", lambda: str(tmp_path / "pd"))
    from app.init_data import init_db
    init_db()
    client = TestClient(app)
    target = tmp_path.parent / (tmp_path.name + "_cible")
    assert client.post("/api/config/shared-mode", json={"mode": "custom", "custom_path": str(target)}).status_code == 403
    assert client.delete("/api/config/shared-mode").status_code == 403
    assert not target.exists()


def test_attachments_of_a_protected_default_profile_stay_private(isolated_data, monkeypatch):
    monkeypatch.setattr(main, "DATA_DIR", isolated_data)
    _marker("default", "privé")
    other = pm.create_profile(name="Autre")["id"]
    client, headers = TestClient(app), {"X-OmniBank-Profile": other}
    assert client.get("/uploads/marker.txt", headers=headers).status_code == 200
    pm.set_pin("default", "4321")
    assert client.get("/uploads/marker.txt", headers=headers).status_code == 404


# ── Journal de diagnostic ────────────────────────────────────────────

def _report(profile_id):
    return TestClient(app).get("/api/diagnostics/report", headers={"X-OmniBank-Profile": profile_id}).text


def test_report_shows_only_the_lines_of_its_profile(setup):
    from app.init_data import init_db
    init_db()
    sid = setup["secret_id"]
    diag.LOG_BUFFER.clear()
    with profile_scope(sid):
        logging.getLogger("app.test").warning("ligne du profil secret")
    with profile_scope("default"):
        logging.getLogger("app.test").warning("ligne du profil libre")
    logging.getLogger("app.test").warning("ligne de fond")
    text = _report("default")
    assert "profil libre" in text and "profil secret" not in text and "ligne de fond" not in text
    TestClient(app).post("/api/diagnostics/clear", headers={"X-OmniBank-Profile": "default"})
    assert any("profil secret" in e["message"] for e in diag.LOG_BUFFER)


@pytest.mark.parametrize("raw,hidden", [
    ("Règle apprise pour 'PRLV L'ATELIER VERT' -> 'Atelier'", "ATELIER"),
    ("Nom « Compte Joint »", "Joint"),
    ("IBAN FR14 2004 1010 0505 0001 3M02 606", "2004"),
    ("compte 00012345678 lu", "12345678"),
])
def test_personal_values_are_masked(raw, hidden):
    assert hidden not in diag.sanitize_text(raw)


def test_masking_keeps_the_code_location():
    trace = 'Traceback:\n  File "app/x.py", line 3, in f\n    d[\'clé\']\nKeyError: \'Loyer\''
    clean = diag.sanitize_text(trace)
    assert 'File "app/x.py", line 3' in clean and "d['clé']" in clean and "Loyer" not in clean


# ── Dossier partagé Windows ──────────────────────────────────────────

def _link(target, link):
    """Lien de dossier : une jonction sous Windows, que tout compte peut créer."""
    if os.name == "nt":
        import _winapi
        _winapi.CreateJunction(str(target), str(link))
    else:
        os.symlink(target, link)


def test_shared_folder_cannot_link_to_private_data(isolated_data, monkeypatch, tmp_path_factory):
    import app.database as database
    private = tmp_path_factory.mktemp("prive")
    (private / "sesterix.db").write_bytes(b"base privee")
    (private / "uploads").mkdir()
    (private / "uploads" / "recu.txt").write_text("recu prive")
    os.makedirs(os.path.join(isolated_data, "profiles"), exist_ok=True)
    _link(private, os.path.join(isolated_data, "profiles", "p_piege"))
    data = pm.load_profiles_data()
    data["profiles"].append({**pm.default_profile(), "id": "p_piege", "db_path": "", "uploads_dir": ""})
    pm._save_profiles_data(data)

    monkeypatch.setattr(database, "DATA_DIR_FROM_MARKER", True)
    for read in (pm.get_profile_db_path, pm.get_profile_uploads_dir):
        with pytest.raises(PermissionError):
            read("p_piege")
    assert not any("p_piege" in name for _path, name in backup_archive._profile_files(pm.get_profile("p_piege")))
    # Le profil normal du même dossier partagé reste lisible
    assert pm.get_profile_db_path("default").startswith(isolated_data)
