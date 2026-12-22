"""
app/profile_manager.py — Gestionnaire central de profils maîtres.
Gère profiles.json, la création/suppression de profils, le switch et les codes PIN.
"""
import functools
import gc
import glob
import os
import json
import re
import threading
import uuid
import secrets
import hashlib
import shutil
import logging
from typing import Dict, Any, List, Optional
from datetime import datetime

from app.database import DATA_DIR
from app.app_paths import DB_FILE, LEGACY_DB_FILE, default_db_file

logger = logging.getLogger(__name__)

PROFILES_FILE = os.path.join(DATA_DIR, "profiles.json")
PROFILES_DIR = os.path.join(DATA_DIR, "profiles")

# Un identifiant sert de nom de dossier : jamais « .. », de séparateur ni de majuscule (Windows les confond)
_PROFILE_ID_RX = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")
_ASIDE_PREFIX = ".supprime_"  # jamais un identifiant de profil
_LOCK = threading.RLock()


class ProfileNotFoundError(LookupError):
    """Le profil demandé n'existe pas (ou plus)."""
    def __init__(self, profile_id):
        super().__init__(f"Profil introuvable: {profile_id}")
        self.profile_id = profile_id


def _locked(fn):
    """Lecture-modification-écriture de profiles.json par un seul thread à la fois."""
    @functools.wraps(fn)
    def run(*args, **kwargs):
        with _LOCK:
            return fn(*args, **kwargs)
    return run


def is_valid_profile_id(profile_id) -> bool:
    return isinstance(profile_id, str) and bool(_PROFILE_ID_RX.fullmatch(profile_id))


def profile_paths(profile: dict) -> tuple:
    """(base, pièces jointes), relatifs à DATA_DIR. Déduits de l'identifiant : les chemins écrits dans
    profiles.json (sauvegarde restaurée) ne doivent jamais désigner les fichiers d'un autre profil."""
    pid = profile.get("id")
    if not is_valid_profile_id(pid):
        raise ProfileNotFoundError(pid)
    own = f"profiles/{pid}/"

    def folder_of(stored) -> tuple:
        folder, _, name = (stored or "").replace("\\", "/").rpartition("/")
        if pid != "default":
            return own, name
        # Le profil d'origine est à la racine, ou dans son propre dossier sur certaines installations
        return (own if folder + "/" == own else ""), name

    db_folder, name = folder_of(profile.get("db_path"))
    if name not in (DB_FILE, LEGACY_DB_FILE):
        name = default_db_file(os.path.join(DATA_DIR, db_folder))
    return db_folder + name, folder_of(profile.get("uploads_dir"))[0] + "uploads"

DEFAULT_PROFILE = {
    "id": "default",
    "name": "Mon Profil",
    "color": "#e7b24f",
    "icon": "👤",
    "currency": "EUR",
    "pay_cycle_day": 28,
    "date_format": "DD/MM/YYYY",
    "created_at": datetime.now().isoformat(),
    "db_path": DB_FILE,  # remplacé par default_profile() : une base existante garde son nom
    "uploads_dir": "uploads",
    "pin_hash": None,
    "pin_salt": None,
}


def default_profile() -> dict:
    """Profil par défaut, avec la base déjà présente dans le dossier (ancien nom omnibank.db) ou le nouveau nom."""
    return {**DEFAULT_PROFILE, "db_path": default_db_file(DATA_DIR)}


@_locked
def ensure_profiles_initialized() -> dict:
    """Initialise profiles.json s'il n'existe pas déjà (migration transparente)."""
    os.makedirs(PROFILES_DIR, exist_ok=True)
    if not os.path.isfile(PROFILES_FILE):
        logger.info("[ProfileManager] Initialisation initiale de profiles.json avec le profil par défaut.")
        data = {
            "active_profile_id": "default",
            "profiles": [default_profile()]
        }
        _save_profiles_data(data)
        return data
    data = load_profiles_data()
    # Garantir que les dossiers de chaque profil existent
    for p in data.get("profiles", []):
        if p.get("id") != "default":
            p_dir = os.path.join(PROFILES_DIR, p["id"])
            os.makedirs(os.path.join(p_dir, "uploads"), exist_ok=True)
    return data


