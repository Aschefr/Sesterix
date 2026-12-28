"""Le formulaire d'une banque est celui de son module, pas un identifiant et un mot de passe supposés."""
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from woob.tools.value import Value, ValueBackendPassword, ValueBool, ValueTransient

from app.main import app
from app.schemas.bank_sync_schemas import BankBackendInfo
from app.services.bank_sync import woob_adapter

CONFIG = {
    "region": Value("region", label="Région", choices={"101": "Nord", "102": "Sud", "0": "ZZ Do not use that entry"}),
    "login": ValueBackendPassword("login", label="Identifiant", masked=False),
    "password": ValueBackendPassword("password", label="Mot de passe"),
    "broker": Value("broker", label="Courtier", choices={"a.example": 1}.keys(), default=""),
    "pro": ValueBool("pro", label="Compte pro", default=False),
    "code_sms": ValueTransient("code_sms"),
    "captcha_response": Value("captcha_response", default=""),
}


@pytest.fixture
def bank(monkeypatch):
    """Une banque dont le module n'est chargeable qu'une fois installé."""
    state = {"installed": False, "error": None}

    def install(name):
        state["installed"] = True

    def load(name):
        if state["error"]:
            raise state["error"]
        if not state["installed"]:
            raise RuntimeError("not installed")
        return SimpleNamespace(config=CONFIG)

    fake = SimpleNamespace(repositories=SimpleNamespace(install=install), modules_loader=SimpleNamespace(get_or_load_module=load))
    monkeypatch.setattr(woob_adapter, "get_woob", lambda: fake)
    monkeypatch.setattr(woob_adapter, "refresh_index_if_due", lambda w: False)
    monkeypatch.setattr(woob_adapter, "get_all_bank_backends", lambda: [BankBackendInfo(name="demo", description="Banque de test")])
    return state


def test_a_new_bank_is_installed_before_its_form_is_shown(bank):
    res = TestClient(app).get("/api/bank-sync/backends/demo")
    assert res.status_code == 200
    fields = {f["id"]: f for f in res.json()["fields"]}
    assert set(fields) == {"region", "login", "password", "broker", "pro"}
    assert fields["region"]["type"] == "select" and fields["region"]["required"] and fields["region"]["default"] is None
    assert fields["region"]["choices"] == {"101": "Nord", "102": "Sud"}
    assert fields["login"]["type"] == "text" and fields["password"]["type"] == "password"
    assert fields["broker"]["choices"] == {"a.example": "a.example"}
    assert fields["pro"]["type"] == "checkbox"


def test_an_unavailable_form_is_an_error_not_a_guess(bank):
    bank["error"] = RuntimeError("offline")
    assert TestClient(app).get("/api/bank-sync/backends/demo").status_code == 503
    bank["error"] = RuntimeError('Module requires python package "exemple" but not installed.')
    res = TestClient(app).get("/api/bank-sync/backends/demo")
    assert res.status_code == 501 and "exemple" in res.json()["detail"]


def test_an_unknown_bank_installs_nothing(bank):
    assert TestClient(app).get("/api/bank-sync/backends/autre").status_code == 404
    assert not bank["installed"]


def test_banks_that_cannot_work_are_not_offered(monkeypatch):
    infos = {n: SimpleNamespace(capabilities=["CapBank"], description=n) for n in ("apivie", "demo")}
    monkeypatch.setattr(woob_adapter, "get_woob", lambda: SimpleNamespace(
        repositories=SimpleNamespace(get_all_modules_info=lambda: infos), modules_loader=SimpleNamespace(loaded={}, get_or_load_module=lambda n: SimpleNamespace(config={}))))
    monkeypatch.setattr(woob_adapter, "_BACKENDS_CACHE", None)
    assert [b.name for b in woob_adapter.get_all_bank_backends(force_refresh=True)] == ["demo"]
    monkeypatch.setattr(woob_adapter, "_BACKENDS_CACHE", None)
