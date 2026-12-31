"""Cockpit : le réel comparé à une prévision enregistrée une fois pour la période. Données synthétiques."""
import json
from datetime import date, datetime, timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import Account, Budget, ForecastSnapshot, GlobalConfig, RecurrenceTemplate, Transaction
from app.services import forecast_tracking
from app.services.forecast_tracking import _forecast_at, _tolerance, get_forecast_tracking, record_period_forecasts
from app.services.simulator_engine import _add_months, get_cockpit_forecast_summary

COURANT, LIVRET = 1, 2
SALAIRE = 2000.0

engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


@pytest.fixture
def db():
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    session = SessionLocal()
    session.add_all([
        Account(id=COURANT, name="Courant", type="Compte courant", initial_balance=1000.0),
        Account(id=LIVRET, name="Epargne", type="Livret", initial_balance=5000.0),
    ])
    session.commit()
    yield session
    session.close()


def _tx(db, when, amount, type_, from_acc=None, to_acc=None, **kw):
    db.add(Transaction(date_saisie=when, date_operation=when, description=kw.pop("description", type_), amount=amount, type=type_,
                       from_account_id=from_acc, to_account_id=to_acc, reconciliation_date=when, **kw))


def _month(offset, day=10):
    return _add_months(date.today().replace(day=1), offset).replace(day=day)


def _life(db, months=6):
    for offset in range(-months, 0):
        _tx(db, _month(offset, 15), SALAIRE, "income", to_acc=COURANT, is_salary=True, category="Salaire")
        _tx(db, _month(offset, 5), 300.0, "expense_var", from_acc=COURANT, category="Courses")
    db.commit()


def _paid_life(db):
    """Six mois de vie, la paie du mois en cours comprise si son jour est passé : la période va jusqu'à la veille du 15."""
    _life(db)
    if date.today().day >= 15:
        _tx(db, date.today().replace(day=15), SALAIRE, "income", to_acc=COURANT, is_salary=True, category="Salaire")
        db.commit()


def _recorded_yesterday(db):
    """La prévision enregistrée, vue du lendemain : elle ne suit plus ce qui est saisi."""
    result = get_forecast_tracking(db)
    for snapshot in db.query(ForecastSnapshot).all():
        snapshot.created_on = date.today() - timedelta(days=1)
    db.commit()
    return result


def _point(result, day):
    return next(p for p in result["points"] if p["date"] == day.isoformat())


def test_empty_profile_has_no_card(db):
    assert get_forecast_tracking(db) == {"available": False}
    assert db.query(ForecastSnapshot).count() == 0


def test_first_day_records_the_forecast_and_starts_from_the_real_balance(db):
    _life(db)

    res = get_forecast_tracking(db)

    assert res["available"] is True
    assert res["is_first_day"] is True
    assert res["created_on"] == date.today().isoformat()
    assert res["gap"] == 0.0
    assert res["status"] == "on_track"
    assert res["points"][0]["balance"] == res["real_today"]


def test_forecast_is_frozen_when_things_change_later(db):
    _life(db)
    first = _recorded_yesterday(db)["points"]

    db.add(RecurrenceTemplate(description="Nouveau loyer", amount=900.0, type="expense_fixed", frequency="Monthly", day_of_month=28, from_account_id=COURANT, category="Loyer"))
    _tx(db, date.today(), 500.0, "expense_var", from_acc=COURANT, category="Garage")
    db.commit()

    again = get_forecast_tracking(db)

    assert again["points"] == first
    assert db.query(ForecastSnapshot).count() == 1


def test_gap_outside_the_tolerance_is_reported_with_its_direction(db):
    _life(db)
    _recorded_yesterday(db)

    _tx(db, date.today(), 500.0, "expense_var", from_acc=COURANT, category="Garage")
    db.commit()
    below = get_forecast_tracking(db)
    assert below["gap"] == pytest.approx(-500.0)
    assert below["status"] == "below"

    # Marquée « pas un salaire » : après le 15, la paie du mois est attendue et une rentrée de 1 200 € ce jour-là
    # serait prise pour elle, ce qui ouvrirait une nouvelle période (écart remis à zéro).
    _tx(db, date.today(), 1200.0, "income", to_acc=COURANT, category="Vente", is_salary=False)
    db.commit()
    above = get_forecast_tracking(db)
    assert above["gap"] == pytest.approx(700.0)
    assert above["status"] == "above"


def test_small_gap_stays_on_track(db):
    _life(db)
    _recorded_yesterday(db)

    _tx(db, date.today(), 15.0, "expense_var", from_acc=COURANT, category="Cafe")
    db.commit()

    res = get_forecast_tracking(db)

    assert res["gap"] == pytest.approx(-15.0)
    assert res["status"] == "on_track"


