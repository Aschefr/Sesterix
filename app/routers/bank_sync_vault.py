"""
OmniBank-Local — API Router pour le Coffre-fort Bancaire & Paramètres Auto-Sync.
Gère le déverrouillage sécurisé en mémoire (PBKDF2/Fernet), le statut de session,
le verrouillage, la réinitialisation du coffre et la configuration de la synchronisation automatique.
"""

import logging
from typing import Any, Dict, Optional
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import BankConnection, GlobalConfig, Notification
from app.profile_manager import get_active_profile
from app.schemas.bank_sync_schemas import VaultStatusOut, VaultUnlockRequest
from app.services import phone_access
from app.services.attempt_limiter import human_wait
from app.services.credential_vault import CredentialVault, VaultSessionManager, unlock_attempts

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/bank-sync", tags=["bank-sync"])


def _vault_token(
    header_token: Optional[str] = Header(None, alias="X-OmniBank-Vault-Token"),
    token: Optional[str] = Query(None, deprecated=True),
) -> Optional[str]:
    """Jeton du coffre, en en-tête pour qu'il n'apparaisse pas dans les journaux d'accès.
    Le paramètre d'URL ne sert plus qu'aux applications mobiles pas encore mises à jour."""
    return header_token or token


def check_typed_master_password(db: Session, password: str, profile_id: str,
                                 wrong_status: int = 401, wrong_detail: str = "Mot de passe maître incorrect"):
    """Vérifie un mot de passe maître saisi, avec la limite d'essais du profil.

    Le test porte sur la première connexion qui a des identifiants, même désactivée : sinon une connexion
    désactivée laissait ouvrir le coffre avec n'importe quel mot de passe. Sans identifiants, rien à vérifier."""
    with unlock_attempts.one_at_a_time(profile_id):
        wait = unlock_attempts.retry_after_seconds(profile_id)
        if wait:
            raise HTTPException(status_code=429, detail=f"Trop d'essais incorrects. Réessayez dans {human_wait(wait)}.",
                                headers={"Retry-After": str(wait)})
        for conn in db.query(BankConnection).order_by(BankConnection.id).all():
            if CredentialVault.has_credentials(db, conn.id):
                if CredentialVault.retrieve_credentials(db, conn.id, password) is None:
                    unlock_attempts.record_failure(profile_id)
                    raise HTTPException(status_code=wrong_status, detail=wrong_detail)
                break
        unlock_attempts.clear(profile_id)


SECRETS_REFUSED_CODE = "secrets_need_the_pc"


def refuse_secrets_from_phone(request: Request) -> None:
    """Le mot de passe maître et les identifiants bancaires ne passent jamais en clair sur le Wi-Fi :
    depuis un téléphone de l'accès Wi-Fi (HTTP simple), la saisie se fait sur le PC."""
    if phone_access.secrets_refused(request.client.host if request.client else None):
        raise HTTPException(status_code=403, detail={
            "code": SECRETS_REFUSED_CODE,
            "message": "Depuis le téléphone, la connexion n'est pas chiffrée : le mot de passe maître et les "
                       "identifiants bancaires se saisissent sur le PC où Sesterix est installé.",
        })


