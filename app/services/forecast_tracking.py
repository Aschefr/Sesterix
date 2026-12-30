"""
Cockpit : le réel comparé à la prévision de la période en cours.

La prévision est enregistrée à sa première demande dans la période et suit encore ce qui est saisi ce jour-là ; elle
n'est plus recalculée ensuite : une prévision refaite chaque jour intégrerait les opérations passées et rejoindrait
toujours le réel.
Mode personnel : cycle de paie, jour par jour. Mode organisation : exercice civil, mois par mois.

Le plan jour par jour du mode personnel est aussi le seul calcul de la fin de période : la tuile « Fin de cycle », son
détail, la fin de la courbe à son enregistrement et le repère de rythme en sortent tous.
"""
import json
import logging
import math
from calendar import monthrange
from datetime import date, datetime, timedelta
from typing import Optional

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import Account, ForecastSnapshot, RecurrenceTemplate, Transaction
from app.services.budget_service import budget_period, is_org_mode
from app.services.finance_engine import calculate_balances, predict_next_paycheck
from app.services.simulator_engine import (
    RECENT_HISTORY_MONTHS, _add_months, _recurrence_amount_for_month, cockpit_simulation_settings, recurrence_paid_months,
    run_simulation,
)

logger = logging.getLogger(__name__)

# Dernier passage de la tâche de fond par profil : une fois par heure suffit, une période commence un jour donné
_LAST_BACKGROUND_RUN = {}

DAYS_PER_MONTH = 30.44
# En deçà de cet écart, ce n'est pas un écart : un plein ou un paiement décalé d'un jour
MIN_TOLERANCE = 20.0


def _scope_ids(db: Session, account_id: Optional[int]) -> set:
    if account_id is not None:
        return {account_id}
    return {a.id for a in db.query(Account.id).filter(Account.is_closed == False, Account.type != "Prêt / Emprunt").all()}


def _balance_on(db: Session, ids: set, day: date) -> float:
    balances = calculate_balances(db, end_date=day)
    return round(sum(balances.get(i, 0.0) for i in ids), 2)


def _dated_operations(db: Session, after: date, until: date) -> list:
    return db.query(Transaction).filter(
        Transaction.date_operation > after,
        Transaction.date_operation <= until,
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
        Transaction.counted_cross_profile(),
    ).all()


def _signed_flow(amount: float, from_id: Optional[int], to_id: Optional[int], ids: set) -> float:
    """Même règle que le solde affiché : « Depuis » retire, « Vers » ajoute. Un virement interne au périmètre s'annule."""
    flow = 0.0
    if from_id in ids:
        flow -= amount
    if to_id in ids:
        flow += amount
    return flow


