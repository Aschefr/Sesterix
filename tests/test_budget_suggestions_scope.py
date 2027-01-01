"""Suggestions d'enveloppes : seules les dépenses libres sont proposées (les charges prévues sont suivies par
les récurrences) et une catégorie qui a sa place dans une enveloppe existante y est ajoutée au lieu de créer
un doublon."""
import asyncio
import json
from datetime import date

import pytest
from dateutil.relativedelta import relativedelta
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.models import Account, Base, Budget, BudgetCategory, Category, Transaction
from app.services import budget_ai_service as ai
from app.services import budget_service as bs

TODAY = date.today()
MONTHS = [TODAY.replace(day=1) - relativedelta(months=k) for k in range(3)]


@pytest.fixture
def db(monkeypatch):
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    s = sessionmaker(bind=engine)()
    s.add(Account(id=1, name="Courant"))
    s.commit()
    monkeypatch.setattr(ai, "predict_next_paycheck", lambda db: {"amount": 3000.0})
    yield s
    s.close()


def _spend(db, cat, amount, recurrence_id=None):
    for m in MONTHS:
        when = min(m.replace(day=5), TODAY)
        db.add(Transaction(date_operation=when, date_saisie=when, description=f"{cat} {when}", amount=amount,
                           type="expense_var", category=cat, from_account_id=1, recurrence_id=recurrence_id))
    db.commit()


def _envelope(db, name, cats, amount=300.0, period="monthly", **kw):
    b = Budget(name=name, monthly_amount=amount, period=period, envelope_type=kw.pop("envelope_type", "spending"), **kw)
    db.add(b)
    db.flush()
    for c in cats:
        db.add(BudgetCategory(budget_id=b.id, category_name=c))
    db.commit()
    return b


def _suggest(db, engine="deterministic"):
    return asyncio.run(ai.ai_suggest_budgets_service(window_months=3, lang="fr", db=db, engine=engine, profile_id="t"))


def test_recurring_charges_are_recognised(db):
    _spend(db, "Loyer", 800.0, recurrence_id=1)
    _spend(db, "Boulangerie", 40.0)
    db.add(Category(name="Assurance auto", type="expense_fixed"))
    db.commit()
    assert bs.recurring_charge_categories(db, ["Loyer", "Boulangerie", "Assurance auto"]) == {"Loyer", "Assurance auto"}


def test_tracked_categories_ignore_projects_savings_and_closed(db):
    _envelope(db, "Courses", ["Alimentation"])
    _envelope(db, "Voyage", ["Avion"], is_project=True)
    _envelope(db, "Tirelire", ["Épargne"], envelope_type="savings")
    _envelope(db, "Ancienne", ["Vieux"], is_closed=True)
    assert bs.tracked_categories(db) == {"Alimentation"}


def test_additions_are_read_even_from_a_truncated_answer():
    full = json.dumps({"additions": [{"envelope": "Courses", "categories": ["Boulangerie"]}], "envelopes": []})
    assert ai.extract_json_additions(full) == [{"envelope": "Courses", "categories": ["Boulangerie"]}]
    truncated = 'Voici : {"additions": [{"envelope": "Courses", "categories": ["Boulangerie", "Primeur"]}], "envelopes": [{"name": "Loi'
    assert ai.extract_json_additions(truncated) == [{"envelope": "Courses", "categories": ["Boulangerie", "Primeur"]}]


def test_prompt_lists_existing_envelopes_only_when_there_are_some():
    lines = ['- "Boulangerie" | monthly | about 40 €/month']
    with_targets = ai.build_grouping_prompt(lines, [{"name": "Courses", "period": "monthly", "categories": ["Alimentation"]}], "fr")
    assert '"Courses" (monthly): Alimentation' in with_targets and "Add it to an existing envelope" in with_targets
    without = ai.build_grouping_prompt(lines, [], "fr")
    assert "EXISTING ENVELOPES" not in without and '"additions"' in without


def test_deterministic_suggestions_skip_planned_charges_and_join_existing_envelopes(db):
    alim = _envelope(db, "Alimentation Quotidienne", ["Courses"], amount=300.0)
    _spend(db, "Courses", 250.0)
    _spend(db, "Loyer", 800.0, recurrence_id=1)
    _spend(db, "Boulangerie", 40.0)
    _spend(db, "Cinéma", 30.0)

    res = _suggest(db)
    all_cats = [c for p in res["proposals"] for c in p["categories"]]
    assert "Loyer" not in all_cats and [c["name"] for c in res["fixed_categories"]] == ["Loyer"]
    addition = next(p for p in res["proposals"] if "Boulangerie" in p["categories"])
    assert addition["target_budget_id"] == alim.id and addition["current_amount"] == 300.0
    assert all(not p.get("target_budget_id") for p in res["proposals"] if "Cinéma" in p["categories"])


