# app/services/diagnostic_service.py
"""
Diagnostic and privacy-preserving error reporting service for OmniBank Local.
Maintains an in-memory ring buffer of logs and exceptions, gathers anonymous
system/environment metadata, and strictly sanitizes all output for public GitHub issues.
"""

import json
import os
import sys
import platform
import sqlite3
import logging
import re
import traceback
from datetime import datetime, timezone
from collections import deque
from typing import Dict, Any, List

logger = logging.getLogger(__name__)

# In-memory circular buffer for backend logs (keeps last 50 entries in RAM)
MAX_LOG_CHARS = 8000
LOG_BUFFER: deque = deque(maxlen=50)
EXCEPTION_BUFFER: deque = deque(maxlen=20)
# Lignes de la synchro bancaire (OmniBank et woob), gardées à part : le reste de l'appli ne les chasse pas
BANK_SYNC_BUFFER: deque = deque(maxlen=200)
BANK_SYNC_LOGGERS = ("app.services.bank_sync", "app.routers.bank_sync", "woob")


def _current_profile_id():
    from app.request_profile import current_profile_id
    return current_profile_id()


def _visible_entries(buffer) -> List[Dict[str, Any]]:
    """Lignes du journal que le profil de la requête peut lire. Le journal est commun au serveur : les lignes des
    autres profils sont retirées ; celles sans profil (démarrage, tâches de fond) perdent leur texte dès qu'un
    autre profil a un PIN, puisqu'elles peuvent parler de lui."""
    from app.profile_manager import get_active_profile, other_protected_profiles
    active_id = get_active_profile()["id"]
    hide_unowned = bool(other_protected_profiles())
    visible = []
    for entry in list(buffer):
        owner = entry.get("profile_id")
        if owner is not None and owner != active_id:
            continue
        clean = {k: v for k, v in entry.items() if k != "profile_id"}
        if owner is None and hide_unowned:
            for field in ("message", "context", "traceback"):
                if clean.get(field):
                    clean[field] = "[masqué : un autre profil est protégé par un code PIN]"
        visible.append(clean)
    return visible


class DiagnosticLogHandler(logging.Handler):
    """Logging handler that captures WARNING, ERROR, and critical logs into memory."""
    def emit(self, record: logging.LogRecord):
        try:
            raw_msg = record.getMessage()
            if record.exc_info and not record.exc_text:
                record.exc_text = self.formatException(record.exc_info)
            if record.exc_text:
                raw_msg += f"\n{record.exc_text}"
            if len(raw_msg) > MAX_LOG_CHARS:
                raw_msg = raw_msg[:MAX_LOG_CHARS] + " […]"
            entry = {
                "timestamp": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC"),
                "level": record.levelname,
                "logger": record.name,
                "message": raw_msg,
                "profile_id": _current_profile_id(),
            }
            LOG_BUFFER.append(entry)
            if record.name.startswith(BANK_SYNC_LOGGERS):
                BANK_SYNC_BUFFER.append(entry)
        except Exception:
            pass


