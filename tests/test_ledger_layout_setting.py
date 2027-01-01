"""Colonnes du Journal et de l'Historique : le réglage (colonnes affichées, largeurs) est gardé côté serveur, par profil."""

import json

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base, get_db
from app.main import app


@pytest.fixture
def client():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    db = sessionmaker(autocommit=False, autoflush=False, bind=engine)()

    def override_get_db():
        yield db

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()
    db.close()
    engine.dispose()


def test_nothing_is_stored_at_first(client):
    config = client.get("/api/config/").json()
    assert config["ledger_layout_timeline"] == "{}"
    assert config["ledger_layout_history"] == "{}"


def test_the_layout_of_each_screen_is_kept_apart(client):
    journal = {"cols": {"cat": True, "budget": False}, "widths": {"wide": {"cat": 210}, "medium": {"cat": 150}}}
    assert client.post("/api/config/", json={"ledger_layout_timeline": json.dumps(journal)}).status_code == 200
    config = client.get("/api/config/").json()
    assert json.loads(config["ledger_layout_timeline"]) == journal
    assert config["ledger_layout_history"] == "{}"

    assert client.post("/api/config/", json={"ledger_layout_timeline": json.dumps({"widths": {}})}).status_code == 200
    assert json.loads(client.get("/api/config/").json()["ledger_layout_timeline"]) == {"widths": {}}
