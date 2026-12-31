"""Suivi des enveloppes : période (cycle de paie / mois), dépensé à date, charges fixes, recalibrage
« signaler seulement » et alertes 90 % / 100 %."""
from datetime import date, timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.models import AutopilotDecisionLog, Base, Budget, BudgetCategory, GlobalConfig, Notification, Transaction
from app.services import budget_service as bs
from app.services import finance_engine

TODAY = date.today()


@pytest.fixture
def db(monkeypatch):
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    s = sessionmaker(bind=engine)()
    # Paie le 30 de chaque mois : cycle en cours depuis la dernière paie passée
    last_pay = TODAY - timedelta(days=5)
    pays = [last_pay - timedelta(days=30 * k) for k in range(4)]
    monkeypatch.setattr(finance_engine, "predict_next_paycheck", lambda db: {
        "date": last_pay + timedelta(days=30), "amount": 2500.0,
        "history": [{"date": p.isoformat()} for p in pays]})
    yield s
    s.close()


def _envelope(db, name, cats, amount=100.0, period="monthly", **kw):
    b = Budget(name=name, monthly_amount=amount, period=period, envelope_type="spending", **kw)
    db.add(b)
    db.flush()
    for c in cats:
        db.add(BudgetCategory(budget_id=b.id, category_name=c))
    db.commit()
    return b


def _spend(db, cat, amount, when, recurrence_id=None, typ="expense_var"):
    db.add(Transaction(date_operation=when, description=cat, amount=-amount, type=typ, category=cat,
                       from_account_id=1, recurrence_id=recurrence_id))
    db.commit()


def _status(db, name):
    data = bs.get_budget_status_data(db=db, period_filter="all", cycle_offset=0)
    return next(b for b in data["budgets"] if b["name"] == name), data["period"]


def test_personal_monthly_envelopes_follow_the_pay_cycle(db):
    p = bs.budget_period(db, 0)
    assert p["kind"] == "cycle" and p["start"] == (TODAY - timedelta(days=5)).isoformat()
    assert p["days_elapsed"] == 6
    assert bs.budget_period(db, -1)["end"] == (TODAY - timedelta(days=6)).isoformat()


@pytest.mark.parametrize("days_late", [0, 2])
def test_current_cycle_lasts_until_the_expected_pay_arrives(db, monkeypatch, days_late):
    # Paie attendue aujourd'hui (ou il y a deux jours), pas encore arrivée : aujourd'hui reste dans la période
    last_pay = TODAY - timedelta(days=30 + days_late)
    monkeypatch.setattr(finance_engine, "predict_next_paycheck", lambda db: {
        "date": last_pay + timedelta(days=30), "amount": 2500.0,
        "history": [{"date": (last_pay - timedelta(days=30 * k)).isoformat()} for k in range(4)]})
    p = bs.budget_period(db, 0)
    assert p["start"] == last_pay.isoformat() and p["end"] == TODAY.isoformat()
    assert p["days_left"] == 0
    assert bs.budget_period(db, -1)["end"] == (last_pay - timedelta(days=1)).isoformat()


def test_organisation_mode_has_no_pay_cycle(db):
    db.add(GlobalConfig(key="enable_org_mode", value="true"))
    db.commit()
    p = bs.budget_period(db, 0)
    assert p["kind"] == "month" and p["start"] == TODAY.replace(day=1).isoformat()


def test_spent_to_date_and_planned_are_separated(db):
    _envelope(db, "Courses", ["Courses"], amount=200.0)
    _spend(db, "Courses", 50.0, TODAY - timedelta(days=1))
    _spend(db, "Courses", 30.0, TODAY + timedelta(days=2))  # opération prévue
    _spend(db, "Courses", 40.0, TODAY - timedelta(days=10))  # cycle précédent
    env, period = _status(db, "Courses")
    assert period["kind"] == "cycle"
    assert env["spent_to_date"] == 50.0 and env["planned"] == 30.0 and env["percent_to_date"] == 25.0


@pytest.mark.parametrize("spent, expected", [(95.0, "near"), (120.0, "over"), (45.0, "ahead"), (10.0, "ok")])
def test_envelope_status_thresholds(db, spent, expected):
    _envelope(db, "Loisirs", ["Loisirs"])
    _spend(db, "Loisirs", spent, TODAY)
    assert _status(db, "Loisirs")[0]["status"] == expected