def sanitize_text(text: str) -> str:
    """
    Same rules as frontend/diagnostics/sanitize.ts: tests/report_privacy_cases.json is checked on both sides.
    Sanitizes sensitive information from text:
    - Replaces user home directories (e.g. C:\\Users\\Name or /home/name) with ~/app/
    - Masks potential emails with [EMAIL]
    - Masks potential IPv4/IPv6 with [IP]
    - Masks IBANs with [IBAN_ANONYMIZED]
    - Masks passwords/tokens with ***
    - Masks potential numeric currency amounts with [AMOUNT]
    - Masks quoted values (bank labels, account and envelope names) and long digit runs (account numbers)
    """
    if not text or not isinstance(text, str):
        return ""

    # Texte d'une erreur, parfois celui d'un fichier entier : le début et la fin suffisent, et le masquage reste rapide
    if len(text) > MAX_LOG_CHARS:
        text = f"{text[:MAX_LOG_CHARS // 2]}\n[…]\n{text[-MAX_LOG_CHARS // 2:]}"
    sanitized = text

    # 1. Mask User Home Directory paths
    # Windows: C:\Users\Username\... -> ~/app/...
    sanitized = re.sub(r'[A-Za-z]:\\Users\\[^\\]+\\', r'~/app/', sanitized, flags=re.IGNORECASE)
    # Windows forward slash variant: C:/Users/Username/... -> ~/app/...
    sanitized = re.sub(r'[A-Za-z]:/Users/[^/]+/', r'~/app/', sanitized, flags=re.IGNORECASE)
    # Unix / Linux / macOS: /home/username/... or /Users/username/... -> ~/app/...
    sanitized = re.sub(r'/(?:home|Users)/[^/]+/', r'~/app/', sanitized)
    # Normalize backslashes inside ~/app/ paths
    sanitized = re.sub(r'(~/app/[^\s\n\'"<>()]+)', lambda m: m.group(1).replace('\\', '/'), sanitized)

    # Web addresses: keep the site only, the path and the parameters can carry a session or an account
    sanitized = re.sub(r'\b(https?://[^\s/?#\'"<>]+)[/?#][^\s\'"<>)]*', r'\1/[…]', sanitized)

    # 2. Mask Emails
    sanitized = re.sub(r'[a-zA-Z0-9._%+-]{1,64}@[a-zA-Z0-9.-]{1,255}\.[a-zA-Z]{2,}', r'[EMAIL]', sanitized)

    # 3. Mask IP addresses (IPv4)
    sanitized = re.sub(r'\b(?:\d{1,3}\.){3}\d{1,3}\b', r'[IP]', sanitized)

    # 4. Mask IBANs
    sanitized = re.sub(r'\b[A-Z]{2}\d{2}(?:[ \u00a0]?[A-Z0-9]{4}){2,7}(?:[ \u00a0]?[A-Z0-9]{1,4})?\b', r'[IBAN_ANONYMIZED]', sanitized)
    sanitized = re.sub(r'(?<![\w.])\d{8,}(?!\w|\.\d)', r'[NUMBER]', sanitized)

    # Amounts in euros (simulator, statement logs): "4321.09 €", "-1 250,75 €", "12.50 EUR"
    sanitized = re.sub(r'-?\d(?:[\d \u00a0\u202f]{0,30}\d)?(?:[.,]\d+)?[ \u00a0\u202f]?(?:€|EUR\b)', r'[AMOUNT]', sanitized)

    # 5. Mask Passwords / Keys / Tokens in query strings or JSON
    sanitized = re.sub(r'(?i)(password|master_password|secret|token|api_key|auth)=[^&\s]+', r'\1=***', sanitized)
    sanitized = re.sub(r'(?i)"(password|master_password|secret|token|api_key|auth)"\s*:\s*"[^"]+"', r'"\1": "***"', sanitized)

    # 6. Mask quoted values. The code lines of a traceback (File "...", indented source) hold no data: kept as is
    return "\n".join(
        line if line.startswith("  ") else _QUOTED_VALUE_RX.sub(lambda m: m.group(0)[0] + "***" + m.group(0)[-1], line)
        for line in sanitized.split("\n")
    )


# From the first quote to the last one: a label can hold an apostrophe (« L'ATELIER »)
_QUOTED_VALUE_RX = re.compile(r"(?<!\w)'[^\n]+'(?!\w)|«[^\n]+»")


def record_backend_exception(exc: Exception, context: str = "", profile_id: str = None):
    """Stores an uncaught exception in the in-memory buffer."""
    try:
        tb_str = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
        entry = {
            "timestamp": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC"),
            "type": exc.__class__.__name__,
            "message": sanitize_text(str(exc)),
            "context": sanitize_text(context),
            "traceback": sanitize_text(tb_str),
            "profile_id": profile_id or _current_profile_id(),
        }
        EXCEPTION_BUFFER.append(entry)
    except Exception:
        pass


