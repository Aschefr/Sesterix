"""
app/services/web_push.py — Chiffrement RFC 8291 (aes128gcm), authentification VAPID
(RFC 8292 ES256) et diffusion automatique des notifications Web Push sans dépendance
externe supplémentaire (utilise cryptography + httpx déjà présents).
"""
from app.app_paths import env
import base64
import ipaddress
import json
import logging
import os
import struct
import threading
import time
from datetime import datetime, timezone
from typing import Dict, List, Optional, Tuple
from urllib.parse import urlparse

import httpx
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, utils
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from sqlalchemy import event
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session, sessionmaker

from app.database import get_data_dir
from app.models import Notification, PushSubscription
from app.services.system_notifications import (
    DEFAULT_NOTIFICATION_KINDS,
    map_notification_kind,
    neutral_notification_payload,
    normalize_kinds,
    normalize_lang,
)

logger = logging.getLogger(__name__)

_vapid_lock = threading.Lock()
_vapid_cache: Optional[Tuple[ec.EllipticCurvePrivateKey, str]] = None
_hooks_registered = False
_hooks_lock = threading.Lock()

MAX_CONSECUTIVE_FAILURES = 20


def b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def b64url_decode(data: str) -> bytes:
    cleaned = (data or "").strip()
    padding = "=" * (-len(cleaned) % 4)
    return base64.urlsafe_b64decode(cleaned + padding)


def _vapid_file_path() -> str:
    return os.path.join(get_data_dir(), "vapid_keys.json")


def _load_or_create_vapid_keys() -> Tuple[ec.EllipticCurvePrivateKey, str]:
    global _vapid_cache
    path = _vapid_file_path()
    with _vapid_lock:
        if _vapid_cache is not None and os.path.exists(path):
            return _vapid_cache
        if os.path.exists(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    stored = json.load(f)
                priv_bytes = b64url_decode(stored["private_key"])
                priv_int = int.from_bytes(priv_bytes, "big")
                priv_key = ec.derive_private_key(priv_int, ec.SECP256R1())
                pub_bytes = priv_key.public_key().public_bytes(
                    serialization.Encoding.X962,
                    serialization.PublicFormat.UncompressedPoint,
                )
                pub_b64 = b64url_encode(pub_bytes)
                _vapid_cache = (priv_key, pub_b64)
                return _vapid_cache
            except Exception as exc:
                logger.warning(f"[WebPush] Lecture des clés VAPID existantes impossible, régénération: {exc}")

        priv_key = ec.generate_private_key(ec.SECP256R1())
        priv_num = priv_key.private_numbers().private_value
        priv_bytes = priv_num.to_bytes(32, "big")
        pub_bytes = priv_key.public_key().public_bytes(
            serialization.Encoding.X962,
            serialization.PublicFormat.UncompressedPoint,
        )
        pub_b64 = b64url_encode(pub_bytes)

        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"private_key": b64url_encode(priv_bytes), "public_key": pub_b64}, f, indent=2)
        if os.name != "nt":
            try:
                os.chmod(path, 0o600)
            except OSError:
                pass
        _vapid_cache = (priv_key, pub_b64)
        return _vapid_cache


def get_vapid_public_key() -> str:
    _, pub_b64 = _load_or_create_vapid_keys()
    return pub_b64


def reset_vapid_cache() -> None:
    """Réinitialise le cache mémoire VAPID (utile dans les tests avec OMNIBANK_DATA_DIR)."""
    global _vapid_cache
    with _vapid_lock:
        _vapid_cache = None


