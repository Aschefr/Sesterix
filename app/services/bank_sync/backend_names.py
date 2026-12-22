"""
OmniBank-Local — Nom des connexions dans woob.

woob range la session d'une banque (cookies, appareil de confiance 2FA) dans woob_storage.json sous le nom de la
connexion. Chaque profil numérote ses connexions à partir de 1 : sans le profil dans le nom, deux profils clients de la
même banque partageraient la même session. Les sessions enregistrées sous l'ancien nom sont reprises une fois, seulement
quand un seul profil a cette connexion ; sinon elles sont oubliées et la banque redemande une validation.
"""

import logging
import re
from typing import Optional

logger = logging.getLogger(__name__)

_LEGACY_NAME = re.compile(r"^conn_(\d+)_(.+)$")


def backend_instance_name(profile_id: str, connection_id: int, backend: str) -> str:
    return f"{profile_id}_conn_{connection_id}_{backend}"


def hand_over_backend_state(storage, test_name: str, connection_name: Optional[str]) -> bool:
    """Range la session d'un test de connexion sous le nom de la connexion, puis oublie le test.

    Le relevé suivant reprend ainsi la session que l'utilisateur vient de valider sur son téléphone, au lieu
    d'en redemander une. Sans nom de connexion (test raté), la session du test est seulement oubliée.
    """
    backends = getattr(getattr(storage, "config", None), "values", {}).get("backends")
    if not isinstance(backends, dict) or test_name not in backends:
        return False
    state = backends.pop(test_name)
    handed = bool(connection_name and state)
    if handed:
        backends[connection_name] = state
        logger.info(f"[BankSync] Session du test de connexion reprise par '{connection_name}'")
    storage.config.save()
    return handed


def forget_backend_states(profile_id: str, connection_id: Optional[int] = None) -> None:
    """Oublie la session bancaire d'une connexion supprimée, ou toutes celles du profil : SQLite redonne le même
    numéro à la connexion suivante, qui l'aurait reprise."""
    try:
        from app.services.bank_sync.woob_adapter import get_woob_storage
        storage = get_woob_storage()
        backends = getattr(getattr(storage, "config", None), "values", {}).get("backends")
        if not isinstance(backends, dict):
            return
        prefix = f"{profile_id}_conn_" + (f"{connection_id}_" if connection_id is not None else "")
        names = [name for name in backends if name.startswith(prefix)]
        for name in names:
            backends.pop(name)
        if names:
            storage.config.save()
    except Exception as e:
        logger.warning(f"[BankSync] Session bancaire non oubliée ({type(e).__name__})")


def migrate_legacy_backend_states(storage) -> None:
    """Renomme les sessions « conn_<id>_<banque> » vers le nom qui porte leur profil."""
    backends = getattr(getattr(storage, "config", None), "values", {}).get("backends") or {}
    legacy = {name: m for name in backends if (m := _LEGACY_NAME.match(name))}
    if not legacy:
        return
    owners = _connection_owners()
    if owners is None:  # une base illisible : rien n'est touché, nouvel essai au prochain démarrage
        return
    for name, m in legacy.items():
        state = backends.pop(name)
        profiles = owners.get((int(m.group(1)), m.group(2)), [])
        if len(profiles) == 1:
            new_name = backend_instance_name(profiles[0], int(m.group(1)), m.group(2))
            backends.setdefault(new_name, state)
            logger.info(f"[BankSync] Session bancaire '{name}' reprise sous '{new_name}'")
        else:
            logger.info(f"[BankSync] Session bancaire '{name}' oubliée ({len(profiles)} profils possibles)")
    storage.config.save()


def _connection_owners() -> Optional[dict]:
    """(id de connexion, banque) -> profils qui ont cette connexion."""
    from sqlalchemy.orm import sessionmaker

    from app.database import get_engine
    from app.models import BankConnection
    from app.profile_manager import load_profiles_data

    owners: dict = {}
    for prof in load_profiles_data().get("profiles", []):
        pid = prof["id"]
        try:
            db = sessionmaker(bind=get_engine(pid))()
            try:
                rows = db.query(BankConnection.id, BankConnection.backend).all()
            finally:
                db.close()
        except Exception as e:
            logger.warning(f"[BankSync] Sessions bancaires non reprises : base du profil '{pid}' illisible ({e})")
            return None
        for conn_id, backend in rows:
            owners.setdefault((conn_id, backend), []).append(pid)
    return owners