def get_system_diagnostics(db_session=None) -> Dict[str, Any]:
    """Collects anonymous, non-sensitive system and environment metrics."""
    from app.database import DATA_DIR
    from app.app_paths import default_db_file

    # Application version
    app_version = "1.1.6"
    try:
        from app.main import app
        if hasattr(app, "version") and app.version:
            app_version = app.version
    except Exception:
        pass
    try:
        import json
        pkg_path = os.path.join(os.path.abspath('.'), 'package.json')
        if os.path.exists(pkg_path):
            with open(pkg_path, 'r', encoding='utf-8') as f:
                app_version = json.load(f).get('version', app_version)
    except (OSError, json.JSONDecodeError) as e:
        logger.debug(f"[Diagnostics] Impossible de lire version package.json: {e}")

    # Execution Mode Detection
    exec_mode = "Local Python (Uvicorn)"
    if os.path.exists('/.dockerenv'):
        exec_mode = "Docker Container"
    elif getattr(sys, 'frozen', False):
        exec_mode = "Desktop Native (Tauri Bundle)"

    # Woob Bank Backend Availability
    woob_available = False
    woob_version = "None"
    try:
        import woob
        woob_available = True
        woob_version = getattr(woob, '__version__', 'Installed')
    except ImportError:
        pass

    # Database Metrics
    db_size_mb = 0.0
    account_count = 0
    tx_count_range = "0"
    is_org_mode = False
    is_ai_enabled = False
    is_bank_sync_enabled = False

    try:
        db_path = os.path.join(DATA_DIR, default_db_file(DATA_DIR))
        if os.path.exists(db_path):
            db_size_mb = round(os.path.getsize(db_path) / (1024 * 1024), 2)
    except OSError as e:
        logger.debug(f"[Diagnostics] Impossible d'estimer la taille de la base SQLite: {e}")

    if db_session:
        try:
            from app.models import Account, Transaction, GlobalConfig
            account_count = db_session.query(Account).count()
            tx_count = db_session.query(Transaction).count()
            if tx_count < 100:
                tx_count_range = "< 100"
            elif tx_count < 1000:
                tx_count_range = "100 - 1,000"
            elif tx_count < 10000:
                tx_count_range = "1,000 - 10,000"
            else:
                tx_count_range = "> 10,000"

            from app.services.budget_service import is_org_mode as _org_mode_active
            if _org_mode_active(db_session):
                is_org_mode = True

            ai_cfg = db_session.query(GlobalConfig).filter(GlobalConfig.key == "enable_ai").first()
            if ai_cfg and ai_cfg.value == "true":
                is_ai_enabled = True

            from app.models import BankConnection
            conn_count = db_session.query(BankConnection).count()
            if conn_count > 0:
                is_bank_sync_enabled = True
        except Exception as e:
            logger.warning(f"[Diagnostics] Erreur lors de la collecte des métriques DB: {e}")

    return {
        "app_version": app_version,
        "execution_mode": exec_mode,
        "os_name": platform.system(),
        "os_release": platform.release(),
        "os_version": platform.version(),
        "architecture": platform.machine(),
        "python_version": platform.python_version(),
        "sqlite_version": sqlite3.sqlite_version,
        "database_size_mb": db_size_mb,
        "account_count": account_count,
        "transaction_volume": tx_count_range,
        "features": {
            "ai_ollama": is_ai_enabled,
            "bank_sync_woob": is_bank_sync_enabled,
            "woob_installed": woob_available,
            "woob_version": woob_version,
            "org_mode": is_org_mode
        }
    }