def test_real_counts_operations_entered_even_if_not_reconciled(db):
    _life(db)
    _recorded_yesterday(db)
    today = date.today()
    db.add(Transaction(date_saisie=today, date_operation=today, description="Saisie", amount=100.0, type="expense_var", from_account_id=COURANT, category="Courses"))
    db.commit()

    assert get_forecast_tracking(db)["gap"] == pytest.approx(-100.0)


def test_real_ignores_future_dated_and_skipped_operations(db):
    _life(db)
    get_forecast_tracking(db)
    _tx(db, date.today() + timedelta(days=3), 400.0, "expense_var", from_acc=COURANT, category="Plus tard")
    _tx(db, date.today(), 400.0, "expense_var", from_acc=COURANT, category="Ignoree", is_skipped=True)
    db.commit()

    assert get_forecast_tracking(db)["gap"] == 0.0


def test_new_period_records_a_new_forecast(db):
    _life(db)
    get_forecast_tracking(db)
    # La prévision enregistrée devient celle de la période précédente. Décaler `today` ne suffit pas : le cycle de
    # paie se calcule toujours à la vraie date, la « nouvelle » période restait la même à partir du jour de paie.
    old = db.query(ForecastSnapshot).one()
    old.period_start -= timedelta(days=40)
    old.period_end = old.period_start + timedelta(days=29)
    db.commit()

    res = get_forecast_tracking(db)

    assert db.query(ForecastSnapshot).count() == 2
    assert res["created_on"] == date.today().isoformat()


def test_each_account_has_its_own_forecast(db):
    _life(db)

    whole = get_forecast_tracking(db)
    livret = get_forecast_tracking(db, account_id=LIVRET)

    assert db.query(ForecastSnapshot).count() == 2
    assert whole["real_today"] == pytest.approx(livret["real_today"] + get_forecast_tracking(db, account_id=COURANT)["real_today"])
    assert livret["points"][-1]["balance"] == pytest.approx(5000.0)


def test_internal_transfer_does_not_move_the_whole_treasury(db):
    _life(db)
    get_forecast_tracking(db)
    _tx(db, date.today(), 700.0, "transfer", from_acc=COURANT, to_acc=LIVRET)
    db.commit()

    assert get_forecast_tracking(db)["gap"] == 0.0
    assert get_forecast_tracking(db, account_id=LIVRET)["real_today"] == pytest.approx(5700.0)


# ── Plan jour par jour ───────────────────────────────────────

def test_future_recurrence_lands_on_its_day_once(db):
    today = date.today()
    _life(db)
    due = today + timedelta(days=3)
    db.add(RecurrenceTemplate(id=9, description="Assurance", amount=50.0, type="expense_fixed", frequency="Monthly", day_of_month=due.day, from_account_id=COURANT, category="Assurance"))
    db.commit()

    res = get_forecast_tracking(db)
    period_end = date.fromisoformat(res["period_end"])
    if due > period_end or due.month != today.month:
        pytest.skip("échéance hors de la période selon la date du jour")

    before = _point(res, due - timedelta(days=1))["balance"]
    after = _point(res, due)["balance"]
    usual = _point(res, due - timedelta(days=1))["balance"] - _point(res, today)["balance"]
    per_day = usual / max(1, (due - timedelta(days=1) - today).days)
    assert after - before == pytest.approx(per_day - 50.0, abs=0.02)


def test_entered_recurrence_is_not_counted_twice(db):
    today = date.today()
    _life(db)
    due = today + timedelta(days=2)
    db.add(RecurrenceTemplate(id=9, description="Assurance", amount=50.0, type="expense_fixed", frequency="Monthly", day_of_month=due.day, from_account_id=COURANT, category="Assurance"))
    _tx(db, due, 50.0, "expense_fixed", from_acc=COURANT, category="Assurance", recurrence_id=9)
    db.commit()

    res = get_forecast_tracking(db)
    if due > date.fromisoformat(res["period_end"]) or due.month != today.month:
        pytest.skip("échéance hors de la période selon la date du jour")

    steps = [b["balance"] - a["balance"] for a, b in zip(res["points"], res["points"][1:])]
    usual = max(steps)
    assert sum(1 for s in steps if s < usual - 1) == 1
    assert min(steps) == pytest.approx(usual - 50.0, abs=0.02)


def test_points_cover_the_period_day_by_day(db):
    _life(db)

    res = get_forecast_tracking(db)
    days = [date.fromisoformat(p["date"]) for p in res["points"]]

    assert days[0] == date.today()
    assert days[-1] == date.fromisoformat(res["period_end"])
    assert all((b - a).days == 1 for a, b in zip(days, days[1:]))
    assert res["kind"] in ("cycle", "month")