@_locked
def load_profiles_data() -> dict:
    """Lit profiles.json (avec fallback si fichier corrompu)."""
    if not os.path.isfile(PROFILES_FILE):
        return ensure_profiles_initialized()
    try:
        data = _read_profiles_file(PROFILES_FILE)
    except (ValueError, OSError) as e:
        # Jamais de profil par défaut à la place : il n'aurait plus les PIN
        logger.error(f"[ProfileManager] Erreur de lecture de profiles.json: {e}. Reprise de la copie de secours.")
        data = _read_profiles_file(f"{PROFILES_FILE}.bak")
        _save_profiles_data(data)

    # Ensure defaults for existing profiles
    modified = False
    for p in data.get("profiles", []):
        if "icon" not in p: p["icon"] = "👤"; modified = True
        if "currency" not in p: p["currency"] = "EUR"; modified = True
        if "pay_cycle_day" not in p: p["pay_cycle_day"] = 28; modified = True
        if "date_format" not in p: p["date_format"] = "DD/MM/YYYY"; modified = True

    if modified:
        _save_profiles_data(data)

    return data


def _read_profiles_file(path: str) -> dict:
    import time
    for attempt in range(4):
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
            break
        except (ValueError, OSError):
            if attempt == 3:
                raise
            time.sleep(0.05)
    if not isinstance(data, dict) or "active_profile_id" not in data or not data.get("profiles"):
        raise ValueError("Format invalide de profiles.json")
    return data


def sync_profile_metadata_from_db(db_session=None) -> dict:
    """
    Synchronise les métadonnées du profil actif (pay_cycle_day, currency, date_format)
    depuis la table GlobalConfig de la base SQLite active (ex: après restauration de backup).
    """
    active = get_active_profile()
    if not active:
        return active

    from app.models import GlobalConfig
    from app.database import get_db

    should_close = False
    if db_session is None:
        try:
            db_gen = get_db()
            db_session = next(db_gen)
            should_close = True
        except Exception:
            return active

    try:
        updated_fields = {}
        conf_day = db_session.query(GlobalConfig).filter(GlobalConfig.key == "base_pay_day").first()
        if conf_day and conf_day.value:
            try:
                p_day = int(conf_day.value)
                if p_day > 0 and active.get("pay_cycle_day") != p_day:
                    updated_fields["pay_cycle_day"] = p_day
            except Exception:
                pass

        conf_curr = db_session.query(GlobalConfig).filter(GlobalConfig.key == "base_currency").first()
        if conf_curr and conf_curr.value:
            curr = conf_curr.value.upper().strip()
            if curr and active.get("currency") != curr:
                updated_fields["currency"] = curr

        conf_fmt = db_session.query(GlobalConfig).filter(GlobalConfig.key == "date_format").first()
        if conf_fmt and conf_fmt.value:
            fmt = conf_fmt.value.strip()
            if fmt and active.get("date_format") != fmt:
                updated_fields["date_format"] = fmt

        if updated_fields:
            return update_profile(active["id"], **updated_fields)
    except Exception as e:
        logger.warning(f"[ProfileManager] Failed to sync profile metadata from DB: {e}")
    finally:
        if should_close and db_session:
            db_session.close()

    return active


@_locked
def _save_profiles_data(data: dict):
    """Écrit profiles.json de manière atomique, puis sa copie de secours."""
    text = json.dumps(data, ensure_ascii=False, indent=2)
    _write_atomic(PROFILES_FILE, text)
    try:
        _write_atomic(f"{PROFILES_FILE}.bak", text)
    except OSError as e:
        logger.warning(f"[ProfileManager] Copie de secours de profiles.json impossible: {e}")


def _write_atomic(path: str, text: str):
    import time
    tmp_path = f"{path}.{uuid.uuid4().hex}.tmp"
    try:
        with open(tmp_path, "w", encoding="utf-8") as f:
            f.write(text)
        for attempt in range(10):
            try:
                os.replace(tmp_path, path)
                return
            except OSError:
                if attempt == 9:
                    raise
                time.sleep(0.05)
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)


def get_active_profile() -> dict:
    """Retourne le profil de la requête ou de la tâche en cours (app.request_profile),
    sinon le profil par défaut du serveur. Un profil nommé mais supprimé entre-temps est une erreur :
    se replier sur le profil par défaut contournerait son PIN."""
    from app.request_profile import current_profile_id
    data = load_profiles_data()
    scoped_id = current_profile_id()
    if scoped_id:
        scoped = next((p for p in data.get("profiles", []) if p["id"] == scoped_id), None)
        if not scoped:
            raise ProfileNotFoundError(scoped_id)
        return scoped
    return _default_profile(data)


