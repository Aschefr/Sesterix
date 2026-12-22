"""Improvement 03 – Shared mode management for multi-session Windows."""
import os
import sys
import shutil
import subprocess

from fastapi import APIRouter, HTTPException, Depends
from sqlalchemy.orm import Session
from app.database import get_db
from pydantic import BaseModel
from typing import Optional

from app.app_paths import DB_FILE, LEGACY_DB_FILE, app_dir, default_db_file

router = APIRouter(prefix="/api/config", tags=["config"])


def _programdata_dir() -> str:
    return app_dir(os.environ.get('PROGRAMDATA', ''))


def _appdata_dir() -> str:
    return app_dir(os.environ.get('APPDATA', '.'))


def _current_data_dir() -> str:
    """Return the data dir the running server is actually using."""
    from app.database import DATA_DIR
    return DATA_DIR


def _get_shared_status() -> dict:
    """Detect current shared mode status from markers."""
    pd = _programdata_dir()
    custom_path_file = os.path.join(pd, '.shared_path')
    shared_marker = os.path.join(pd, '.shared')

    if os.path.isfile(custom_path_file):
        try:
            with open(custom_path_file, 'r', encoding='utf-8') as f:
                custom = f.read().strip()
            return {"active": True, "mode": "custom", "path": custom}
        except Exception:
            pass
    if os.path.isfile(shared_marker):
        return {"active": True, "mode": "programdata", "path": pd}

    return {"active": False, "mode": "local", "path": _appdata_dir()}


def _refuse_with_other_protected_profiles():
    """Le mode partagé déplace les données de tous les profils : seul le PIN du profil courant a été vérifié."""
    from app.profile_manager import other_protected_profiles
    names = ", ".join(p["name"] for p in other_protected_profiles())
    if names:
        raise HTTPException(
            status_code=403,
            detail=f"D'autres profils sont protégés par un code PIN ({names}). "
                   "Retirez leur PIN le temps de changer le mode partagé.",
        )


class SharedModeRequest(BaseModel):
    mode: str  # 'programdata' or 'custom'
    custom_path: Optional[str] = None


@router.get("/shared-mode")
def get_shared_mode():
    """Return current shared mode status."""
    status = _get_shared_status()
    status["current_data_dir"] = _current_data_dir()
    status["is_production"] = getattr(sys, 'frozen', False)
    return status


