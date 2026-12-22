"""
app/services/pin_session.py — Sessions de déverrouillage des profils protégés par PIN.

Un profil avec PIN n'est accessible via l'API qu'avec un jeton de session obtenu
en fournissant le PIN (en-tête X-OmniBank-Session ou cookie omni_session).
Une URL finissant en clair dans les journaux d'accès, EventSource et les téléchargements
utilisent un ticket à usage unique (?omni_ticket=), jamais le jeton lui-même.
Les sessions sont en mémoire : un redémarrage du serveur exige de ressaisir le PIN.
"""
import secrets
import threading
import time
from typing import Optional

from app.services import attempt_limiter

SESSION_HEADER = "X-OmniBank-Session"
SESSION_COOKIE = "omni_session"
SESSION_QUERY = "omni_session"  # Ne sert plus qu'aux applications mobiles pas encore mises à jour
TICKET_QUERY = "omni_ticket"

SESSION_IDLE_SECONDS = 24 * 3600
TICKET_TTL_SECONDS = 60

# Anti brute-force : blocage progressif par profil (5 min, 30 min, puis 24 h), voir attempt_limiter
MAX_FAILURES = attempt_limiter.FREE_FAILURES
_limiter = attempt_limiter.AttemptLimiter("PIN")

_lock = threading.Lock()
_sessions: dict = {}   # token -> {"profile_id": str, "last_seen": float}
_tickets: dict = {}    # ticket -> {"token": str, "expires_at": float}


def create_session(profile_id: str) -> str:
    token = secrets.token_urlsafe(32)
    with _lock:
        _sessions[token] = {"profile_id": profile_id, "last_seen": time.time()}
    return token


def is_valid(token: Optional[str], profile_id: str) -> bool:
    """Vérifie le jeton pour ce profil et prolonge la session."""
    if not token:
        return False
    now = time.time()
    with _lock:
        sess = _sessions.get(token)
        if not sess:
            return False
        if now - sess["last_seen"] > SESSION_IDLE_SECONDS:
            _sessions.pop(token, None)
            return False
        if sess["profile_id"] != profile_id:
            return False
        sess["last_seen"] = now
        return True


def is_valid_no_touch(token: Optional[str], profile_id: str) -> bool:
    """Vérifie le jeton sans prolonger la session (utilisé par le polling en arrière-plan)."""
    if not token:
        return False
    now = time.time()
    with _lock:
        sess = _sessions.get(token)
        if not sess:
            return False
        if now - sess["last_seen"] > SESSION_IDLE_SECONDS:
            _sessions.pop(token, None)
            return False
        return sess["profile_id"] == profile_id


def revoke(token: Optional[str]):
    if token:
        with _lock:
            _sessions.pop(token, None)


def revoke_profile(profile_id: str, keep_token: Optional[str] = None):
    """Révoque toutes les sessions d'un profil (changement/réinitialisation de PIN)."""
    with _lock:
        for tok in [t for t, s in _sessions.items() if s["profile_id"] == profile_id and t != keep_token]:
            _sessions.pop(tok, None)


def create_ticket(token: str) -> str:
    """Crée un ticket à usage unique et de courte durée qui représente ce jeton dans une URL."""
    ticket = secrets.token_urlsafe(32)
    now = time.time()
    with _lock:
        for expired in [t for t, v in _tickets.items() if v["expires_at"] <= now]:
            _tickets.pop(expired, None)
        _tickets[ticket] = {"token": token, "expires_at": now + TICKET_TTL_SECONDS}
    return ticket


def _consume_ticket(ticket: Optional[str]) -> Optional[str]:
    if not ticket:
        return None
    with _lock:
        entry = _tickets.pop(ticket, None)
    return entry["token"] if entry and entry["expires_at"] > time.time() else None


def get_request_token(request) -> Optional[str]:
    return (
        request.headers.get(SESSION_HEADER)
        or request.query_params.get(SESSION_QUERY)
        or _consume_ticket(request.query_params.get(TICKET_QUERY))
        or request.cookies.get(SESSION_COOKIE)
    )


def retry_after_seconds(profile_id: str) -> int:
    """Secondes avant un nouvel essai autorisé (0 si autorisé)."""
    return _limiter.retry_after_seconds(profile_id)


def one_at_a_time(profile_id: str):
    return _limiter.one_at_a_time(profile_id)


def record_failure(profile_id: str):
    _limiter.record_failure(profile_id)


def clear_failures(profile_id: str):
    _limiter.clear(profile_id)


def reset_all():
    """Réinitialise l'état (tests)."""
    with _lock:
        _sessions.clear()
        _tickets.clear()
    _limiter.reset_all()