def get_default_profile() -> dict:
    """Profil par défaut du serveur (profiles.json) : celui des clients qui ne nomment pas le leur."""
    return _default_profile(load_profiles_data())


def get_profile(profile_id: str) -> Optional[dict]:
    return next((p for p in load_profiles_data().get("profiles", []) if p["id"] == profile_id), None)


def profile_exists(profile_id: str) -> bool:
    return any(p["id"] == profile_id for p in load_profiles_data().get("profiles", []))


def _default_profile(data: dict) -> dict:
    active_id = data.get("active_profile_id", "default")
    for p in data.get("profiles", []):
        if p["id"] == active_id:
            return p
    # Fallback sur le premier profil ou default
    if data.get("profiles"):
        return data["profiles"][0]
    return default_profile()


@_locked
def set_active_profile(profile_id: str) -> dict:
    """Définit le profil actif par son ID."""
    data = load_profiles_data()
    found = None
    for p in data.get("profiles", []):
        if p["id"] == profile_id:
            found = p
            break
    if not found:
        raise ValueError(f"Profil introuvable: {profile_id}")
    
    data["active_profile_id"] = profile_id
    _save_profiles_data(data)
    logger.info(f"[ProfileManager] Profil actif modifié: {found['name']} ({profile_id})")
    return found


def create_profile(
    name: str,
    color: str = "#e7b24f",
    icon: str = "👤",
    currency: str = "EUR",
    pay_cycle_day: int = 28,
    date_format: str = "DD/MM/YYYY"
) -> dict:
    """Crée un nouveau profil avec son propre dossier de données."""
    profile_id = f"p_{uuid.uuid4().hex[:8]}"
    
    profile_rel_dir = os.path.join("profiles", profile_id)
    profile_abs_dir = os.path.join(DATA_DIR, profile_rel_dir)
    uploads_abs_dir = os.path.join(profile_abs_dir, "uploads")
    os.makedirs(uploads_abs_dir, exist_ok=True)

    db_rel_path = os.path.join(profile_rel_dir, DB_FILE).replace("\\", "/")
    uploads_rel_path = os.path.join(profile_rel_dir, "uploads").replace("\\", "/")

    new_profile = {
        "id": profile_id,
        "name": name.strip(),
        "color": color or "#e7b24f",
        "icon": icon or "👤",
        "currency": currency or "EUR",
        "pay_cycle_day": int(pay_cycle_day) if pay_cycle_day else 28,
        "date_format": date_format or "DD/MM/YYYY",
        "created_at": datetime.now().isoformat(),
        "db_path": db_rel_path,
        "uploads_dir": uploads_rel_path,
        "pin_hash": None,
        "pin_salt": None,
    }

    with _LOCK:
        data = load_profiles_data()
        data["profiles"].append(new_profile)
        _save_profiles_data(data)

    # Initialisation de la DB SQLite du nouveau profil
    from app.database import get_engine
    from app.init_data import init_db
    new_engine = get_engine(profile_id)
    init_db(target_engine=new_engine)

    logger.info(f"[ProfileManager] Nouveau profil créé: {name} ({profile_id})")
    return new_profile


@_locked
def update_profile(
    profile_id: str,
    name: Optional[str] = None,
    color: Optional[str] = None,
    icon: Optional[str] = None,
    currency: Optional[str] = None,
    pay_cycle_day: Optional[int] = None,
    date_format: Optional[str] = None
) -> dict:
    """Modifie les paramètres d'un profil."""
    data = load_profiles_data()
    target = None
    for p in data["profiles"]:
        if p["id"] == profile_id:
            target = p
            break
    if not target:
        raise ValueError(f"Profil introuvable: {profile_id}")

    if name is not None and name.strip():
        target["name"] = name.strip()
    if color is not None and color.strip():
        target["color"] = color.strip()
    if icon is not None and icon.strip():
        target["icon"] = icon.strip()
    if currency is not None and currency.strip():
        target["currency"] = currency.strip()
    if pay_cycle_day is not None and int(pay_cycle_day) > 0:
        target["pay_cycle_day"] = int(pay_cycle_day)
    if date_format is not None and date_format.strip():
        target["date_format"] = date_format.strip()

    _save_profiles_data(data)
    logger.info(f"[ProfileManager] Profil mis à jour: {target['name']} ({profile_id})")
    return target