def test_tolerance_grows_with_time(db):
    assert _tolerance(0.0, 1.0) == 20.0
    assert _tolerance(100.0, 0.25) == pytest.approx(50.0)
    assert _tolerance(100.0, 1.0) == pytest.approx(100.0)


def test_forecast_at_interpolates_between_month_ends():
    points = [
        {"date": "2026-11-01", "balance": 1000.0, "tolerance": 0.0},
        {"date": "2026-11-11", "balance": 2000.0, "tolerance": 100.0},
    ]

    assert _forecast_at(points, date(2026, 11, 6)) == (1500.0, 50.0)
    assert _forecast_at(points, date(2026, 11, 11)) == (2000.0, 100.0)
    assert _forecast_at(points, date(2026, 12, 1)) == (2000.0, 100.0)


# ── Historique court ─────────────────────────────────────────

def test_recurrences_without_history_still_give_a_forecast(db):
    today = date.today()
    db.add(RecurrenceTemplate(description="Loyer", amount=700.0, type="expense_fixed", frequency="Monthly", day_of_month=28, from_account_id=COURANT, category="Loyer"))
    db.commit()

    res = get_forecast_tracking(db)

    assert res["available"] is True
    assert res["points"][0]["date"] == today.isoformat()


def test_recent_history_is_flagged(db):
    db.add(Budget(name="Courses", monthly_amount=450.0, period="monthly", envelope_type="spending"))
    _tx(db, _month(-1, 15), SALAIRE, "income", to_acc=COURANT, is_salary=True, category="Salaire")
    _tx(db, _month(-1, 5), 60.0, "expense_var", from_acc=COURANT, category="Courses")
    db.commit()

    res = get_forecast_tracking(db)

    assert res["recent_history"] is True
    assert res["points"][-1]["balance"] < res["points"][0]["balance"] + SALAIRE


# ── Organisation : l'exercice, mois par mois ─────────────────

def _organisation(db):
    db.add(GlobalConfig(key="enable_org_mode", value="true"))
    for offset in range(-24, 0):
        _tx(db, _month(offset, 5), 1000.0, "expense_var", from_acc=COURANT, category="Sorties")
    for offset in (-3, -15):
        _tx(db, _month(offset, 12), 12000.0, "income", to_acc=COURANT, category="Dotation")
    db.commit()


def test_organisation_tracks_the_calendar_exercise_by_month(db):
    _organisation(db)
    today = date.today()

    res = get_forecast_tracking(db)

    assert res["kind"] == "exercise"
    assert res["period_start"] == date(today.year, 1, 1).isoformat()
    assert res["period_end"] == date(today.year, 12, 31).isoformat()
    assert res["points"][0]["date"] == today.isoformat()
    assert all(p["date"][8:] in ("28", "29", "30", "31") for p in res["points"][1:])


def test_organisation_keeps_one_forecast_for_the_whole_exercise(db):
    _organisation(db)
    today = date.today()
    first = get_forecast_tracking(db)["points"]
    later = today + timedelta(days=1) if today.month == (today + timedelta(days=1)).month or today.month != 12 else today

    if later.year == today.year:
        assert get_forecast_tracking(db, today=later)["points"] == first
    assert db.query(ForecastSnapshot).count() == 1


def test_stored_points_are_json(db):
    _life(db)
    get_forecast_tracking(db)

    assert isinstance(json.loads(db.query(ForecastSnapshot).first().points), list)


def test_migration_creates_the_table_and_can_run_twice():
    from app.migrations.runner import TARGET_SCHEMA_VERSION
    from app.migrations.versions import ALL_MIGRATIONS
    from app.migrations.versions.v34_forecast_snapshots import upgrade
    from sqlalchemy import inspect

    assert ALL_MIGRATIONS[-1].version == TARGET_SCHEMA_VERSION == 43
    fresh = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    with fresh.begin() as conn:
        upgrade(conn)
        upgrade(conn)
    assert "forecast_snapshots" in inspect(fresh).get_table_names()


# ── Le réel depuis le début de la période ───────────────────

def test_real_starts_at_the_beginning_of_the_period_and_forecast_at_its_recording(db):
    _life(db)

    res = get_forecast_tracking(db)

    assert res["real"][0]["date"] == res["period_start"]
    assert res["real"][-1]["date"] == date.today().isoformat()
    assert res["points"][0]["date"] == res["created_on"] == date.today().isoformat()