def get_diagnostic_report(db_session=None) -> Dict[str, Any]:
    """Produces the complete sanitized diagnostic report payload."""
    system_info = get_system_diagnostics(db_session)

    # Bank connections and sync states
    bank_connections: List[Dict[str, Any]] = []
    recent_alerts: List[Dict[str, Any]] = []

    if db_session:
        try:
            from app.models import BankConnection
            conns = db_session.query(BankConnection).order_by(BankConnection.id.asc()).all()
            for c in conns:
                bank_connections.append({
                    "id": c.id,
                    "label": sanitize_text(c.label),
                    "backend": c.backend,
                    "is_active": bool(c.is_active),
                    "last_sync_status": c.last_sync_status,
                    "last_sync_at": c.last_sync_at.strftime("%Y-%m-%d %H:%M:%S UTC") if c.last_sync_at else None,
                    "last_error": sanitize_text(c.last_error) if c.last_error else None
                })
        except Exception:
            pass

        try:
            from app.models import Notification
            notifs = (
                db_session.query(Notification)
                .filter(
                    (Notification.type.like("%error%")) |
                    (Notification.title.like("%Échec%")) |
                    (Notification.title.like("%Erreur%"))
                )
                .order_by(Notification.created_at.desc())
                .limit(10)
                .all()
            )
            # Le nom donné à une connexion peut être celui d'une personne : le module de la banque suffit
            names = sorted(((c.label, c.backend) for c in db_session.query(BankConnection).all() if c.label), key=lambda x: -len(x[0]))

            def without_names(text: str) -> str:
                for name, backend in names:
                    text = text.replace(name, f"[{backend}]")
                return sanitize_text(text)

            def without_old_name(n, text: str) -> str:
                # Connexion renommée ou supprimée depuis : son nom d'alors est gardé avec l'alerte
                try:
                    old = json.loads(n.link_data or "{}").get("conn_label")
                except (ValueError, AttributeError):
                    old = None
                return without_names(text.replace(old, "[connexion]") if old else text)
            for n in notifs:
                recent_alerts.append({
                    "id": n.id,
                    "type": n.type,
                    "title": without_old_name(n, n.title or ""),
                    "content": without_old_name(n, n.content or ""),
                    "is_read": bool(n.is_read),
                    "created_at": n.created_at.strftime("%Y-%m-%d %H:%M:%S UTC") if n.created_at else None
                })
        except Exception:
            pass
    
    # Sanitize logs before returning
    sanitized_logs: List[Dict[str, Any]] = []
    for log in _visible_entries(LOG_BUFFER):
        sanitized_logs.append({
            "timestamp": log.get("timestamp"),
            "level": log.get("level"),
            "logger": log.get("logger"),
            "message": sanitize_text(log.get("message", ""))
        })

    bank_sync_logs = [
        {**log, "message": sanitize_text(log.get("message", ""))}
        for log in _visible_entries(BANK_SYNC_BUFFER)
    ]

    # Sanitize exceptions before returning
    sanitized_exceptions: List[Dict[str, Any]] = []
    for exc in _visible_entries(EXCEPTION_BUFFER):
        sanitized_exceptions.append({
            "timestamp": exc.get("timestamp"),
            "type": exc.get("type"),
            "message": sanitize_text(exc.get("message", "")),
            "context": sanitize_text(exc.get("context", "")),
            "traceback": sanitize_text(exc.get("traceback", ""))
        })

    return {
        "system_info": system_info,
        "bank_connections": bank_connections,
        "recent_alerts": recent_alerts,
        "recent_logs": sanitized_logs,
        "bank_sync_logs": bank_sync_logs,
        "recent_exceptions": sanitized_exceptions,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
    }


def clear_diagnostic_buffers():
    """Clears the log and exception entries of the current profile (and those without a profile)."""
    from app.profile_manager import get_active_profile
    active_id = get_active_profile()["id"]
    for buffer in (LOG_BUFFER, EXCEPTION_BUFFER, BANK_SYNC_BUFFER):
        kept = [e for e in list(buffer) if e.get("profile_id") not in (None, active_id)]
        buffer.clear()
        buffer.extend(kept)