def test_ai_additions_and_reused_names_never_create_a_duplicate(db, monkeypatch):
    alim = _envelope(db, "Alimentation Quotidienne", ["Courses"], amount=300.0)
    _spend(db, "Boulangerie", 40.0)
    _spend(db, "Primeur", 25.0)
    _spend(db, "Cinéma", 30.0)
    _spend(db, "Concerts", 20.0)
    answer = json.dumps({
        "additions": [{"envelope": "Alimentation Quotidienne", "categories": ["Boulangerie"]}],
        "envelopes": [
            # Le modèle reprend le nom d'une enveloppe existante : traité comme un ajout
            {"name": "alimentation quotidienne", "categories": ["Primeur"], "reason": "x"},
            {"name": "Sorties", "categories": ["Cinéma", "Concerts"], "reason": "Loisirs du week-end."},
        ],
    })

    async def fake_call(prompt, cfg, extra_options=None):
        assert '"Alimentation Quotidienne" (monthly): Courses' in prompt
        return answer

    monkeypatch.setattr(ai, "get_ollama_config", lambda db: {"enabled": True, "url": "http://x", "model": "m"})
    monkeypatch.setattr(ai, "call_ollama_async", fake_call)

    res = _suggest(db, engine="ai")
    by_name = {p["name"]: p for p in res["proposals"]}
    assert set(by_name) == {"Alimentation Quotidienne", "Sorties"}
    assert by_name["Alimentation Quotidienne"]["target_budget_id"] == alim.id
    assert sorted(by_name["Alimentation Quotidienne"]["categories"]) == ["Boulangerie", "Primeur"]
    assert sorted(by_name["Sorties"]["categories"]) == ["Cinéma", "Concerts"] and not by_name["Sorties"].get("target_budget_id")


# ── Sans IA configurée (l'IA reste optionnelle) : les moteurs déterministes prennent le relais ──

def test_without_ai_the_assistant_falls_back_to_the_deterministic_engine(db):
    from app.models import GlobalConfig
    db.add(GlobalConfig(key="budget_suggestion_engine", value="ai"))  # réglage resté sur « IA », IA désactivée
    db.commit()
    _spend(db, "Boulangerie", 40.0)
    _spend(db, "Cinéma", 30.0)
    _spend(db, "Netflix", 15.0, recurrence_id=2)

    res = asyncio.run(ai.ai_suggest_budgets_service(window_months=3, lang="fr", db=db, profile_id="t"))
    assert res["engine"] == "deterministic"
    cats = {c for p in res["proposals"] for c in p["categories"]}
    assert {"Boulangerie", "Cinéma"} <= cats and "Netflix" not in cats


def test_without_ai_autopilot_still_suggests_envelopes_for_discretionary_spending(db):
    from app.models import GlobalConfig
    db.add_all([GlobalConfig(key="budget_suggestion_engine", value="ai"),
                GlobalConfig(key="auto_create_budget_envelopes", value="false")])
    db.commit()
    _spend(db, "Boulangerie", 40.0)
    _spend(db, "Cinéma", 30.0)
    _spend(db, "Netflix", 15.0, recurrence_id=2)

    suggestions = bs.suggest_new_envelopes(db, force=True)
    cats = {c for s in suggestions for c in s["categories"]}
    assert {"Boulangerie", "Cinéma"} <= cats and "Netflix" not in cats
    assert all(s["engine"].startswith("deterministic") for s in suggestions)


# ── Pertinence des propositions du moteur intégré ──

def _spend_once(db, cat, amount, months_ago):
    when = TODAY.replace(day=1) - relativedelta(months=months_ago)
    db.add(Transaction(date_operation=when, date_saisie=when, description=cat, amount=amount,
                       type="expense_var", category=cat, from_account_id=1))
    db.commit()


def test_single_category_envelopes_keep_the_category_name_and_honest_reasons(db):
    _spend(db, "Transport & Carburant", 30.0)
    _spend(db, "Animaux & Vétérinaire", 55.0)
    res = _suggest(db)
    names = {p["name"] for p in res["proposals"]}
    assert {"Transport & Carburant", "Animaux & Vétérinaire"} <= names
    assert "Charges Fixes & Contrats" not in names
    assert all("catégories)" not in p["justification"] for p in res["proposals"])


