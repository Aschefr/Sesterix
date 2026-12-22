"""
Sauvegardes chiffrées des profils protégés : chiffrement hybride X25519 + ML-KEM-768 (post-quantique).

Une archive copiée aujourd'hui ne doit pas devenir lisible le jour où X25519 tombe face à un ordinateur
quantique. Les nouvelles clés sont hybrides ; une clé ancienne (X25519 seule) le devient quand tous ses
emballages sont refaits (nouveau code de récupération, nouveau PIN), et les archives déjà écrites restent
lisibles. Données inventées.
"""
import base64
import io
import json
import uuid
import zipfile
from datetime import datetime

import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from fastapi.testclient import TestClient

import app.profile_manager as pm
from app.main import app
from app.services import backup_archive, backup_crypto as bc
from tests.test_encrypted_global_backup import _download, _marker, _restore, isolated_data, setup  # noqa: F401

PIN, CODE = "2580", "ABCD-EFGH-JKLM"


def _legacy_entry(pin, recovery_code):
    """Clé de format 1, telle que les versions précédentes la créaient (X25519 seule)."""
    private_key = X25519PrivateKey.generate()
    raw = bc._private_raw(private_key)
    return {
        "id": uuid.uuid4().hex,
        "public_key": bc._b64(bc._public_raw(private_key.public_key())),
        "created_at": datetime.now().isoformat(),
        "pin": bc._wrap(raw, bc.normalize_secret(pin, "pin")),
        "recovery": bc._wrap(raw, bc.normalize_secret(recovery_code, "recovery")) if recovery_code else None,
    }


def _rebuild(blob, header):
    header_bytes = json.dumps(header).encode("utf-8")
    start = len(bc.MAGIC) + 4 + int.from_bytes(blob[len(bc.MAGIC):len(bc.MAGIC) + 4], "big")
    return bc.MAGIC + len(header_bytes).to_bytes(4, "big") + header_bytes + blob[start:]


# ── Format des clés et des profils chiffrés ──────────────────────────

def test_new_key_is_hybrid_and_encrypts_in_format_2():
    entry = bc.new_key_entry(PIN, CODE)
    assert bc.is_hybrid(entry)
    blob = bc.encrypt_for(entry, b"profil-secret", "p1")
    header = bc.read_header(blob)
    assert header["version"] == 2 and header["mlkem_ciphertext"]
    assert b"profil-secret" not in blob
    for secret in (PIN, CODE):
        raw = bc.unwrap_entry(entry, secret)
        assert len(raw) == 96
        assert bc.decrypt_with(blob, raw) == b"profil-secret"


def test_hybrid_profile_cannot_be_opened_with_x25519_alone():
    """Ce qu'un ordinateur quantique tirerait de X25519 ne suffit pas : il manque le secret ML-KEM."""
    entry = bc.new_key_entry(PIN, CODE)
    blob = bc.encrypt_for(entry, b"profil-secret", "p1")
    header = bc.read_header(blob)
    x25519_raw = bc.unwrap_entry(entry, PIN)[:32]

    with pytest.raises(bc.DecryptionError):
        bc.decrypt_with(blob, x25519_raw)
    # Même en refaisant la dérivation du format 1 à partir du seul secret X25519
    shared = X25519PrivateKey.from_private_bytes(x25519_raw).exchange(
        X25519PublicKey.from_public_bytes(base64.b64decode(header["ephemeral_public_key"])))
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=bc._HKDF_INFO).derive(shared)
    header_len = int.from_bytes(blob[len(bc.MAGIC):len(bc.MAGIC) + 4], "big")
    start = len(bc.MAGIC) + 4
    with pytest.raises(Exception):
        AESGCM(key).decrypt(base64.b64decode(header["nonce"]), blob[start + header_len:], blob[start:start + header_len])


def test_tampered_mlkem_ciphertext_is_rejected():
    entry = bc.new_key_entry(PIN, CODE)
    blob = bc.encrypt_for(entry, b"profil-secret", "p1")
    header = bc.read_header(blob)
    ct = bytearray(base64.b64decode(header["mlkem_ciphertext"]))
    ct[10] ^= 0x01
    header["mlkem_ciphertext"] = base64.b64encode(bytes(ct)).decode()
    with pytest.raises(bc.DecryptionError):
        bc.decrypt_with(_rebuild(blob, header), bc.unwrap_entry(entry, PIN))


def test_unknown_format_asks_for_a_newer_version():
    entry = bc.new_key_entry(PIN, CODE)
    blob = bc.encrypt_for(entry, b"x", "p1")
    header = bc.read_header(blob)
    header["version"] = 3
    with pytest.raises(bc.DecryptionError, match="plus récente"):
        bc.decrypt_with(_rebuild(blob, header), bc.unwrap_entry(entry, PIN))


# ── Clés de format 1 ─────────────────────────────────────────────────

def test_legacy_key_keeps_format_1_until_every_wrap_is_redone():
    entry = _legacy_entry(PIN, CODE)
    raw = bc.unwrap_entry(entry, PIN)
    assert len(raw) == 32 and bc.read_header(bc.encrypt_for(entry, b"x", "p1"))["version"] == 1

    # Nouveau PIN seul : le code de récupération garde l'ancien emballage, la clé reste en format 1
    bc.rewrap_entry(entry, raw, pin="1111")
    assert not bc.is_hybrid(entry)
    # Nouveau code seul : même chose avec le PIN
    bc.rewrap_entry(entry, raw, recovery_code="NEWCODE1")
    assert not bc.is_hybrid(entry)