@_locked
def delete_profile(profile_id: str) -> str:
    """Supprime un profil et toutes ses données physiques (DB et uploads). Retourne l'ID du profil actif réaffecté."""
    if profile_id == "default":
        raise ValueError("Impossible de supprimer le profil par défaut.")
    if not is_valid_profile_id(profile_id):
        raise ValueError(f"Identifiant de profil invalide: {profile_id}")

    data = load_profiles_data()
    target_idx = None
    target_profile = None
    for idx, p in enumerate(data["profiles"]):
        if p["id"] == profile_id:
            target_idx = idx
            target_profile = p
            break

    if target_idx is None or not target_profile:
        raise ValueError(f"Profil introuvable: {profile_id}")

    # Si on supprime le profil actif, réaffecter sur le profil par défaut ou un autre profil existant
    is_active = (data.get("active_profile_id") == profile_id)
    fallback_id = "default"
    if is_active:
        remaining = [p for p in data["profiles"] if p["id"] != profile_id]
        if remaining:
            fallback_id = remaining[0]["id"]

    from app.database import get_engine
    from app.init_data import init_db
    if not set_profile_folder_aside(profile_id):
        raise ValueError("Ce profil est encore utilisé (relevé en cours ou autre appareil) : rien n'a été supprimé. "
                         "Réessayez dans un instant.")

    if is_active:
        data["active_profile_id"] = fallback_id
    if has_pin(target_profile):
        # Ses anciennes sauvegardes en clair (faites avant son PIN) restent refusées aux autres profils
        data["deleted_protected_ids"] = sorted({*data.get("deleted_protected_ids", []), profile_id})

    from app.services.restore_points import delete_points
    delete_points(profile_id)
    forget_profile_memory(profile_id)

    data["profiles"].pop(target_idx)
    _save_profiles_data(data)
    logger.info(f"[ProfileManager] Profil {profile_id} supprimé de profiles.json. Profil actif réaffecté: {fallback_id}")

    if is_active:
        # Initialiser la DB du profil réaffecté
        new_engine = get_engine(fallback_id)
        init_db(target_engine=new_engine)

    return fallback_id


def set_profile_folder_aside(profile_id: str) -> bool:
    """Retire d'un coup le dossier d'un profil (Windows refuse tant qu'un fichier est ouvert), puis l'efface.
    False : le dossier est resté entier à sa place."""
    import time
    from app.database import dispose_engine
    folder = os.path.join(PROFILES_DIR, profile_id)
    aside = os.path.join(PROFILES_DIR, f"{_ASIDE_PREFIX}{profile_id}.{uuid.uuid4().hex[:8]}")
    dispose_engine(profile_id)
    for attempt in range(10):
        if not os.path.isdir(folder):
            return True
        try:
            os.rename(folder, aside)
            break
        except OSError as e:
            if attempt == 9:
                logger.error(f"[ProfileManager] Dossier du profil {profile_id} encore utilisé: {type(e).__name__}")
                return False
            time.sleep(0.2)
            dispose_engine(profile_id)
            gc.collect()  # une connexion prise pendant la fermeture reste ouverte jusque-là
    shutil.rmtree(aside, ignore_errors=True)
    return True


def clean_folders_set_aside() -> None:
    """Au démarrage : efface ce qui restait des profils supprimés et d'une restauration interrompue."""
    for parent, prefix in ((PROFILES_DIR, _ASIDE_PREFIX), (DATA_DIR, ".restauration_")):
        if os.path.isdir(parent):
            for name in os.listdir(parent):
                if name.startswith(prefix):
                    shutil.rmtree(os.path.join(parent, name), ignore_errors=True)
    from app.services.incoming_database import PREVIOUS, READY
    for folder in (DATA_DIR, os.path.join(PROFILES_DIR, "*")):
        for leftover in (READY, PREVIOUS, ".restauration"):
            for path in glob.glob(os.path.join(folder, "*.db" + leftover)):
                try:
                    os.remove(path)
                except OSError:
                    pass


def forget_profile_memory(profile_id: str, bank_session: bool = True, pin_sessions: bool = True) -> None:
    """Oublie ce que le serveur garde en mémoire d'un profil supprimé ou restauré : coffre, relevés, sessions."""
    from app.services import pin_session
    from app.services.bank_sync import pending_store
    from app.services.credential_vault import VaultSessionManager
    VaultSessionManager.lock_session(profile_id=profile_id)
    pending_store._PENDING_SYNC_DATA.pop(profile_id, None)
    pending_store._LAST_STATEMENT_SNAPSHOTS.pop(profile_id, None)
    if pin_sessions:
        pin_session.revoke_profile(profile_id)
    if bank_session:
        from app.services.bank_sync.backend_names import forget_backend_states
        forget_backend_states(profile_id)


