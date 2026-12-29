"""
OmniBank-Local — Moteur d'Exécution et d'Orchestration des Relevés Bancaires Automatiques (Auto Sync).
Gère l'exécution silencieuse en tâche de fond (thread-safe, anti-collision),
le filet anti-boucle des relevés automatiques, la détection 2FA et l'émission
de notifications in-app enrichies.
"""

from app.app_paths import env
import json
import logging
import os
import threading
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from sqlalchemy.orm import Session

from app.models import BankConnection, Notification
from app.services.bank_sync_service import BankSyncService
from app.services.bank_sync.label_refine import note_deferred_batch, start_label_refinement
from app.services.credential_vault import VaultSessionManager
from app.services.bank_sync.pending_store import (
    _PENDING_SYNC_DATA,
    _get_config_value,
    _resolve_profile_id,
    _set_config_value,
    save_pending_sync_data,
)

logger = logging.getLogger(__name__)

TRIGGER_SOURCE_LABELS = {
    "vault_unlock": "au déverrouillage du coffre",
    "scheduled": "planification automatique",
    "manual": "action manuelle",
    "test": "test automatisé"
}

# Filet de sécurité entre deux tentatives automatiques, jamais sur demande explicite. Ce qui décide d'un
# relevé, c'est due_connections() ; ce délai évite seulement de se reconnecter à la banque en boucle si
# un plantage empêchait d'enregistrer la date du relevé (risque de blocage du compte).
AUTO_SYNC_COOLDOWN_SECONDS = 15 * 60

_ACTIVE_BACKGROUND_THREADS: Dict[str, threading.Thread] = {}
# Avancement du relevé en cours par profil : {"total": int, "done": int, "current": str, "current_started": float}
_SYNC_PROGRESS: Dict[str, Dict[str, Any]] = {}
_SLOT_LOCK = threading.Lock()


class InteractiveStatement:
    """Relevé avec fenêtre (code SMS, validation) : il occupe la même place que celui en arrière-plan, un seul à la fois."""

    def __init__(self, profile_id: str, label: str):
        self.profile_id, self.label = profile_id, label
        self.thread: Optional[threading.Thread] = None
        self._lock = threading.Lock()
        self._stage = "reading"
        self._awaits_code = False  # la banque attend un code, que seule la fenêtre peut donner
        self._closed = False

    def start(self, thread: threading.Thread) -> bool:
        """False : un relevé est déjà en cours pour ce profil, rien n'est lancé."""
        self.thread = thread
        if not _start_in_slot(self.profile_id, thread, interactive=self):
            return False
        _SYNC_PROGRESS[self.profile_id] = {"total": 1, "done": 0, "current": self.label, "current_started": time.time(), "phase": "connect"}
        return True

    def begin_filing(self) -> bool:
        """Avant d'écrire les opérations. False si la fenêtre a été fermée : la lecture est abandonnée."""
        with self._lock:
            if self._stage == "dropped":
                return False
            self._stage = "filing"
            return True

    def awaits_code(self, waiting: bool) -> None:
        """Code demandé alors que la fenêtre est déjà fermée : personne ne le donnera, le relevé est abandonné."""
        with self._lock:
            self._awaits_code = waiting
            drop = waiting and self._closed and self._stage == "reading"
        if drop:
            self.close_window(cancelled=True)

    @property
    def dropped(self) -> bool:
        with self._lock:
            return self._stage == "dropped"

    def close_window(self, cancelled: bool) -> None:
        """Fenêtre fermée. Annulé, ou code encore attendu : le relevé est abandonné et la place rendue.
        Sinon (page rechargée, téléphone passé sur l'appli de la banque pour valider, réseau coupé) il continue comme
        un relevé en arrière-plan : l'abandonner ferait redemander un code ou une validation."""
        with self._lock:
            self._closed = True
            drop = self._stage == "reading" and (cancelled or self._awaits_code)
            if drop:
                self._stage = "dropped"
        with _SLOT_LOCK:
            if _INTERACTIVE.get(self.profile_id) is self:
                _INTERACTIVE.pop(self.profile_id, None)
            if drop and _ACTIVE_BACKGROUND_THREADS.get(self.profile_id) is self.thread:
                _ACTIVE_BACKGROUND_THREADS.pop(self.profile_id, None)


