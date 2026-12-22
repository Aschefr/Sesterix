"""Tests complets pour les notifications système (Option 1 mobile + Option 4 Web Push)."""
import json
import struct
from unittest.mock import patch

import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from fastapi.testclient import TestClient

from app.database import SessionLocal, get_engine
from app.init_data import init_db
from app.main import app
from app.models import Notification, NotificationPollToken, PushSubscription
from app.profile_manager import (
    clear_pin,
    create_profile,
    delete_profile,
    set_active_profile,
    set_pin,
)
from app.request_profile import profile_scope
from app.services import pin_session, system_notifications, web_push


def _decrypt_aes128gcm(blob: bytes, ua_priv: ec.EllipticCurvePrivateKey, auth_secret: bytes) -> bytes:
    """Déchiffre un payload RFC 8291 (aes128gcm) pour vérifier le chiffrement de bout en bout."""
    salt = blob[:16]
    rs, idlen = struct.unpack(">IB", blob[16:21])
    assert rs == 4096
    as_pub_bytes = blob[21:21 + idlen]
    ciphertext = blob[21 + idlen:]

    ua_pub_bytes = ua_priv.public_key().public_bytes(
        serialization.Encoding.X962,
        serialization.PublicFormat.UncompressedPoint,
    )
    as_pub_key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), as_pub_bytes)
    ecdh_secret = ua_priv.exchange(ec.ECDH(), as_pub_key)

    ikm = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=auth_secret,
        info=b"WebPush: info\x00" + ua_pub_bytes + as_pub_bytes,
    ).derive(ecdh_secret)
    cek = HKDF(
        algorithm=hashes.SHA256(),
        length=16,
        salt=salt,
        info=b"Content-Encoding: aes128gcm\x00",
    ).derive(ikm)
    nonce = HKDF(
        algorithm=hashes.SHA256(),
        length=12,
        salt=salt,
        info=b"Content-Encoding: nonce\x00",
    ).derive(ikm)
    plaintext_padded = AESGCM(cek).decrypt(nonce, ciphertext, None)
    assert plaintext_padded.endswith(b"\x02")
    return plaintext_padded[:-1]


def _make_ua_keys():
    priv = ec.generate_private_key(ec.SECP256R1())
    pub_bytes = priv.public_key().public_bytes(
        serialization.Encoding.X962,
        serialization.PublicFormat.UncompressedPoint,
    )
    auth = b"0123456789abcdef"
    return priv, web_push.b64url_encode(pub_bytes), web_push.b64url_encode(auth), auth


@pytest.fixture
def isolated_profile():
    pin_session.reset_all()
    web_push.reset_vapid_cache()
    prof = create_profile(name="SysNotifTest")
    pid = prof["id"]
    init_db(target_engine=get_engine(pid))
    set_active_profile(pid)
    yield prof
    pin_session.reset_all()
    set_active_profile("default")
    try:
        clear_pin(pid)
    except Exception:
        pass
    try:
        delete_profile(pid)
    except Exception:
        pass


def test_since_endpoint_never_leaks_sensitive_fields_and_filters_kinds(isolated_profile):
    pid = isolated_profile["id"]
    client = TestClient(app)
    headers = {"X-OmniBank-Profile": pid}

    with profile_scope(pid):
        db = SessionLocal()
        try:
            db.add_all([
                Notification(
                    type="bank_sync",
                    title="Relevé Compte Courant Émeraude",
                    content="Solde 4321,99 EUR et 3 opérations",
                    detailed_content="Détail confidentiel Émeraude 4321,99",
                    link_data='{"conn_label": "Banque Émeraude"}',
                    is_read=False,
                    is_archived=False,
                ),
                Notification(
                    type="budget_alert",
                    title="Budget Alimentation dépassé",
                    content="Montant 789,50 EUR",
                    is_read=False,
                    is_archived=False,
                ),
                Notification(
                    type="ai_report",
                    title="Bilan secret",
                    content="Déjà lu",
                    is_read=True,
                    is_archived=False,
                ),
                Notification(
                    type="system",
                    title="Archivée",
                    content="Rien à montrer",
                    is_read=False,
                    is_archived=True,
                ),
            ])
            db.commit()
        finally:
            db.close()

    resp = client.get("/api/notifications/since?after_id=0", headers=headers)
    assert resp.status_code == 200
    body_text = resp.text
    for forbidden in ("Émeraude", "4321", "Alimentation", "789,50", "Détail", "title", "content"):
        assert forbidden not in body_text
    data = resp.json()
    assert set(data.keys()) == {"latest_id", "new_count", "kinds"}
    assert data["new_count"] == 2
    assert data["kinds"] == ["bank_sync", "budget"]

    resp_filtered = client.get("/api/notifications/since?after_id=0&kinds=bank_sync", headers=headers)
    assert resp_filtered.status_code == 200
    assert resp_filtered.json()["new_count"] == 1
    assert resp_filtered.json()["kinds"] == ["bank_sync"]

    resp_init = client.get("/api/notifications/since?init=true", headers=headers)
    assert resp_init.status_code == 200
    assert resp_init.json() == {"latest_id": data["latest_id"], "new_count": 0, "kinds": []}