@router.post("/vault/unlock", response_model=Dict[str, Any])
def unlock_vault(req: VaultUnlockRequest, request: Request, db: Session = Depends(get_db)):
    """
    Déverrouille le coffre-fort en mémoire pour X jours pour le profil actif.
    Valide le mot de passe maître sur les connexions existantes.
    """
    refuse_secrets_from_phone(request)
    active_pid = get_active_profile().get("id", "default")
    connections = db.query(BankConnection).filter(BankConnection.is_active == True).all()

    check_typed_master_password(db, req.master_password, active_pid)

    token = VaultSessionManager.create_session(req.master_password, req.remember_days or 7, profile_id=active_pid)
    status = VaultSessionManager.get_status(token, profile_id=active_pid)

    # Quand le déverrouillage réussit, purger en base les erreurs obsolètes liées au mot de passe/coffre
    for conn in connections:
        if conn.last_error and ("mot de passe" in conn.last_error.lower() or "coffre" in conn.last_error.lower()):
            conn.last_error = None
            if conn.last_sync_status in ("auto_error", "error"):
                conn.last_sync_status = "idle"

    from app.services.bank_sync_scheduler import _get_config_value, trigger_manual_auto_sync

    db.query(Notification).filter(
        Notification.type == "bank_sync_error",
        (Notification.content.like("%mot de passe%") | Notification.content.like("%coffre%"))
    ).update({"is_read": True, "is_archived": True}, synchronize_session=False)
    db.commit()

    # Au déverrouillage : un relevé seulement si les relevés automatiques sont activés et qu'il est nécessaire,
    # sinon le dernier reste valable. (L'ancienne case « Synchro au déverrouillage » doublait ce réglage.)
    reactive_sync = None
    auto_sync_on = _get_config_value(db, "bank_auto_sync_enabled", "false").lower() == "true"
    if getattr(req, "skip_reactive_sync", False) or not auto_sync_on:
        reactive_sync = {"ok": True, "skipped_passive_mode": True}
    elif connections:
        reactive_sync = trigger_manual_auto_sync(
            master_password=req.master_password,
            vault_token=token,
            profile_id=active_pid,
            force=False,
            db=db,
            trigger_source="vault_unlock"
        )

    return {
        "ok": True,
        "vault_token": token,
        "reactive_sync": reactive_sync,
        **status
    }


@router.get("/vault/status", response_model=VaultStatusOut)
def get_vault_status(request: Request, token: Optional[str] = Depends(_vault_token)):
    """Retourne l'état actuel de déverrouillage du coffre-fort pour le profil actif."""
    active_pid = get_active_profile().get("id", "default")
    status = VaultSessionManager.get_status(token, profile_id=active_pid)
    client = request.client.host if request.client else None
    return VaultStatusOut(
        **status,
        secrets_on_pc_only=phone_access.secrets_refused(client),
        secrets_over_http=phone_access.secrets_over_http_warning(
            client, request.url.scheme, request.headers.get("user-agent")),
    )


@router.post("/vault/lock")
def lock_vault(token: Optional[str] = Depends(_vault_token)):
    """Verrouille immédiatement le coffre-fort du profil actif (purge de la mémoire vive)."""
    active_pid = get_active_profile().get("id", "default")
    # Toutes les sessions du profil : celle d'un autre appareil gardait le mot de passe maître en mémoire
    VaultSessionManager.lock_session(profile_id=active_pid)
    return {"ok": True, "message": "Coffre-fort verrouillé avec succès."}


@router.post("/vault/reset")
def reset_vault(db: Session = Depends(get_db)):
    """
    Réinitialise complètement le coffre-fort pour le profil actif.
    Purge la session en mémoire vive, supprime toutes les connexions bancaires et leurs clés chiffrées associées.
    """
    from app.services.bank_sync_scheduler import clear_pending_sync_for_connection
    active_pid = get_active_profile().get("id", "default")
    
    # 1. Verrouiller et purger la session en mémoire vive
    VaultSessionManager.lock_session(profile_id=active_pid)
    
    # 2. Supprimer toutes les connexions bancaires et leurs sas d'attente
    connections = db.query(BankConnection).all()
    deleted_count = len(connections)
    for conn in connections:
        CredentialVault.delete_credentials(db, conn.id)
        clear_pending_sync_for_connection(db, conn.id)
        db.delete(conn)

    from app.services.bank_sync.backend_names import forget_backend_states
    from app.services.bank_sync.pending_store import forget_last_statement
    forget_last_statement(db, profile_id=active_pid)
    forget_backend_states(active_pid)

    # 3. Purger les clés globales résiduelles du coffre
    db.query(GlobalConfig).filter(GlobalConfig.key.like("bank_vault_%")).delete(synchronize_session=False)
    db.commit()

    logger.info(f"[Vault] Coffre-fort réinitialisé pour le profil '{active_pid}' ({deleted_count} connexions supprimées)")
    return {
        "ok": True,
        "message": "Coffre-fort réinitialisé avec succès.",
        "deleted_connections": deleted_count
    }