def build_vapid_auth_header(endpoint: str, ttl_seconds: int = 43200) -> str:
    parsed = urlparse(endpoint)
    aud = f"{parsed.scheme}://{parsed.netloc}"
    subject = env("VAPID_SUBJECT", "mailto:notifications@sesterix.local").strip()
    if not (subject.startswith("mailto:") or subject.startswith("https://")):
        subject = "mailto:notifications@sesterix.local"

    priv_key, pub_b64 = _load_or_create_vapid_keys()
    header_b64 = b64url_encode(json.dumps({"typ": "JWT", "alg": "ES256"}, separators=(",", ":")).encode("utf-8"))
    claims = {"aud": aud, "exp": int(time.time()) + ttl_seconds, "sub": subject}
    payload_b64 = b64url_encode(json.dumps(claims, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")

    der_sig = priv_key.sign(signing_input, ec.ECDSA(hashes.SHA256()))
    r, s = utils.decode_dss_signature(der_sig)
    raw_sig = r.to_bytes(32, "big") + s.to_bytes(32, "big")
    jwt_token = f"{header_b64}.{payload_b64}.{b64url_encode(raw_sig)}"
    return f"vapid t={jwt_token}, k={pub_b64}"


def validate_push_subscription(endpoint: str, p256dh: str, auth: str) -> None:
    """Valide l'URL push (anti-SSRF) et les clés cryptographiques du navigateur."""
    clean_ep = (endpoint or "").strip()
    if not clean_ep or len(clean_ep) > 2048:
        raise ValueError("Endpoint Web Push invalide.")
    parsed = urlparse(clean_ep)
    if parsed.scheme != "https" or not parsed.netloc or not parsed.hostname:
        raise ValueError("L'endpoint Web Push doit utiliser HTTPS.")

    host = parsed.hostname.strip().lower()
    if host in {"localhost", "127.0.0.1", "::1"} or host.endswith((".local", ".localhost", ".internal")):
        raise ValueError("Hôte Web Push local non autorisé.")
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            raise ValueError("Adresse IP privée non autorisée pour Web Push.")
    except ValueError as exc:
        if "non autorisée" in str(exc):
            raise

    try:
        pub_raw = b64url_decode(p256dh)
        if len(pub_raw) != 65 or pub_raw[0] != 0x04:
            raise ValueError("Clé publique p256dh invalide.")
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), pub_raw)
    except Exception as exc:
        raise ValueError("Clé publique p256dh invalide.") from exc

    try:
        auth_raw = b64url_decode(auth)
        if len(auth_raw) != 16:
            raise ValueError("Secret auth Web Push invalide.")
    except Exception as exc:
        raise ValueError("Secret auth Web Push invalide.") from exc


def encrypt_web_push_payload(plaintext: bytes, p256dh_b64: str, auth_b64: str) -> bytes:
    """Chiffre un payload Web Push selon RFC 8291 / RFC 8188 (Content-Encoding: aes128gcm)."""
    ua_pub_bytes = b64url_decode(p256dh_b64)
    auth_secret = b64url_decode(auth_b64)
    ua_pub_key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua_pub_bytes)

    as_priv_key = ec.generate_private_key(ec.SECP256R1())
    as_pub_bytes = as_priv_key.public_key().public_bytes(
        serialization.Encoding.X962,
        serialization.PublicFormat.UncompressedPoint,
    )
    ecdh_secret = as_priv_key.exchange(ec.ECDH(), ua_pub_key)

    key_info = b"WebPush: info\x00" + ua_pub_bytes + as_pub_bytes
    ikm = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=auth_secret,
        info=key_info,
    ).derive(ecdh_secret)

    salt = os.urandom(16)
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

    ciphertext = AESGCM(cek).encrypt(nonce, plaintext + b"\x02", None)
    header = salt + struct.pack(">IB", 4096, len(as_pub_bytes)) + as_pub_bytes
    return header + ciphertext