_INTERACTIVE: Dict[str, InteractiveStatement] = {}


def _start_in_slot(profile_id: str, thread: threading.Thread, interactive: Optional[InteractiveStatement] = None) -> bool:
    with _SLOT_LOCK:
        running = _ACTIVE_BACKGROUND_THREADS.get(profile_id)
        if running and running.is_alive():
            return False
        thread.start()
        _ACTIVE_BACKGROUND_THREADS[profile_id] = thread
        _INTERACTIVE.pop(profile_id, None)
        if interactive:
            _INTERACTIVE[profile_id] = interactive
        return True


def is_interactive_statement_running(profile_id: Optional[str] = None) -> bool:
    """Le relevé en cours a-t-il sa propre fenêtre ? Les autres écrans n'ont alors pas à le suivre."""
    pid = _resolve_profile_id(profile_id)
    return pid in _INTERACTIVE and is_background_sync_running(pid)


def get_auto_sync_cooldown_status(db: Session, profile_id: Optional[str] = None) -> Dict[str, Any]:
    """Retourne l'état du filet anti-boucle des relevés automatiques pour un profil donné."""
    pid = _resolve_profile_id(profile_id)
    last_attempt_str = _get_config_value(db, "last_auto_sync_attempt", "")
    if not last_attempt_str:
        return {
            "cooldown_active": False,
            "last_attempt_iso": None,
            "elapsed_seconds": None,
            "remaining_seconds": 0
        }
    try:
        last_attempt = datetime.fromisoformat(last_attempt_str)
        if last_attempt.tzinfo is None:
            last_attempt = last_attempt.replace(tzinfo=timezone.utc)
        now = datetime.now(timezone.utc)
        elapsed = int((now - last_attempt).total_seconds())
        remaining = max(0, AUTO_SYNC_COOLDOWN_SECONDS - elapsed)
        return {
            "cooldown_active": remaining > 0,
            "last_attempt_iso": last_attempt_str,
            "elapsed_seconds": elapsed,
            "remaining_seconds": remaining
        }
    except Exception as e:
        logger.warning(f"[BankAutoSync] Erreur parsing last_auto_sync_attempt ('{last_attempt_str}'): {e}")
        return {
            "cooldown_active": False,
            "last_attempt_iso": None,
            "elapsed_seconds": None,
            "remaining_seconds": 0
        }


def _has_linked_accounts(conn: BankConnection) -> bool:
    return bool(conn.account_mapping) and conn.account_mapping.strip() not in ("", "{}", "null")


def due_connections(db: Session) -> List[BankConnection]:
    """Connexions pour lesquelles un relevé est nécessaire : associées à des comptes, et jamais
    relevées ou relevées depuis plus longtemps que l'intervalle choisi. Une tentative en échec compte
    (last_sync_at est posé) : une banque en panne n'est pas réessayée avant l'intervalle."""
    interval_hours = int(_get_config_value(db, "bank_auto_sync_interval_hours", "24") or 24)
    now = datetime.now(timezone.utc)
    due = []
    for conn in db.query(BankConnection).filter(BankConnection.is_active == True).all():
        if not _has_linked_accounts(conn):
            continue
        last_sync = conn.last_sync_at
        if last_sync is None:
            due.append(conn)
            continue
        if last_sync.tzinfo is None:
            last_sync = last_sync.replace(tzinfo=timezone.utc)
        if (now - last_sync).total_seconds() >= interval_hours * 3600:
            due.append(conn)
    return due


def is_background_sync_running(profile_id: Optional[str] = None) -> bool:
    """Retourne True si un relevé en arrière-plan est actuellement en cours d'exécution."""
    pid = _resolve_profile_id(profile_id)
    t = _ACTIVE_BACKGROUND_THREADS.get(pid)
    return bool(t and t.is_alive())