def test_identical_amounts_no_longer_make_a_fixed_charge(db):
    _spend(db, "Dépenses diverses", 120.0)  # mêmes montants, mais aucune récurrence : dépense libre
    res = _suggest(db)
    prop = next(p for p in res["proposals"] if "Dépenses diverses" in p["categories"])
    assert not prop["is_fixed"] and prop["name"] != "Charges Fixes & Contrats"


def test_deterministic_engine_joins_an_existing_envelope_of_the_same_theme(db):
    loisirs = _envelope(db, "Loisirs & Culture", ["Loisirs"], amount=200.0)
    _spend(db, "Cinéma", 30.0)
    res = _suggest(db)
    addition = next(p for p in res["proposals"] if "Cinéma" in p["categories"])
    assert addition["target_budget_id"] == loisirs.id


# Limite connue : les suggestions ne regardent que les trois derniers mois et l'année civile en cours. De janvier à
# mai, une dépense unique faite cinq mois plus tôt tombe dans l'année passée et n'est plus vue.
@pytest.mark.xfail(TODAY.month <= 5, reason="dépense annuelle de l'an passé invisible en début d'année", strict=False)
def test_a_yearly_category_added_to_a_monthly_envelope_counts_per_month(db, monkeypatch):
    _envelope(db, "Loisirs & Culture", ["Loisirs"], amount=200.0)
    _spend_once(db, "Concerts", 240.0, 5)  # une seule dépense, hors de la fenêtre de 3 mois
    _spend(db, "Cinéma", 20.0)
    answer = json.dumps({"additions": [{"envelope": "Loisirs & Culture", "categories": ["Concerts", "Cinéma"]}], "envelopes": []})

    async def fake_call(prompt, cfg, extra_options=None):
        assert extra_options.get("think") is False  # pas de raisonnement : réponse rapide et jamais vide
        return answer

    monkeypatch.setattr(ai, "get_ollama_config", lambda db: {"enabled": True, "url": "http://x", "model": "m"})
    monkeypatch.setattr(ai, "call_ollama_async", fake_call)
    res = _suggest(db, engine="ai")
    addition = next(p for p in res["proposals"] if p.get("target_budget_id"))
    assert "Concerts" in addition["categories"]
    assert addition["cat_amounts"]["Concerts"] == pytest.approx(20.0, abs=0.5)  # 240 € par an → 20 € par mois


def test_no_reference_income_means_no_reduction(db, monkeypatch):
    monkeypatch.setattr(ai, "predict_next_paycheck", lambda db: {"amount": 0.0})
    _spend(db, "Courses", 400.0)
    res = _suggest(db)
    assert res["is_capped"] is False
    assert next(p for p in res["proposals"] if "Courses" in p["categories"])["suggested_amount"] >= 400.0


def _enrichment(db, budget, cat, current, add):
    from app.models import AutopilotDecisionLog
    _spend(db, cat, add)  # l'ajout est recalculé sur les opérations au moment de l'appliquer
    d = AutopilotDecisionLog(batch_id="t", decision_type="budget_enrichment_suggestion", action="SUGGESTED",
                             entity_type="budget", entity_id=budget.id, conn_id=-1,
                             raw_snapshot=json.dumps({"target_budget_id": budget.id, "target_budget_name": budget.name,
                                                      "new_category": cat, "category": cat, "categories": [cat],
                                                      "current_amount": current, "additional_amount": add,
                                                      "suggested_amount": current + add}))
    db.add(d)
    db.commit()
    return d


def test_category_additions_build_on_the_current_limit(db):
    loisirs = _envelope(db, "Loisirs & Culture", ["Loisirs"], amount=200.0)
    first = _enrichment(db, loisirs, "Café & Bar", 200.0, 40.0)
    second = _enrichment(db, loisirs, "Jeux vidéo", 200.0, 30.0)
    loisirs.monthly_amount = 250.0  # plafond modifié à la main depuis les suggestions
    db.commit()

    pending = {s["decision_id"]: s for s in bs.get_all_pending_budget_suggestions(db)}
    assert pending[first.id]["current_amount"] == 250.0 and pending[first.id]["suggested_amount"] == 290.0

    bs.apply_budget_suggestion(db, first.id)
    bs.apply_budget_suggestion(db, second.id)
    db.refresh(loisirs)
    assert loisirs.monthly_amount == 320.0  # 250 + 40 + 30 : aucun ajout n'écrase l'autre
    assert sorted(bc.category_name for bc in db.query(BudgetCategory).filter(BudgetCategory.budget_id == loisirs.id)) == ["Café & Bar", "Jeux vidéo", "Loisirs"]