def send_web_push(
    endpoint: str,
    p256dh: str,
    auth: str,
    payload: dict,
    ttl: int = 86400,
    urgency: str = "normal",
) -> int:
    """Envoie une notification Web Push chiffrée et retourne le code HTTP du service push."""
    raw_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    encrypted = encrypt_web_push_payload(raw_json, p256dh, auth)
    headers = {
        "Authorization": build_vapid_auth_header(endpoint),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        "TTL": str(ttl),
        "Urgency": urgency,
    }
    with httpx.Client(timeout=10.0) as client:
        # Réponse jamais lue : l'adresse vient de l'abonnement, elle pourrait envoyer sans fin
        with client.stream("POST", endpoint, content=encrypted, headers=headers) as resp:
            return resp.status_code


def _parse_sub_categories(raw_json: Optional[str]) -> List[str]:
    if not raw_json:
        return list(DEFAULT_NOTIFICATION_KINDS)
    try:
        parsed = json.loads(raw_json)
        if isinstance(parsed, list):
            return normalize_kinds(parsed)
    except Exception:
        pass
    return list(DEFAULT_NOTIFICATION_KINDS)


def dispatch_push_for_kinds(engine, kinds: List[str]) -> None:
    """Envoie les notifications Web Push neutres aux abonnés intéressés de la base cible."""
    if not kinds:
        return
    LocalSession = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    db = LocalSession()
    try:
        try:
            subs = db.query(PushSubscription).all()
        except OperationalError:
            return
        if not subs:
            return

        now = datetime.now(timezone.utc)
        for sub in subs:
            allowed = set(_parse_sub_categories(sub.categories_json))
            matched = [k for k in kinds if k in allowed]
            if not matched:
                continue

            sub_removed = False
            for kind in matched:
                payload = neutral_notification_payload(kind, normalize_lang(sub.lang))
                urgency = "high" if kind in ("bank_sync_2fa", "bank_sync_error") else "normal"
                try:
                    status = send_web_push(sub.endpoint, sub.p256dh, sub.auth, payload, urgency=urgency)
                except Exception as exc:
                    logger.debug(f"[WebPush] Erreur réseau envoi push #{sub.id}: {exc}")
                    sub.failure_count = (sub.failure_count or 0) + 1
                    continue

                if 200 <= status < 300:
                    sub.last_success_at = now
                    sub.failure_count = 0
                elif status in (404, 410):
                    db.delete(sub)
                    sub_removed = True
                    break
                else:
                    sub.failure_count = (sub.failure_count or 0) + 1

            if not sub_removed and (sub.failure_count or 0) >= MAX_CONSECUTIVE_FAILURES:
                db.delete(sub)

        db.commit()
    except Exception as exc:
        logger.debug(f"[WebPush] Échec diffusion en arrière-plan: {exc}")
        try:
            db.rollback()
        except Exception:
            pass
    finally:
        db.close()


def _on_after_flush(session: Session, flush_context) -> None:
    pending = session.info.setdefault("_pending_push_kinds", [])
    for obj in session.new:
        if isinstance(obj, Notification) and not obj.is_archived and not obj.is_read:
            kind = map_notification_kind(obj.type)
            if kind not in pending:
                pending.append(kind)


def _on_after_rollback(session: Session) -> None:
    session.info.pop("_pending_push_kinds", None)


def _on_after_commit(session: Session) -> None:
    kinds = session.info.pop("_pending_push_kinds", None)
    if not kinds:
        return
    engine = session.get_bind()
    if engine is None:
        return
    # Aucune requête ici : après un commit, la session refuse tout SQL. Le fil d'envoi regarde
    # lui-même s'il y a des abonnés et s'arrête tout de suite sinon.
    thread = threading.Thread(target=dispatch_push_for_kinds, args=(engine, list(kinds)), daemon=True)
    thread.start()


def register_notification_push_hooks() -> None:
    """Enregistre les écouteurs SQLAlchemy une seule fois sur Session."""
    global _hooks_registered
    with _hooks_lock:
        if _hooks_registered:
            return
        event.listen(Session, "after_flush", _on_after_flush)
        event.listen(Session, "after_rollback", _on_after_rollback)
        event.listen(Session, "after_commit", _on_after_commit)
        _hooks_registered = True