def test_real_shows_what_happened_before_the_forecast_was_recorded(db):
    _life(db)
    period_start = date.fromisoformat(get_forecast_tracking(db)["period_start"])
    if period_start >= date.today():
        pytest.skip("la période commence aujourd'hui")
    db.query(ForecastSnapshot).delete()
    _tx(db, date.today(), 250.0, "expense_var", from_acc=COURANT, category="Garage")
    db.commit()

    res = get_forecast_tracking(db)

    assert res["real"][-1]["balance"] == pytest.approx(res["real"][-2]["balance"] - 250.0)
    assert res["gap"] == 0.0


def test_organisation_real_covers_the_exercise_month_by_month(db):
    _organisation(db)
    today = date.today()

    res = get_forecast_tracking(db)

    assert res["real"][0]["date"] == date(today.year, 1, 1).isoformat()
    assert res["real"][-1]["date"] == today.isoformat()
    assert len(res["real"]) <= today.month + 2


# ── La paie attendue le jour de la paie ─────────────────────

def _pay_expected_today(monkeypatch):
    monkeypatch.setattr(forecast_tracking, "predict_next_paycheck", lambda db: {"date": date.today()})


def test_pay_expected_today_is_counted_from_tomorrow(db, monkeypatch):
    _life(db)
    _pay_expected_today(monkeypatch)
    res = get_forecast_tracking(db)
    if len(res["points"]) < 2:
        pytest.skip("la période se termine aujourd'hui")

    assert res["points"][1]["balance"] - res["points"][0]["balance"] > 0.5 * SALAIRE


def test_pay_already_received_today_is_not_counted_twice(db, monkeypatch):
    _life(db)
    _tx(db, date.today(), SALAIRE, "income", to_acc=COURANT, is_salary=True, category="Salaire")
    db.commit()
    _pay_expected_today(monkeypatch)
    res = get_forecast_tracking(db)
    if len(res["points"]) < 2:
        pytest.skip("la période se termine aujourd'hui")

    assert res["points"][1]["balance"] - res["points"][0]["balance"] < 0.5 * SALAIRE


# ── Tâche de fond ───────────────────────────────────────────

@pytest.fixture
def fresh_background():
    forecast_tracking._LAST_BACKGROUND_RUN.clear()
    yield
    forecast_tracking._LAST_BACKGROUND_RUN.clear()


def test_background_records_the_treasury_and_every_open_account(db, fresh_background):
    _life(db)

    assert record_period_forecasts(db, "p") == 3
    assert {s.scope for s in db.query(ForecastSnapshot).all()} == {"all", f"account:{COURANT}", f"account:{LIVRET}"}


def test_background_runs_once_per_hour_and_never_changes_a_forecast(db, fresh_background):
    _life(db)
    now = datetime.now().replace(minute=5)
    record_period_forecasts(db, "p", now=now)
    first = {s.scope: s.points for s in db.query(ForecastSnapshot).all()}
    _tx(db, date.today(), 500.0, "expense_var", from_acc=COURANT, category="Garage")
    db.commit()

    assert record_period_forecasts(db, "p", now=now.replace(minute=30)) == 0
    assert record_period_forecasts(db, "p", now=now + timedelta(hours=1)) == 0
    assert {s.scope: s.points for s in db.query(ForecastSnapshot).all()} == first


def test_background_and_cockpit_share_the_same_forecast(db, fresh_background):
    _life(db)
    record_period_forecasts(db, "p")
    count = db.query(ForecastSnapshot).count()

    get_forecast_tracking(db)
    get_forecast_tracking(db, account_id=COURANT)

    assert db.query(ForecastSnapshot).count() == count


def test_background_skips_an_empty_profile(db, fresh_background):
    assert record_period_forecasts(db, "vide") == 0
    assert db.query(ForecastSnapshot).count() == 0


def test_background_and_curve_work_with_the_simulator_disabled(db, fresh_background):
    """La courbe du Cockpit ne dépend pas du Simulateur : elle s'enregistre et s'affiche même s'il est désactivé."""
    _life(db)
    db.add(GlobalConfig(key="enable_simulator", value="false"))
    db.commit()

    assert record_period_forecasts(db, "desactive") == 3
    assert get_forecast_tracking(db)["available"] is True


# ── Le rythme de dépenses ───────────────────────────────────

def test_pace_gives_the_usual_net_spending_per_day(db):
    _paid_life(db)

    pace = get_forecast_tracking(db)["pace"]

    if pace is None:
        pytest.skip("la période se termine aujourd'hui")
    assert pace["kind"] == "cycle"
    # 300 € par mois, répartis sur les jours du mois traversé
    assert 300.0 / 31 - 0.02 <= pace["usual_per_day"] <= 300.0 / 28 + 0.02
    assert pace["days_left"] >= 1


