"""Souvenirs de l'assistant datés (mise à plat de l'assistant, étape 1).

Cas réel à l'origine : un souvenir « Revenu standard : 2500 € » noté pour une paie avec treizième mois, montré sans date
des semaines plus tard à côté de la vraie prochaine paie ; le modèle a additionné les deux.
"""
from datetime import date, datetime, timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import AIFact
from app.services.chat.chat_prompt import load_system_prompt
from app.services.chat.facts import active_facts, facts_prompt_block, upsert_fact
from app.services.chat.tools import TOOL_MAP
from app.services.chat.tools.write_tools import store_financial_fact_tool


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    s = sessionmaker(bind=engine)()
    yield s
    s.close()


def _fact(db, key, value, noted, valid_until=None):
    f = AIFact(fact_key=key, fact_value=value, valid_until=valid_until,
               created_at=datetime.combine(noted, datetime.min.time()), updated_at=datetime.combine(noted, datetime.min.time()))
    db.add(f)
    db.commit()
    return f


def test_the_prompt_shows_when_each_fact_was_noted_and_puts_live_figures_first(db):
    _fact(db, "structure_paie", "Revenu standard : 2 000 €", date(2026, 11, 24))
    prompt = load_system_prompt(db=db)
    assert "- structure_paie (noted 2026-11-24): Revenu standard : 2 000 €" in prompt
    assert "always win over a remembered fact" in prompt
    assert "not an extra income on top of the next paycheck" in prompt


def test_a_temporary_fact_is_shown_until_its_end_date_then_no_longer(db):
    today = date.today()
    _fact(db, "remboursement_attendu", "50 € attendus", today - timedelta(days=5), valid_until=today)
    _fact(db, "remboursement_passe", "30 € attendus", today - timedelta(days=30), valid_until=today - timedelta(days=1))
    prompt = load_system_prompt(db=db)
    assert f"remboursement_attendu (noted {(today - timedelta(days=5)).isoformat()}, true until {today.isoformat()})" in prompt
    assert "remboursement_passe" not in prompt
    assert [f.fact_key for f in active_facts(db)] == ["remboursement_attendu"]


def test_no_fact_gives_an_explicit_empty_block():
    assert facts_prompt_block([]).endswith("(none)")


def test_the_model_can_give_an_end_date_and_a_bad_one_is_reported(db):
    assert store_financial_fact_tool(db, "prime", "500 € en décembre", valid_until="2026-12-31")["ok"]
    assert db.query(AIFact).filter_by(fact_key="prime").one().valid_until == date(2026, 12, 31)
    res = store_financial_fact_tool(db, "autre", "x", valid_until="fin du mois")
    assert res["ok"] and "valid_until ignored" in res["note"]
    assert db.query(AIFact).filter_by(fact_key="autre").one().valid_until is None


def test_restating_a_fact_without_end_date_makes_it_lasting_again(db):
    store_financial_fact_tool(db, "loyer", "780 €", valid_until="2026-12-31")
    store_financial_fact_tool(db, "loyer", "800 €")
    fact = db.query(AIFact).filter_by(fact_key="loyer").one()
    assert (fact.fact_value, fact.valid_until) == ("800 €", None)


def test_the_store_tool_offers_the_end_date():
    params = TOOL_MAP["store_financial_fact"]["function"]["parameters"]["properties"]
    assert "valid_until" in params and "YYYY-MM-DD" in params["valid_until"]["description"]


def test_the_facts_api_shows_dates_and_keeps_the_end_date_when_only_the_value_is_edited(db):
    from fastapi.testclient import TestClient
    from app.main import app
    from app.database import get_db

    app.dependency_overrides[get_db] = lambda: db
    try:
        client = TestClient(app)
        upsert_fact(db, "prime", "500 €", valid_until="2099-12-31")   # échéance lointaine : jamais expirée
        _fact(db, "lundi", "50 € lundi prochain", date(2026, 11, 20), valid_until=date(2026, 11, 23))
        assert client.post("/api/chat/facts", json={"fact_key": "prime", "fact_value": "600 €"}).status_code == 200
        rows = {r["fact_key"]: r for r in client.get("/api/chat/facts").json()}
        assert rows["prime"]["fact_value"] == "600 €" and rows["prime"]["valid_until"] == "2099-12-31"
        assert rows["prime"]["noted_on"] and rows["prime"]["expired"] is False
        assert rows["lundi"]["noted_on"] == "2026-11-20" and rows["lundi"]["expired"] is True
        assert client.post("/api/chat/facts", json={"fact_key": "prime", "fact_value": "600 €", "valid_until": None}).status_code == 200
        assert db.query(AIFact).filter_by(fact_key="prime").one().valid_until is None
    finally:
        app.dependency_overrides.clear()