def _profile_or_active(profile_id: Optional[str]) -> dict:
    if not profile_id:
        return get_active_profile()
    found = get_profile(profile_id)
    if not found:
        raise ProfileNotFoundError(profile_id)
    return found


def _contained(rel_path: str) -> str:
    from app.database import stays_in_data_dir
    full_path = os.path.normpath(os.path.join(DATA_DIR, rel_path))
    if not stays_in_data_dir(full_path, DATA_DIR):
        raise PermissionError(f"Le dossier partagé contient un lien vers un autre dossier : {rel_path}")
    return full_path


def get_profile_db_path(profile_id: Optional[str] = None) -> str:
    """Retourne le chemin absolu du fichier SQLite pour un profil."""
    return _contained(profile_paths(_profile_or_active(profile_id))[0])


def get_profile_uploads_dir(profile_id: Optional[str] = None) -> str:
    """Retourne le chemin absolu du dossier d'uploads pour un profil."""
    full_path = _contained(profile_paths(_profile_or_active(profile_id))[1])
    os.makedirs(full_path, exist_ok=True)
    return full_path


def _hash_pin(pin: str, salt_hex: str) -> str:
    """Génère un hash PBKDF2 HMAC SHA-256 pour un PIN."""
    salt = bytes.fromhex(salt_hex)
    return hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), salt, 100000).hex()


_RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def _normalize_recovery_code(code: str) -> str:
    return "".join(c for c in (code or "").upper() if c.isalnum())


def _generate_recovery_code() -> str:
    raw = "".join(secrets.choice(_RECOVERY_ALPHABET) for _ in range(16))
    return "-".join(raw[i:i + 4] for i in range(0, 16, 4))


def has_pin(profile: Optional[dict]) -> bool:
    return bool(profile and profile.get("pin_hash"))


def other_protected_profiles() -> List[dict]:
    """Profils à PIN autres que celui de la requête (dont le PIN n'a donc pas été vérifié)."""
    active_id = get_active_profile()["id"]
    return [p for p in load_profiles_data().get("profiles", []) if p["id"] != active_id and has_pin(p)]


def ensure_no_other_protected_profile(only_ids=None):
    """Archives globales en clair : téléchargement refusé si un autre profil (parmi only_ids) a un PIN,
    ou en avait un quand il a été supprimé."""
    from fastapi import HTTPException
    others = [p["name"] for p in other_protected_profiles() if only_ids is None or p["id"] in only_ids]
    others += [f"profil supprimé {pid}" for pid in load_profiles_data().get("deleted_protected_ids", [])
               if only_ids is not None and pid in only_ids]
    if others:
        raise HTTPException(
            status_code=403,
            detail="Sauvegarde globale indisponible : d'autres profils sont protégés par un code PIN "
                   f"({', '.join(others)}). Utilisez la sauvegarde de chaque profil.",
        )


def get_backup_key_entry(profile: Optional[dict]) -> Optional[dict]:
    """Clé de chiffrement des sauvegardes en vigueur pour un profil protégé (None sinon)."""
    if not profile or not has_pin(profile):
        return None
    key_id = profile.get("backup_key_id")
    return next((k for k in profile.get("backup_keys") or [] if k["id"] == key_id), None)


def _renew_backup_key(target: dict, old_secret: Optional[str], pin: str, code: str):
    """Nouvelle clé pour les prochaines sauvegardes : qui connaissait l'ancien PIN ou l'ancien code ne les lira pas.
    Les clés précédentes sont ré-emballées avec les nouveaux secrets, pour relire les anciennes sauvegardes."""
    from app.services import backup_crypto
    keys = target.setdefault("backup_keys", [])
    if old_secret:
        for key in keys:
            raw = backup_crypto.unwrap_entry(key, old_secret)
            if raw:
                backup_crypto.rewrap_entry(key, raw, pin=pin, recovery_code=code)
    entry = backup_crypto.new_key_entry(pin, code)
    keys.append(entry)
    target["backup_key_id"] = entry["id"]