def _set_sync_phase(profile_id: str, phase: str, account: Optional[str] = None) -> None:
    """Étape affichée sur le bouton ; sans effet hors d'un relevé suivi (relevé planifié connexion par connexion)."""
    prog = _SYNC_PROGRESS.get(profile_id)
    if prog:
        prog.update(phase=phase, account=account)


def get_background_sync_progress(profile_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """Avancement réel du relevé en arrière-plan (None si aucun relevé en cours)."""
    pid = _resolve_profile_id(profile_id)
    prog = _SYNC_PROGRESS.get(pid)
    if not prog or not is_background_sync_running(pid):
        return None
    started = prog.get("current_started")
    return {
        "total": prog["total"],
        "done": prog["done"],
        "current": prog.get("current"),
        "phase": prog.get("phase"),
        "account": prog.get("account"),
        "current_elapsed": round(time.time() - started, 1) if started else 0.0,
    }


def file_statement(db: Session, conn: BankConnection, preview: Dict[str, Any], pid: str, trigger_source: str) -> None:
    """Suite d'un relevé lu : classement par l'Auto-Pilote, sas, notification et état de la connexion."""
    from app.services.autopilot_service import process_incoming_batch
    _set_sync_phase(pid, "classify")
    _t_proc = time.time()
    auto_res = process_incoming_batch(db, conn.id, preview, profile_id=pid)
    if preview.get("ai_deferred") and any(
        tx.get("smart_ai_deferred") for acc in preview.get("accounts", []) for tx in acc.get("transactions", [])
    ):
        note_deferred_batch(pid, conn.id, auto_res.get("batch_id"))
    logger.info(f"[BankAutoSync] '{conn.label}' : traitement Auto-Pilote {time.time() - _t_proc:.1f}s")

    # Calculer le nombre de correspondances (confirmées / en attente) et nouvelles lignes
    matches = 0
    coming_matches = 0
    new_txs = 0
    auto_reconciled = auto_res.get("auto_reconciled", 0)
    auto_committed = auto_res.get("auto_committed", 0)
    needs_review = auto_res.get("needs_review", 0)

    # Le sas ne garde que les lignes que l'Auto-Pilote n'a pas traitées. S'il a tout traité, le sas est vidé :
    # le relevé brut ne doit alors pas être recompté comme s'il restait tout à faire.
    pending_entry = _PENDING_SYNC_DATA.get(pid, {}).get(conn.id, {})
    if not pending_entry and auto_res.get("status") != "completed":
        pending_entry = preview
    for acc in pending_entry.get("accounts", []):
        for tx in acc.get("transactions", []):
            if tx.get("is_reconciled") and not tx.get("already_reconciled") and tx.get("matched_db_id"):
                if tx.get("is_coming"):
                    coming_matches += 1
                else:
                    matches += 1
            elif tx.get("is_coming") and not tx.get("is_reconciled") and not tx.get("is_dismissed") and not tx.get("is_auto_dismissed") and not tx.get("_excluded"):
                coming_matches += 1
            elif not tx.get("is_reconciled") and not tx.get("is_dismissed") and not tx.get("is_auto_dismissed") and not tx.get("_excluded"):
                new_txs += 1

    # Récupérer l'état de l'Auto-Pilote et les indicateurs du lot ingéré
    from app.services.autopilot_service import is_autopilot_enabled
    ap_active = is_autopilot_enabled(db)
    is_manual = (trigger_source == "manual")

    promoted_recurrences = auto_res.get("promoted_recurrences", 0)

    # Notification seulement s'il y a du neuf ou quelque chose à faire : nouvelles opérations (à classer ou
    # enregistrées par l'Auto-Pilote), opérations à rapprocher ou à vérifier. Un relevé qui ne fait que pointer
    # des prévisions attendues reste silencieux. Échec et double authentification sont notifiés plus bas.
    worth_notifying = (new_txs + auto_committed + matches + needs_review) > 0

    # Créer une notification in-app adaptée au contexte :
    # - Si l'Auto-Pilote est actif en tâche de fond (trigger non manuel) : notification orientée Auto-Pilote.
    # - Si relevé manuel ou Auto-Pilote désactivé : notification de relevé bancaire classique.
    if ap_active and not is_manual:
        if worth_notifying:
            ap_msg = []
            if auto_reconciled == 1:
                ap_msg.append("1 opération auto-rapprochée")
            elif auto_reconciled > 1:
                ap_msg.append(f"{auto_reconciled} opérations auto-rapprochées")

            if auto_committed == 1:
                ap_msg.append("1 écriture enregistrée")
            elif auto_committed > 1:
                ap_msg.append(f"{auto_committed} écritures enregistrées")

            if promoted_recurrences == 1:
                ap_msg.append("1 récurrence détectée")
            elif promoted_recurrences > 1:
                ap_msg.append(f"{promoted_recurrences} récurrences détectées")

            if matches == 1:
                ap_msg.append("1 opération à rapprocher")
            elif matches > 1:
                ap_msg.append(f"{matches} opérations à rapprocher")

            if needs_review == 1:
                ap_msg.append("1 opération à vérifier")
            elif needs_review > 1:
                ap_msg.append(f"{needs_review} opérations à vérifier")

            if coming_matches == 1:
                ap_msg.append("1 opération en attente")
            elif coming_matches > 1:
                ap_msg.append(f"{coming_matches} opérations en attente")

            if new_txs == 1:
                ap_msg.append("1 opération à classer")
            elif new_txs > 1:
                ap_msg.append(f"{new_txs} opérations à classer")

            full_content = f"{conn.label} : " + ", ".join(ap_msg) + "."
            has_pending = (matches > 0 or new_txs > 0 or needs_review > 0)
            # Mode silencieux strict : si l'Auto-Pilote a agi de manière 100% autonome (aucune action manuelle requise),
            # la notification est enregistrée comme déjà lue (is_read=True) afin d'éviter d'allumer le badge rouge de la cloche.
            notif = Notification(
                type="autopilot",
                title=f"🤖 Auto-Pilote : {conn.label}",
                content=full_content,
                link_data=json.dumps({
                    "view": "autopilot",
                    "action": "open_pending" if (has_pending or auto_reconciled > 0 or auto_committed > 0) else "open_feed",
                    "conn_id": conn.id,
                    "conn_label": conn.label,
                    "auto_reconciled": auto_reconciled,
                    "auto_committed": auto_committed,
                    "promoted": promoted_recurrences,
                    "matches": matches,
                    "coming": coming_matches,
                    "new_txs": new_txs,
                    "needs_review": needs_review,
                    "batch_id": auto_res.get("batch_id")  # compteur mis à jour après le passage de l'IA
                }),
                is_read=not has_pending,
                created_at=datetime.now(timezone.utc)
            )
            db.add(notif)
        else:
            logger.info(f"[BankAutoSync] Auto-Pilote actif : rien de neuf ni à faire pour '{conn.label}' (aucune notification).")
    else:
        # Mode standard ou relevé déclenché manuellement : notification bancaire classique
        if worth_notifying:
            notif_msg = []
            if auto_reconciled == 1:
                notif_msg.append("🤖 1 opération rapprochée automatiquement")
            elif auto_reconciled > 1:
                notif_msg.append(f"🤖 {auto_reconciled} opérations rapprochées automatiquement")
            if auto_committed == 1:
                notif_msg.append("🤖 1 opération enregistrée automatiquement")
            elif auto_committed > 1:
                notif_msg.append(f"🤖 {auto_committed} opérations enregistrées automatiquement")
            if matches == 1:
                notif_msg.append("1 opération à rapprocher")
            elif matches > 1:
                notif_msg.append(f"{matches} opérations à rapprocher")
            if needs_review == 1:
                notif_msg.append("1 opération à vérifier")
            elif needs_review > 1:
                notif_msg.append(f"{needs_review} opérations à vérifier")
            if coming_matches == 1:
                notif_msg.append("1 opération en attente")
            elif coming_matches > 1:
                notif_msg.append(f"{coming_matches} opérations en attente")
            if new_txs == 1:
                notif_msg.append("1 nouvelle opération")
            elif new_txs > 1:
                notif_msg.append(f"{new_txs} nouvelles opérations")

            full_content = f"{conn.label} : " + ", ".join(notif_msg) + "."
            notif = Notification(
                type="bank_sync",
                title=f"🏦 Synchronisation {conn.label}",
                content=full_content,
                link_data=json.dumps({
                    "view": "accounts",
                    "action": "open_pending",
                    "conn_id": conn.id,
                    "conn_label": conn.label,
                    "matches": matches,
                    "coming": coming_matches,
                    "new_txs": new_txs,
                    "needs_review": needs_review,
                    "batch_id": auto_res.get("batch_id")  # compteur mis à jour après le passage de l'IA
                }),
                is_read=False,
                created_at=datetime.now(timezone.utc)
            )
            db.add(notif)
        else:
            logger.info(f"[BankAutoSync] Rien de neuf ni à faire pour '{conn.label}' : relevé silencieux (aucune notification).")
    # Alerte Garde-fou d'empreinte historique
    suspicious_accs = [
        acc.get("account_name", f"Compte #{acc.get('account_id')}")
        for acc in (preview.get("accounts", []) if preview else [])
        if acc.get("is_suspicious_statement")
    ]
    if suspicious_accs:
        acc_list_str = ", ".join(suspicious_accs)
        notif_guard = Notification(
            type="bank_sync",
            title=f"🛡️ Garde-fou activé : {conn.label}",
            content=f"Relevé suspect détecté pour {acc_list_str} : aucune opération ne correspond à l'historique en base. Écritures automatiques bloquées par sécurité.",
            link_data=json.dumps({
                "view": "bank_sync",
                "action": "open_pending",
                "conn_id": conn.id,
                "conn_label": conn.label,
                "suspicious_guard": True
            }),
            is_read=False,
            created_at=datetime.now(timezone.utc)
        )
        db.add(notif_guard)

    from app.services.bank_sync.incomplete_history import report_incomplete_history
    report_incomplete_history(db, conn, preview)

    conn.last_sync_at = datetime.now(timezone.utc)
    conn.last_sync_status = "auto_checked"
    conn.last_sync_count = auto_reconciled + auto_committed + matches + new_txs
    conn.last_error = None
    # Archiver automatiquement les notifications d'erreur précédentes pour cette connexion
    db.query(Notification).filter(
        Notification.type == "bank_sync_error",
        Notification.link_data.like(f'%"conn_id": {conn.id}%')
    ).update({"is_read": True, "is_archived": True}, synchronize_session=False)
    db.commit()
    logger.info(
        f"[BankAutoSync] Relevé terminé pour '{conn.label}' : {auto_reconciled} rapprochées et {auto_committed} enregistrées "
        f"automatiquement, {matches} à rapprocher, {needs_review} à vérifier, {new_txs} nouvelles à classer, "
        f"{coming_matches} en attente (profil={pid})"
    )


def execute_auto_sync_for_connection(
    db: Session,
    conn: BankConnection,
    master_password: str,
    profile_id: Optional[str] = None,
    trigger_source: str = "scheduled"
) -> Optional[Dict[str, Any]]:
    """Exécute un relevé silencieux en tâche de fond pour une connexion donnée."""
    pid = _resolve_profile_id(profile_id)
    trigger_desc = TRIGGER_SOURCE_LABELS.get(trigger_source, trigger_source)
    logger.info(f"[BankAutoSync] Lancement du relevé auto ({trigger_desc}) pour '{conn.label}' (id={conn.id}, profil={pid})")

    def _on_fetch_event(event: str, data: Dict[str, Any]) -> None:
        if event == "progress" and data.get("step") == "sync_account":
            _set_sync_phase(pid, "account", data.get("account"))
        elif event == "progress" and data.get("step") == "approval":
            _set_sync_phase(pid, "approval")

    try:
        _t_fetch = time.time()
        preview = BankSyncService.fetch_preview_transactions(
            db=db,
            connection=conn,
            master_password=master_password,
            since_days=30,
            event_callback=_on_fetch_event,
            defer_ai=True,
            catch_up=True,
            wait_in_background=True
        )
        logger.info(f"[BankAutoSync] '{conn.label}' : récupération {time.time() - _t_fetch:.1f}s")
        file_statement(db, conn, preview, pid, trigger_source)
        return preview
    except Exception as e:
        from app.services.bank_sync_service import clean_error_message

        raw_err = str(e)
        err_msg = clean_error_message(e)
        err_lower = raw_err.lower()
        exc_type = type(e).__name__
        is_2fa = (
            exc_type in ("NeedInteractiveFor2FA", "AppValidation")
            or "2fa" in err_lower
            or "authentification interactive" in err_lower
            or "authentification mobile" in err_lower
            or "validation mobile" in err_lower
            or "sca" in err_lower
            or "needinteractive" in err_lower
            or "appvalidation" in err_lower
        )

        if is_2fa:
            logger.info(f"[BankAutoSync] Authentification 2FA requise par la banque pour '{conn.label}' (profil={pid})")
            conn.last_sync_status = "2fa_required"
            conn.last_error = "Authentification 2FA requise par votre banque (validation sur smartphone)."
            conn.last_sync_at = datetime.now(timezone.utc)

            trigger_desc = TRIGGER_SOURCE_LABELS.get(trigger_source, trigger_source)
            notif_content = (
                f"Votre banque ({conn.label}) requiert une validation 2FA sur votre smartphone "
                f"pour synchroniser vos comptes (déclenché par : {trigger_desc})."
            )
            link_dict = {
                "view": "accounts",
                "action": "bank_sync_2fa",
                "conn_id": conn.id,
                "conn_label": conn.label,
                "trigger_source": trigger_source
            }

            # Notification informative 2FA avec dédoublonnage intelligent
            try:
                existing_2fa = db.query(Notification).filter(
                    Notification.type == "bank_sync_2fa",
                    Notification.is_read == False,
                    Notification.is_archived == False,
                    Notification.link_data.like(f'%"conn_id": {conn.id}%')
                ).first()

                if existing_2fa:
                    existing_2fa.content = notif_content
                    existing_2fa.created_at = datetime.now(timezone.utc)
                    existing_2fa.link_data = json.dumps(link_dict)
                else:
                    notif = Notification(
                        type="bank_sync_2fa",
                        title=f"🔐 Validation 2FA requise : {conn.label}",
                        content=notif_content,
                        link_data=json.dumps(link_dict),
                        is_read=False,
                        created_at=datetime.now(timezone.utc)
                    )
                    db.add(notif)
            except Exception as notif_err:
                logger.warning(f"[BankAutoSync] Erreur création notification 2FA : {notif_err}")
        else:
            from app.services.diagnostic_service import record_backend_exception

            logger.warning(f"[BankAutoSync] Échec du relevé auto pour '{conn.label}' (profil={pid}) : {raw_err}")
            record_backend_exception(e, context=f"BankScheduler relevé auto '{conn.label}' ({conn.backend})")

            conn.last_sync_status = "auto_error"
            conn.last_error = err_msg
            conn.last_sync_at = datetime.now(timezone.utc)

            trigger_desc = TRIGGER_SOURCE_LABELS.get(trigger_source, trigger_source)
            notif_content = f"Erreur lors du relevé bancaire de {conn.label} (déclenché par : {trigger_desc}) : {err_msg}"
            is_vault_err = any(k in err_lower for k in ("mot de passe", "password", "coffre", "vault", "identifiant", "verrouill"))
            link_dict = {
                "view": "accounts",
                "action": "unlock_vault" if is_vault_err else "bank_sync_error",
                "conn_id": conn.id,
                "conn_label": conn.label,
                "error": err_msg,
                "trigger_source": trigger_source
            }

            # Créer ou mettre à jour la notification in-app d'erreur (dédoublonnage intelligent)
            try:
                existing_err = db.query(Notification).filter(
                    Notification.type == "bank_sync_error",
                    Notification.is_read == False,
                    Notification.is_archived == False,
                    Notification.link_data.like(f'%"conn_id": {conn.id}%')
                ).first()

                if existing_err:
                    existing_err.content = notif_content
                    existing_err.created_at = datetime.now(timezone.utc)
                    existing_err.link_data = json.dumps(link_dict)
                else:
                    notif = Notification(
                        type="bank_sync_error",
                        title=f"⚠️ Échec relevé {conn.label}",
                        content=notif_content,
                        link_data=json.dumps(link_dict),
                        is_read=False,
                        created_at=datetime.now(timezone.utc)
                    )
                    db.add(notif)
            except Exception as notif_err:
                logger.warning(f"[BankAutoSync] Erreur création notification d'échec : {notif_err}")

        db.commit()
        return None


def trigger_manual_auto_sync(
    master_password: Optional[str] = None,
    vault_token: Optional[str] = None,
    profile_id: Optional[str] = None,
    force: bool = False,
    db: Optional[Session] = None,
    trigger_source: str = "manual",
    device_only: bool = False
) -> Dict[str, Any]:
    """
    Déclenche un relevé en arrière-plan pour un profil.
    force=True (demande explicite, « Relever en ligne ») : toutes les connexions actives, sans condition.
    force=False (déverrouillage, planificateur) : uniquement les connexions où c'est nécessaire, voir
    due_connections() ; sinon rien ne part et le dernier relevé enregistré reste la référence.
    device_only=True (demande faite depuis un appareil) : il faut le mot de passe maître ou le jeton de cet
    appareil ; un coffre ouvert depuis un autre appareil ne suffit pas.
    """
    pid = _resolve_profile_id(profile_id)

    pw = master_password or (VaultSessionManager.get_password(vault_token, profile_id=pid) if vault_token else None)
    if not pw and not device_only:
        pw = VaultSessionManager.get_password(profile_id=pid)
    if not pw:
        if device_only and VaultSessionManager.is_unlocked(profile_id=pid):
            return {
                "ok": False,
                "detail": "Coffre-fort verrouillé sur cet appareil. Saisissez le mot de passe maître pour lancer le relevé."
            }
        return {
            "ok": False,
            "detail": "Coffre-fort verrouillé. Veuillez d'abord déverrouiller le coffre pour lancer le relevé."
        }

    # Isolation tests : en environnement pytest, neutraliser avant accès DB / thread réel
    if os.environ.get("PYTEST_CURRENT_TEST") and not env("ENABLE_TEST_BACKGROUND_SYNC"):
        logger.info(f"[BankAutoSync] Environnement pytest actif : relevé d'arrière-plan neutralisé pour éviter la pollution.")
        return {
            "ok": True,
            "test_mode": True,
            "cooldown_active": False,
            "message": "Mode test actif : thread d'arrière-plan neutralisé."
        }

    from app.database import get_engine
    from sqlalchemy.orm import sessionmaker
    engine = get_engine(pid)
    SessionProf = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    # 1. Vérifier qu'il existe des connexions actives pour ce profil
    db_check = db or SessionProf()
    conn_ids = None
    try:
        active_conns = db_check.query(BankConnection).filter(BankConnection.is_active == True).all()
        if not active_conns:
            return {
                "ok": False,
                "detail": "Aucune connexion bancaire active pour ce profil."
            }

        conn_ids = [c.id for c in active_conns if _has_linked_accounts(c)]
        if not conn_ids:
            return {
                "ok": False,
                "detail": "Aucun compte n'est encore associé à votre banque : cliquez sur « Associer » pour choisir les comptes à suivre."
            }

        # 2. Sans demande explicite : seulement si un relevé est nécessaire
        if not force:
            conn_ids = [c.id for c in due_connections(db_check)]
            if not conn_ids:
                return {
                    "ok": True,
                    "nothing_due": True,
                    "cooldown_active": False,
                    "message": "Aucun relevé nécessaire : le dernier relevé reste valable."
                }
            cooldown = get_auto_sync_cooldown_status(db_check, pid)
            if cooldown.get("cooldown_active"):
                remaining = cooldown.get("remaining_seconds", 0)
                rem_min = remaining // 60
                logger.info(f"[BankAutoSync] Tentative automatique trop rapprochée de la précédente (reste {rem_min} min, profil={pid})")
                return {
                    "ok": True,
                    "nothing_due": True,
                    "cooldown_active": True,
                    "remaining_seconds": remaining,
                    "elapsed_seconds": cooldown.get("elapsed_seconds"),
                    "message": f"Nouvelle tentative automatique possible dans {rem_min} min."
                }
    finally:
        if not db:
            db_check.close()

    # 3. Verrou anti-concurrence : empêcher deux threads de relevé simultanés sur le même profil
    active_t = _ACTIVE_BACKGROUND_THREADS.get(pid)
    if active_t and active_t.is_alive():
        logger.info(f"[BankAutoSync] Relevé déjà en cours d'exécution pour le profil '{pid}', nouvel appel concurrent ignoré.")
        return {
            "ok": True,
            "already_running": True,
            "cooldown_active": False,
            "message": "Un relevé automatique est déjà en cours d'exécution pour ce profil."
        }

    # Mettre à jour immédiatement last_auto_sync_attempt pour bloquer tout appel concurrent
    now_iso = datetime.now(timezone.utc).isoformat()
    db_init = db or SessionProf()
    try:
        _set_config_value(db_init, "last_auto_sync_attempt", now_iso)
    finally:
        if not db:
            db_init.close()

    def _worker():
        import time
        worker_db = SessionProf()
        try:
            conn_query = worker_db.query(BankConnection).filter(BankConnection.is_active == True)
            if conn_ids is not None:
                conn_query = conn_query.filter(BankConnection.id.in_(conn_ids))
            active_conns = conn_query.all()
            logger.info(f"[BankAutoSync] Relevé en arrière-plan démarré pour {len(active_conns)} connexion(s) (profil={pid}, force={force}, source={trigger_source})")
            _SYNC_PROGRESS[pid] = {"total": len(active_conns), "done": 0, "current": None, "current_started": None}
            for idx, conn in enumerate(active_conns):
                _SYNC_PROGRESS[pid].update(current=conn.label, current_started=time.time(), phase="connect", account=None)
                t0 = time.time()
                execute_auto_sync_for_connection(worker_db, conn, pw, profile_id=pid, trigger_source=trigger_source)
                logger.info(f"[BankAutoSync] '{conn.label}' traitée en {time.time() - t0:.1f}s")
                _SYNC_PROGRESS[pid]["done"] = idx + 1
                # Pause de courtoisie entre deux connexions uniquement (inutile après la dernière)
                if idx < len(active_conns) - 1:
                    time.sleep(2)
        except Exception as e:
            logger.error(f"[BankAutoSync] Erreur lors du relevé d'arrière-plan (profil={pid}): {e}")
        finally:
            worker_db.close()
            # Démarré avant la fin de ce fil : le navigateur ne voit jamais de creux entre le relevé et l'analyse
            start_label_refinement(pid)

    from app.request_profile import bind_profile
    t = threading.Thread(target=bind_profile(_worker, pid), daemon=True)
    if not _start_in_slot(pid, t):
        return {
            "ok": True,
            "already_running": True,
            "cooldown_active": False,
            "message": "Un relevé automatique est déjà en cours d'exécution pour ce profil."
        }

    return {
        "ok": True,
        "cooldown_active": False,
        "message": "Relevé automatique en arrière-plan démarré avec succès."
    }
