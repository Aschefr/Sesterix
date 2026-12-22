import os
import sys
import logging
from typing import Dict, Optional
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker, declarative_base, Session
from sqlalchemy.engine import Engine

from app.app_paths import app_dir, env

logger = logging.getLogger(__name__)


def get_data_dir() -> str:
    """Resolve the user data directory.
    - Explicit override via SESTERIX_DATA_DIR / OMNIBANK_DATA_DIR (e.g. for isolated test suites)
    - In production (PyInstaller):
        1. Check %PROGRAMDATA%/Sesterix/.shared_path → custom shared path
        2. Check %PROGRAMDATA%/Sesterix/.shared → %PROGRAMDATA%/Sesterix/
        3. Default: %APPDATA%/Sesterix/
       (installations made under the old name keep their OmniBank folders: app_paths.app_dir)
    - In development: ./data/
    """
    if env('DATA_DIR'):
        base = os.path.abspath(env('DATA_DIR'))
        os.makedirs(base, exist_ok=True)
        return base

    if getattr(sys, 'frozen', False):
        programdata_dir = app_dir(os.environ.get('PROGRAMDATA', ''))
        custom_path_file = os.path.join(programdata_dir, '.shared_path')
        shared_marker = os.path.join(programdata_dir, '.shared')

        try:
            if os.path.isfile(custom_path_file):
                with open(custom_path_file, 'r', encoding='utf-8') as f:
                    custom = f.read().strip()
                if custom and os.path.isdir(custom):
                    base = custom
                    logger.info(f"[SharedMode] Using CUSTOM shared dir: {base}")
                else:
                    base = app_dir(os.environ.get('APPDATA', '.'))
                    logger.warning(f"[SharedMode] Custom path invalid ({custom}), falling back to APPDATA")
            elif os.path.isfile(shared_marker):
                base = programdata_dir
                logger.info(f"[SharedMode] Using PROGRAMDATA shared dir: {base}")
            else:
                base = app_dir(os.environ.get('APPDATA', '.'))
                logger.info(f"[SharedMode] Using local APPDATA dir: {base}")
        except PermissionError as e:
            base = app_dir(os.environ.get('APPDATA', '.'))
            logger.error(f"[SharedMode] Permission denied reading markers: {e}. Falling back to APPDATA.")
        except Exception as e:
            base = app_dir(os.environ.get('APPDATA', '.'))
            logger.error(f"[SharedMode] Error detecting shared mode: {e}. Falling back to APPDATA.")
    else:
        base = os.path.join(os.path.abspath('.'), 'data')
    os.makedirs(base, exist_ok=True)
    return base


DATA_DIR = get_data_dir()

# Dossier désigné par un repère de %PROGRAMDATA% : n'importe quel compte Windows du PC a pu l'écrire
DATA_DIR_FROM_MARKER = (
    getattr(sys, 'frozen', False) and not env('DATA_DIR')
    and os.path.normcase(os.path.abspath(DATA_DIR)) != os.path.normcase(os.path.abspath(app_dir(os.environ.get('APPDATA', '.'))))
)


def stays_in_data_dir(path: str, data_dir: str) -> bool:
    """Faux si un lien du dossier partagé mène ailleurs : posé par un autre compte Windows, il ferait
    lire (et sauvegarder en clair) les données privées de la personne qui ouvre l'application."""
    if not DATA_DIR_FROM_MARKER:
        return True
    base = os.path.normcase(os.path.realpath(data_dir))
    real = os.path.normcase(os.path.realpath(path))
    return real == base or real.startswith(base.rstrip(os.sep) + os.sep)
Base = declarative_base()

_engines: Dict[str, Engine] = {}
_session_factories: Dict[str, sessionmaker] = {}


IS_DOCKER = os.path.exists('/.dockerenv') or os.environ.get('IS_DOCKER') == 'true'