def test_fixed_charges_envelope_only_alerts_on_real_overrun(db):
    _envelope(db, "Assurances", ["Assurance"], amount=80.0)
    _spend(db, "Assurance", 80.0, TODAY - timedelta(days=2), recurrence_id=7, typ="expense_fixed")
    env, _ = _status(db, "Assurances")
    assert env["is_fixed_charges"] is True and env["status"] == "ok" and env["expected_percent"] is None


def _three_periods(db, cat, amounts):
    for k, amount in zip((3, 2, 1), amounts):
        p = bs.budget_period(db, -k)
        _spend(db, cat, amount, date.fromisoformat(p["start"]) + timedelta(days=3))


def test_recalibration_suggests_only_after_three_overrun_periods_and_never_applies(db):
    db.add(GlobalConfig(key="auto_apply_budget_suggestions", value="true"))
    b = _envelope(db, "Restaurants", ["Restaurant"], amount=100.0)
    _three_periods(db, "Restaurant", [140.0, 151.0, 162.0])
    s = bs.evaluate_monthly_budget_suggestions(db, force=True)
    assert len(s) == 1 and s[0]["direction"] == "up" and s[0]["suggested_amount"] == 155.0
    assert db.get(Budget, b.id).monthly_amount == 100.0  # jamais appliqué seul


def test_recalibration_ignores_mixed_or_idle_periods(db):
    _envelope(db, "Mixte", ["Mixte"], amount=100.0)
    _three_periods(db, "Mixte", [140.0, 80.0, 150.0])
    _envelope(db, "Saisonnière", ["Cadeaux"], amount=100.0)  # aucune dépense : pas de baisse proposée
    _envelope(db, "Sous-utilisée", ["Cinéma"], amount=200.0)
    _three_periods(db, "Cinéma", [20.0, 35.0, 30.0])
    s = bs.evaluate_monthly_budget_suggestions(db, force=True)
    assert [(x["budget_name"], x["direction"], x["suggested_amount"]) for x in s] == [("Sous-utilisée", "down", 30.0)]


def test_lower_limit_is_judged_on_the_whole_year(db):
    # Achats irréguliers : trois périodes calmes, mais 1 500 € plus tôt dans l'année
    _envelope(db, "Matériel", ["Matériel"], amount=300.0)
    _three_periods(db, "Matériel", [60.0, 40.0, 110.0])
    _spend(db, "Matériel", 1500.0, date.fromisoformat(bs.budget_period(db, -3)["start"]) - timedelta(days=90))
    # Même calme récent, achats modestes le reste de l'année : la baisse couvre la moyenne de l'année
    _envelope(db, "Sorties", ["Sorties"], amount=300.0)
    _three_periods(db, "Sorties", [60.0, 40.0, 110.0])
    _spend(db, "Sorties", 500.0, date.fromisoformat(bs.budget_period(db, -3)["start"]) - timedelta(days=90))
    s = bs.evaluate_monthly_budget_suggestions(db, force=True)
    assert [x["budget_name"] for x in s] == ["Sorties"]
    pending = bs.get_all_pending_budget_suggestions(db)[0]
    assert 60.0 < pending["yearly_average"] <= pending["suggested_amount"] < 180.0


def test_lower_limit_is_dropped_once_the_period_spends_more(db):
    _envelope(db, "Sorties", ["Sorties"], amount=200.0)
    _three_periods(db, "Sorties", [20.0, 35.0, 30.0])
    assert bs.evaluate_monthly_budget_suggestions(db, force=True)[0]["suggested_amount"] == 30.0
    assert len(bs.get_all_pending_budget_suggestions(db)) == 1
    _spend(db, "Sorties", 90.0, TODAY)
    assert bs.get_all_pending_budget_suggestions(db) == []
    assert bs.evaluate_monthly_budget_suggestions(db, force=True) == []


def test_new_period_expires_previous_pending_suggestions(db):
    db.add(AutopilotDecisionLog(batch_id="old", decision_type="budget_suggestion", action="SUGGESTED",
                                entity_type="budget", entity_id=99, conn_id=-1, raw_snapshot="{}"))
    db.commit()
    bs.evaluate_monthly_budget_suggestions(db, force=True)
    assert db.query(AutopilotDecisionLog).filter_by(batch_id="old").one().action == "EXPIRED"