def test_legacy_key_becomes_hybrid_and_old_archives_stay_readable():
    entry = _legacy_entry(PIN, CODE)
    public_before = entry["public_key"]
    old_raw = bc.unwrap_entry(entry, PIN)
    old_blob = bc.encrypt_for(entry, b"ancienne-sauvegarde", "p1")

    bc.rewrap_entry(entry, old_raw, pin=PIN, recovery_code="NEWCODE2")
    assert bc.is_hybrid(entry) and entry["public_key"] == public_before
    new_raw = bc.unwrap_entry(entry, "NEWCODE2")
    assert len(new_raw) == 96 and bc.unwrap_entry(entry, PIN) == new_raw
    assert bc.decrypt_with(old_blob, new_raw) == b"ancienne-sauvegarde"
    new_blob = bc.encrypt_for(entry, b"nouvelle-sauvegarde", "p1")
    assert bc.read_header(new_blob)["version"] == 2
    assert bc.decrypt_with(new_blob, new_raw) == b"nouvelle-sauvegarde"


def test_legacy_key_without_recovery_slot_becomes_hybrid_with_the_pin():
    entry = _legacy_entry(PIN, None)
    bc.rewrap_entry(entry, bc.unwrap_entry(entry, PIN), pin=PIN)
    assert bc.is_hybrid(entry) and len(bc.unwrap_entry(entry, PIN)) == 96


def test_restore_skips_a_local_legacy_copy_of_an_upgraded_key():
    """Même identifiant de clé : copie locale encore en format 1 (ouverte par le PIN local) et copie hybride
    dans l'archive (ouverte par le code de récupération). Le profil hybride s'ouvre avec la copie de l'archive."""
    local_entry = _legacy_entry(PIN, CODE)
    archived_entry = json.loads(json.dumps(local_entry))
    bc.rewrap_entry(archived_entry, bc.unwrap_entry(archived_entry, PIN), pin=PIN, recovery_code=CODE)
    blob = bc.encrypt_for(archived_entry, b"profil", "p1")

    raw = backup_archive._unlock_archive_key(blob, PIN, {"backup_keys": [local_entry]},
                                             {"backup_keys": [bc.entry_for_archive(archived_entry)]})
    assert raw is None  # le PIN n'ouvre que la copie locale, trop ancienne pour ce profil
    raw = backup_archive._unlock_archive_key(blob, CODE, {"backup_keys": [local_entry]},
                                             {"backup_keys": [bc.entry_for_archive(archived_entry)]})
    assert bc.decrypt_with(blob, raw) == b"profil"


# ── Parcours complet ─────────────────────────────────────────────────

def _install_legacy_key(profile_id, pin, recovery_code):
    data = pm.load_profiles_data()
    target = next(p for p in data["profiles"] if p["id"] == profile_id)
    entry = _legacy_entry(pin, recovery_code)
    target["backup_keys"], target["backup_key_id"] = [entry], entry["id"]
    pm._save_profiles_data(data)
    return entry["id"]


def _archived_version(archive, profile_id):
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        return bc.read_header(z.read(f"encrypted/{profile_id}.omnienc"))["version"]


def test_new_protected_profile_is_backed_up_in_hybrid_format(setup):
    archive = _download(TestClient(app))
    assert _archived_version(archive, setup["secret_id"]) == 2


def test_regenerating_the_recovery_code_upgrades_a_legacy_profile(setup):
    sid = setup["secret_id"]
    key_id = _install_legacy_key(sid, "4321", setup["recovery"])
    client = TestClient(app)
    old_archive = _download(client)
    assert _archived_version(old_archive, sid) == 1

    new_code = pm.regenerate_recovery_code(sid, current_pin="4321")
    entry = pm.get_backup_key_entry(next(p for p in pm.load_profiles_data()["profiles"] if p["id"] == sid))
    # Nouvelle clé : qui avait l'ancien code ne lit pas les prochaines sauvegardes
    assert entry["id"] != key_id and bc.is_hybrid(entry)
    new_archive = _download(client)
    assert _archived_version(new_archive, sid) == 2

    # L'ancienne archive se restaure toujours avec le PIN, la nouvelle aussi
    _marker(sid, "secret-v2")
    assert _restore(client, old_archive, {sid: {"secret": "4321"}}).status_code == 200
    assert _marker(sid) == "secret-v1"
    _marker(sid, "secret-v3")
    res = _restore(client, new_archive, {sid: {"secret": "4321"}})
    assert res.status_code == 200, res.text
    assert _marker(sid) == "secret-v1"

    # Ailleurs, l'archive hybride s'ouvre avec le nouveau code de récupération
    pm.delete_profile(sid)
    pm.set_active_profile("default")
    res = _restore(client, new_archive, {sid: {"secret": new_code, "new_pin": "8642"}})
    assert res.status_code == 200, res.text
    assert _marker(sid) == "secret-v1"