def test_pace_counts_regular_income_against_spending(db):
    _paid_life(db)
    for offset in range(-6, 0):
        _tx(db, _month(offset, 20), 100.0, "income", to_acc=COURANT, category="Ventes")
    db.commit()

    pace = get_forecast_tracking(db)["pace"]

    if pace is None:
        pytest.skip("la période se termine aujourd'hui")
    # 300 € de dépenses habituelles, moins la moitié des 100 € de ventes (part des recettes habituelles comptée)
    assert 250.0 / 31 - 0.5 <= pace["usual_per_day"] <= 250.0 / 28 + 0.5


def test_pace_follows_the_situation_while_the_forecast_stays_frozen(db):
    _paid_life(db)
    first = _recorded_yesterday(db)
    if first["pace"] is None:
        pytest.skip("la période se termine aujourd'hui")
    for offset in range(-6, 0):
        _tx(db, _month(offset, 6), 300.0, "expense_var", from_acc=COURANT, category="Courses")
    db.commit()

    again = get_forecast_tracking(db)

    assert again["points"] == first["points"]
    assert again["pace"]["usual_per_day"] > first["pace"]["usual_per_day"]


def test_no_pace_on_a_recent_history(db):
    db.add(Budget(name="Courses", monthly_amount=450.0, period="monthly", envelope_type="spending"))
    _tx(db, _month(-1, 15), SALAIRE, "income", to_acc=COURANT, is_salary=True, category="Salaire")
    _tx(db, _month(-1, 5), 60.0, "expense_var", from_acc=COURANT, category="Courses")
    db.commit()

    assert get_forecast_tracking(db)["pace"] is None


def test_organisation_pace_gives_what_can_still_be_committed(db):
    _organisation(db)
    today = date.today()
    if today.month == 12 and today.day == 31:
        pytest.skip("l'exercice se termine aujourd'hui")

    res = get_forecast_tracking(db)
    pace = res["pace"]

    assert pace["kind"] == "exercise"
    assert pace["expected_spending"] > 0
    assert pace["engageable"] == pytest.approx(res["points"][-1]["balance"] + pace["expected_spending"], abs=0.05)


def test_young_organisation_has_no_pace(db):
    db.add(GlobalConfig(key="enable_org_mode", value="true"))
    _tx(db, _month(-1, 5), 100.0, "expense_var", from_acc=COURANT, category="Sorties")
    db.commit()

    assert get_forecast_tracking(db)["pace"] is None


# ── Un seul calcul : la tuile « Fin de cycle », la courbe et le repère ──


def _planned(db, when, amount, type_="expense_fixed", **kw):
    """Une opération prévue, pas encore pointée."""
    db.add(Transaction(date_saisie=date.today(), date_operation=when, description=kw.pop("description", "Prévu"), amount=amount,
                       type=type_, from_account_id=kw.pop("from_acc", COURANT), to_account_id=kw.pop("to_acc", None), **kw))
    db.commit()


def _cycle(db):
    return get_cockpit_forecast_summary(db=db)["cycle_forecast"]


def test_tile_ignores_what_comes_after_the_period(db):
    """La tuile annonce la veille de la paie : une facture du jour de la paie ou d'après n'y entre pas."""
    _paid_life(db)
    before = _cycle(db)
    pay = date.fromisoformat(before["next_pay_date"])
    if pay <= date.today():
        pytest.skip("paie attendue aujourd'hui selon la date du jour")

    _planned(db, pay, 400.0)

    assert _cycle(db)["end_of_cycle_balance"] == before["end_of_cycle_balance"]


def test_finished_instalments_stay_in_the_usual_spending(db):
    """Un paiement en plusieurs fois terminé fait partie des dépenses passées : plus rien ne le porte à une date,
    il ne se retire donc pas des dépenses habituelles."""
    _paid_life(db)
    base = get_forecast_tracking(db)["pace"]
    if base is None:
        pytest.skip("la période se termine aujourd'hui")
    db.add(RecurrenceTemplate(id=7, description="Achat en 3 fois", amount=90.0, type="expense_var", frequency="Monthly", day_of_month=8,
                              from_account_id=COURANT, category="Courses", is_closed=True))
    for offset in (-4, -3, -2):
        _tx(db, _month(offset, 8), 90.0, "expense_var", from_acc=COURANT, category="Courses", recurrence_id=7)
    db.commit()

    assert get_forecast_tracking(db)["pace"]["usual_per_day"] > base["usual_per_day"] + 1.0