def _planned_recurrences(db: Session, ids: set, today: date, end: date) -> list:
    """(jour, flux) des récurrences attendues d'ici la fin de période et pas encore saisies. Une échéance déjà passée
    arrive au plus tôt demain."""
    flows = []
    placed = {}
    tomorrow = today + timedelta(days=1)
    recurrences = db.query(RecurrenceTemplate).filter(RecurrenceTemplate.is_closed == False).all()
    paid_months = recurrence_paid_months(db)
    month = date(today.year, today.month, 1)
    while month <= end:
        last_day = date(month.year, month.month, monthrange(month.year, month.month)[1])
        entered = {
            row[0] for row in db.query(Transaction.recurrence_id).filter(
                Transaction.date_operation >= month,
                Transaction.date_operation <= last_day,
                Transaction.recurrence_id.isnot(None),
            ).all()
        }
        for rec in recurrences:
            if rec.id in entered:
                continue
            amount = _recurrence_amount_for_month(rec, month.month, paid_months.get(rec.id))
            if amount is None:
                continue
            if rec.max_occurrences and db.query(Transaction).filter(
                Transaction.recurrence_id == rec.id,
                (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
            ).count() + placed.get(rec.id, 0) >= rec.max_occurrences:
                continue
            flow = _signed_flow(amount, rec.from_account_id, rec.to_account_id, ids)
            if not flow:
                continue
            due = max(date(month.year, month.month, min(rec.day_of_month or 1, last_day.day)), tomorrow)
            # En retard le dernier jour du mois : « demain » tombe le mois suivant, elle reste due
            if due <= end:
                flows.append((due, flow))
                placed[rec.id] = placed.get(rec.id, 0) + 1
        month = _add_months(month, 1)
    return flows


def _expected_pay(db: Session, ids: set, run: dict, today: date, end: date, operations: list) -> tuple:
    """(date, montant) de la paie attendue dans la période si rien ne la porte encore."""
    salary = float(run.get("predicted_salary") or 0.0)
    if salary <= 0:
        return None, 0.0
    try:
        pay_date = (predict_next_paycheck(db) or {}).get("date")
    except Exception as exc:
        logger.debug(f"[Suivi] Date de paie indisponible : {exc}")
        return None, 0.0
    if not pay_date or not (today <= pay_date <= end):
        return None, 0.0
    threshold = 0.6 * salary
    # Attendue aujourd'hui : elle est peut-être déjà arrivée, sinon elle compte au plus tôt demain
    received_today = _dated_operations(db, today - timedelta(days=1), today)
    if any(t.type == "income" and t.to_account_id in ids and abs(t.amount) >= threshold for t in [*operations, *received_today]):
        return None, 0.0
    pay_date = max(pay_date, today + timedelta(days=1))
    if pay_date > end:
        return None, 0.0
    if any(r.type == "income" and r.to_account_id in ids and abs(r.amount or 0.0) >= threshold
           for r in db.query(RecurrenceTemplate).filter(RecurrenceTemplate.is_closed == False).all()):
        return None, 0.0
    return pay_date, salary


def _tolerance(stddev: float, months_elapsed: float) -> float:
    return round(max(MIN_TOLERANCE, stddev * math.sqrt(max(0.0, months_elapsed))), 2)


def _recommended_run(db: Session, account_id: Optional[int], horizon: int) -> dict:
    return run_simulation(db=db, horizon_months=horizon, account_id=account_id, income_mode="auto", projection_profile="recommended")


def _usual_per_day(run: dict) -> dict:
    """Par mois, ce que le simulateur projette sans date pour un jour : recettes habituelles, moins les charges sans
    récurrence et les dépenses courantes (une récurrence déjà comptée ce mois-là en est retirée par le simulateur)."""
    rates = {}
    for month in run.get("monthly_data") or []:
        year_num, month_num = int(month["month"][:4]), int(month["month"][5:7])
        days = float(month.get("month_share") or 1.0) * monthrange(year_num, month_num)[1]
        usual = float(month.get("income_usual") or 0.0) - float(month.get("fixed_usual") or 0.0) - float(month.get("variable_expense_projected") or 0.0)
        rates[(year_num, month_num)] = usual / days
    return rates


def _daily_plan(db: Session, account_id: Optional[int], ids: set, today: date, end: date, run: Optional[dict] = None) -> dict:
    """Du jour à la fin de période : les opérations et récurrences à leur date, le reste réparti sur chaque jour.
    Rend les points de la courbe et le détail du solde de fin, qui s'additionne exactement.
    `run` : la projection du Cockpit déjà calculée, pour ne pas la refaire."""
    if run is None:
        months = (end.year - today.year) * 12 + end.month - today.month + 1
        run = run_simulation(db=db, horizon_months=months, account_id=account_id, **cockpit_simulation_settings(db))
    operations = _dated_operations(db, today, end)
    # Saisies jusqu'à aujourd'hui mais pas pointées : déjà dans le solde du jour, montrées avec ce qui reste à passer
    unreconciled = db.query(Transaction).filter(
        Transaction.date_operation <= today,
        Transaction.reconciliation_date == None,
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
        Transaction.counted_cross_profile(),
    ).all()
    by_day, income, expenses, recurrences, not_pointed = {}, 0.0, 0.0, 0.0, 0.0
    for t in [*unreconciled, *operations]:
        flow = _signed_flow(t.amount, t.from_account_id, t.to_account_id, ids)
        if t.date_operation > today:
            by_day[t.date_operation] = by_day.get(t.date_operation, 0.0) + flow
            if t.reconciliation_date is not None:
                # Déjà pointée mais datée plus tard : elle fait partie du solde pointé, pas de ce qui reste à passer
                not_pointed -= flow
                continue
        else:
            not_pointed += flow
        if flow > 0:
            income += flow
        else:
            expenses -= flow
    for due, flow in _planned_recurrences(db, ids, today, end):
        by_day[due] = by_day.get(due, 0.0) + flow
        if flow > 0:
            income += flow
        else:
            recurrences -= flow
    pay_date, pay_amount = _expected_pay(db, ids, run, today, end, operations)
    if pay_date:
        by_day[pay_date] = by_day.get(pay_date, 0.0) + pay_amount
        income += pay_amount

    per_day = _usual_per_day(run)
    stddev = float(run.get("variable_expense_stddev") or 0.0)
    balance = _balance_on(db, ids, today)
    pointed = round(balance - not_pointed, 2)
    points = [{"date": today.isoformat(), "balance": balance, "tolerance": _tolerance(stddev, 0.0)}]
    day = today
    while day < end:
        day += timedelta(days=1)
        balance += per_day.get((day.year, day.month), 0.0) + by_day.get(day, 0.0)
        points.append({"date": day.isoformat(), "balance": round(balance, 2), "tolerance": _tolerance(stddev, (day - today).days / DAYS_PER_MONTH)})
    income, expenses, recurrences = round(income, 2), round(expenses, 2), round(recurrences, 2)
    end_balance = points[-1]["balance"]
    return {
        "points": points,
        "recent_history": bool(run.get("recent_history")),
        "end_date": end.isoformat(),
        "end_balance": end_balance,
        "tolerance": points[-1]["tolerance"],
        "days_left": (end - today).days,
        "pointed_balance": pointed,
        "planned_income": income,
        "planned_expenses": expenses,
        "recurrences_due": recurrences,
        # Le reste : ce qui est réparti sur chaque jour
        "usual_net": round(end_balance - (pointed + income - expenses - recurrences), 2) + 0.0,
    }


def period_forecast(db: Session, account_id: Optional[int] = None, run: Optional[dict] = None, today: Optional[date] = None) -> Optional[dict]:
    """La prévision du jour pour la fin de la période (veille de la paie, ou fin du mois sans cycle de paie) : le chiffre
    de la tuile « Fin de cycle », son détail et sa courbe. Rien en mode organisation, qui suit le mois civil."""
    today = today or date.today()
    ids = _scope_ids(db, account_id)
    period = _current_period(db, today)
    if not ids or period["kind"] == "exercise":
        return None
    return _daily_plan(db, account_id, ids, today, max(period["end"], today), run)


def _monthly_plan(db: Session, account_id: Optional[int], ids: set, today: date, end: date) -> tuple:
    """Du jour à la fin de l'exercice : le solde de fin de chaque mois selon le mode conseillé."""
    months = (end.year - today.year) * 12 + end.month - today.month + 1
    run = _recommended_run(db, account_id, months)
    stddev = float(run.get("variable_expense_stddev") or 0.0)
    points = [{"date": today.isoformat(), "balance": _balance_on(db, ids, today), "tolerance": _tolerance(stddev, 0.0)}]
    for index, month in enumerate(run.get("monthly_data") or []):
        year_num, month_num = int(month["month"][:4]), int(month["month"][5:7])
        last_day = date(year_num, month_num, monthrange(year_num, month_num)[1])
        if last_day > today:
            points.append({"date": last_day.isoformat(), "balance": round(month["baseline_end_balance"], 2), "tolerance": _tolerance(stddev, index + 1)})
    return points, False


def _current_period(db: Session, today: date) -> dict:
    if is_org_mode(db):
        return {"kind": "exercise", "start": date(today.year, 1, 1), "end": date(today.year, 12, 31)}
    period = budget_period(db, 0, today)
    return {"kind": period["kind"], "start": date.fromisoformat(period["start"]), "end": date.fromisoformat(period["end"])}


def _frozen_forecast(db: Session, account_id: Optional[int], ids: set, period: dict, today: date, plan: Optional[dict] = None) -> ForecastSnapshot:
    """La prévision de la période : celle déjà enregistrée, sinon celle d'aujourd'hui. Le jour de son enregistrement
    elle suit encore ce qui est saisi ou supprimé ; elle ne bouge plus à partir du lendemain."""
    scope = f"account:{account_id}" if account_id is not None else "all"
    query = db.query(ForecastSnapshot).filter(ForecastSnapshot.scope == scope, ForecastSnapshot.period_start == period["start"])
    snapshot = query.first()
    if snapshot and today > snapshot.created_on:
        return snapshot
    if period["kind"] == "exercise":
        points, recent = _monthly_plan(db, account_id, ids, today, max(period["end"], today))
    else:
        plan = plan or _daily_plan(db, account_id, ids, today, max(period["end"], today))
        points, recent = plan["points"], plan["recent_history"]
    if snapshot:
        changed = json.loads(snapshot.points) != points or bool(snapshot.recent_history) != recent or snapshot.period_end != period["end"]
        if snapshot.period_kind == period["kind"] and changed:
            snapshot.points, snapshot.recent_history, snapshot.period_end = json.dumps(points), recent, period["end"]
            db.commit()
        return snapshot
    snapshot = ForecastSnapshot(
        scope=scope, period_kind=period["kind"], period_start=period["start"], period_end=period["end"],
        created_on=today, points=json.dumps(points), recent_history=recent,
    )
    db.add(snapshot)
    try:
        db.commit()
    except IntegrityError:
        # Deux demandes simultanées : la première enregistrée fait foi
        db.rollback()
        snapshot = query.first()
    return snapshot


def _real_series(db: Session, ids: set, kind: str, start: date, today: date) -> list:
    """Le solde depuis le début de la période : c'est un fait, il n'a pas besoin d'une prévision déjà enregistrée."""
    if today < start:
        return []
    balance = _balance_on(db, ids, start)
    series = [{"date": start.isoformat(), "balance": balance}]
    if today == start:
        return series
    flows = {}
    for t in _dated_operations(db, start, today):
        flow = _signed_flow(t.amount, t.from_account_id, t.to_account_id, ids)
        if flow:
            flows[t.date_operation] = flows.get(t.date_operation, 0.0) + flow
    day = start
    while day < today:
        day += timedelta(days=1)
        balance += flows.get(day, 0.0)
        is_month_end = day.day == monthrange(day.year, day.month)[1]
        if kind != "exercise" or is_month_end or day == today:
            series.append({"date": day.isoformat(), "balance": round(balance, 2)})
    return series


def _forecast_at(points: list, today: date) -> tuple:
    """Prévision et tolérance à une date, par interpolation entre deux points."""
    previous = points[0]
    for point in points:
        point_date = date.fromisoformat(point["date"])
        if point_date == today:
            return point["balance"], point["tolerance"]
        if point_date > today:
            start = date.fromisoformat(previous["date"])
            share = (today - start).days / max(1, (point_date - start).days)
            return (
                round(previous["balance"] + (point["balance"] - previous["balance"]) * share, 2),
                round(previous["tolerance"] + (point["tolerance"] - previous["tolerance"]) * share, 2),
            )
        previous = point
    return previous["balance"], previous["tolerance"]


def record_period_forecasts(db: Session, profile_id: str, now: Optional[datetime] = None) -> int:
    """Tâche de fond : enregistre la prévision dès le début de la période, sans attendre l'ouverture du Cockpit.
    Pour toute la trésorerie et pour chaque compte, puisque le Cockpit peut afficher l'un ou l'autre."""
    now = now or datetime.now()
    slot = (now.date(), now.hour)
    if _LAST_BACKGROUND_RUN.get(profile_id) == slot:
        return 0
    _LAST_BACKGROUND_RUN[profile_id] = slot

    today = now.date()
    # Indépendant du Simulateur : la courbe du Cockpit s'affiche qu'il soit activé ou non.
    has_activity = db.query(Transaction.id).first() is not None or db.query(RecurrenceTemplate.id).first() is not None
    if not has_activity:
        return 0

    period = _current_period(db, today)
    open_accounts = [a.id for a in db.query(Account.id).filter(Account.is_closed == False).all()]
    created = 0
    for account_id in [None, *open_accounts]:
        scope = f"account:{account_id}" if account_id is not None else "all"
        if db.query(ForecastSnapshot.id).filter(ForecastSnapshot.scope == scope, ForecastSnapshot.period_start == period["start"]).first():
            continue
        ids = _scope_ids(db, account_id)
        if ids:
            _frozen_forecast(db, account_id, ids, period, today)
            created += 1
    return created


def _spending_pace(db: Session, account_id: Optional[int], kind: str, end: date, today: date, plan: Optional[dict] = None) -> Optional[dict]:
    """Le rythme de dépenses d'aujourd'hui, recalculé à chaque demande : contrairement à la prévision, il doit suivre la
    situation. Rien tant que l'historique est trop court pour parler de rythme.
    Cycle de paie : le rythme habituel par jour et le solde où il mène en fin de période, celui de la tuile."""
    if end <= today:
        return None
    if kind == "exercise":
        months = (end.year - today.year) * 12 + end.month - today.month + 1
        run = _recommended_run(db, account_id, months)
        if int(run.get("variable_expense_history_months") or 0) < RECENT_HISTORY_MONTHS:
            return None
        monthly = run.get("monthly_data") or []
        if not monthly:
            return None
        expected = sum(float(m.get("baseline_variable") or 0.0) for m in monthly)
        return {
            "kind": "exercise",
            "expected_spending": round(expected, 2),
            "engageable": round(float(monthly[-1]["baseline_end_balance"]) + expected, 2),
        }
    if plan is None or plan["recent_history"] or plan["days_left"] <= 0:
        return None
    # planned_balance : ce qu'il reste après ce qui est prévu à une date, sans les dépenses courantes
    return {"kind": "cycle", "usual_per_day": round(-plan["usual_net"] / plan["days_left"], 2), "days_left": plan["days_left"],
            "end_balance": plan["end_balance"], "planned_balance": round(plan["end_balance"] - plan["usual_net"], 2)}


def get_forecast_tracking(db: Session, account_id: Optional[int] = None, today: Optional[date] = None) -> dict:
    today = today or date.today()
    ids = _scope_ids(db, account_id)
    has_activity = db.query(Transaction.id).first() is not None or db.query(RecurrenceTemplate.id).first() is not None
    if not ids or not has_activity:
        return {"available": False}

    period = _current_period(db, today)
    plan = None if period["kind"] == "exercise" else _daily_plan(db, account_id, ids, today, max(period["end"], today))
    snapshot = _frozen_forecast(db, account_id, ids, period, today, plan)
    points = json.loads(snapshot.points)
    real = _real_series(db, ids, snapshot.period_kind, snapshot.period_start, today)
    forecast_today, tolerance = _forecast_at(points, today)
    real_today = real[-1]["balance"] if real else forecast_today
    gap = round(real_today - forecast_today, 2)
    status = "on_track" if abs(gap) <= tolerance else ("above" if gap > 0 else "below")
    return {
        "available": True,
        "kind": snapshot.period_kind,
        "period_start": snapshot.period_start.isoformat(),
        "period_end": snapshot.period_end.isoformat(),
        "created_on": snapshot.created_on.isoformat(),
        "is_first_day": today <= snapshot.created_on,
        "recent_history": bool(snapshot.recent_history),
        "points": points,
        "real": real,
        "real_today": real_today,
        "forecast_today": forecast_today,
        "gap": gap,
        "tolerance": tolerance,
        "status": status,
        "pace": _spending_pace(db, account_id, period["kind"], period["end"], today, plan),
    }