@router.get("/settings/auto-sync")
def get_auto_sync_settings(db: Session = Depends(get_db)):
    """Retourne la configuration du relevé bancaire automatique."""
    from app.services.bank_sync_scheduler import _get_config_value, get_auto_sync_cooldown_status
    active_pid = get_active_profile().get("id", "default")
    enabled = _get_config_value(db, "bank_auto_sync_enabled", "false").lower() == "true"
    interval = int(_get_config_value(db, "bank_auto_sync_interval_hours", "24") or 24)
    cooldown_info = get_auto_sync_cooldown_status(db, active_pid)
    return {
        "enabled": enabled,
        "interval_hours": interval,
        "vault_unlocked": VaultSessionManager.is_unlocked(profile_id=active_pid),
        **cooldown_info
    }


@router.post("/settings/auto-sync")
def update_auto_sync_settings(data: Dict[str, Any], db: Session = Depends(get_db)):
    """Met à jour les paramètres de synchronisation automatique."""
    from app.services.bank_sync_scheduler import _set_config_value
    if "enabled" in data:
        _set_config_value(db, "bank_auto_sync_enabled", "true" if data["enabled"] else "false")
    if "interval_hours" in data:
        _set_config_value(db, "bank_auto_sync_interval_hours", str(int(data["interval_hours"])))
    return {"ok": True}


@router.post("/trigger-auto-sync")
def run_manual_auto_sync(request: Request, data: Optional[Dict[str, Any]] = None, db: Session = Depends(get_db)):
    """Déclenche un relevé automatique en arrière-plan."""
    from app.services.bank_sync_scheduler import trigger_manual_auto_sync
    active_pid = get_active_profile().get("id", "default")
    master_password = data.get("master_password") if data else None
    if master_password:
        refuse_secrets_from_phone(request)
        check_typed_master_password(db, master_password, active_pid)
    vault_token = data.get("vault_token") if data else None
    force = bool(data.get("force", False)) if data else False
    trigger_source = data.get("trigger_source", "manual") if data else "manual"
    # Relevé demandé à la main : seulement depuis un appareil déverrouillé (son jeton ou le mot de passe).
    # Le rappel du planificateur (force=False, « scheduled ») peut s'appuyer sur la session du serveur.
    # Un téléphone associé de l'accès Wi-Fi ne tape jamais le mot de passe (refusé en HTTP) : le coffre ouvert
    # sur le PC lui suffit. Il ne reçoit ni jeton ni secret, seulement le lancement du relevé.
    client = request.client.host if request.client else None
    paired_phone = phone_access.paired_phone(client, request.cookies.get(phone_access.DEVICE_COOKIE))
    device_only = (force or trigger_source == "manual") and not paired_phone
    res = trigger_manual_auto_sync(
        master_password=master_password,
        vault_token=vault_token,
        profile_id=active_pid,
        force=force,
        db=db,
        trigger_source=trigger_source,
        device_only=device_only
    )
    if not res.get("ok"):
        status_code = 401 if "verrouill" in res.get("detail", "").lower() else 400
        raise HTTPException(
            status_code=status_code,
            detail=res.get("detail", "Coffre verrouillé")
        )
    return res


@router.get("/status")
def get_bank_sync_status(profile_id: Optional[str] = None):
    """Retourne le statut d'exécution réel du relevé en arrière-plan."""
    from app.services.bank_sync_scheduler import is_background_sync_running
    active_pid = get_active_profile().get("id", "default")
    is_running = is_background_sync_running(active_pid)
    from app.services.bank_sync.auto_sync import get_background_sync_progress, is_interactive_statement_running
    from app.services.bank_sync.label_refine import is_refining, last_refined_count
    return {
        "is_running": is_running,
        "interactive": is_interactive_statement_running(active_pid),
        "running_tasks": [active_pid] if is_running else [],
        "progress": get_background_sync_progress(active_pid) if is_running else None,
        "refining": is_refining(active_pid),
        "refined_count": last_refined_count(active_pid)
    }
