"""Contrôle des modules bancaires woob : chacun est installé puis chargé, comme à l'ajout d'une banque.

Woob n'installe pas les composants que ses modules demandent, et l'installateur Windows n'embarque que ce qu'on lui
déclare : sans ce contrôle, une banque entière manque sans que rien ne le montre avant qu'un utilisateur l'essaie.
Lancé par `run_server.py --check-bank-modules`, avec Python ou avec le moteur compilé (scripts/sidecar_smoke.ps1)."""
import tempfile
from typing import List, Tuple

from woob.core import Woob
from woob.core.repositories import PrintProgress

from app.services.bank_sync.virtual_keyboard import DIGITS, digit_png, read_digits
from app.services.bank_sync.woob_adapter import UNSUPPORTED_MODULES, _inspect_module_fields


class _Quiet(PrintProgress):
    def progress(self, percent, message):
        pass


def check_bank_modules() -> Tuple[int, List[str]]:
    """Nombre de banques proposées, et celles qui ne se chargent pas (« nom : raison »)."""
    with tempfile.TemporaryDirectory(prefix="sesterix_banques_", ignore_cleanup_errors=True) as folder:
        w = Woob(workdir=folder, datadir=folder)
        w.repositories.update_repositories(_Quiet())
        names = sorted(set(w.repositories.get_all_modules_info("CapBank")) - UNSUPPORTED_MODULES)
        failures = []
        for name in names:
            try:
                w.repositories.install(name, _Quiet())
                _inspect_module_fields(w, name, strict=True)
            except Exception as e:
                failures.append(f"{name} : {e}")
        if read_digits({digit: digit_png(digit) for digit in DIGITS}) != {digit: digit for digit in DIGITS}:
            failures.append("clavier virtuel : chiffres non reconnus")
        return len(names), failures