def test_alerts_baseline_then_notify_once_per_threshold(db):
    _envelope(db, "Courses", ["Courses"], amount=100.0)
    _envelope(db, "Déjà dépassée", ["Bar"], amount=10.0)
    _spend(db, "Bar", 30.0, TODAY)
    # Premier passage : point de départ, aucune notification (même pour l'enveloppe déjà dépassée)
    assert bs.check_envelope_alerts(db, force=True) == []
    assert db.query(Notification).count() == 0

    _spend(db, "Courses", 92.0, TODAY)
    created = bs.check_envelope_alerts(db, force=True)
    assert [(c["threshold"]) for c in created] == [90]
    assert bs.check_envelope_alerts(db, force=True) == []  # pas deux fois

    _spend(db, "Courses", 20.0, TODAY)
    created = bs.check_envelope_alerts(db, force=True)
    assert [(c["threshold"]) for c in created] == [100]
    notif = db.query(Notification).filter(Notification.type == "budget_alert").order_by(Notification.id.desc()).first()
    assert "dépassée" in notif.title and "+12,00 €" in notif.content


def test_alerts_skip_ended_dated_envelopes(db):
    db.add(GlobalConfig(key="budget_alerts_sent", value="[]"))  # point de départ déjà posé
    db.commit()
    _envelope(db, "Événement passé", ["Billetterie"], amount=100.0, period="custom",
              start_date=TODAY - timedelta(days=60), end_date=TODAY - timedelta(days=30))
    _spend(db, "Billetterie", 150.0, TODAY - timedelta(days=40))
    assert bs.check_envelope_alerts(db, force=True) == []


def test_assistant_envelope_remaining_matches_the_budgets_screen(db):
    """L'assistant dit le même « Reste » que l'écran Budgets (plafond − dépensé à ce jour), les opérations prévues à part."""
    from app.services.chat.tools.read_tools import get_budgets_status_tool
    _envelope(db, "Loisirs", ["Loisirs"], amount=300.0)
    _spend(db, "Loisirs", 100.0, TODAY - timedelta(days=1))
    _spend(db, "Loisirs", 80.0, TODAY + timedelta(days=3))   # prévue dans le cycle
    screen, _ = _status(db, "Loisirs")
    assert screen["spent_to_date"] == 100.0 and screen["planned"] == 80.0
    env = next(e for e in get_budgets_status_tool(db)["budgets"] if e["name"] == "Loisirs")
    assert env["spent"] == 100.0 and env["planned"] == 80.0
    assert env["remaining"] == 200.0 == screen["budget_amount"] - screen["spent_to_date"]
    assert env["remaining_after_planned"] == 120.0
    impact = get_budgets_status_tool(db, purchase_amount=50, budget_id=env["id"])["purchase_impact"]["envelope"]
    assert impact["remaining_before_euros"] == 120.0 and impact["remaining_after_euros"] == 70.0


def test_execution_curve_ends_on_what_the_envelopes_count(db):
    """La courbe « Budget engagé » du Cockpit en mode organisation : le cumul, jour par jour, de ce que chaque
    enveloppe compte sur sa propre période. Elle finit donc sur le total des « dépensé à date »."""
    def ago(days):
        return TODAY - timedelta(days=days)

    _envelope(db, "Sorties", ["Sorties"], amount=5000.0, period="custom", start_date=ago(200), end_date=ago(-30))
    _envelope(db, "Voyage", ["Voyage"], amount=2000.0, period="custom", start_date=ago(400), end_date=ago(-30))
    _envelope(db, "Dons", ["Dons"], amount=300.0, period="custom", start_date=ago(200), end_date=ago(-30))
    _spend(db, "Sorties", 120.0, ago(100))
    _spend(db, "Sorties", 80.0, TODAY)
    _spend(db, "Sorties", 60.0, ago(-3))    # prévue : pas encore engagée
    _spend(db, "Sorties", 500.0, ago(201))  # avant les dates de l'enveloppe
    _spend(db, "Voyage", 700.0, ago(380))
    _spend(db, "Voyage", 900.0, ago(401))   # avant les dates de l'enveloppe
    _spend(db, "Loisirs", 999.0, TODAY)     # dans aucune enveloppe
    # Un remboursement plus grand que la dépense : l'enveloppe compte 0, jamais un montant négatif
    _spend(db, "Dons", 40.0, ago(100))
    db.add(Transaction(date_operation=TODAY, description="Dons", amount=90.0, type="income", category="Dons",
                       to_account_id=1))
    db.commit()

    budgets = bs.get_budget_status_data(db=db, period_filter="all", cycle_offset=0, with_daily=True)["budgets"]
    curve = bs.execution_curve(budgets)

    assert sum(b["spent_to_date"] for b in budgets) == 900.0
    assert [(p["date"], p["total"]) for p in curve] == [
        (ago(380).isoformat(), 700.0), (ago(100).isoformat(), 860.0), (TODAY.isoformat(), 900.0)]