def test_tile_curve_and_pace_give_the_same_end_of_period(db):
    _paid_life(db)
    tomorrow = date.today() + timedelta(days=1)
    if tomorrow > date.fromisoformat(get_forecast_tracking(db)["period_end"]):
        pytest.skip("la période se termine aujourd'hui")
    _planned(db, tomorrow, 120.0)
    db.add(RecurrenceTemplate(id=9, description="Assurance", amount=50.0, type="expense_fixed", frequency="Monthly", day_of_month=tomorrow.day,
                              from_account_id=COURANT, category="Assurance"))
    db.commit()

    tracking = get_forecast_tracking(db)
    cycle = _cycle(db)

    assert cycle["end_of_cycle_balance"] == tracking["points"][-1]["balance"] == tracking["pace"]["end_balance"]
    assert cycle["detail"]["end_date"] == tracking["period_end"]
    assert cycle["detail"]["points"] == tracking["points"]


def test_tile_detail_adds_up_to_its_figure(db):
    _paid_life(db)
    today = date.today()
    tomorrow = today + timedelta(days=1)
    if tomorrow > date.fromisoformat(get_forecast_tracking(db)["period_end"]):
        pytest.skip("la période se termine aujourd'hui")
    _planned(db, today, 30.0, description="Saisie aujourd'hui, pas pointée")
    _planned(db, tomorrow, 120.0)
    _planned(db, tomorrow, 80.0, "income", from_acc=None, to_acc=COURANT)
    _planned(db, tomorrow, 200.0, "transfer", to_acc=LIVRET, description="Vers le livret")
    db.add(RecurrenceTemplate(id=9, description="Assurance", amount=50.0, type="expense_fixed", frequency="Monthly", day_of_month=tomorrow.day,
                              from_account_id=COURANT, category="Assurance"))
    db.commit()

    cycle = _cycle(db)
    detail = cycle["detail"]

    assert detail["planned_income"] == 80.0
    assert detail["planned_expenses"] == 150.0          # le virement interne ne sort pas de la trésorerie
    # Le dernier jour du mois, l'échéance du mois (jamais saisie, donc en retard) s'ajoute à celle de demain
    assert detail["recurrences_due"] == (100.0 if tomorrow.month != today.month else 50.0)
    assert detail["usual_net"] < 0
    total = detail["pointed_balance"] + detail["planned_income"] - detail["planned_expenses"] - detail["recurrences_due"] + detail["usual_net"]
    assert round(total, 2) == cycle["end_of_cycle_balance"]

    one_account = get_cockpit_forecast_summary(db=db, account_id=COURANT)["cycle_forecast"]["detail"]
    assert one_account["planned_expenses"] == 350.0     # vu du compte courant, le virement est une sortie


def test_forecast_follows_its_first_day_then_freezes(db):
    """Le jour où elle est enregistrée, la prévision suit encore ce qui est saisi ou supprimé ; elle ne bouge plus ensuite."""
    _paid_life(db)
    today = date.today()
    first = get_forecast_tracking(db)
    if len(first["points"]) < 2:
        pytest.skip("la période se termine aujourd'hui")
    _planned(db, today + timedelta(days=1), 200.0)

    same_day = get_forecast_tracking(db)

    assert same_day["points"][-1]["balance"] == pytest.approx(first["points"][-1]["balance"] - 200.0, abs=0.01)
    assert db.query(ForecastSnapshot).count() == 1

    db.query(ForecastSnapshot).one().created_on = today - timedelta(days=1)
    db.commit()
    _planned(db, today + timedelta(days=1), 300.0)

    later = get_forecast_tracking(db)

    assert later["points"] == same_day["points"]
    assert later["pace"]["end_balance"] == pytest.approx(same_day["pace"]["end_balance"] - 300.0, abs=0.01)


def test_reconciled_operation_dated_later_stays_in_the_pointed_balance(db):
    _paid_life(db)
    tomorrow = date.today() + timedelta(days=1)
    if tomorrow > date.fromisoformat(get_forecast_tracking(db)["period_end"]):
        pytest.skip("la période se termine aujourd'hui")
    before = _cycle(db)

    _tx(db, tomorrow, 70.0, "expense_var", from_acc=COURANT, category="Courses")   # pointée, datée de demain
    db.commit()
    after = _cycle(db)

    assert after["detail"]["pointed_balance"] == pytest.approx(before["detail"]["pointed_balance"] - 70.0)
    assert after["detail"]["planned_expenses"] == before["detail"]["planned_expenses"]
    assert after["end_of_cycle_balance"] == pytest.approx(before["end_of_cycle_balance"] - 70.0, abs=0.01)


def test_pace_gives_what_is_left_after_planned_operations(db):
    _paid_life(db)
    res = get_forecast_tracking(db)
    if res["pace"] is None:
        pytest.skip("la période se termine aujourd'hui")
    _planned(db, date.today() + timedelta(days=1), 120.0)

    pace = get_forecast_tracking(db)["pace"]

    assert pace["planned_balance"] == pytest.approx(res["pace"]["planned_balance"] - 120.0, abs=0.01)
    assert pace["planned_balance"] == pytest.approx(pace["end_balance"] + pace["usual_per_day"] * pace["days_left"], abs=0.01 * pace["days_left"])