def _configure_sqlite_pragmas(target_engine: Engine):
    """Applique la configuration PRAGMA SQLite optimale sur l'engine."""
    @event.listens_for(target_engine, "connect")
    def set_sqlite_pragma(dbapi_connection, connection_record):
        old_isolation = getattr(dbapi_connection, "isolation_level", None)
        try:
            dbapi_connection.isolation_level = None  # Autocommit mode to prevent PRAGMAs from opening an uncommitted transaction
        except Exception as e:
            logger.debug(f"[DB] Impossible de définir isolation_level=None: {e}")

        cursor = dbapi_connection.cursor()
        try:
            cursor.execute("PRAGMA busy_timeout=30000")
        except Exception as e:
            logger.warning(f"[DB] PRAGMA busy_timeout=30000 échoué: {e}")

        # Mode journal SQLite adapté à l'environnement :
        # - En mode Desktop natif packagé (Tauri / PyInstaller dans %APPDATA%) : WAL pour performances maximales et lectures concurrentes.
        # - Sous Docker (Linux/WSL2 avec montages partagés) et dev partagé : DELETE pour éviter les conflits POSIX / shared-memory (.db-shm).
        explicit_mode = env("JOURNAL_MODE")
        if explicit_mode:
            target_journal_mode = explicit_mode.upper()
        elif getattr(sys, 'frozen', False):
            target_journal_mode = "WAL"
        else:
            target_journal_mode = "DELETE"

        try:
            cursor.execute(f"PRAGMA journal_mode={target_journal_mode}")
        except Exception as e:
            logger.warning(f"[DB] PRAGMA journal_mode={target_journal_mode} failed, falling back: {e}")
            try:
                cursor.execute("PRAGMA journal_mode=DELETE" if target_journal_mode == "WAL" else "PRAGMA journal_mode=MEMORY")
            except Exception as e_fallback:
                logger.error(f"[DB] Échec du repli journal_mode: {e_fallback}")

        try:
            cursor.execute("PRAGMA synchronous=NORMAL")
        except Exception as e:
            logger.warning(f"[DB] PRAGMA synchronous=NORMAL échoué: {e}")

        try:
            cursor.execute("PRAGMA cache_size=-20000")
        except Exception as e:
            logger.warning(f"[DB] PRAGMA cache_size=-20000 échoué: {e}")

        if not IS_DOCKER:
            try:
                cursor.execute("PRAGMA mmap_size=268435456")
            except Exception as e:
                logger.warning(f"[DB] PRAGMA mmap_size=268435456 échoué: {e}")

        try:
            cursor.execute("PRAGMA temp_store=MEMORY")
        except Exception as e:
            logger.warning(f"[DB] PRAGMA temp_store=MEMORY échoué: {e}")

        # Fonction SQL personnalisée pour les recherches permissives (insensibles aux accents et à la casse)
        try:
            import unicodedata
            def _sqlite_unaccent(text):
                if text is None:
                    return ""
                return "".join(c for c in unicodedata.normalize('NFD', str(text)) if unicodedata.category(c) != 'Mn').lower()

            dbapi_connection.create_function("UNACCENT", 1, _sqlite_unaccent)
        except Exception as e:
            logger.warning(f"[DB] Enregistrement de la fonction SQLite UNACCENT échoué: {e}")

        cursor.close()
        try:
            dbapi_connection.isolation_level = old_isolation
        except Exception as e:
            logger.debug(f"[DB] Impossible de restaurer isolation_level: {e}")


def get_engine(profile_id: str = None) -> Engine:
    """Retourne l'engine SQLAlchemy pour un profil (ou le profil actif si None)."""
    if profile_id is None:
        from app.profile_manager import get_active_profile
        profile_id = get_active_profile()["id"]

    if profile_id not in _engines:
        from app.profile_manager import get_profile_db_path
        db_path = get_profile_db_path(profile_id)
        os.makedirs(os.path.dirname(db_path), exist_ok=True)

        url = f"sqlite:///{db_path}"
        eng = create_engine(
            url, connect_args={"check_same_thread": False, "timeout": 30},
            hide_parameters=True,  # une erreur SQL dans le journal ne montre ni libellés ni montants
        )
        _configure_sqlite_pragmas(eng)
        _engines[profile_id] = eng
        _session_factories[profile_id] = sessionmaker(autocommit=False, autoflush=False, bind=eng)

    return _engines[profile_id]


def dispose_engine(profile_id: str):
    """Ferme et vide les connexions d'un engine de profil."""
    if profile_id in _engines:
        try:
            _engines[profile_id].dispose()
        except Exception as e:
            logger.warning(f"[DB] Erreur lors de la fermeture de l'engine {profile_id}: {e}")
        _engines.pop(profile_id, None)
        _session_factories.pop(profile_id, None)


def profile_id_for_session(db) -> Optional[str]:
    """Profil dont la base est derrière cette session (via son engine), ou None si l'engine n'est pas celui
    d'un profil (session de test en mémoire…). Utile aux tâches de fond, qui parcourent tous les profils
    alors que le « profil actif » est celui de l'interface."""
    try:
        bind = db.get_bind()
    except Exception:
        return None
    for pid, eng in _engines.items():
        if eng is bind:
            return pid
    return None


def SessionLocal() -> Session:
    """Crée une nouvelle Session SQLAlchemy liée au profil actif."""
    from app.profile_manager import get_active_profile
    pid = get_active_profile()["id"]
    get_engine(pid)  # s'assure que le factory existe
    factory = _session_factories[pid]
    return factory()


def get_db():
    """Dépendance FastAPI pour obtenir une session DB du profil actif."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def get_current_db_path() -> str:
    """Chemin absolu vers le fichier .db du profil actif."""
    from app.profile_manager import get_profile_db_path
    return get_profile_db_path()


def get_current_uploads_dir() -> str:
    """Chemin absolu vers le dossier d'uploads du profil actif."""
    from app.profile_manager import get_profile_uploads_dir
    return get_profile_uploads_dir()


def __getattr__(name: str):
    """Accès dynamique aux propriétés globales 'engine' et 'DB_PATH' pour rétrocompatibilité."""
    if name == "engine":
        return get_engine()
    elif name == "DB_PATH":
        return get_current_db_path()
    raise AttributeError(f"module '{__name__}' has no attribute '{name}'")
