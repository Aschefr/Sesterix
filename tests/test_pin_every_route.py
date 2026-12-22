"""Le PIN tient sur toutes les adresses de l'application, y compris celles qui seront ajoutées plus tard."""
import json
import re
import subprocess
import sys

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.profile_manager import clear_pin, create_profile, delete_profile, set_active_profile, set_pin
from app.services import pin_session
from tests.pin_canary import SKIPPED, routes

# Répondent sans PIN, et pourquoi. Une adresse absente de cette liste doit refuser : ne l'ajouter qu'avec une raison.
OPEN_WITHOUT_PIN = {
    ("GET", "/"): "la page de l'application, sans donnée",
    ("GET", "/sw.js"): "idem",
    ("GET", "/manifest.webmanifest"): "idem",
    ("GET", "/pair"): "page d'association du téléphone",
    ("GET", "/docs"): "description des adresses, sans donnée",
    ("GET", "/docs/oauth2-redirect"): "idem",
    ("GET", "/redoc"): "idem",
    ("GET", "/api/health"): "l'application répond-elle ?",
    ("GET", "/api/version"): "numéro de version",
    ("GET", "/api/changelog"): "nouveautés",
    ("GET", "/api/system/discovery"): "l'appli mobile cherche le serveur",
    ("GET", "/api/notifications/since"): "le téléphone demande s'il y a du nouveau ; sans PIN, aucun contenu",
    ("GET", "/api/profiles/"): "noms des profils de l'écran de verrouillage",
    ("GET", "/api/profiles/active"): "idem",
    ("POST", "/api/profiles/lock"): "verrouiller",
    ("POST", "/api/profiles/{profile_id}/activate"): "c'est ici que le PIN se donne",
    ("POST", "/api/profiles/{profile_id}/pin/recover"): "demande le code de secours",
    ("POST", "/api/phone-access/pair"): "demande le code d'association",
}


@pytest.fixture
def locked_profile():
    pin_session.reset_all()
    profile = create_profile(name="Toutes les adresses")["id"]
    set_pin(profile, "482915")
    yield profile
    pin_session.reset_all()
    set_active_profile("default")
    clear_pin(profile)
    delete_profile(profile)


@pytest.mark.parametrize("named_by", ["header", "query", "active"])
def test_every_route_refuses_a_locked_profile(locked_profile, named_by):
    headers, params = {"Origin": "http://testserver"}, {}
    if named_by == "header":
        headers["X-OmniBank-Profile"] = locked_profile
    elif named_by == "query":
        params["omni_profile"] = locked_profile
    else:
        set_active_profile(locked_profile)
    client = TestClient(app, headers=headers, raise_server_exceptions=False)
    wrong, seen = [], set()
    for method, route in routes(app):
        seen.add((method, route.path))
        if (method, route.path) in OPEN_WITHOUT_PIN:
            continue
        answer = client.request(method, re.sub(r"\{[^}]+\}", "1", route.path), params=params)
        if answer.status_code != 401 or answer.json().get("code") != "pin_required":
            wrong.append(f"{method} {route.path} : {answer.status_code}")
    assert not wrong
    assert set(OPEN_WITHOUT_PIN) <= seen, "adresse disparue : la retirer de la liste"


def test_an_open_profile_gets_nothing_from_a_protected_one(tmp_path):
    done = subprocess.run([sys.executable, "-m", "tests.pin_canary", str(tmp_path)], capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=300)
    assert done.stdout.strip(), done.stderr[-1500:]
    report = json.loads(done.stdout.strip().splitlines()[-1])
    assert report["problemes"] == []
    assert report["aboutis"] > 400, "trop peu d'appels aboutissent : le contrôle ne verrait plus rien"
    assert set(SKIPPED) == {"/api/phone-access/"}