def test_instalments_left_are_never_planned_more_than_they_are(db):
    """Trois échéances, deux payées, la troisième en retard : une seule reste à venir, pas celle du mois suivant en plus."""
    db.add(RecurrenceTemplate(id=11, description="Achat en 3 fois", amount=90.0, type="expense_fixed", frequency="Monthly", day_of_month=10,
                              from_account_id=COURANT, category="Achats", max_occurrences=3))
    for month in (1, 2):
        _tx(db, date(2027, month, 10), 90.0, "expense_fixed", from_acc=COURANT, category="Achats", recurrence_id=11)
    db.commit()

    flows = forecast_tracking._planned_recurrences(db, {COURANT}, date(2027, 3, 20), date(2027, 4, 14))

    assert flows == [(date(2027, 3, 21), -90.0)]


def test_late_recurrence_on_the_last_day_of_the_month_is_still_due(db):
    db.add(RecurrenceTemplate(id=12, description="Loyer", amount=900.0, type="expense_fixed", frequency="Monthly", day_of_month=31,
                              from_account_id=COURANT, category="Loyer"))
    db.commit()

    flows = forecast_tracking._planned_recurrences(db, {COURANT}, date(2027, 12, 31), date(2028, 1, 2))

    assert flows == [(date(2028, 1, 1), -900.0)]


def test_first_day_follows_a_corrected_period_end(db):
    _paid_life(db)
    res = get_forecast_tracking(db)
    snapshot = db.query(ForecastSnapshot).filter(ForecastSnapshot.scope == "all").one()
    real_end = snapshot.period_end
    snapshot.period_end = real_end - timedelta(days=3)      # comme si la date de paie avait été corrigée depuis
    db.commit()

    assert get_forecast_tracking(db)["period_end"] == res["period_end"] == real_end.isoformat()


def test_next_period_starts_where_the_current_one_ends(db):
    """« Cap sur la prochaine période » part du solde de la tuile « Fin de cycle », et sa fenêtre s'additionne."""
    _paid_life(db)
    summary = get_cockpit_forecast_summary(db)
    cycle, nxt = summary["cycle_forecast"], summary["next_month"]
    if not cycle["detail"] or not nxt.get("period_start"):
        pytest.skip("pas de période de paie connue")
    if nxt["period_start"] != (date.fromisoformat(cycle["detail"]["end_date"]) + timedelta(days=1)).isoformat():
        pytest.skip("la prochaine période ne suit pas la période en cours (paie attendue aujourd'hui)")

    assert nxt["start_balance"] == cycle["end_of_cycle_balance"]
    assert nxt["projected_end_balance"] == pytest.approx(nxt["start_balance"] + nxt["projected_net"], abs=0.01)
    assert nxt["pessimistic_end_balance"] <= nxt["projected_end_balance"] <= nxt["optimistic_end_balance"]


# ── Récurrences annuelles dont le mois n'est pas enregistré : elles tombent le mois où elles sont payées ─────────────
def _yearly(db, rec_id, paid_on, frequency="Yearly", upcoming=None):
    """Charge de 120 € sans mois enregistré, payée à `paid_on`, sa prochaine échéance déjà inscrite à `upcoming`."""
    db.add(RecurrenceTemplate(id=rec_id, description="Assurance annuelle", amount=120.0, type="expense_fixed", frequency=frequency,
                              day_of_month=10, from_account_id=COURANT, category="Assurance"))
    if paid_on:
        _tx(db, paid_on, 120.0, "expense_fixed", from_acc=COURANT, recurrence_id=rec_id, description="Assurance annuelle")
    if upcoming:
        db.add(Transaction(date_saisie=paid_on, date_operation=upcoming, description="Assurance annuelle", amount=120.0,
                           type="expense_fixed", from_account_id=COURANT, recurrence_id=rec_id))
    db.commit()


def test_yearly_charge_paid_in_june_is_not_expected_in_january(db):
    _yearly(db, 9, date(2026, 6, 10), upcoming=date(2027, 6, 10))

    assert forecast_tracking._planned_recurrences(db, {COURANT}, date(2027, 1, 5), date(2027, 1, 28)) == []


def test_yearly_charge_paid_in_january_is_expected_in_january(db):
    _yearly(db, 9, date(2026, 1, 10))

    assert forecast_tracking._planned_recurrences(db, {COURANT}, date(2027, 1, 5), date(2027, 1, 28)) == [(date(2027, 1, 10), -120.0)]


