"""OmniBank API Server - Entry point for PyInstaller bundling."""
import multiprocessing
import sys
import os

# Top-level imports so PyInstaller can detect them
import uvicorn
import uvicorn.config
import uvicorn.main
import uvicorn.server


if __name__ == "__main__":
    multiprocessing.freeze_support()

    # When frozen, set working directory to the exe's location
    # so that relative imports and paths resolve correctly
    if getattr(sys, 'frozen', False):
        os.chdir(os.path.dirname(sys.executable))
        # Tauri lit la sortie en UTF-8 et ignore toute autre ligne : sans cela, les messages accentués disparaissent
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")

    # Contrôle de fabrication : toutes les banques proposées se chargent-elles avec ce que contient ce moteur ?
    if sys.argv[1:] == ["--check-bank-modules"]:
        from app.services.bank_sync.module_check import check_bank_modules
        count, failures = check_bank_modules()
        print(f"{count - len(failures)} banques sur {count} se chargent.")
        for failure in failures:
            print(f"  {failure}")
        sys.exit(1 if failures or not count else 0)

    from app.main import app

    # Accès depuis le téléphone (réglage de l'appli Windows, éteint par défaut) : une veille ajoute l'écoute sur
    # le Wi-Fi « Privé » quand il est allumé ; le moteur principal reste sur le PC seul.
    from app.services.phone_access import start_network_access
    start_network_access(app)

    uvicorn.run(app, host="127.0.0.1", port=8434, log_level="info")