@router.post("/shared-mode")
def enable_shared_mode(req: SharedModeRequest, db: Session = Depends(get_db)):
    """Enable shared mode: copy DB to target and create markers."""
    from app.services import license_service
    if not license_service.is_license_active(db):
        raise HTTPException(status_code=403, detail="Le mode partagé nécessite une licence valable.")
    _refuse_with_other_protected_profiles()
    source_dir = _current_data_dir()
    db_name = default_db_file(source_dir)  # sesterix.db, ou l'ancien nom d'une installation existante
    source_db = os.path.join(source_dir, db_name)
    pd = _programdata_dir()

    if req.mode == 'custom':
        if not req.custom_path:
            raise HTTPException(status_code=400, detail="custom_path requis pour le mode personnalisé")
        target_dir = req.custom_path.strip()
        real_target, real_source = os.path.realpath(target_dir), os.path.realpath(source_dir)
        if not os.path.isabs(target_dir) or real_target.startswith(real_source + os.sep):
            raise HTTPException(status_code=400, detail="Choisissez un dossier complet, en dehors du dossier de données actuel.")
        # Ce dossier est ouvert à tous les comptes de Windows, et ses copies y sont remplacées
        if os.path.isdir(target_dir) and os.listdir(target_dir) and not any(
                os.path.isfile(os.path.join(target_dir, name)) for name in (DB_FILE, LEGACY_DB_FILE, 'profiles.json')):
            raise HTTPException(status_code=400, detail="Ce dossier contient déjà d'autres fichiers : choisissez un dossier vide ou nouveau.")
    else:
        target_dir = pd

    # Create target directory
    os.makedirs(target_dir, exist_ok=True)
    # Also ensure ProgramData/OmniBank exists for marker files
    os.makedirs(pd, exist_ok=True)

    # Copy DB if it exists and target is different
    target_db = os.path.join(target_dir, db_name)
    if os.path.isfile(source_db) and os.path.normpath(source_dir) != os.path.normpath(target_dir):
        shutil.copy2(source_db, target_db)

    # Copy uploads folder if it exists
    source_uploads = os.path.join(source_dir, 'uploads')
    target_uploads = os.path.join(target_dir, 'uploads')
    if os.path.isdir(source_uploads) and os.path.normpath(source_dir) != os.path.normpath(target_dir):
        if os.path.exists(target_uploads):
            shutil.rmtree(target_uploads)
        shutil.copytree(source_uploads, target_uploads)

    # Copy profiles.json if it exists
    source_profiles_json = os.path.join(source_dir, 'profiles.json')
    target_profiles_json = os.path.join(target_dir, 'profiles.json')
    if os.path.isfile(source_profiles_json) and os.path.normpath(source_dir) != os.path.normpath(target_dir):
        shutil.copy2(source_profiles_json, target_profiles_json)

    # Copy profiles folder if it exists
    source_profiles_dir = os.path.join(source_dir, 'profiles')
    target_profiles_dir = os.path.join(target_dir, 'profiles')
    if os.path.isdir(source_profiles_dir) and os.path.normpath(source_dir) != os.path.normpath(target_dir):
        if os.path.exists(target_profiles_dir):
            shutil.rmtree(target_profiles_dir)
        shutil.copytree(source_profiles_dir, target_profiles_dir)

    # Clean up old markers
    custom_path_file = os.path.join(pd, '.shared_path')
    shared_marker = os.path.join(pd, '.shared')
    for f in [custom_path_file, shared_marker]:
        if os.path.isfile(f):
            os.remove(f)

    # Create appropriate marker
    if req.mode == 'custom':
        with open(custom_path_file, 'w', encoding='utf-8') as f:
            f.write(target_dir)
    else:
        with open(shared_marker, 'w', encoding='utf-8') as f:
            f.write('shared')

    # Try to set permissions (icacls) — best effort
    _try_set_permissions(target_dir)

    return {
        "ok": True,
        "mode": req.mode,
        "path": target_dir,
        "restart_required": True
    }


@router.delete("/shared-mode")
def disable_shared_mode():
    """Disable shared mode: remove markers. Data stays in shared folder."""
    _refuse_with_other_protected_profiles()
    pd = _programdata_dir()
    for name in ['.shared', '.shared_path']:
        f = os.path.join(pd, name)
        if os.path.isfile(f):
            os.remove(f)

    return {
        "ok": True,
        "mode": "local",
        "path": _appdata_dir(),
        "restart_required": True
    }


def _try_set_permissions(target_dir: str):
    """Try to grant all users read/write access via icacls. Best effort.
    Uses SID *S-1-5-32-545 (Builtin\\Users) to avoid locale issues on French Windows.
    """
    try:
        if sys.platform == 'win32':
            # Well-known SID for BUILTIN\Users (works on all Windows languages)
            sid = '*S-1-5-32-545'
            # Grant on directory with inheritance (OI=Object Inherit, CI=Container Inherit)
            subprocess.run(
                ['icacls', target_dir, '/grant', f'{sid}:(OI)(CI)F', '/T'],
                capture_output=True, timeout=10,
                creationflags=0x08000000  # CREATE_NO_WINDOW
            )
            # Also explicitly grant on DB files (WAL, SHM may not inherit immediately)
            for fname in [db + suffix for db in (DB_FILE, LEGACY_DB_FILE) for suffix in ('', '-wal', '-shm')]:
                fpath = os.path.join(target_dir, fname)
                if os.path.isfile(fpath):
                    subprocess.run(
                        ['icacls', fpath, '/grant', f'{sid}:F'],
                        capture_output=True, timeout=5,
                        creationflags=0x08000000
                    )
    except Exception:
        pass  # Non-fatal — user may need to adjust manually