def test_yearly_charge_follows_its_operations_rather_than_its_recorded_month(db):
    """Mois enregistré : mars. Payée le 2 avril, prochaine échéance inscrite le 2 avril : elle n'est pas attendue en mars
    en plus (les échéances se créent d'après la dernière opération, pas d'après le mois enregistré)."""
    _yearly(db, 9, date(2026, 4, 2), upcoming=date(2027, 4, 2))
    db.query(RecurrenceTemplate).filter(RecurrenceTemplate.id == 9).update({"month_of_year": 3, "day_of_month": 28})
    db.commit()

    assert forecast_tracking._planned_recurrences(db, {COURANT}, date(2027, 3, 5), date(2027, 3, 31)) == []


def test_yearly_charge_never_paid_keeps_january(db):
    _yearly(db, 9, None)

    assert forecast_tracking._planned_recurrences(db, {COURANT}, date(2027, 1, 5), date(2027, 1, 28)) == [(date(2027, 1, 10), -120.0)]


def test_quarterly_charge_follows_the_months_it_is_paid(db):
    _yearly(db, 9, date(2026, 11, 10), frequency="Quarterly")

    # Payée en novembre : février, mai, août, novembre. Pas janvier
    assert forecast_tracking._planned_recurrences(db, {COURANT}, date(2027, 1, 5), date(2027, 1, 28)) == []
    assert forecast_tracking._planned_recurrences(db, {COURANT}, date(2027, 2, 5), date(2027, 2, 28)) == [(date(2027, 2, 10), -120.0)]


def test_simulator_does_not_add_a_yearly_charge_to_january(db):
    from app.services.simulator_engine import run_simulation
    _life(db)
    today = date.today()
    paid_month = 6 if today.month != 6 else 7  # ni janvier ni le mois en cours
    upcoming = date(today.year + (paid_month < today.month), paid_month, 10)
    _yearly(db, 9, date(upcoming.year - 1, paid_month, 10), upcoming=upcoming)

    run = run_simulation(db=db, horizon_months=13, account_id=COURANT, income_mode="auto", projection_profile="recommended")
    january = [m for m in run["monthly_data"] if m["month"].endswith("-01")]
    assert january
    assert not [i for m in january for i in m["fixed_items"] if i["description"] == "Assurance annuelle"]


def test_assistant_places_a_yearly_charge_in_the_month_it_is_paid(db):
    from app.services.chat import figures
    _yearly(db, 9, date(2026, 6, 10), upcoming=date(2027, 6, 10))

    assert figures.commitments(db, month=1)["items"][0]["in_month"] == 0.0
    assert figures.commitments(db, month=6)["items"][0]["in_month"] == 120.0


# ── Échéance sautée : ni le simulateur ni le plan du Cockpit ne la prévoient une seconde fois ───────────────────────
def _fixed_in(run, month):
    data = next(m for m in run["monthly_data"] if m["month"] == month.strftime("%Y-%m"))
    return [i for i in data["fixed_items"] if i["description"] == "Assurance annuelle"]


def test_simulator_does_not_plan_a_skipped_monthly_occurrence_again(db):
    from app.services.simulator_engine import run_simulation
    _life(db)
    _yearly(db, 9, _month(-1), frequency="Monthly")
    skipped, following = _month(1), _month(2)
    db.add(Transaction(date_saisie=_month(-1), date_operation=skipped, description="Assurance annuelle", amount=120.0,
                       type="expense_fixed", from_account_id=COURANT, recurrence_id=9, is_skipped=True))
    db.commit()

    run = run_simulation(db=db, horizon_months=4, account_id=COURANT, income_mode="auto", projection_profile="recommended")

    assert _fixed_in(run, skipped) == []
    assert [i["amount"] for i in _fixed_in(run, following)] == [120.0]
    assert forecast_tracking._planned_recurrences(db, {COURANT}, skipped.replace(day=1), skipped.replace(day=28)) == []


def test_simulator_does_not_plan_a_skipped_yearly_occurrence_again(db):
    from app.services.simulator_engine import run_simulation
    _life(db)
    skipped = _month(3)
    _yearly(db, 9, _add_months(skipped, -12))
    db.add(Transaction(date_saisie=_month(-1), date_operation=skipped, description="Assurance annuelle", amount=120.0,
                       type="expense_fixed", from_account_id=COURANT, recurrence_id=9, is_skipped=True))
    db.commit()

    run = run_simulation(db=db, horizon_months=13, account_id=COURANT, income_mode="auto", projection_profile="recommended")

    assert [m["month"] for m in run["monthly_data"] if any(i["description"] == "Assurance annuelle" for i in m["fixed_items"])] == []