def test_pin_profile_poll_token_scope_and_non_extending_session(isolated_profile):
    pid = isolated_profile["id"]
    set_pin(pid, "2580")
    client = TestClient(app)
    prof_header = {"X-OmniBank-Profile": pid}

    # Sans session ni jeton : refusé
    assert client.get("/api/notifications/since", headers=prof_header).status_code == 401

    # Déverrouillage PIN
    act = client.post(f"/api/profiles/{pid}/activate", json={"pin": "2580"}, headers=prof_header)
    assert act.status_code == 200
    sess_token = act.json()["session_token"]

    # Le polling avec session PIN ne prolonge PAS last_seen
    old_last_seen = pin_session._sessions[sess_token]["last_seen"] - 100.0
    pin_session._sessions[sess_token]["last_seen"] = old_last_seen
    res_sess = client.get(
        "/api/notifications/since",
        headers={**prof_header, pin_session.SESSION_HEADER: sess_token},
    )
    assert res_sess.status_code == 200
    assert pin_session._sessions[sess_token]["last_seen"] == old_last_seen

    # Émission d'un jeton mobile dédié
    tok_res = client.post(
        "/api/notifications/mobile-token",
        json={"device_label": "android-test"},
        headers={**prof_header, pin_session.SESSION_HEADER: sess_token},
    )
    assert tok_res.status_code == 200
    poll_token = tok_res.json()["token"]

    # Le jeton mobile NE donne accès à aucune autre route protégée (client sans cookie)
    other = TestClient(app)
    assert other.get(
        "/api/accounts/",
        headers={**prof_header, system_notifications.POLL_TOKEN_HEADER: poll_token},
    ).status_code == 401
    assert other.get(
        "/api/notifications",
        headers={**prof_header, system_notifications.POLL_TOKEN_HEADER: poll_token},
    ).status_code == 401

    # Verrouillage de la session PIN : le jeton mobile continue de fonctionner pour /since
    assert client.post(
        "/api/profiles/lock",
        headers={**prof_header, pin_session.SESSION_HEADER: sess_token},
    ).status_code == 200
    assert other.get(
        "/api/notifications/since",
        headers={**prof_header, pin_session.SESSION_HEADER: sess_token},
    ).status_code == 401
    assert other.get(
        "/api/notifications/since",
        headers={**prof_header, system_notifications.POLL_TOKEN_HEADER: poll_token},
    ).status_code == 200

    # Changement de PIN : révoque tous les jetons mobiles du profil
    act2 = client.post(f"/api/profiles/{pid}/activate", json={"pin": "2580"}, headers=prof_header)
    sess2 = act2.json()["session_token"]
    chg = client.post(
        f"/api/profiles/{pid}/pin",
        json={"pin": "1470", "current_pin": "2580"},
        headers={**prof_header, pin_session.SESSION_HEADER: sess2},
    )
    assert chg.status_code == 200
    assert other.get(
        "/api/notifications/since",
        headers={**prof_header, system_notifications.POLL_TOKEN_HEADER: poll_token},
    ).status_code == 401