def test_execution_curve_counts_a_project_like_its_envelope(db):
    """Un projet compte toutes ses opérations, à venir comprises : la courbe les place au plus tard aujourd'hui."""
    b = _envelope(db, "Rénovation", [], amount=4000.0, period="indefinite", is_project=True)
    for amount, when in ((1000.0, TODAY - timedelta(days=20)), (250.0, TODAY + timedelta(days=9))):
        db.add(Transaction(date_operation=when, description="Travaux", amount=-amount, type="expense_var",
                           category="Travaux", from_account_id=1, budget_id=b.id))
    db.commit()

    budgets = bs.get_budget_status_data(db=db, period_filter="all", cycle_offset=0, with_daily=True)["budgets"]
    curve = bs.execution_curve(budgets)

    assert budgets[0]["spent_to_date"] == 1250.0
    assert [(p["date"], p["total"]) for p in curve] == [
        ((TODAY - timedelta(days=20)).isoformat(), 1000.0), (TODAY.isoformat(), 1250.0)]


# ── Opération sans date : elle ne fait planter aucune enveloppe ─────────────────────────────────────────────────────
def _undated(db, cat, amount, **kw):
    db.add(Transaction(date_operation=None, description=cat, amount=amount, type="expense_var", category=cat,
                       from_account_id=1, **kw))
    db.commit()


@pytest.mark.parametrize("period", ["indefinite", "monthly", "yearly", "custom"])
def test_operation_without_date_does_not_break_the_envelopes(db, period):
    """Une enveloppe « sans fin » compte toutes les opérations de ses catégories : celle qui n'a pas de date entre dans
    son total, comme une opération prévue, jamais dans le « dépensé à date ». Une enveloppe bornée par des dates ne
    peut pas la placer : elle ne la compte pas."""
    _envelope(db, "Réserve", ["Divers"], amount=500.0, period="indefinite")
    _spend(db, "Divers", 70.0, TODAY - timedelta(days=3))
    _undated(db, "Divers", 25.0)
    if period != "indefinite":
        dates = {"start_date": TODAY - timedelta(days=40), "end_date": TODAY + timedelta(days=40)} if period == "custom" else {}
        _envelope(db, "Sorties", ["Sorties"], amount=300.0, period=period, **dates)
        _spend(db, "Sorties", 45.0, TODAY)
        _undated(db, "Sorties", 15.0)

    budgets = bs.get_budget_status_data(db=db, period_filter="all", cycle_offset=0, with_daily=True)["budgets"]
    by_name = {b["name"]: b for b in budgets}

    reserve = by_name["Réserve"]
    assert reserve["spent"] == 95.0 and reserve["spent_to_date"] == 70.0 and reserve["planned"] == 25.0
    assert reserve["daily"] == {TODAY - timedelta(days=3): 70.0}
    if period != "indefinite":
        other = by_name["Sorties"]
        assert other["spent"] == 45.0 and other["spent_to_date"] == 45.0 and other["planned"] == 0.0
        assert other["daily"] == {TODAY: 45.0}
    assert bs.execution_curve(budgets)[-1]["total"] == sum(b["spent_to_date"] for b in budgets)


def test_operation_without_date_in_a_project_and_in_the_envelope_list(db):
    """Un projet compte toutes ses opérations : celle sans date aussi, placée aujourd'hui sur la courbe. La liste des
    opérations d'une enveloppe « sans fin » la montre, sans date."""
    project = _envelope(db, "Rénovation", [], amount=4000.0, period="indefinite", is_project=True)
    db.add(Transaction(date_operation=TODAY - timedelta(days=20), description="Travaux", amount=1000.0,
                       type="expense_var", category="Travaux", from_account_id=1, budget_id=project.id))
    _undated(db, "Travaux", 250.0, budget_id=project.id)
    reserve = _envelope(db, "Réserve", ["Divers"], amount=500.0, period="indefinite")
    _undated(db, "Divers", 25.0)

    budgets = bs.get_budget_status_data(db=db, period_filter="all", cycle_offset=0, with_daily=True)["budgets"]
    env = next(b for b in budgets if b["name"] == "Rénovation")
    assert env["spent"] == 1250.0 and env["spent_to_date"] == 1250.0
    assert env["daily"] == {TODAY - timedelta(days=20): 1000.0, TODAY: 250.0}

    rows = bs.get_budget_transactions_data(reserve.id, db=db)
    assert [(r["date"], r["amount"]) for r in rows] == [(None, 25.0)]