def _set_recovery_hash(target: dict, code: str):
    salt_hex = secrets.token_hex(16)
    target["recovery_salt"] = salt_hex
    target["recovery_hash"] = _hash_pin(_normalize_recovery_code(code), salt_hex)


@_locked
def regenerate_recovery_code(profile_id: str, current_pin: Optional[str] = None) -> str:
    """Génère un nouveau code de récupération (remplace l'ancien) et le retourne en clair.

    Avec le PIN courant, la clé des sauvegardes est aussi renouvelée (voir _renew_backup_key)."""
    data = load_profiles_data()
    target = next((p for p in data["profiles"] if p["id"] == profile_id), None)
    if not target:
        raise ValueError(f"Profil introuvable: {profile_id}")

    code = _generate_recovery_code()
    _set_recovery_hash(target, code)
    if current_pin:
        _renew_backup_key(target, current_pin, current_pin, code)
    _save_profiles_data(data)
    return code


@_locked
def ensure_backup_key(profile_id: str, pin: str):
    """Migration : crée la clé des sauvegardes d'un profil protégé avant cette fonctionnalité.
    Appelé après un déverrouillage réussi (seul moment où le PIN est connu)."""
    from app.services import backup_crypto
    data = load_profiles_data()
    target = next((p for p in data["profiles"] if p["id"] == profile_id), None)
    if not target or not has_pin(target) or get_backup_key_entry(target):
        return
    entry = backup_crypto.new_key_entry(pin, None)
    target.setdefault("backup_keys", []).append(entry)
    target["backup_key_id"] = entry["id"]
    _save_profiles_data(data)
    logger.info(f"[ProfileManager] Clé de sauvegarde créée pour le profil {profile_id}.")


def verify_recovery_code(profile_id: str, code: str) -> bool:
    data = load_profiles_data()
    target = next((p for p in data["profiles"] if p["id"] == profile_id), None)
    if not target or not target.get("recovery_hash") or not target.get("recovery_salt"):
        return False
    input_hash = _hash_pin(_normalize_recovery_code(code), target["recovery_salt"])
    return secrets.compare_digest(input_hash, target["recovery_hash"])


@_locked
def set_pin(profile_id: str, pin: str, unlock_secret: Optional[str] = None) -> str:
    """Définit ou modifie le code PIN d'un profil. Retourne un nouveau code de récupération.

    unlock_secret (ancien PIN ou code de récupération) garde les anciennes sauvegardes lisibles avec
    le nouveau PIN. Sans lui, elles restent attachées aux anciens secrets."""
    if not pin or len(pin) < 4:
        raise ValueError("Le code PIN doit comporter au moins 4 caractères.")

    data = load_profiles_data()
    target = next((p for p in data["profiles"] if p["id"] == profile_id), None)
    if not target:
        raise ValueError(f"Profil introuvable: {profile_id}")

    salt_hex = secrets.token_hex(16)
    target["pin_salt"] = salt_hex
    target["pin_hash"] = _hash_pin(pin, salt_hex)

    code = _generate_recovery_code()
    _set_recovery_hash(target, code)
    _renew_backup_key(target, unlock_secret, pin, code)

    _save_profiles_data(data)
    logger.info(f"[ProfileManager] Code PIN mis à jour pour le profil {profile_id}.")
    return code


def verify_pin(profile_id: str, pin: str) -> bool:
    """Vérifie si le code PIN fourni est correct pour le profil."""
    data = load_profiles_data()
    target = next((p for p in data["profiles"] if p["id"] == profile_id), None)
    if not target:
        return False

    if not target.get("pin_hash") or not target.get("pin_salt"):
        return True  # Pas de PIN configuré

    input_hash = _hash_pin(pin, target["pin_salt"])
    return secrets.compare_digest(input_hash, target["pin_hash"])


@_locked
def clear_pin(profile_id: str):
    """Supprime la protection PIN d'un profil."""
    data = load_profiles_data()
    target = next((p for p in data["profiles"] if p["id"] == profile_id), None)
    if not target:
        raise ValueError(f"Profil introuvable: {profile_id}")

    target["pin_hash"] = None
    target["pin_salt"] = None
    target["recovery_hash"] = None
    target["recovery_salt"] = None
    # Les clés restent (emballées par les anciens secrets) pour relire les anciennes sauvegardes.
    target["backup_key_id"] = None
    _save_profiles_data(data)
    logger.info(f"[ProfileManager] Code PIN réinitialisé pour le profil {profile_id}.")