def test_web_push_crypto_roundtrip_ssrf_and_dispatch(isolated_profile):
    pid = isolated_profile["id"]
    client = TestClient(app)
    headers = {"X-OmniBank-Profile": pid}

    # Clé publique VAPID + JWT
    vapid_resp = client.get("/api/notifications/push/vapid-public-key", headers=headers)
    assert vapid_resp.status_code == 200
    pub_key = vapid_resp.json()["public_key"]
    assert len(web_push.b64url_decode(pub_key)) == 65

    auth_hdr = web_push.build_vapid_auth_header("https://push.example.test/sub/abc")
    assert auth_hdr.startswith("vapid t=")
    assert f", k={pub_key}" in auth_hdr

    # Chiffrement RFC 8291 + déchiffrement complet
    ua_priv, p256dh_b64, auth_b64, auth_secret = _make_ua_keys()
    sample_payload = system_notifications.neutral_notification_payload("bank_sync", "fr")
    raw_bytes = json.dumps(sample_payload, ensure_ascii=False).encode("utf-8")
    encrypted = web_push.encrypt_web_push_payload(raw_bytes, p256dh_b64, auth_b64)
    decrypted = _decrypt_aes128gcm(encrypted, ua_priv, auth_secret)
    assert json.loads(decrypted.decode("utf-8")) == sample_payload

    # Rejet SSRF / schémas non HTTPS / clés invalides
    for bad_ep in ("http://push.example.test/sub", "https://localhost/sub", "https://192.168.1.50/sub", "https://127.0.0.1/sub"):
        bad_res = client.post(
            "/api/notifications/push/subscribe",
            json={"endpoint": bad_ep, "keys": {"p256dh": p256dh_b64, "auth": auth_b64}},
            headers=headers,
        )
        assert bad_res.status_code == 400

    # Abonnement valide + statut + préférences
    endpoint = "https://fcm.googleapis.com/fcm/send/fake-token-sesterix"
    sub_res = client.post(
        "/api/notifications/push/subscribe",
        json={
            "endpoint": endpoint,
            "keys": {"p256dh": p256dh_b64, "auth": auth_b64},
            "categories": ["bank_sync", "bank_sync_2fa"],
            "lang": "en",
        },
        headers=headers,
    )
    assert sub_res.status_code == 200
    assert sub_res.json()["categories"] == ["bank_sync", "bank_sync_2fa"]

    st_res = client.get(f"/api/notifications/push/status?endpoint={endpoint}", headers=headers)
    assert st_res.status_code == 200
    assert st_res.json()["subscribed"] is True
    assert st_res.json()["lang"] == "en"

    # Dispatch automatique après commit : respecte le filtre par catégorie & n'envoie que du texte neutre
    sent_calls = []

    class _FakeResp:
        def __init__(self, status_code: int):
            self.status_code = status_code

        def __enter__(self):
            return self

        def __exit__(self, *_exc):
            return False

    def _fake_post(self, _method, url, content=None, headers=None):
        sent_calls.append((url, content, headers))
        return _FakeResp(201)

    with patch("app.services.web_push.httpx.Client.stream", new=_fake_post):
        web_push.dispatch_push_for_kinds(get_engine(pid), ["budget", "bank_sync"])

    assert len(sent_calls) == 1  # budget filtré, seul bank_sync envoyé
    sent_url, sent_blob, sent_headers = sent_calls[0]
    assert sent_url == endpoint
    assert sent_headers["Content-Encoding"] == "aes128gcm"
    decoded = json.loads(_decrypt_aes128gcm(sent_blob, ua_priv, auth_secret).decode("utf-8"))
    assert decoded == system_notifications.neutral_notification_payload("bank_sync", "en")

    # Une réponse 410 Gone supprime automatiquement l'abonnement périmé
    def _gone_post(self, _method, url, content=None, headers=None):
        return _FakeResp(410)

    with patch("app.services.web_push.httpx.Client.stream", new=_gone_post):
        web_push.dispatch_push_for_kinds(get_engine(pid), ["bank_sync"])

    st_after = client.get(f"/api/notifications/push/status?endpoint={endpoint}", headers=headers)
    assert st_after.json()["subscribed"] is False
    assert st_after.json()["subscription_count"] == 0


def test_mobile_token_unused_for_30_days_is_dropped(isolated_profile):
    from datetime import datetime, timedelta, timezone
    from sqlalchemy.orm import sessionmaker

    db = sessionmaker(bind=get_engine(isolated_profile["id"]))()
    try:
        recent, _ = system_notifications.create_poll_token(db, "recent")
        stale, stale_row = system_notifications.create_poll_token(db, "stale")
        never_used, never_row = system_notifications.create_poll_token(db, "never-used")
        long_ago = datetime.now(timezone.utc) - timedelta(days=31)
        stale_row.last_used_at = long_ago
        never_row.created_at = long_ago
        db.commit()

        assert system_notifications.verify_poll_token(db, recent) is True
        assert system_notifications.verify_poll_token(db, stale) is False
        assert system_notifications.verify_poll_token(db, never_used) is False
        assert [r.device_label for r in db.query(NotificationPollToken).all()] == ["recent"]
    finally:
        db.close()


def test_new_notification_commit_starts_the_web_push_dispatch(isolated_profile, monkeypatch):
    """Le vrai chemin : une notification enregistrée en base déclenche l'envoi, sans appel direct."""
    import threading
    from sqlalchemy.orm import sessionmaker

    web_push.register_notification_push_hooks()
    called = []
    done = threading.Event()

    def _fake_dispatch(engine, kinds):
        called.append(list(kinds))
        done.set()

    monkeypatch.setattr(web_push, "dispatch_push_for_kinds", _fake_dispatch)
    db = sessionmaker(bind=get_engine(isolated_profile["id"]))()
    try:
        db.add(Notification(type="bank_sync", title="Relevé", content="Texte inventé"))
        db.commit()
    finally:
        db.close()

    assert done.wait(5)
    assert called == [["bank_sync"]]


def test_pwa_routes_served_cleanly():
    client = TestClient(app)
    sw = client.get("/sw.js")
    assert sw.status_code == 200
    assert sw.headers.get("service-worker-allowed") == "/"
    assert "addEventListener('push'" in sw.text

    mf = client.get("/manifest.webmanifest")
    assert mf.status_code == 200
    data = mf.json()
    assert data["name"] == "Sesterix"
    assert data["start_url"] == "/"
