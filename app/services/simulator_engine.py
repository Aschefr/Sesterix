"""
app/services/simulator_engine.py — Moteur de projection et simulation What-If (Sandbox).
Zéro pollution DB : calculs en mémoire à partir des soldes réels, récurrences et événements simulés.
Inclut : projection dépenses variables, saisonnalité, inflation, bandes de confiance ±1σ.
"""
import logging
import json
import math
import statistics
from datetime import date, datetime, timedelta
from typing import List, Dict, Any, Optional
from calendar import monthrange
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models import Account, Transaction, RecurrenceTemplate, Scenario, ScenarioEvent
from app.services.finance_engine import calculate_balances, expected_pay, expected_pay_basis, get_main_account

logger = logging.getLogger(__name__)
import os as _os
import sys as _sys

def _load_presets():
    """Charge les modèles de simulation prédéfinis depuis le fichier JSON externe."""
    _path = _os.path.join(_os.path.dirname(__file__), "simulator_presets.json")
    if not _os.path.exists(_path) and getattr(_sys, 'frozen', False):
        _base = getattr(_sys, '_MEIPASS', _os.path.dirname(_sys.executable))
        _path = _os.path.join(_base, "app", "services", "simulator_presets.json")
        if not _os.path.exists(_path):
            _path = _os.path.join(_base, "simulator_presets.json")
    if _os.path.exists(_path):
        with open(_path, "r", encoding="utf-8") as _f:
            return json.load(_f)
    return []

PRESET_TEMPLATES = _load_presets()


def get_simulator_presets() -> List[Dict[str, Any]]:
    """Retourne la liste des modèles de simulation prédéfinis."""
    return PRESET_TEMPLATES


# Profil standard de saisonnalité (Vacances & Fêtes) : calibré pour représenter les variations calendaires typiques
# (Pics été et Noël, creux d'hiver, somme et moyenne rigoureusement normalisées à 1.00 sur 12 mois)
PRESET_STANDARD_SEASONALITY = {
    1: 0.90,   # Janvier (-10%, creux post-fêtes)
    2: 0.90,   # Février (-10%, hiver)
    3: 0.95,   # Mars (-5%)
    4: 0.95,   # Avril (-5%)
    5: 1.00,   # Mai (neutre)
    6: 1.05,   # Juin (+5%, début d'été)
    7: 1.15,   # Juillet (+15%, vacances d'été)
    8: 1.20,   # Août (+20%, vacances d'été, sorties, voyages)
    9: 1.10,   # Septembre (+10%, rentrée scolaire)
    10: 0.95,  # Octobre (-5%)
    11: 0.90,  # Novembre (-10%)
    12: 1.30   # Décembre (+30%, fêtes et cadeaux)
}


def recurrence_paid_months(db: Session) -> Dict[int, int]:
    """Par récurrence, le mois de sa dernière opération : c'est de là que partent ses prochaines échéances annuelles,
    semestrielles ou trimestrielles (routers/recurrences.py les crée d'après la dernière opération, et ne regarde le
    mois enregistré, souvent vide, que s'il n'y en a aucune)."""
    rows = db.query(Transaction.recurrence_id, func.max(Transaction.date_operation)).filter(
        Transaction.recurrence_id.isnot(None)).group_by(Transaction.recurrence_id).all()
    return {rec_id: last.month for rec_id, last in rows if last}


def _recurrence_amount_for_month(rec, month: int, paid_month: Optional[int] = None) -> Optional[float]:
    """Montant d'une récurrence pour un mois calendaire, ou None si elle ne tombe pas ce mois-là.
    `paid_month` : le mois de sa dernière opération (recurrence_paid_months). Il passe avant le mois enregistré, comme
    à la création des échéances ; sans l'un ni l'autre, janvier."""
    raw_freq = (rec.frequency or "monthly").strip().lower()
    if month in (getattr(rec, "excluded_months", None) or []) and raw_freq in ("monthly", "weekly", "bi-weekly", "bi-monthly"):
        return None  # Mois sans prélèvement
    base_m = paid_month or rec.month_of_year or 1
    amount = abs(float(rec.amount or 0.0))  # Le sens vient du type : une charge saisie en négatif reste une charge
    if raw_freq in ("monthly", "mensuel", "mensuelle"):
        return amount
    if "year" in raw_freq or "annuel" in raw_freq:
        return amount if month == base_m else None
    if "semi" in raw_freq or "semestr" in raw_freq:  # Tous les 6 mois, calé sur base_m
        return amount if month in (base_m, (base_m + 5) % 12 + 1) else None
    if "quarter" in raw_freq or "trimestr" in raw_freq:
        return amount if month in [(base_m - 1 + 3 * i) % 12 + 1 for i in range(4)] else None
    if "bimestr" in raw_freq:
        return amount if month in [(base_m - 1 + 2 * i) % 12 + 1 for i in range(6)] else None
    if "bi-week" in raw_freq or "bi-hebdo" in raw_freq or "quinzain" in raw_freq or "bi-month" in raw_freq:  # 26 échéances / 12 mois
        return amount * 2.167
    if "week" in raw_freq or "hebdo" in raw_freq:  # 52 échéances / 12 mois
        return amount * 4.333
    return amount


def _add_months(sourcedate: date, months: int) -> date:
    """Ajoute N mois à une date en gérant correctement la fin de mois."""
    month = sourcedate.month - 1 + months
    year = sourcedate.year + month // 12
    month = month % 12 + 1
    day = min(sourcedate.day, monthrange(year, month)[1])
    return date(year, month, day)


# Mode organisation : part des flux de l'année à partir de laquelle une opération isolée est jugée exceptionnelle,
# selon la sensibilité aux valeurs extrêmes (5 = rien n'est écarté)
ORG_EXCEPTIONAL_SHARE = {1: 0.05, 2: 0.10, 3: 0.15, 4: 0.25}
# Une organisation vit sur un cycle annuel (dotation, chèques-vacances, colis de fin d'année)
ORG_VARIABLE_WINDOW_MONTHS = 12
PERSONAL_VARIABLE_WINDOW_MONTHS = 6
# Mode conseillé : les dépenses courantes se lisent sur un an et demi, la fenêtre la plus proche du réel mesuré sur l'historique
RECOMMENDED_VARIABLE_WINDOW_MONTHS = 18
# Mode conseillé : seuls les achats géants sortent de la moyenne, le reste fait partie de la vie courante
DEFAULT_OUTLIER_SENSITIVITY = 4
# Part des recettes habituelles (hors paie) comptée chaque mois en mode conseillé : elles arrivent par paquets, un mois
# ordinaire en reçoit bien moins que la moyenne : à 100 %, la prévision d'un mois ordinaire était trop haute
DEFAULT_USUAL_INCOME_SHARE = 0.5
# Mode organisation : marge du curseur de prudence quand aucune année complète ne permet de comparer
ORG_SHORT_HISTORY_MARGIN = 0.10
# Coup dur du curseur de scénario, au-delà de ce que l'historique montre
STRESS_EXPENSE_UPLIFT = 0.20
STRESS_INFLATION_RATE = 0.02
# En deçà de ces mois d'historique, les dépenses saisies ne disent pas encore le train de vie
RECENT_HISTORY_MONTHS = 4


def _elapsed_months(first_activity: Optional[date], window_start: date, window_end: date, seen=None) -> int:
    """Mois écoulés dans la fenêtre depuis la première opération de la trésorerie. `seen` : dates des opérations de
    ce genre sur toute la trésorerie, jamais celles du seul compte affiché (la somme des comptes redonne le global). Quand l'historique commence dans la seconde moitié d'un mois et qu'aucune de ces opérations n'y
    figure, ce mois n'est pas un mois sans dépense mais un mois pas encore observé : il ne compte pas (un loyer vu une
    fois en cinq semaines d'historique était divisé par deux)."""
    if not first_activity:
        return 0
    start = max(first_activity, window_start)
    months = (window_end.year - start.year) * 12 + window_end.month - start.month
    if (seen is not None and first_activity > window_start and start.day - 1 > monthrange(start.year, start.month)[1] / 2
            and not any((d.year, d.month) == (start.year, start.month) for d in seen)):
        months -= 1
    return max(0, months)


def square_lines(row: dict, income="projected_income", fixed="fixed_charges", variable="variable_expenses",
                 total="total_expenses", net="projected_net") -> dict:
    """Carte de prévision : chaque ligne est arrondie de son côté, si bien que la marge affichée pouvait différer d'un
    centime de « recettes - charges fixes - dépenses variables ». Total des dépenses et marge sont repris sur les lignes
    affichées ; un écart de plus de deux centimes n'est pas un arrondi et reste."""
    if None in (row.get(income), row.get(fixed), row.get(variable), row.get(net)):
        return row
    squared = round(row[income] - row[fixed] - row[variable], 2)
    if round(abs(squared - row[net]), 2) <= 0.02:
        row[net] = squared
        if row.get(total) is not None and round(abs(row[fixed] + row[variable] - row[total]), 2) <= 0.02:
            row[total] = round(row[fixed] + row[variable], 2)
    return row


def history_months(db: Session, today: date) -> Optional[int]:
    """Mois complets d'opérations avant le mois en cours ; None sans aucune opération. Sous RECENT_HISTORY_MONTHS,
    le Cockpit présente le reste à vivre comme provisoire : des charges régulières n'ont pas encore été vues."""
    first = db.query(func.min(Transaction.date_operation)).filter(
        Transaction.date_operation <= today,
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
    ).scalar()
    if first is None:
        return None
    return _elapsed_months(first, first, date(today.year, today.month, 1))


def _isolated_exceptional_ids(db: Session, txs: list, outlier_sens: int, first_activity: Optional[date], window_end: date) -> set:
    """Mode organisation : les grosses opérations sont normales. Seule est écartée une opération qui pèse lourd
    sur l'année et qu'aucune opération comparable n'accompagne depuis trois ans. Sans deux ans d'historique, rien
    ne permet de dire qu'elle ne reviendra pas : elle reste comptée."""
    share = ORG_EXCEPTIONAL_SHARE.get(outlier_sens)
    if not share or not first_activity or first_activity > _add_months(window_end, -24):
        return set()
    threshold = share * sum(abs(t.amount) for t in txs)
    isolated = set()
    for t in txs:
        amount = abs(t.amount)
        if amount <= 0 or amount < threshold:
            continue
        peers = db.query(Transaction.id).filter(
            Transaction.id != t.id,
            Transaction.type == t.type,
            func.abs(Transaction.amount) >= 0.5 * amount,
            Transaction.date_operation >= _add_months(t.date_operation, -36),
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
        )
        peers = peers.filter(Transaction.category == t.category) if t.category else peers.filter(Transaction.description == t.description)
        if peers.first() is None:
            isolated.add(t.id)
    return isolated


def _personal_variable_outlier_ids(txs: list, outlier_sens: int) -> set:
    """Mode personnel : les achats exceptionnels (véhicule, gros électroménager) ne doivent pas gonfler la moyenne.
    Triple condition : au-delà de la barrière statistique (IQR), d'un seuil absolu et de N fois la médiane."""
    cfg = {
        1: {"iqr_mult": 1.5, "min_thresh": 150.0, "median_mult": 2.0},
        2: {"iqr_mult": 2.0, "min_thresh": 250.0, "median_mult": 3.0},
        3: {"iqr_mult": 2.5, "min_thresh": 400.0, "median_mult": 4.0},
        4: {"iqr_mult": 3.5, "min_thresh": 800.0, "median_mult": 6.0},
    }.get(outlier_sens)
    if not cfg or len(txs) < 2:
        return set()
    amounts = sorted(abs(t.amount) for t in txs)
    if len(txs) < 5:
        # Trop peu d'opérations pour une barrière statistique : un achat hors norme se juge sur le montant courant
        usual = statistics.median_low(amounts)
        return {
            t.id for t in txs
            if not t.recurrence_id and abs(t.amount) > cfg["min_thresh"] and abs(t.amount) > cfg["median_mult"] * usual
        }
    q1 = amounts[len(amounts) // 4]
    q3 = amounts[3 * len(amounts) // 4]
    upper_fence = q3 + cfg["iqr_mult"] * (q3 - q1)
    median_amt = statistics.median(amounts)
    return {
        t.id for t in txs
        if not t.recurrence_id
        and abs(t.amount) > upper_fence and abs(t.amount) > cfg["min_thresh"] and abs(t.amount) > cfg["median_mult"] * median_amt
    }


def _variable_expenses_in_window(db: Session, window_start: date, window_end: date, treasury_ids: set, target_ids: set,
                                 outlier_sens: int, org_mode: bool, first_activity: Optional[date]) -> tuple:
    """Dépenses variables du périmètre sur la fenêtre : (retenues, écartées, dates des retenues de toute la
    trésorerie). Les dépenses exceptionnelles se jugent sur toute la trésorerie, pour que la somme des comptes redonne
    le global."""
    query = db.query(Transaction).filter(
        Transaction.type == "expense_var",
        Transaction.date_operation >= window_start,
        Transaction.date_operation < window_end,
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
    )
    if treasury_ids:
        query = query.filter(
            Transaction.from_account_id.in_(treasury_ids),
            (Transaction.to_account_id.is_(None) | ~Transaction.to_account_id.in_(treasury_ids))
        )
    treasury_txs = query.all()
    excluded_ids = (
        _isolated_exceptional_ids(db, treasury_txs, outlier_sens, first_activity, window_end)
        if org_mode else _personal_variable_outlier_ids(treasury_txs, outlier_sens)
    )
    target_txs = [t for t in treasury_txs if not target_ids or t.from_account_id in target_ids]
    return ([t for t in target_txs if t.id not in excluded_ids], [t for t in target_txs if t.id in excluded_ids],
            [t.date_operation for t in treasury_txs if t.id not in excluded_ids])


def _org_year_totals(db: Session, treasury_ids: set, window_start: date, window_end: date, first_activity: Optional[date], outlier_sens: int) -> tuple:
    """Recettes par catégorie et dépenses des deux dernières années d'une organisation, sur toute la trésorerie."""
    previous_start = _add_months(window_start, -12)
    txs = db.query(Transaction).filter(
        Transaction.type.in_(("income", "expense_fixed", "expense_var")),
        Transaction.date_operation >= previous_start,
        Transaction.date_operation < window_end,
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
    ).all()
    # Une recette isolée ne figure déjà pas dans la référence
    isolated = _isolated_exceptional_ids(
        db, [t for t in txs if t.type == "income" and t.date_operation >= window_start and t.to_account_id in treasury_ids],
        outlier_sens, first_activity, window_end
    )
    last_income, previous_income = {}, {}
    last_expense = previous_expense = 0.0
    for t in txs:
        if t.id in isolated:
            continue
        is_last_year = t.date_operation >= window_start
        amount = abs(t.amount)
        if t.type == "income":
            if t.to_account_id in treasury_ids:
                incomes = last_income if is_last_year else previous_income
                incomes[t.category] = incomes.get(t.category, 0.0) + amount
        elif t.from_account_id in treasury_ids and t.to_account_id not in treasury_ids:
            if is_last_year:
                last_expense += amount
            else:
                previous_expense += amount
    return last_income, previous_income, last_expense, previous_expense


def _org_prudence_ratios(db: Session, treasury_ids: set, window_start: date, window_end: date, first_activity: Optional[date], outlier_sens: int) -> tuple:
    """Mode organisation, curseur de prudence au maximum, rapporté à la dernière année : (recettes, dépenses).
    Ne restent que les recettes revenues l'année d'avant, au plus bas des deux années, et les dépenses de l'année
    la plus chère. Calculé sur toute la trésorerie, pour que la somme des comptes redonne le global."""
    if not first_activity:
        return 1.0, 1.0
    if first_activity.replace(day=1) > _add_months(window_start, -12):
        return 1.0 - ORG_SHORT_HISTORY_MARGIN, 1.0 + ORG_SHORT_HISTORY_MARGIN
    last_income, previous_income, last_expense, previous_expense = _org_year_totals(
        db, treasury_ids, window_start, window_end, first_activity, outlier_sens
    )
    total_income = sum(last_income.values())
    income_ratio = sum(min(amount, previous_income.get(cat, 0.0)) for cat, amount in last_income.items()) / total_income if total_income else 1.0
    expense_ratio = max(1.0, previous_expense / last_expense) if last_expense else 1.0
    return income_ratio, expense_ratio


def _org_scenario_bounds(db: Session, treasury_ids: set, window_start: date, window_end: date, first_activity: Optional[date], outlier_sens: int) -> dict:
    """Bornes du curseur de scénario pour une organisation, rapportées à la dernière année. Coup dur : recettes revenues
    deux années de suite, et un écart de dépenses aussi grand que celui constaté entre les deux années. Année favorable :
    la meilleure année pour les recettes, la moins chère pour les dépenses."""
    income_stress, expense_stress = _org_prudence_ratios(db, treasury_ids, window_start, window_end, first_activity, outlier_sens)
    bounds = {"favorable_available": False, "income_stress": income_stress, "expense_stress": expense_stress, "income_favor": 1.0, "expense_favor": 1.0}
    if not first_activity or first_activity.replace(day=1) > _add_months(window_start, -12):
        return bounds
    last_income, previous_income, last_expense, previous_expense = _org_year_totals(
        db, treasury_ids, window_start, window_end, first_activity, outlier_sens
    )
    total_income = sum(last_income.values())
    bounds["favorable_available"] = True
    if total_income:
        bounds["income_favor"] = max(1.0, sum(previous_income.values()) / total_income)
    if last_expense and previous_expense:
        bounds["expense_favor"] = min(1.0, previous_expense / last_expense)
        bounds["expense_stress"] = max(expense_stress, last_expense / previous_expense)
    return bounds


def _personal_scenario_bounds(db: Session, treasury_ids: set, window_start: date, window_end: date, first_activity: Optional[date], outlier_sens: int,
                              predicted_salary: float, salary_ids: set, planned_categories: set) -> dict:
    """Côté favorable du curseur de scénario, rapporté au mode conseillé : la meilleure des deux dernières années pour les
    recettes hors salaire, la moins chère pour les dépenses courantes. Sans deux ans d'historique, rien ne permet de le dire."""
    bounds = {"favorable_available": False, "income_favor": 1.0, "expense_favor": 1.0}
    previous_start = _add_months(window_start, -12)
    if not first_activity or first_activity.replace(day=1) > previous_start:
        return bounds
    bounds["favorable_available"] = True
    last = _recurring_other_income(db, treasury_ids, treasury_ids, window_start, window_end, first_activity, predicted_salary, salary_ids, planned_categories, True)
    previous = _recurring_other_income(db, treasury_ids, treasury_ids, previous_start, window_start, first_activity, predicted_salary, salary_ids, planned_categories, True)
    if last > 0:
        bounds["income_favor"] = max(1.0, previous / last)

    def yearly_spending(start, end):
        kept, _, _ = _variable_expenses_in_window(db, start, end, treasury_ids, treasury_ids, outlier_sens, False, first_activity)
        return sum(abs(t.amount) for t in kept)

    usual_start = _add_months(window_end, -RECOMMENDED_VARIABLE_WINDOW_MONTHS)
    usual = yearly_spending(usual_start, window_end) / max(1, _elapsed_months(first_activity, usual_start, window_end))
    if usual > 0:
        bounds["expense_favor"] = min(1.0, min(yearly_spending(window_start, window_end), yearly_spending(previous_start, window_start)) / 12.0 / usual)
    return bounds


def _recurring_other_income(db: Session, treasury_ids: set, target_ids: set, window_start: date, window_end: date, first_activity: Optional[date],
                            predicted_salary: float, salary_ids: set, planned_categories: set, salary_account_targeted: bool) -> float:
    """Recettes régulières au-delà du salaire et des récurrences, en moyenne mensuelle sur la dernière année :
    remboursements, ventes, prestations présents sur au moins deux mois, et primes versées avec le salaire. Une recette
    unique (prêt, gain) ne compte pas, ni une recette de l'ordre d'un salaire sans précédent l'année d'avant. La récurrence
    se juge sur toute la trésorerie pour que la somme des comptes redonne le global."""
    txs = db.query(Transaction).filter(
        Transaction.type == "income",
        Transaction.date_operation >= _add_months(window_end, -24),
        Transaction.date_operation < window_end,
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
    ).all()
    txs = [t for t in txs if t.to_account_id in treasury_ids and t.from_account_id not in treasury_ids]
    salary_categories = {
        row[0] for row in db.query(Transaction.category).filter(
            Transaction.type == "income",
            (Transaction.is_salary == True) | Transaction.id.in_(salary_ids or {-1})
        ).distinct().all()
    }
    months_by_category = {}
    for t in txs:
        months_by_category.setdefault(t.category, set()).add((t.date_operation.year, t.date_operation.month))

    last_year = [t for t in txs if t.date_operation >= window_start and t.to_account_id in target_ids]
    seen_year_before = {t.category for t in txs if t.date_operation < window_start}
    months = max(1, _elapsed_months(first_activity, window_start, window_end))
    other = sum(
        abs(t.amount) for t in last_year
        if not t.recurrence_id
        and t.category not in salary_categories and t.category not in planned_categories
        and len(months_by_category[t.category]) >= 2
        and not (predicted_salary > 0 and abs(t.amount) >= 0.6 * predicted_salary and t.category not in seen_year_before)
    ) / months
    # Une prime ne se distingue du salaire que sur une année complète
    salary_extras = 0.0
    if predicted_salary > 0 and salary_account_targeted and months >= 12:
        salary_extras = max(0.0, sum(abs(t.amount) for t in last_year if t.category in salary_categories) / months - predicted_salary)
    return other + salary_extras


def _unplanned_fixed_expense(db: Session, treasury_ids: set, target_ids: set, window_end: date, first_activity: Optional[date],
                             planned_categories: set) -> float:
    """Charges fixes payées sans récurrence configurée, en moyenne mensuelle sur 6 mois : la projection les connaît
    sinon pas."""
    window_start = _add_months(window_end, -6)
    treasury_charges = [
        t for t in db.query(Transaction).filter(
            Transaction.type == "expense_fixed",
            Transaction.date_operation >= window_start,
            Transaction.date_operation < window_end,
            Transaction.recurrence_id.is_(None),
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
        ).all()
        if t.from_account_id in treasury_ids and t.to_account_id not in treasury_ids and t.category not in planned_categories
    ]
    months = _elapsed_months(first_activity, window_start, window_end, [t.date_operation for t in treasury_charges])
    return sum(abs(t.amount) for t in treasury_charges if t.from_account_id in target_ids) / max(1, months)


def _monthly_envelope_equivalent(budget) -> float:
    """Montant mensuel d'une enveloppe selon sa période (voir Budget.monthly_amount). Une enveloppe sans terme ou
    sans fenêtre n'a pas de rythme mensuel : elle ne renseigne pas sur la dépense courante."""
    amount = float(budget.monthly_amount or 0.0)
    if budget.period == "yearly":
        return amount / 12.0
    if budget.period == "custom" and budget.start_date and budget.end_date:
        months = (budget.end_date.year - budget.start_date.year) * 12 + budget.end_date.month - budget.start_date.month + 1
        return amount / max(1, months)
    if budget.period in ("indefinite", "custom"):
        return 0.0
    return amount


def _cold_start_variable_expense(db: Session, today: date) -> float:
    """Dépense variable mensuelle de départ quand la trésorerie n'a aucun historique : les enveloppes de dépenses
    libres ramenées au mois. Les enveloppes de charges fixes sont déjà projetées par les récurrences."""
    from app.models import Budget, BudgetCategory
    from app.services.budget_service import _fixed_envelope_ids, is_org_mode

    budgets = db.query(Budget).filter(Budget.envelope_type == "spending", Budget.is_closed == False).all()
    cats_by_budget = {
        b.id: [bc.category_name for bc in db.query(BudgetCategory).filter(BudgetCategory.budget_id == b.id).all()]
        for b in budgets
    }
    fixed_ids = _fixed_envelope_ids(db, budgets, cats_by_budget, today) if not is_org_mode(db) else set()
    return sum(_monthly_envelope_equivalent(b) for b in budgets if b.id not in fixed_ids)


def run_simulation(
    db: Session,
    horizon_months: int = 12,
    account_id: Optional[int] = None,
    scenario_id: Optional[int] = None,
    custom_events: Optional[List[Dict[str, Any]]] = None,
    income_mode: str = "auto",
    custom_income_amount: Optional[float] = None,
    inflation_rate: float = 0.0,
    variable_expense_adjustment_pct: float = 0.0,
    projection_profile: str = "realistic",
    conservative_weight: Optional[float] = None,
    outlier_sensitivity: int = DEFAULT_OUTLIER_SENSITIVITY,
    scenario_level: float = 0.0,
    seasonality_mode: str = "disabled",
    seasonality_intensity: float = 1.0,
    usual_income_share: Optional[float] = None
) -> Dict[str, Any]:
    """
    Exécute la projection sur `horizon_months` mois.
    Compare la trajectoire de base (réelle) avec la trajectoire simulée (What-If).
    Supporte un curseur continu de prudence / conservatisme `conservative_weight` (0.0 = 100% Réel, 1.0 = 100% Conservateur).
    Supporte un curseur de scénario `scenario_level` en mode conseillé (-1 = année favorable, 0 = conseillé, 1 = coup dur).
    Supporte un curseur de sensibilité aux dépenses exceptionnelles `outlier_sensitivity` (1 : filtre très fort … 4 : gros achats seulement, 5 : tout inclure).
    Supporte une saisonnalité optionnelle `seasonality_mode` ('disabled', 'historical', 'preset_standard') et son intensité `seasonality_intensity` (0.0 à 1.0).
    Supporte 4 modes de revenu de référence : 'auto', 'historical_n1', 'custom', 'none'.
    Supporte toutes les fréquences de récurrence (mensuelle, annuelle, semestrielle, trimestrielle, bimestrielle, hebdo, bi-hebdo).
    Gère la totalité du patrimoine liquide lorsqu'aucun compte précis n'est sélectionné (comptes courants + livrets d'épargne).
    Zéro modification de la base de données.
    """
    # Mode conseillé : une prévision réaliste. Part des flux certains et y ajoute ce que l'historique montre de régulier
    recommended = projection_profile == "recommended"
    if recommended:
        conservative_weight = 1.0
    elif conservative_weight is not None:
        conservative_weight = max(0.0, min(float(conservative_weight), 1.0))
    elif projection_profile == "conservative":
        conservative_weight = 1.0
    elif projection_profile == "realistic":
        conservative_weight = 0.0
    else:
        conservative_weight = 0.20

    outlier_sens = max(1, min(int(outlier_sensitivity if outlier_sensitivity is not None else DEFAULT_OUTLIER_SENSITIVITY), 5))

    valid_seasonality_modes = {"disabled", "historical", "preset_standard"}
    if seasonality_mode not in valid_seasonality_modes:
        seasonality_mode = "disabled"
    try:
        seasonality_intensity = max(0.0, min(float(seasonality_intensity if seasonality_intensity is not None else 1.0), 1.0))
    except (ValueError, TypeError):
        seasonality_intensity = 1.0
    if seasonality_mode == "disabled":
        seasonality_intensity = 0.0

    logger.info(f"[Simulateur] Lancement projection sur {horizon_months} mois (scénario: {scenario_id}, compte: {account_id}, prudence: {conservative_weight:.2f}, outliers_sens: {outlier_sens}, saisonnalité: {seasonality_mode} [{seasonality_intensity:.0%}], mode_revenu: {income_mode}, inflation: {inflation_rate}, ajustement_var: {variable_expense_adjustment_pct})")

    horizon_months = max(1, min(horizon_months, 300))
    today = date.today()
    start_year = today.year
    start_month = today.month

    # 1. Calcul du solde initial de référence (uniquement rapproché pour exactitude)
    balances = calculate_balances(db, only_reconciled=True)
    target_accounts = []
    if account_id:
        acc = db.query(Account).filter(Account.id == account_id).first()
        if acc:
            target_accounts.append(acc)
            initial_balance = balances.get(acc.id, 0.0)
        else:
            main_acc = get_main_account(db)
            initial_balance = balances.get(main_acc.id, 0.0) if main_acc else 0.0
            if main_acc:
                target_accounts.append(main_acc)
    else:
        # "Tous les comptes liquides" (Comptes courants + Livrets d'épargne)
        target_accounts = db.query(Account).filter(
            Account.is_closed == False,
            Account.type != "Prêt / Emprunt"
        ).all()
        if not target_accounts:
            target_accounts = db.query(Account).filter(Account.is_closed == False).all()
        initial_balance = sum(balances.get(a.id, 0.0) for a in target_accounts)

    target_acc_ids = {a.id for a in target_accounts}
    liquid_acc_ids = {a.id for a in db.query(Account.id).filter(
        Account.is_closed == False,
        Account.type != "Prêt / Emprunt"
    ).all()}
    is_whole_treasury = account_id is None or target_acc_ids >= liquid_acc_ids

    # 2. Récupération des événements de simulation
    events_to_apply = []
    if scenario_id:
        scenario = db.query(Scenario).filter(Scenario.id == scenario_id).first()
        if scenario:
            for ev in scenario.events:
                if ev.is_active:
                    events_to_apply.append({
                        "id": ev.id,
                        "label": ev.label,
                        "event_type": ev.event_type,
                        "amount": float(ev.amount or 0.0),
                        "account_id": ev.account_id,
                        "category": ev.category,
                        "start_date": ev.start_date,
                        "end_date": ev.end_date,
                        "duration_months": ev.duration_months,
                        "is_active": ev.is_active,
                        "notes": ev.notes
                    })

    if custom_events:
        for ev in custom_events:
            is_active = ev.get("is_active", True)
            if is_active:
                st_date = ev.get("start_date")
                if isinstance(st_date, str):
                    try:
                        st_date = datetime.strptime(st_date, "%Y-%m-%d").date()
                    except (ValueError, TypeError):
                        st_date = today
                elif not isinstance(st_date, date):
                    st_date = today

                end_d = ev.get("end_date")
                if isinstance(end_d, str):
                    try:
                        end_d = datetime.strptime(end_d, "%Y-%m-%d").date()
                    except (ValueError, TypeError):
                        end_d = None

                events_to_apply.append({
                    "id": ev.get("id"),
                    "label": ev.get("label", "Événement simulé"),
                    "event_type": ev.get("event_type", "one_off_expense"),
                    "amount": float(ev.get("amount", 0.0)),
                    "account_id": ev.get("account_id"),
                    "category": ev.get("category"),
                    "start_date": st_date,
                    "end_date": end_d,
                    "duration_months": ev.get("duration_months"),
                    "is_active": is_active,
                    "notes": ev.get("notes")
                })

    # Un événement rattaché à un compte ne concerne que ce compte ; sans compte, il suit la projection affichée
    events_to_apply = [ev for ev in events_to_apply if not ev.get("account_id") or ev["account_id"] in target_acc_ids]

    # 3. Pré-chargement des récurrences actives pour génération des instances virtuelles
    active_recurrences = db.query(RecurrenceTemplate).filter(
        RecurrenceTemplate.is_closed == False
    ).all()

    # Récupération de l'historique des salaires et prédiction automatique
    predicted_salary = 0.0
    is_current_month_pay_received = False
    historical_salary_by_month = {}
    seasonal_salary_by_calendar_month = {}
    salary_history_ids = set()

    try:
        from app.services.finance_engine import predict_next_paycheck
        pay_info = predict_next_paycheck(db)
        if pay_info and pay_info.get("amount"):
            predicted_salary = float(pay_info.get("amount") or 0.0)
            history = pay_info.get("history") or []
            salary_history_ids = {h.get("id") for h in history if h.get("id")}
            current_period_str = f"{today.year:04d}-{today.month:02d}"

            # Détection rigoureuse : la paie du mois en cours est-elle déjà encaissée et présente dans initial_balance ?
            # 1. Transaction rapprochée de salaire déjà enregistrée pour ce mois calendaire
            has_reconciled_salary_tx = db.query(Transaction).filter(
                Transaction.reconciliation_date.isnot(None),
                Transaction.date_operation >= date(today.year, today.month, 1),
                Transaction.date_operation <= date(today.year, today.month, monthrange(today.year, today.month)[1]),
                Transaction.type == "income",
                (Transaction.is_salary == True) | (Transaction.amount >= (0.6 * predicted_salary if predicted_salary > 0 else 1000.0))
            ).first() is not None

            # 2. Le cycle logique a-t-il déjà basculé sur le mois suivant (paie validée/encaissée)
            logical_period = pay_info.get("logical_period")
            is_period_advanced = bool(logical_period and logical_period > current_period_str)

            if is_period_advanced or has_reconciled_salary_tx or pay_info.get("is_period_validated"):
                is_current_month_pay_received = True
            else:
                is_current_month_pay_received = False

            for h in history:
                if h.get("amount") is not None and not h.get("is_placeholder"):
                    lp = h.get("logical_period")
                    if lp and "-" in lp:
                        try:
                            hy, hm = map(int, lp.split("-"))
                            # Ne pas inclure le mois courant s'il n'est pas encore perçu pour éviter de fausser la saisonnalité N-1
                            if (hy, hm) == (today.year, today.month) and not is_current_month_pay_received:
                                continue
                            amt = float(h["amount"])
                            historical_salary_by_month[(hy, hm)] = amt
                            # Mémoriser la saisonnalité par mois calendaire (1..12) pour répétition pluriannuelle
                            if hm not in seasonal_salary_by_calendar_month:
                                seasonal_salary_by_calendar_month[hm] = amt
                        except (ValueError, TypeError) as e:
                            logger.debug(f"[Simulateur] Période ou montant historique invalide dans pay_info: {e}")
    except Exception as e:
        logger.warning(f"[Simulateur] Impossible d'estimer la paie automatique: {e}")

    # Vérifier si une récurrence active du périmètre porte déjà le salaire principal (pour éviter le double compte)
    is_salary_in_recurrence = any(
        r.type == "income" and r.amount >= (0.6 * predicted_salary) and r.to_account_id in target_acc_ids
        for r in active_recurrences
    ) if predicted_salary > 0 else False

    # ── 3B. Projection des dépenses variables (moyenne glissante + saisonnalité) ──
    from app.services.budget_service import is_org_mode
    org_mode = is_org_mode(db)
    treasury_ids = liquid_acc_ids | target_acc_ids
    current_month_start = date(today.year, today.month, 1)
    twelve_months_ago = _add_months(current_month_start, -12)

    # Toutes les moyennes se calculent sur les mois écoulés de la trésorerie entière : la somme des comptes redonne le global
    first_activity_query = db.query(func.min(Transaction.date_operation)).filter(
        Transaction.date_operation < current_month_start,
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
    )
    if treasury_ids:
        first_activity_query = first_activity_query.filter(
            Transaction.from_account_id.in_(treasury_ids) | Transaction.to_account_id.in_(treasury_ids)
        )
    first_activity = first_activity_query.scalar()

    avg_variable_expense = 0.0
    variable_expense_stddev = 0.0
    seasonal_expense_coefficients = {}  # mois_calendaire (1..12) -> coefficient multiplicateur
    variable_expense_history_months = 0
    seasonal_history_months = 0
    excluded_outlier_txs = []
    excluded_outliers_count = 0
    excluded_outliers_total = 0.0
    recurring_variable_share = {}  # recurrence_id -> part de cette récurrence dans la moyenne mensuelle

    try:
        variable_window_start = _add_months(
            current_month_start,
            -(ORG_VARIABLE_WINDOW_MONTHS if org_mode else RECOMMENDED_VARIABLE_WINDOW_MONTHS if recommended else PERSONAL_VARIABLE_WINDOW_MONTHS)
        )
        filtered_var_txs, excluded_outlier_txs, treasury_var_dates = _variable_expenses_in_window(
            db, variable_window_start, current_month_start, treasury_ids, target_acc_ids, outlier_sens, org_mode, first_activity
        )
        for t in excluded_outlier_txs:
            logger.info(f"[Simulateur] Outlier exclu de la projection variable : opération #{t.id} (sensibilité={outlier_sens})")

        # Regrouper par mois (après filtrage outliers)
        var_by_month = {}
        for t in filtered_var_txs:
            key = (t.date_operation.year, t.date_operation.month)
            var_by_month.setdefault(key, 0.0)
            var_by_month[key] += abs(t.amount)

        excluded_outliers_count = len(excluded_outlier_txs)
        excluded_outliers_total = sum(abs(t.amount) for t in excluded_outlier_txs)

        if var_by_month:
            # Un mois écoulé sans dépense compte dans la moyenne
            variable_expense_history_months = max(
                len(var_by_month), _elapsed_months(first_activity, variable_window_start, current_month_start, treasury_var_dates)
            )
            monthly_amounts = list(var_by_month.values()) + [0.0] * (variable_expense_history_months - len(var_by_month))
            avg_variable_expense = sum(monthly_amounts) / len(monthly_amounts)
            if len(monthly_amounts) >= 2:
                variance = sum((x - avg_variable_expense) ** 2 for x in monthly_amounts) / (len(monthly_amounts) - 1)
                variable_expense_stddev = math.sqrt(variance)
            for t in filtered_var_txs:
                if t.recurrence_id:
                    recurring_variable_share[t.recurrence_id] = recurring_variable_share.get(t.recurrence_id, 0.0) + abs(t.amount) / len(monthly_amounts)
            logger.info(
                f"[Simulateur] Dépenses variables - moyenne {len(monthly_amounts)} mois: {avg_variable_expense:.2f} €, "
                f"écart-type: {variable_expense_stddev:.2f} €"
                f"{f', outliers exclus: {excluded_outliers_count} ({excluded_outliers_total:.2f} €)' if excluded_outliers_count else ''}"
            )

        # ── Saisonnalité sur 12 derniers mois (profil par mois calendaire 1-12 avec filtrage outliers) ──
        # Restreint strictement aux dépenses variables (expense_var), les charges fixes ayant leur propre calendrier
        filtered_seasonal_txs, _, _ = _variable_expenses_in_window(
            db, twelve_months_ago, current_month_start, treasury_ids, target_acc_ids, outlier_sens, org_mode, first_activity
        )

        # Regrouper par (année, mois) pour dénombrer les mois d'historique effectifs
        seasonal_monthly_sums = {}
        for t in filtered_seasonal_txs:
            k = (t.date_operation.year, t.date_operation.month)
            seasonal_monthly_sums.setdefault(k, 0.0)
            seasonal_monthly_sums[k] += abs(t.amount)

        seasonal_history_months = len(seasonal_monthly_sums)

        # Calcul des moyennes par mois calendaire (1..12)
        cal_month_totals = {}
        cal_month_counts = {}
        for (yr, mo), total_amt in seasonal_monthly_sums.items():
            cal_month_totals.setdefault(mo, 0.0)
            cal_month_totals[mo] += total_amt
            cal_month_counts.setdefault(mo, 0)
            cal_month_counts[mo] += 1

        cal_month_averages = {
            mo: (cal_month_totals[mo] / cal_month_counts[mo])
            for mo in cal_month_totals
        }

        # Profil historique normalisé (moyenne sur 12 mois = 1.00)
        historical_coefficients = {cm: 1.0 for cm in range(1, 13)}
        if seasonal_history_months >= 6 and cal_month_averages:
            global_cal_avg = sum(cal_month_averages.values()) / len(cal_month_averages)
            if global_cal_avg > 0:
                raw_coeffs = {cm: (cal_month_averages[cm] / global_cal_avg if cm in cal_month_averages else 1.0) for cm in range(1, 13)}
                mean_raw = sum(raw_coeffs.values()) / 12.0
                if mean_raw > 0:
                    historical_coefficients = {cm: round(raw_coeffs[cm] / mean_raw, 4) for cm in range(1, 13)}
                logger.info(f"[Simulateur] Coefficients saisonniers historiques normalisés ({seasonal_history_months} mois): {historical_coefficients}")
        else:
            logger.info(f"[Simulateur] Historique saisonnier insuffisant ({seasonal_history_months}/6 mois minimum pour historique réel)")

        # Sélection du profil de base selon seasonality_mode
        if seasonality_mode == "historical":
            if seasonal_history_months >= 6:
                base_seasonal_coeffs = historical_coefficients
            else:
                base_seasonal_coeffs = {cm: 1.0 for cm in range(1, 13)}
        elif seasonality_mode == "preset_standard":
            base_seasonal_coeffs = PRESET_STANDARD_SEASONALITY
        else:
            base_seasonal_coeffs = {cm: 1.0 for cm in range(1, 13)}

        # Application de l'intensité (0.0 = lissage 100%, 1.0 = effet plein)
        if seasonality_mode != "disabled" and seasonality_intensity > 0:
            for cm in range(1, 13):
                base_c = base_seasonal_coeffs.get(cm, 1.0)
                seasonal_expense_coefficients[cm] = 1.0 + seasonality_intensity * (base_c - 1.0)
        else:
            seasonal_expense_coefficients = {cm: 1.0 for cm in range(1, 13)}
    except Exception as e:
        logger.warning(f"[Simulateur] Erreur calcul dépenses variables/saisonnalité: {e}")
        historical_coefficients = {cm: 1.0 for cm in range(1, 13)}
        seasonal_expense_coefficients = {cm: 1.0 for cm in range(1, 13)}

    # ── 3C. Calcul de l'empreinte historique réelle (Revenus réels complets & Charges fixes réelles observées) ──
    historical_real_income_avg = 0.0
    historical_real_fixed_avg = 0.0
    income_history_months = 0
    fixed_history_months = 0
    seasonal_real_income_by_calendar_month = {}
    seasonal_real_fixed_by_calendar_month = {}
    excluded_income_outliers_count = 0
    excluded_income_outliers_total = 0.0

    # Déterminer si le compte cible reçoit le salaire principal
    pay_account_id = None
    if predicted_salary > 0:
        main_pay_tx = db.query(Transaction).filter(
            Transaction.type == "income",
            Transaction.amount >= 0.5 * predicted_salary,
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
        ).order_by(Transaction.date_operation.desc()).first()
        if main_pay_tx:
            pay_account_id = main_pay_tx.to_account_id
        else:
            main_acc = get_main_account(db)
            pay_account_id = main_acc.id if main_acc else None

    receives_salary = not target_acc_ids or bool(pay_account_id and pay_account_id in target_acc_ids)

    # Mode organisation : pas de salaire. Les recettes (dotation annuelle…) reviennent aux mois où elles ont été perçues.
    predicted_salary_for_account = predicted_salary if (receives_salary and not org_mode) else 0.0

    # Compte qui reçoit un revenu personnalisé : celui de la paie, sinon le compte principal
    income_account_id = pay_account_id
    if not income_account_id:
        main_acc = get_main_account(db)
        income_account_id = main_acc.id if main_acc else None
    custom_income_applies = is_whole_treasury or income_account_id in target_acc_ids

    # Paie attendue d'un mois : celle du même mois l'an passé dès qu'on connaît une année de paies (demi-13e mois et primes
    # reviennent aux mêmes mois), sinon la médiane des paies connues, que les primes ne tirent pas vers le haut. Un montant
    # saisi à la main pour une période reste prioritaire.
    pay_overrides = {}
    try:
        for h in (pay_info.get("history") or []) if predicted_salary > 0 else []:
            if h.get("is_override") and h.get("amount") and h.get("logical_period"):
                oy, om = map(int, h["logical_period"].split("-"))
                pay_overrides[(oy, om)] = float(h["amount"])
    except (ValueError, TypeError, NameError):
        pay_overrides = {}

    def salary_floor_for_month(calendar_month: int, year: Optional[int] = None) -> float:
        if org_mode:
            return seasonal_real_income_by_calendar_month.get(calendar_month, org_regular_income)
        if predicted_salary_for_account <= 0:
            return 0.0
        # La règle commune (finance_engine.expected_pay), celle de la « Prochaine paie » affichée
        return expected_pay(historical_salary_by_month, pay_overrides if year is not None else {},
                            year or 0, calendar_month, predicted_salary_for_account) or predicted_salary_for_account

    # ── Cascade intelligente si aucun historique de dépenses variables (Cold Start) ──
    # Réservée à la trésorerie entière : un compte précis sans dépense variable n'en a simplement pas.
    if avg_variable_expense == 0.0 and is_whole_treasury:
        spent_this_month = sum(abs(t.amount) for t in db.query(Transaction).filter(
            Transaction.type == "expense_var",
            Transaction.date_operation >= current_month_start,
            Transaction.date_operation <= today,
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
        ).all() if t.from_account_id in treasury_ids)
        avg_variable_expense = max(_cold_start_variable_expense(db, today), spent_this_month)

    # Historique récent : les enveloppes complètent des dépenses pas encore toutes saisies. Le complément va au compte
    # qui reçoit les revenus, pour que la somme des comptes redonne le global.
    recent_history = not org_mode and first_activity is not None and (
        _elapsed_months(first_activity, twelve_months_ago, current_month_start) < RECENT_HISTORY_MONTHS
    )
    if recent_history and (is_whole_treasury or income_account_id in target_acc_ids):
        window_start = _add_months(current_month_start, -(RECOMMENDED_VARIABLE_WINDOW_MONTHS if recommended else PERSONAL_VARIABLE_WINDOW_MONTHS))
        treasury_var_txs, _, _ = _variable_expenses_in_window(
            db, window_start, current_month_start, treasury_ids, treasury_ids, outlier_sens, org_mode, first_activity
        )
        treasury_avg = sum(abs(t.amount) for t in treasury_var_txs) / max(1, _elapsed_months(
            first_activity, window_start, current_month_start, [t.date_operation for t in treasury_var_txs]))
        avg_variable_expense += max(0.0, _cold_start_variable_expense(db, today) - max(treasury_avg, avg_variable_expense if is_whole_treasury else 0.0))
        if avg_variable_expense > 0:
            logger.info(f"[Simulateur] Cascade: Dépenses variables initialisées via les enveloppes budgétaires ({avg_variable_expense:.2f} €/mois)")

    try:
        # 1. Revenus réels observés (tous flux entrants réels de type income sur 12 mois)
        real_inc_query = db.query(Transaction).filter(
            Transaction.type == "income",
            Transaction.date_operation >= twelve_months_ago,
            Transaction.date_operation < current_month_start,
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
        )
        if treasury_ids:
            real_inc_query = real_inc_query.filter(
                Transaction.to_account_id.in_(treasury_ids),
                (Transaction.from_account_id.is_(None) | ~Transaction.from_account_id.in_(treasury_ids))
            )
        real_inc_txs = real_inc_query.all()

        # Filtrage statistique des rentrées exceptionnelles (outliers de recettes non répétitifs)
        inc_outlier_cfg = {
            1: {"iqr_mult": 1.5, "min_thresh": 500.0, "salary_mult": 1.3},
            2: {"iqr_mult": 2.0, "min_thresh": 800.0, "salary_mult": 1.5},
            3: {"iqr_mult": 3.0, "min_thresh": 1000.0, "salary_mult": 1.8},
            4: {"iqr_mult": 4.5, "min_thresh": 2000.0, "salary_mult": 2.5},
            5: {"iqr_mult": 999999.0, "min_thresh": 999999999.0, "salary_mult": 999999.0}
        }
        inc_cfg = inc_outlier_cfg.get(outlier_sens, inc_outlier_cfg[2])

        filtered_inc_txs = list(real_inc_txs)
        excluded_inc_outliers = []
        if org_mode:
            isolated_income_ids = _isolated_exceptional_ids(db, real_inc_txs, outlier_sens, first_activity, current_month_start)
            filtered_inc_txs = [t for t in real_inc_txs if t.id not in isolated_income_ids]
            excluded_inc_outliers = [t for t in real_inc_txs if t.id in isolated_income_ids]
        elif len(real_inc_txs) >= 4 and outlier_sens < 5:
            inc_amounts = sorted([abs(t.amount) for t in real_inc_txs])
            q1_inc = inc_amounts[len(inc_amounts) // 4]
            q3_inc = inc_amounts[3 * len(inc_amounts) // 4]
            iqr_inc = q3_inc - q1_inc
            upper_fence_inc = q3_inc + inc_cfg["iqr_mult"] * iqr_inc
            import statistics as _stats
            median_inc = _stats.median(inc_amounts)
            
            filtered_inc_txs = []
            for t in real_inc_txs:
                amt = abs(t.amount)
                # Une transaction explicitement marquée salaire ou rattachée à une récurrence n'est jamais un outlier
                if getattr(t, 'is_salary', False) or t.recurrence_id is not None:
                    filtered_inc_txs.append(t)
                    continue

                # Si la transaction fait partie de l'historique détecté de paie ET reste cohérente avec la paie attendue (<= N×)
                if t.id and t.id in salary_history_ids and (predicted_salary == 0 or amt <= inc_cfg["salary_mult"] * predicted_salary):
                    filtered_inc_txs.append(t)
                    continue

                if predicted_salary > 0:
                    is_outlier = (
                        amt > upper_fence_inc
                        and amt > inc_cfg["min_thresh"]
                        and amt > inc_cfg["salary_mult"] * predicted_salary
                    )
                else:
                    is_outlier = (
                        amt > upper_fence_inc
                        and amt > inc_cfg["min_thresh"]
                        and amt > (inc_cfg["salary_mult"] * 2.2) * median_inc
                    )

                if is_outlier:
                    excluded_inc_outliers.append(t)
                    logger.info(
                        f"[Simulateur] Outlier de recette exclu du modèle moyen : {t.description} — {amt:.2f} € "
                        f"(sensibilité={outlier_sens}, fence={upper_fence_inc:.2f}, médiane={median_inc:.2f})"
                    )
                else:
                    filtered_inc_txs.append(t)

        # Les rentrées exceptionnelles se jugent sur toute la trésorerie, le périmètre vient ensuite
        treasury_inc_dates = [t.date_operation for t in filtered_inc_txs]
        if target_acc_ids:
            filtered_inc_txs = [t for t in filtered_inc_txs if t.to_account_id in target_acc_ids]
            excluded_inc_outliers = [t for t in excluded_inc_outliers if t.to_account_id in target_acc_ids]

        excluded_income_outliers_count = len(excluded_inc_outliers)
        excluded_income_outliers_total = sum(abs(t.amount) for t in excluded_inc_outliers)

        inc_by_month = {}
        for t in filtered_inc_txs:
            k = (t.date_operation.year, t.date_operation.month)
            inc_by_month.setdefault(k, 0.0)
            inc_by_month[k] += abs(t.amount)

        if inc_by_month:
            # Une recette ponctuelle se répartit sur la période, et un mois sans recette au cours d'une année complète
            # reste un mois sans recette
            income_history_months = max(len(inc_by_month), _elapsed_months(
                first_activity, twelve_months_ago, current_month_start, treasury_inc_dates))
            historical_real_income_avg = sum(inc_by_month.values()) / income_history_months
            seasonal_inc_by_cal = {}
            for (yr, mo), total_m_inc in inc_by_month.items():
                seasonal_inc_by_cal.setdefault(mo, []).append(total_m_inc)
            for mo, monthly_totals in seasonal_inc_by_cal.items():
                seasonal_real_income_by_calendar_month[mo] = sum(monthly_totals) / len(monthly_totals)

        # 2. Charges fixes réellement débitées sur 12 mois (strictement expense_fixed)
        real_fix_query = db.query(Transaction).filter(
            Transaction.type == "expense_fixed",
            Transaction.date_operation >= twelve_months_ago,
            Transaction.date_operation < current_month_start,
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
        )
        if treasury_ids:
            real_fix_query = real_fix_query.filter(
                Transaction.from_account_id.in_(treasury_ids),
                (Transaction.to_account_id.is_(None) | ~Transaction.to_account_id.in_(treasury_ids))
            )
        treasury_fix_txs = real_fix_query.all()
        real_fix_txs = [t for t in treasury_fix_txs if not target_acc_ids or t.from_account_id in target_acc_ids]

        fix_by_month = {}
        for t in real_fix_txs:
            k = (t.date_operation.year, t.date_operation.month)
            fix_by_month.setdefault(k, 0.0)
            fix_by_month[k] += abs(t.amount)

        if fix_by_month:
            fixed_history_months = max(len(fix_by_month), _elapsed_months(
                first_activity, twelve_months_ago, current_month_start, [t.date_operation for t in treasury_fix_txs]))
            historical_real_fixed_avg = sum(fix_by_month.values()) / fixed_history_months
            seasonal_fix_by_cal = {}
            for (yr, mo), total_m_fix in fix_by_month.items():
                seasonal_fix_by_cal.setdefault(mo, []).append(total_m_fix)
            for mo, monthly_totals in seasonal_fix_by_cal.items():
                seasonal_real_fixed_by_calendar_month[mo] = sum(monthly_totals) / len(monthly_totals)

        effective_inc = historical_real_income_avg if historical_real_income_avg > 0 else predicted_salary_for_account
        effective_fix = historical_real_fixed_avg if historical_real_fixed_avg > 0 else sum(r.amount for r in active_recurrences if r.type != 'income')
        historical_real_net_avg = effective_inc - effective_fix - avg_variable_expense
        logger.info(f"[Simulateur] Empreinte historique réelle: Revenus={historical_real_income_avg:.2f} €/m, Fixe={historical_real_fixed_avg:.2f} €/m, Net={historical_real_net_avg:.2f} €/m")
    except Exception as e:
        logger.warning(f"[Simulateur] Erreur calcul empreinte historique: {e}")
        historical_real_net_avg = (predicted_salary_for_account or 0.0) - avg_variable_expense

    # Mode organisation : recettes déjà reçues ce mois-ci, et virements habituels entre comptes (cycle annuel)
    scenario_income_ratio, scenario_expense_ratio = (
        _org_prudence_ratios(db, treasury_ids, twelve_months_ago, current_month_start, first_activity, outlier_sens)
        if org_mode and not recommended else (1.0, 1.0)
    )

    other_income_avg = unplanned_fixed_avg = 0.0
    if recommended and not org_mode and income_mode in ("auto", "historical_n1"):
        other_income_avg = _recurring_other_income(
            db, treasury_ids, target_acc_ids, twelve_months_ago, current_month_start, first_activity, predicted_salary, salary_history_ids,
            {r.category for r in active_recurrences if r.type == "income"}, receives_salary
        )
    other_income_full_avg = other_income_avg
    share = DEFAULT_USUAL_INCOME_SHARE if usual_income_share is None else max(0.0, min(float(usual_income_share), 1.0))
    other_income_avg *= share
    if recommended and not org_mode:
        unplanned_fixed_avg = _unplanned_fixed_expense(
            db, treasury_ids, target_acc_ids, current_month_start, first_activity,
            {r.category for r in active_recurrences if r.type != "income"}
        )

    # Curseur de scénario du mode conseillé
    scenario_level = max(-1.0, min(1.0, float(scenario_level or 0.0))) if recommended else 0.0
    favorable_available = False
    uncertain_income_year = None
    if recommended:
        if org_mode:
            bounds = _org_scenario_bounds(db, treasury_ids, twelve_months_ago, current_month_start, first_activity, outlier_sens)
        else:
            bounds = _personal_scenario_bounds(
                db, treasury_ids, twelve_months_ago, current_month_start, first_activity, outlier_sens, predicted_salary, salary_history_ids,
                {r.category for r in active_recurrences if r.type == "income"}
            )
        favorable_available = bounds["favorable_available"]
        if scenario_level < 0 and not favorable_available:
            scenario_level = 0.0
        stress, favor = max(0.0, scenario_level), max(0.0, -scenario_level)
        scenario_expense_ratio = 1.0 + (bounds["expense_favor"] - 1.0) * favor
        if org_mode:
            scenario_income_ratio = 1.0 + (bounds["income_stress"] - 1.0) * stress + (bounds["income_favor"] - 1.0) * favor
            scenario_expense_ratio += (bounds["expense_stress"] - 1.0) * stress
            year_income = sum(seasonal_real_income_by_calendar_month.values())
            uncertain_income_year = year_income * ((1.0 - bounds["income_stress"]) * (1.0 - stress) + (bounds["income_favor"] - 1.0) * favor)
        else:
            other_income_avg *= 1.0 - stress + (bounds["income_favor"] - 1.0) * favor
            other_income_full_avg *= 1.0 - stress + (bounds["income_favor"] - 1.0) * favor
            scenario_expense_ratio += STRESS_EXPENSE_UPLIFT * stress
        inflation_rate = float(inflation_rate or 0.0) + STRESS_INFLATION_RATE * stress

    # Organisation récente : une recette présente sur plusieurs mois revient aussi les mois pas encore vécus. Une dotation unique non.
    org_regular_income = 0.0
    if org_mode and first_activity and _elapsed_months(first_activity, twelve_months_ago, current_month_start) < 12:
        org_income_months = {}
        org_income_totals = {}
        for t in filtered_inc_txs:
            org_income_months.setdefault(t.category, set()).add(t.date_operation.month)
            org_income_totals[t.category] = org_income_totals.get(t.category, 0.0) + abs(t.amount)
        org_regular_income = sum(
            total for cat, total in org_income_totals.items() if len(org_income_months[cat]) >= 2
        ) / max(1, _elapsed_months(first_activity, twelve_months_ago, current_month_start))
    income_received_this_month = 0.0
    org_transfers_in_by_month = {}
    org_transfers_out_by_month = {}
    if org_mode:
        received_query = db.query(func.sum(func.abs(Transaction.amount))).filter(
            Transaction.type == "income",
            Transaction.reconciliation_date.isnot(None),
            Transaction.date_operation >= current_month_start,
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
        )
        if target_acc_ids:
            received_query = received_query.filter(Transaction.to_account_id.in_(target_acc_ids))
        income_received_this_month = float(received_query.scalar() or 0.0)

        for t in db.query(Transaction).filter(
            Transaction.type == "transfer",
            Transaction.date_operation >= twelve_months_ago,
            Transaction.date_operation < current_month_start,
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
            Transaction.counted_cross_profile()
        ).all():
            month_key = t.date_operation.month
            if t.to_account_id in target_acc_ids and t.from_account_id not in target_acc_ids:
                org_transfers_in_by_month[month_key] = org_transfers_in_by_month.get(month_key, 0.0) + abs(t.amount)
            elif t.from_account_id in target_acc_ids and t.to_account_id not in target_acc_ids:
                org_transfers_out_by_month[month_key] = org_transfers_out_by_month.get(month_key, 0.0) + abs(t.amount)

    # ── 3D. Normalisation du taux d'inflation ──
    inflation_rate = max(0.0, min(float(inflation_rate or 0.0), 0.20))  # Plafonné à 20%

    # 4. Itération mois par mois sur l'horizon
    monthly_data = []
    current_baseline_bal = initial_balance
    current_simulated_bal = initial_balance

    min_baseline_bal = initial_balance
    min_baseline_date = today.strftime("%Y-%m")
    min_simulated_bal = initial_balance
    min_simulated_date = today.strftime("%Y-%m")

    first_overdraft_date = None
    max_overdraft_amount = 0.0

    # Pré-calcul des occurrences déjà matérialisées en base pour les récurrences limitées (max_occurrences)
    db_rec_occurrences = {}
    for rec in active_recurrences:
        if rec.max_occurrences:
            db_rec_occurrences[rec.id] = db.query(Transaction).filter(
                Transaction.recurrence_id == rec.id,
                (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
            ).count()
        else:
            db_rec_occurrences[rec.id] = 0
    sim_rec_occurrences = {rec.id: 0 for rec in active_recurrences}
    paid_months = recurrence_paid_months(db)

    month_names_fr = [
        "", "Janvier", "Février", "Mars", "Avril", "Mai", "Juin",
        "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"
    ]

    days_in_cur_m = monthrange(today.year, today.month)[1]
    days_left_cur_m = max(0, days_in_cur_m - today.day)
    prorata_m0 = max(0.05, min(1.0, days_left_cur_m / float(days_in_cur_m))) if days_in_cur_m > 0 else 1.0

    for m_offset in range(horizon_months):
        curr_date = _add_months(date(start_year, start_month, 1), m_offset)
        y = curr_date.year
        m = curr_date.month
        month_str = f"{y:04d}-{m:02d}"
        month_label = f"{month_names_fr[m]} {y}"
        first_day = date(y, m, 1)
        last_day = date(y, m, monthrange(y, m)[1])

        # 1. Recensement de toutes les récurrences déjà inscrites pour ce mois (rapprochées OU non)
        # pour éviter d'ajouter des récurrences théoriques en double. Une échéance sautée est inscrite elle aussi :
        # elle ne compte pas, et n'est pas prévue une seconde fois (comme forecast_tracking._planned_recurrences)
        month_all_rec_query = db.query(Transaction.recurrence_id).filter(
            Transaction.date_operation >= first_day,
            Transaction.date_operation <= last_day,
            Transaction.recurrence_id.isnot(None),
        )
        if target_acc_ids:
            month_all_rec_query = month_all_rec_query.filter(
                (Transaction.from_account_id.in_(target_acc_ids)) |
                (Transaction.to_account_id.in_(target_acc_ids))
            )
        existing_rec_template_ids = {r[0] for r in month_all_rec_query.all() if r[0]}

        # 2. Transactions déjà saisies en DB mais non encore rapprochées
        # (seules ces transactions doivent impacter le solde initial, car les rapprochées y sont déjà intégrées)
        # Le mois 0 reprend aussi les mois passés : leurs opérations non rapprochées ne sont pas dans le solde de départ
        tx_query = db.query(Transaction).filter(
            Transaction.reconciliation_date == None,
            Transaction.date_operation <= last_day,
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
            Transaction.counted_cross_profile()
        )
        if m_offset > 0:
            tx_query = tx_query.filter(Transaction.date_operation >= first_day)
        existing_txs = tx_query.all()

        baseline_income = 0.0
        baseline_expense = 0.0

        existing_income_total = 0.0
        existing_fixed_total = 0.0
        existing_var_total = 0.0
        # Virements prévus franchissant le périmètre : absents de l'historique de recettes et de charges
        planned_transfers_in = 0.0
        planned_transfers_out = 0.0
        # Récurrences variables de ce mois, déjà comprises dans la moyenne : leur part n'est pas projetée une seconde fois
        recurring_variable_overlap = 0.0
        recurring_variable_counted = set()
        # Postes des charges fixes du mois (détail lu par l'assistant, sans effet sur les calculs)
        fixed_items = []
        # Opérations planifiées du mois, datées : la carte « prochaine période » les recompte sur ses vraies dates
        dated_flows = []

        for t in existing_txs:
            # Filtrer par compte cible si applicable (flux externes réels uniquement)
            is_in = (not target_acc_ids or t.to_account_id in target_acc_ids) and (not t.from_account_id or not target_acc_ids or t.from_account_id not in target_acc_ids)
            is_out = (not target_acc_ids or t.from_account_id in target_acc_ids) and (not t.to_account_id or not target_acc_ids or t.to_account_id not in target_acc_ids)

            when = t.date_operation.isoformat() if t.date_operation else None
            if (t.type == "income" or (t.type == "transfer" and is_in)) and is_in:
                existing_income_total += abs(t.amount)
                if t.type == "transfer":
                    planned_transfers_in += abs(t.amount)
                dated_flows.append({"date": when, "kind": "income", "amount": abs(t.amount), "transfer": t.type == "transfer",
                                    "salary": t.type == "income" and bool(t.is_salary or (predicted_salary > 0 and abs(t.amount) >= 0.6 * predicted_salary))})
            elif (t.type in ("expense_fixed", "transfer") and is_out):
                existing_fixed_total += abs(t.amount)
                saved = t.type == "transfer" and t.to_account_id in liquid_acc_ids
                fixed_items.append({"description": t.description, "amount": round(abs(t.amount), 2), "date": when, "planned": True,
                                    **({"savings": True} if saved else {})})
                dated_flows.append({"date": when, "kind": "fixed", "amount": abs(t.amount), "transfer": t.type == "transfer", "savings": saved})
                if t.type == "transfer":
                    planned_transfers_out += abs(t.amount)
            elif t.type == "expense_var" and is_out:
                existing_var_total += abs(t.amount)
                dated_flows.append({"date": when, "kind": "variable", "amount": abs(t.amount)})
                # Au mois 0, une échéance déjà passée n'entre pas dans le prorata des jours restants
                if t.recurrence_id in recurring_variable_share and t.recurrence_id not in recurring_variable_counted and (m_offset > 0 or t.date_operation > today):
                    recurring_variable_counted.add(t.recurrence_id)
                    recurring_variable_overlap += recurring_variable_share[t.recurrence_id]

        # 3. Calcul des récurrences théoriques pour ce mois m
        theoretical_fixed_for_month = 0.0
        theoretical_income_for_month = 0.0
        for rec in active_recurrences:
            if rec.id in existing_rec_template_ids:
                continue

            rec_match = False
            is_incoming = False
            is_outgoing = False

            if not target_acc_ids:
                rec_match = True
                if rec.type == "income":
                    is_incoming = True
                else:
                    is_outgoing = True
            else:
                if rec.to_account_id in target_acc_ids and (not rec.from_account_id or rec.from_account_id not in target_acc_ids):
                    rec_match = True
                    is_incoming = True
                elif rec.from_account_id in target_acc_ids and (not rec.to_account_id or rec.to_account_id not in target_acc_ids):
                    rec_match = True
                    is_outgoing = True

            if not rec_match:
                continue

            # Si le mode de revenu est "custom" ou "none", ne pas injecter une récurrence de salaire
            is_salary_rec = (rec.type == "income" and rec.amount >= 0.6 * (predicted_salary if predicted_salary > 0 else 1500.0))
            if is_salary_rec and income_mode in ("custom", "none"):
                continue

            # Vérification du plafond max_occurrences (échéance finie)
            if rec.max_occurrences and (db_rec_occurrences.get(rec.id, 0) + sim_rec_occurrences.get(rec.id, 0)) >= rec.max_occurrences:
                continue

            effective_amt = _recurrence_amount_for_month(rec, m, paid_months.get(rec.id))
            should_apply = effective_amt is not None

            if should_apply:
                sim_rec_occurrences[rec.id] = sim_rec_occurrences.get(rec.id, 0) + 1
                when = date(y, m, min(max(int(rec.day_of_month or 1), 1), last_day.day)).isoformat()
                if is_incoming:
                    theoretical_income_for_month += effective_amt
                    if rec.type == "transfer":
                        planned_transfers_in += effective_amt
                    dated_flows.append({"date": when, "kind": "income", "amount": effective_amt, "transfer": rec.type == "transfer",
                                        "salary": is_salary_rec})
                elif is_outgoing:
                    theoretical_fixed_for_month += effective_amt
                    saved = rec.type == "transfer" and rec.to_account_id in liquid_acc_ids
                    fixed_items.append({"description": rec.description, "amount": round(effective_amt, 2),
                                        "day": rec.day_of_month, "frequency": (rec.frequency or "monthly").lower(),
                                        **({"savings": True} if saved else {})})
                    dated_flows.append({"date": when, "kind": "fixed", "amount": effective_amt, "transfer": rec.type == "transfer",
                                        "savings": saved})
                    if rec.type == "transfer":
                        planned_transfers_out += effective_amt
                    if rec.id in recurring_variable_share:
                        # Comptée en charge théorique à hauteur du curseur de prudence (intégralement au mois 0)
                        recurring_variable_overlap += recurring_variable_share[rec.id] * (1.0 if m_offset == 0 else conservative_weight)

        # Mode organisation : un virement de l'an dernier revient au même mois, sauf s'il est déjà prévu
        if org_mode and m_offset > 0:
            usual_transfer_in = max(0.0, org_transfers_in_by_month.get(m, 0.0) - planned_transfers_in)
            usual_transfer_out = max(0.0, org_transfers_out_by_month.get(m, 0.0) - planned_transfers_out)
            planned_transfers_in += usual_transfer_in
            theoretical_income_for_month += usual_transfer_in
            planned_transfers_out += usual_transfer_out
            theoretical_fixed_for_month += usual_transfer_out

        # 4. Charges fixes projetées :
        month_share = prorata_m0 if m_offset == 0 else 1.0
        total_contractual_fixed = existing_fixed_total + theoretical_fixed_for_month + unplanned_fixed_avg * month_share
        if m_offset == 0:
            # Pour le mois 0 : le solde initial intègre déjà les charges passées rapprochées.
            # Restent les charges saisies non rapprochées et les récurrences théoriques d'ici la fin du mois
            blended_fixed_for_month = total_contractual_fixed
            baseline_expense = total_contractual_fixed
        else:
            # Pour les mois futurs : interpolation continue entre réel saisonnier et total contractuel théorique
            if m in seasonal_real_fixed_by_calendar_month:
                real_fixed_ref = seasonal_real_fixed_by_calendar_month[m] + planned_transfers_out
            elif fixed_history_months >= 12:
                real_fixed_ref = planned_transfers_out
            elif historical_real_fixed_avg > 0:
                real_fixed_ref = historical_real_fixed_avg + planned_transfers_out
            else:
                real_fixed_ref = total_contractual_fixed
            prudent_fixed_ref = total_contractual_fixed
            if org_mode:
                # Une organisation sans récurrence paie quand même ses charges : la prudence ne peut pas les effacer
                prudent_fixed_ref = max(total_contractual_fixed, (real_fixed_ref - planned_transfers_out) * scenario_expense_ratio + planned_transfers_out)
            blended_fixed_for_month = (1.0 - conservative_weight) * real_fixed_ref + conservative_weight * prudent_fixed_ref
            baseline_expense = blended_fixed_for_month

        # 5. Revenus projetés : interpolation continue entre réel et socle contractuel/salaire
        total_contractual_income = existing_income_total + theoretical_income_for_month + other_income_avg * month_share
        salary_floor = salary_floor_for_month(m, y)
        # D'où vient cette paie attendue (même mois l'an passé, médiane, montant saisi) : dit par la carte du Cockpit
        pay_basis = (expected_pay_basis(historical_salary_by_month, pay_overrides, y, m)
                     if not org_mode and predicted_salary_for_account > 0 else None)
        if org_mode:
            # Les recettes planifiées recoupent celles de l'an dernier : on retient la plus haute des deux références
            if m_offset == 0:
                salary_floor = max(0.0, salary_floor - income_received_this_month)
            else:
                salary_floor *= scenario_income_ratio
            cons_income_ref = max(total_contractual_income - planned_transfers_in, salary_floor) + planned_transfers_in
        else:
            cons_income_ref = total_contractual_income + (salary_floor if not is_salary_in_recurrence else 0.0)

        if income_mode in ("historical_n1", "auto"):
            # 1. Recettes réelles de l'année précédente (saisonnier mois par mois)
            if m in seasonal_real_income_by_calendar_month:
                real_income_ref = seasonal_real_income_by_calendar_month[m] + planned_transfers_in
            elif org_mode or income_history_months >= 12:
                # Une organisation reçoit ses recettes à leur mois : une dotation ne s'étale pas sur les autres
                real_income_ref = planned_transfers_in + org_regular_income
            elif historical_real_income_avg > 0:
                real_income_ref = historical_real_income_avg + planned_transfers_in
            else:
                real_income_ref = cons_income_ref
            blended_income = (1.0 - conservative_weight) * real_income_ref + conservative_weight * cons_income_ref
        elif income_mode in ("average", "historical_avg"):
            # 2. Recettes moyennes (moyenne mensuelle sur les 12 derniers mois ou mois existants)
            real_income_ref = historical_real_income_avg + planned_transfers_in if historical_real_income_avg > 0 else cons_income_ref
            blended_income = real_income_ref if recommended else (1.0 - conservative_weight) * real_income_ref + conservative_weight * cons_income_ref
        elif income_mode == "custom":
            # 3. Montant personnalisé, sur le compte qui reçoit les revenus
            blended_income = (float(custom_income_amount or 0.0) if custom_income_applies else 0.0) + planned_transfers_in
        elif income_mode == "none":
            # 4. Désactivé (Scénario zéro salaire) : restent les virements prévus
            blended_income = planned_transfers_in
        else:
            blended_income = cons_income_ref

        if m_offset == 0:
            has_main_salary = any(
                t.type == "income" and abs(t.amount) >= (0.6 * salary_floor) and t.date_operation >= first_day
                for t in existing_txs
                if (not target_acc_ids or t.to_account_id in target_acc_ids)
            ) if salary_floor > 0 else False
            if income_mode == "none":
                # Scénario sans revenu : la paie attendue n'arrive pas ce mois-ci non plus
                baseline_income = total_contractual_income
            elif income_mode == "custom":
                # Le montant choisi remplace la paie attendue, sauf si la paie du mois est déjà arrivée
                pay_already_in = has_main_salary or (is_current_month_pay_received and not org_mode)
                baseline_income = total_contractual_income + (float(custom_income_amount or 0.0) if custom_income_applies and not pay_already_in else 0.0)
            elif org_mode and income_mode in ("historical_n1", "auto", "average", "historical_avg"):
                baseline_income = cons_income_ref
            elif is_current_month_pay_received and not org_mode:
                baseline_income = total_contractual_income
            else:
                if is_salary_in_recurrence or has_main_salary:
                    baseline_income = total_contractual_income
                elif salary_floor > 0 and not org_mode:
                    baseline_income = total_contractual_income + salary_floor
                else:
                    # blended_income contient déjà les recettes prévues du mois
                    baseline_income = max(total_contractual_income, blended_income)
        else:
            baseline_income = blended_income

        # 6. Projection des dépenses variables (socle de vie courante)
        base_variable_projected = 0.0
        variable_expense_projected = 0.0
        seasonal_coeff_m = seasonal_expense_coefficients.get(m, 1.0) if seasonality_mode != "disabled" else 1.0

        if avg_variable_expense > 0:
            if m_offset == 0:
                # Mois 0 : prorata temporis des jours restants d'ici la fin du mois
                base_variable_projected = avg_variable_expense * seasonal_coeff_m * prorata_m0
            else:
                base_variable_projected = avg_variable_expense * seasonal_coeff_m * (1.0 + (scenario_expense_ratio - 1.0) * conservative_weight)
            base_variable_projected = max(0.0, base_variable_projected - recurring_variable_overlap)

            # Appliquer le curseur d'effort budgétaire utilisateur (-100% à +50%)
            var_adj_factor = max(0.0, 1.0 + float(variable_expense_adjustment_pct or 0.0))
            variable_expense_projected = base_variable_projected * var_adj_factor
            baseline_expense += (existing_var_total + variable_expense_projected)
        else:
            baseline_expense += existing_var_total

        # 7. Facteur d'inflation (hors emprunts à taux fixe)
        inflation_factor = 1.0
        inflation_delta = 0.0
        if inflation_rate > 0 and m_offset > 0:
            inflation_factor = (1 + inflation_rate) ** (m_offset / 12.0)
            # Exclusion des emprunts/prêts à taux fixe de l'assiette d'inflation
            loan_keywords = ("prêt", "pret", "emprunt", "crédit", "credit")
            non_inflatable_fixed = 0.0
            for rec in active_recurrences:
                desc = (rec.description or "").lower()
                cat = (rec.category or "").lower()
                if rec.from_account_id in target_acc_ids and rec.to_account_id not in target_acc_ids and any(k in desc or k in cat for k in loan_keywords):
                    non_inflatable_fixed += abs(rec.amount)

            # Un virement vers un autre compte n'a pas d'inflation : seules les dépenses en ont
            inflatable_base = max(0.0, baseline_expense - non_inflatable_fixed - planned_transfers_out)
            inflation_delta = inflatable_base * (inflation_factor - 1.0)
            baseline_expense += inflation_delta

        baseline_net = baseline_income - baseline_expense
        month_start_baseline = current_baseline_bal
        current_baseline_bal += baseline_net


        # ── B. Flux Simulés (What-If) ──
        simulated_events_impact = 0.0
        events_applied_this_month = []

        for ev in events_to_apply:
            ev_type = ev.get("event_type")
            ev_amt = float(ev.get("amount", 0.0))
            ev_start = ev.get("start_date") or today
            ev_dur = int(ev.get("duration_months") or 1)
            ev_end = ev.get("end_date")

            # Déterminer si l'événement s'applique pour le mois en cours
            months_since_start = (y - ev_start.year) * 12 + (m - ev_start.month)

            applies = False
            if ev_type in ("one_off_expense", "one_off_income"):
                if months_since_start == 0:
                    applies = True
            elif ev_type in ("recurring_expense", "recurring_income"):
                if months_since_start >= 0:
                    if ev_end:
                        months_until_end = (ev_end.year - y) * 12 + (ev_end.month - m)
                        if months_until_end >= 0:
                            applies = True
                    elif months_since_start < ev_dur:
                        applies = True
            elif ev_type == "percentage_adjustment":
                if months_since_start >= 0 and months_since_start < ev_dur:
                    applies = True

            if applies:
                if ev_type == "one_off_expense":
                    simulated_events_impact -= ev_amt
                    events_applied_this_month.append(f"{ev['label']} (-{ev_amt:,.2f} €)")
                elif ev_type == "one_off_income":
                    simulated_events_impact += ev_amt
                    events_applied_this_month.append(f"{ev['label']} (+{ev_amt:,.2f} €)")
                elif ev_type == "recurring_expense":
                    simulated_events_impact -= ev_amt
                    events_applied_this_month.append(f"{ev['label']} (-{ev_amt:,.2f} €)")
                elif ev_type == "recurring_income":
                    simulated_events_impact += ev_amt
                    events_applied_this_month.append(f"{ev['label']} (+{ev_amt:,.2f} €)")
                elif ev_type == "percentage_adjustment":
                    pct_delta = (baseline_expense * (ev_amt / 100.0))
                    simulated_events_impact -= pct_delta
                    sign = "+" if ev_amt >= 0 else ""
                    events_applied_this_month.append(f"{ev['label']} ({sign}{ev_amt:.1f}% : -{pct_delta:,.2f} €)")

        simulated_income = baseline_income + max(0.0, simulated_events_impact) if simulated_events_impact > 0 else baseline_income
        simulated_expense = baseline_expense + abs(min(0.0, simulated_events_impact)) if simulated_events_impact < 0 else baseline_expense
        simulated_net = baseline_net + simulated_events_impact
        month_start_simulated = current_simulated_bal
        current_simulated_bal += simulated_net

        # ── C. Suivi des Points Bas et Découverts ──
        if current_baseline_bal < min_baseline_bal:
            min_baseline_bal = current_baseline_bal
            min_baseline_date = month_str

        if current_simulated_bal < min_simulated_bal:
            min_simulated_bal = current_simulated_bal
            min_simulated_date = month_str

        if current_simulated_bal < 0:
            if first_overdraft_date is None:
                first_overdraft_date = month_str
            if abs(current_simulated_bal) > max_overdraft_amount:
                max_overdraft_amount = abs(current_simulated_bal)

        # ── Bandes de confiance canoniques (Théorème Central Limite / Marche Aléatoire : ±σ√t) ──
        # La dispersion d'une somme de variables aléatoires croît avec la racine carrée du temps (diffusion brownienne),
        # évitant l'explosion linéaire artificielle du cône d'incertitude sur les horizons longs (12 à 36 mois).
        t_eff = prorata_m0 if m_offset == 0 else (prorata_m0 + m_offset)
        sigma_cumul = (variable_expense_stddev * math.sqrt(t_eff)) if (variable_expense_stddev > 0 and base_variable_projected > 0) else 0.0
        optimistic_simulated = current_simulated_bal + sigma_cumul
        pessimistic_simulated = current_simulated_bal - sigma_cumul

        fixed_expense_actual = blended_fixed_for_month
        var_expense_actual = existing_var_total + variable_expense_projected
        inflation_delta_actual = inflation_delta if (inflation_rate > 0 and m_offset > 0) else 0.0

        seasonal_tag = None
        if m == 12:
            seasonal_tag = "holidays"
        elif m in (7, 8):
            seasonal_tag = "summer"
        elif m == 9:
            seasonal_tag = "back_to_school"
        elif m in (1, 2):
            seasonal_tag = "winter"

        monthly_data.append({
            "month": month_str,
            "month_label": month_label,
            "start_balance_baseline": round(month_start_baseline, 2),
            "baseline_income": round(baseline_income, 2),
            # Détail du revenu : revenus saisis ou planifiés, recettes habituelles hors paie, et le reste (la paie
            # attendue, mêlée à l'historique quand la prudence est réglée sous le maximum)
            "income_planned": round(existing_income_total + theoretical_income_for_month, 2),
            "income_usual": round(other_income_avg * month_share, 2),
            # Part du mois projetée (jours restants au mois 0) et charges habituelles sans récurrence : avec les
            # recettes habituelles et les dépenses courantes, c'est ce que le Cockpit répartit jour par jour
            "month_share": month_share,
            "fixed_usual": round(unplanned_fixed_avg * month_share, 2),
            "pay_expected": round(salary_floor, 2),
            "pay_basis": pay_basis,
            "income_pay": round(baseline_income - existing_income_total - theoretical_income_for_month - other_income_avg * month_share, 2),
            "fixed_items": fixed_items + ([{"description": "usual charges without a recurrence (average)",
                                            "amount": round(unplanned_fixed_avg * month_share, 2), "average": True}]
                                          if unplanned_fixed_avg * month_share >= 0.01 else []),
            # Opérations planifiées datées, et ce qu'un euro planifié pèse dans les recettes et les charges du mois
            # (le réglage de prudence mêle le planifié à l'historique ; un virement entre comptes compte en entier)
            "dated_flows": dated_flows,
            "planned_weight": {
                "fixed": 1.0 if m_offset == 0 else conservative_weight,
                "income": 1.0 if m_offset == 0 else conservative_weight if income_mode in ("historical_n1", "auto")
                else (0.0 if recommended else conservative_weight) if income_mode in ("average", "historical_avg")
                else 0.0 if income_mode in ("custom", "none") else 1.0,
            },
            # Virements planifiés vers un autre compte à soi (hors prêt) : de l'argent mis de côté, pas une charge
            "savings_out": round(sum(f["amount"] for f in dated_flows if f.get("savings")), 2),
            "baseline_fixed": round(fixed_expense_actual, 2),
            "baseline_variable": round(var_expense_actual, 2),
            "baseline_inflation_delta": round(inflation_delta_actual, 2),
            "baseline_expense": round(baseline_expense, 2),
            "baseline_net": round(baseline_net, 2),
            "baseline_end_balance": round(current_baseline_bal, 2),
            "start_balance_simulated": round(month_start_simulated, 2),
            "simulated_income": round(simulated_income, 2),
            "simulated_expense": round(simulated_expense, 2),
            "simulated_events_impact": round(simulated_events_impact, 2),
            "simulated_net": round(simulated_net, 2),
            "simulated_end_balance": round(current_simulated_bal, 2),
            "optimistic_end_balance": round(optimistic_simulated, 2),
            "pessimistic_end_balance": round(pessimistic_simulated, 2),
            "base_variable_projected": round(base_variable_projected, 2),
            "variable_expense_projected": round(variable_expense_projected, 2),
            "seasonal_factor": round(seasonal_coeff_m, 3),
            "seasonal_pct": round((seasonal_coeff_m - 1.0) * 100),
            "seasonal_tag": seasonal_tag if (seasonality_mode != "disabled" and seasonality_intensity > 0) else None,
            "inflation_factor": round(inflation_factor, 4),
            "difference": round(current_simulated_bal - current_baseline_bal, 2),
            "events_applied": events_applied_this_month,
            "is_negative": current_simulated_bal < 0
        })

    # Marquer le point bas de trésorerie simulée
    for m_item in monthly_data:
        m_item["is_min_cash"] = (m_item["month"] == min_simulated_date)

    total_diff = current_simulated_bal - current_baseline_bal
    pct_diff = round((total_diff / abs(current_baseline_bal) * 100), 1) if current_baseline_bal != 0 else 0.0

    avg_baseline_net = sum(m["baseline_net"] for m in monthly_data) / len(monthly_data) if monthly_data else 0.0
    avg_simulated_net = sum(m["simulated_net"] for m in monthly_data) / len(monthly_data) if monthly_data else 0.0

    # ── Calcul analytique exact du point d'équilibre (Break-Even) ──
    projected_var_months = [m for m in monthly_data if m.get("base_variable_projected", 0.0) > 0]
    proj_var_count = len(projected_var_months)

    total_base_projected_var_with_inflation = sum(
        m.get("base_variable_projected", 0.0) * m.get("inflation_factor", 1.0)
        for m in projected_var_months
    )

    break_even_monthly_saving = 0.0
    break_even_var_reduction_pct = 0.0
    is_fixed_expenses_deficit = False
    fixed_deficit_monthly = 0.0
    break_even_maintain_initial_saving = 0.0

    current_adj = float(variable_expense_adjustment_pct or 0.0)
    # Solde final sans ajustement (effort = 0.0)
    unadjusted_final_bal = current_simulated_bal + (current_adj * total_base_projected_var_with_inflation)

    if current_simulated_bal < 0 or unadjusted_final_bal < 0:
        deficit_to_cover = max(0.0, -unadjusted_final_bal)
        # Effort mensuel calculé sur les mois projetés (pour que X €/mois corresponde exactement au % affiché)
        break_even_monthly_saving = round(deficit_to_cover / proj_var_count, 2) if proj_var_count > 0 else round(deficit_to_cover / horizon_months, 2)
        
        if total_base_projected_var_with_inflation > 0:
            target_reduction_ratio = deficit_to_cover / total_base_projected_var_with_inflation
            break_even_var_reduction_pct = round(target_reduction_ratio * 100, 1)
            if target_reduction_ratio > 1.0:
                is_fixed_expenses_deficit = True
                fixed_deficit_monthly = round((deficit_to_cover - total_base_projected_var_with_inflation) / horizon_months, 2)
        else:
            is_fixed_expenses_deficit = True
            fixed_deficit_monthly = round(deficit_to_cover / horizon_months, 2)

    if current_simulated_bal < initial_balance:
        break_even_maintain_initial_saving = round((initial_balance - current_simulated_bal) / horizon_months, 2)

    # Métadonnées de transparence pour informer l'utilisateur des sources de données
    projection_sources = []
    if avg_variable_expense > 0:
        projection_sources.append(f"variable_expenses_avg_6m:{avg_variable_expense:.2f}")
    if variable_expense_stddev > 0:
        projection_sources.append(f"variable_expenses_stddev:{variable_expense_stddev:.2f}")
    if excluded_outliers_count > 0:
        projection_sources.append(f"outliers_excluded:{excluded_outliers_count}:{excluded_outliers_total:.2f}")
    if excluded_income_outliers_count > 0:
        projection_sources.append(f"income_outliers_excluded:{excluded_income_outliers_count}:{excluded_income_outliers_total:.2f}")
    if variable_expense_adjustment_pct != 0.0:
        projection_sources.append(f"variable_adjustment_pct:{variable_expense_adjustment_pct * 100:+.0f}%")
    has_seasonality = bool(seasonality_mode != "disabled" and seasonality_intensity > 0 and any(abs(c - 1.0) > 0.01 for c in seasonal_expense_coefficients.values()))
    if has_seasonality:
        projection_sources.append(f"seasonality:{seasonality_mode}:{int(round(seasonality_intensity * 100))}%")
    if inflation_rate > 0:
        projection_sources.append(f"inflation_rate:{inflation_rate}")
    if predicted_salary_for_account > 0:
        projection_sources.append(f"predicted_salary:{predicted_salary_for_account:.2f}")

    return {
        "horizon_months": horizon_months,
        "income_mode": income_mode,
        "custom_income_amount": custom_income_amount,
        "inflation_rate": inflation_rate,
        "variable_expense_adjustment_pct": variable_expense_adjustment_pct,
        "predicted_salary": round(predicted_salary_for_account, 2),
        "initial_balance": round(initial_balance, 2),
        "baseline_final_balance": round(current_baseline_bal, 2),
        "simulated_final_balance": round(current_simulated_bal, 2),
        "optimistic_final_balance": round(monthly_data[-1]["optimistic_end_balance"] if monthly_data else initial_balance, 2),
        "pessimistic_final_balance": round(monthly_data[-1]["pessimistic_end_balance"] if monthly_data else initial_balance, 2),
        "total_difference": round(total_diff, 2),
        "percentage_difference": pct_diff,
        "min_baseline_balance": round(min_baseline_bal, 2),
        "min_baseline_date": min_baseline_date,
        "min_simulated_balance": round(min_simulated_bal, 2),
        "min_simulated_date": min_simulated_date,
        "is_overdraft_risk": min_simulated_bal < 0,
        "first_overdraft_date": first_overdraft_date,
        "max_overdraft_amount": round(max_overdraft_amount, 2),
        "avg_baseline_net": round(avg_baseline_net, 2),
        "avg_simulated_net": round(avg_simulated_net, 2),
        "events_count": len(events_to_apply),
        "avg_variable_expense": round(avg_variable_expense, 2),
        "variable_expense_stddev": round(variable_expense_stddev, 2),
        "variable_expense_history_months": variable_expense_history_months,
        "recent_history": recent_history,
        "other_income_avg": round(other_income_avg, 2),
        "other_income_full_avg": round(other_income_full_avg, 2),
        "usual_income_share": share,
        "unplanned_fixed_avg": round(unplanned_fixed_avg, 2),
        "recurring_variable_monthly": round(sum(recurring_variable_share.values()), 2),
        "scenario": {
            "level": round(scenario_level, 2),
            "favorable_available": favorable_available,
            "expense_month": round(avg_variable_expense * scenario_expense_ratio, 2),
            "expense_factor": round(scenario_expense_ratio, 4),
            "uncertain_income_year": round(uncertain_income_year, 2) if uncertain_income_year is not None else None,
            "inflation_rate": round(inflation_rate, 4),
        },
        "outlier_sensitivity": outlier_sens,
        "excluded_outliers_count": excluded_outliers_count,
        "excluded_outliers_total": round(excluded_outliers_total, 2),
        "excluded_outliers_list": [
            {
                "id": t.id,
                "description": t.description,
                "amount": round(abs(t.amount), 2),
                "date": str(t.date_operation),
                "type": t.type
            }
            for t in excluded_outlier_txs
        ],
        "excluded_income_outliers_count": excluded_income_outliers_count,
        "excluded_income_outliers_total": round(excluded_income_outliers_total, 2),
        "excluded_income_outliers_list": [
            {
                "id": t.id,
                "description": t.description,
                "amount": round(abs(t.amount), 2),
                "date": str(t.date_operation),
                "type": t.type
            }
            for t in excluded_inc_outliers
        ],
        "seasonal_history_months": seasonal_history_months,
        "seasonality_mode": seasonality_mode,
        "seasonality_intensity": round(seasonality_intensity, 2),
        "has_seasonality": has_seasonality,
        "seasonal_expense_coefficients": {cm: round(seasonal_expense_coefficients.get(cm, 1.0), 3) for cm in range(1, 13)},
        "historical_seasonal_coefficients": {cm: round(historical_coefficients.get(cm, 1.0), 3) for cm in range(1, 13)},
        "preset_standard_coefficients": PRESET_STANDARD_SEASONALITY,
        "break_even_monthly_saving": break_even_monthly_saving,
        "break_even_var_reduction_pct": break_even_var_reduction_pct,
        "is_fixed_expenses_deficit": is_fixed_expenses_deficit,
        "fixed_deficit_monthly": fixed_deficit_monthly,
        "break_even_maintain_initial_saving": break_even_maintain_initial_saving,
        "conservative_weight": round(conservative_weight, 2),
        "projection_profile": "recommended" if recommended else "conservative" if conservative_weight == 1.0 else ("realistic" if conservative_weight == 0.0 else "blend"),
        "historical_real_income_avg": round(historical_real_income_avg, 2),
        "historical_real_fixed_avg": round(historical_real_fixed_avg, 2),
        "historical_real_net_avg": round(historical_real_net_avg, 2),
        "projection_sources": projection_sources,
        "monthly_data": monthly_data
    }


def _next_pay_period(db: Session, today: date, monthly_data: list) -> Optional[Dict[str, Any]]:
    """La prochaine période de paie et l'indice du mois projeté qui en couvre le plus de jours. Paie le 25 : la
    période en cours (25 nov. - 24 déc.) est surtout décembre, la suivante surtout janvier ; le mois calendaire
    suivant (décembre) parlait donc de la période en cours. Rien en mode organisation ou sans cycle de paie connu :
    le mois calendaire suivant reste la bonne réponse."""
    from dateutil.relativedelta import relativedelta
    from app.services.budget_service import budget_period, is_org_mode
    try:
        if is_org_mode(db):
            return None
        cur = budget_period(db, 0, today)
        if cur.get("kind") != "cycle":
            return None
        start = date.fromisoformat(cur["end"]) + timedelta(days=1)
        end = start + relativedelta(months=1) - timedelta(days=1)
        days = {}
        d = start
        while d <= end:
            days[(d.year, d.month)] = days.get((d.year, d.month), 0) + 1
            d += timedelta(days=1)
        y, m = max(days, key=days.get)
        key = f"{y}-{m:02d}"
        index = next((i for i, md in enumerate(monthly_data) if md.get("month") == key), None)
        if index is None:
            return None
        return {"index": index, "start": start.isoformat(), "end": end.isoformat()}
    except Exception as e:
        logger.debug(f"[Cockpit] Prochaine période de paie indisponible, mois suivant gardé : {e}")
        return None


def as_pay_period(row: Dict[str, Any], opening_pay: float) -> Dict[str, Any]:
    """Un mois projeté (calendaire) ramené à la période de paie qui s'y termine, quand la paie tombe en fin de mois :
    la période s'ouvre sur la paie reçue à la fin du mois précédent (`opening_pay`) et s'arrête la veille de la paie
    de ce mois. Solde de début la veille de la paie d'ouverture, solde de fin avant la paie suivante."""
    own_pay = float(row.get("income_pay") or 0.0)
    opening_pay = float(opening_pay or 0.0)
    out = dict(row)
    for k in ("baseline_income", "baseline_net", "income_pay"):
        if out.get(k) is not None:
            out[k] = round(out[k] + opening_pay - own_pay, 2)
    if out.get("start_balance_baseline") is not None:
        out["start_balance_baseline"] = round(out["start_balance_baseline"] - opening_pay, 2)
    for k in ("baseline_end_balance", "optimistic_end_balance", "pessimistic_end_balance"):
        if out.get(k) is not None:
            out[k] = round(out[k] - own_pay, 2)
    out["calendar_end_balance"] = row.get("calendar_end_balance", row.get("baseline_end_balance"))
    return out


def next_period_shift(next_period: Optional[Dict[str, Any]], cycle_detail: Optional[Dict[str, Any]]) -> float:
    """Ce qu'il faut ajouter aux soldes de la prochaine période de paie pour qu'elle s'ouvre sur le solde où finit la
    période en cours (tuile « Fin de cycle », `cycle_detail`), et non sur la fin de mois du simulateur, qui a déjà
    dépensé les jours entre la paie et la fin du mois. 0 quand elle ne suit pas la période en cours."""
    if not cycle_detail or not next_period or next_period.get("start_balance_baseline") is None:
        return 0.0
    if next_period["start"] != (date.fromisoformat(cycle_detail["end_date"]) + timedelta(days=1)).isoformat():
        return 0.0
    return round(cycle_detail["end_balance"] - next_period["start_balance_baseline"], 2)


def opens_previous_month(nxt: Optional[Dict[str, Any]], monthly_data: list) -> bool:
    """La prochaine période de paie commence dans le mois calendaire qui précède celui qui la porte (paie en fin de mois)."""
    return bool(nxt) and 0 < nxt["index"] < len(monthly_data) and nxt["start"][:7] != monthly_data[nxt["index"]].get("month")


def next_period_month(db: Session, today: date, monthly_data: list) -> Optional[Dict[str, Any]]:
    """Le mois projeté qui couvre la prochaine période de paie, ramené à cette période : elle s'ouvre sur la paie du mois
    où elle commence (paie le 29 : la période du 29 déc. au 28 janv. reçoit la paie de décembre, pas celle de janvier
    avec sa prime). Renvoie le mois projeté corrigé, avec start et end ; None sans cycle de paie connu."""
    nxt = _next_pay_period(db, today, monthly_data)
    if not nxt:
        return None
    row = on_period_dates(monthly_data, nxt)
    pay_row = monthly_data[nxt["index"]]
    if opens_previous_month(nxt, monthly_data):
        pay_row = monthly_data[nxt["index"] - 1]
        row = as_pay_period(row, pay_row.get("income_pay") or 0.0)
    # D'où vient la paie qui ouvre la période, tant que la ligne de paie est bien ce montant attendu (réglage de
    # prudence au maximum, pas de montant personnalisé)
    told = pay_row.get("pay_basis") if abs((pay_row.get("income_pay") or 0.0) - (pay_row.get("pay_expected") or 0.0)) < 0.01 else None
    return {**row, "pay_month": pay_row.get("month"), "pay_basis": told,
            "index": nxt["index"], "start": nxt["start"], "end": nxt["end"]}


def _flow_date(item: Dict[str, Any], month: str) -> Optional[str]:
    """Date d'un poste de charge fixe : la sienne, ou le jour de sa récurrence dans le mois projeté."""
    if item.get("date"):
        return item["date"]
    if item.get("average") or not month:
        return None
    year, mon = map(int, month.split("-"))
    return date(year, mon, min(max(int(item.get("day") or 1), 1), monthrange(year, mon)[1])).isoformat()


def on_period_dates(monthly_data: list, nxt: Dict[str, Any]) -> Dict[str, Any]:
    """Le mois qui porte la prochaine période de paie, ses opérations planifiées recomptées sur les vraies dates de la
    période : une charge annuelle datée entre le jour de paie et la fin du mois n'était comptée dans aucune période,
    ni celle qui finit la veille, ni la suivante lue sur le mois d'après. La paie reste traitée par as_pay_period, et
    les parts estimées (recettes et charges habituelles, dépenses courantes) restent celles d'un mois. Inchangé pour le
    mois en cours, proratisé, ou si un mois de la période n'est pas projeté."""
    row = monthly_data[nxt["index"]]
    months = {m.get("month") for m in monthly_data}
    if nxt["index"] == 0 or "dated_flows" not in row or nxt["start"][:7] not in months or nxt["end"][:7] not in months:
        return row

    def inside(day: Optional[str]) -> bool:
        return bool(day) and nxt["start"] <= day <= nxt["end"]

    period = [f for m in monthly_data for f in m.get("dated_flows") or [] if not f.get("salary") and inside(f.get("date"))]
    month = [f for f in row["dated_flows"] if not f.get("salary") and f.get("date")]
    weight = row.get("planned_weight") or {}

    def delta(kind: str) -> float:
        def total(flows: list) -> float:
            return sum(f["amount"] * (1.0 if f.get("transfer") or kind == "variable" else weight.get(kind, 1.0))
                       for f in flows if f["kind"] == kind)
        return total(period) - total(month)

    income, fixed, variable = delta("income"), delta("fixed"), delta("variable")
    net = income - fixed - variable
    out = dict(row)
    out["calendar_end_balance"] = row.get("baseline_end_balance")
    for key, add in (("baseline_income", income), ("income_planned", income), ("baseline_fixed", fixed),
                     ("baseline_variable", variable), ("baseline_expense", fixed + variable), ("baseline_net", net),
                     ("baseline_end_balance", net), ("optimistic_end_balance", net), ("pessimistic_end_balance", net)):
        if out.get(key) is not None:
            out[key] = round(out[key] + add, 2)
    out["dated_flows"] = period + [f for f in row["dated_flows"] if f.get("salary")]
    out["savings_out"] = round(sum(f["amount"] for f in period if f.get("savings")), 2)
    out["fixed_items"] = [i for m in monthly_data for i in m.get("fixed_items") or []
                          if (i.get("average") and m is row) or inside(_flow_date(i, m.get("month")))]
    return out


def cockpit_simulation_settings(db: Session) -> Dict[str, Any]:
    """Réglages du simulateur appliqués par le Cockpit (profil actif, sinon réglages globaux), à passer à
    run_simulation : la prévision du Cockpit et celle de l'assistant sont ainsi le même calcul."""
    from app.profile_manager import get_active_profile
    from app.models import GlobalConfig
    import json

    active_pid = get_active_profile().get("id", "default")
    sim_cfg_row = db.query(GlobalConfig).filter(GlobalConfig.key == f"simulator_settings_{active_pid}").first()
    if not sim_cfg_row:
        sim_cfg_row = db.query(GlobalConfig).filter(GlobalConfig.key == "simulator_settings").first()

    sim_settings = {}
    if sim_cfg_row and sim_cfg_row.value:
        try:
            sim_settings = json.loads(sim_cfg_row.value)
        except Exception:
            pass

    def _get_cfg_val(k: str, default=None):
        r = db.query(GlobalConfig).filter(GlobalConfig.key == k).first()
        return r.value if r and r.value is not None else default

    seasonality_mode = sim_settings.get("seasonality_mode") or _get_cfg_val("sim_seasonality_mode", "disabled")
    try:
        seasonality_intensity = float(sim_settings.get("seasonality_intensity") or _get_cfg_val("sim_seasonality_intensity", "1.0"))
    except (ValueError, TypeError):
        seasonality_intensity = 1.0

    # Poids de prudence : par défaut 1.0 dans le Cockpit (socle contractuel/récurrent connu garanti)
    # pour éviter la sur-estimation de N-1, sauf si l'utilisateur l'a explicitement réglé.
    cw_raw = sim_settings.get("conservative_weight") if "conservative_weight" in sim_settings else _get_cfg_val("sim_conservative_weight")
    if cw_raw is not None and str(cw_raw).strip() != "":
        try:
            conservative_weight = float(cw_raw)
        except (ValueError, TypeError):
            conservative_weight = 1.0
    else:
        conservative_weight = 1.0

    outlier_sens_raw = sim_settings.get("outlier_sensitivity") or _get_cfg_val("sim_outlier_sensitivity", str(DEFAULT_OUTLIER_SENSITIVITY))
    try:
        outlier_sens = int(outlier_sens_raw)
    except (ValueError, TypeError):
        outlier_sens = DEFAULT_OUTLIER_SENSITIVITY

    var_adj_raw = sim_settings.get("var_expense_adjustment_pct") or _get_cfg_val("sim_var_expense_adj", "0.0")
    try:
        var_adj = float(var_adj_raw)
    except (ValueError, TypeError):
        var_adj = 0.0

    inc_mode = sim_settings.get("income_mode") or _get_cfg_val("sim_income_mode", "auto")
    custom_inc = sim_settings.get("custom_income_amount") or _get_cfg_val("sim_custom_income")
    custom_inc_float = float(custom_inc) if custom_inc is not None and str(custom_inc).strip() != "" else None

    is_advanced = (sim_settings.get("sim_mode") or _get_cfg_val("sim_mode", "recommended")) != "recommended"
    try:
        scenario_level = float(sim_settings.get("scenario_level") or _get_cfg_val("sim_scenario_level", "0") or 0) if is_advanced else 0.0
    except (ValueError, TypeError):
        scenario_level = 0.0

    usual_share = None
    if is_advanced:
        raw_share = sim_settings.get("usual_income_share") if "usual_income_share" in sim_settings else _get_cfg_val("sim_usual_income_share")
        try:
            usual_share = float(raw_share) if raw_share is not None and str(raw_share).strip() != "" else None
        except (ValueError, TypeError):
            usual_share = None

    return dict(
        usual_income_share=usual_share,
        income_mode=inc_mode,
        custom_income_amount=custom_inc_float,
        variable_expense_adjustment_pct=var_adj,
        projection_profile="recommended",
        conservative_weight=conservative_weight,
        scenario_level=scenario_level,
        outlier_sensitivity=outlier_sens,
        seasonality_mode=seasonality_mode,
        seasonality_intensity=seasonality_intensity,
    )


def get_cockpit_forecast_summary(
    db: Session,
    account_id: Optional[int] = None
) -> Dict[str, Any]:
    """
    Calcule la synthèse prévisionnelle multi-horizons pour le Cockpit :
    1. Court terme (7 jours) : Opérations et échéances imminentes (recettes, prélèvements, net).
    2. Moyen terme (Cycle en cours) : Flux du cycle (recettes prévues, charges fixes, enveloppe variable, reste à vivre projeté).
    3. Trajectoire (M+1 à M+3) : Synthèse mensuelle issue du moteur de projection (solde, épargne, saisonnalité).
    Zero duplication, 100% cohérent avec les calculs du Simulateur et du Dashboard.
    """
    today = date.today()
    in_7_days = today + timedelta(days=7)

    # 1. Horizon 1 : 7 jours (Échéances imminentes)
    tx_query = db.query(Transaction).filter(
        Transaction.reconciliation_date.is_(None),
        Transaction.date_operation >= today,
        Transaction.date_operation <= in_7_days,
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
        Transaction.counted_cross_profile()
    )
    if account_id:
        tx_query = tx_query.filter(
            (Transaction.from_account_id == account_id) | (Transaction.to_account_id == account_id)
        )

    upcoming_txs = tx_query.order_by(Transaction.date_operation.asc()).all()

    incoming_7d = 0.0
    outgoing_7d = 0.0
    items_7d = []

    for tx in upcoming_txs:
        amt = abs(float(tx.amount or 0.0))
        is_internal_transfer = bool(tx.from_account_id and tx.to_account_id)
        if not account_id and is_internal_transfer:
            continue

        is_inc = False
        if account_id:
            if tx.to_account_id == account_id:
                is_inc = True
        else:
            if tx.type == "income" or (not tx.type and (tx.amount or 0) > 0 and not tx.from_account_id):
                is_inc = True

        if is_inc:
            incoming_7d += amt
        else:
            outgoing_7d += amt

        items_7d.append({
            "id": tx.id,
            "date": tx.date_operation.strftime("%Y-%m-%d") if tx.date_operation else None,
            "description": tx.description or tx.raw_description or "Opération prévue",
            "amount": round(amt, 2),
            "type": "income" if is_inc else "expense",
            "category": tx.category,
            "account_id": tx.from_account_id or tx.to_account_id
        })

    net_7d = round(incoming_7d - outgoing_7d, 2)
    incoming_7d = round(incoming_7d, 2)
    outgoing_7d = round(outgoing_7d, 2)

    # 2. Exécution du moteur de projection sur 3 mois
    pay_info = {}
    try:
        from app.services.finance_engine import predict_next_paycheck
        pay_info = predict_next_paycheck(db) or {}
    except Exception as e:
        logger.warning(f"[Simulateur] Erreur predict_next_paycheck: {e}")

    # Mode organisation : pas de paie, la période est le mois civil (tuile « Fin de mois »)
    from app.services.budget_service import is_org_mode
    next_pay_date = None if is_org_mode(db) else pay_info.get("date")

    # Charger les préférences personnalisées du simulateur (ou repli réaliste par défaut)
    sim_result = run_simulation(db=db, horizon_months=3, account_id=account_id, **cockpit_simulation_settings(db))

    monthly_data = sim_result.get("monthly_data") or []
    m0_data = monthly_data[0] if len(monthly_data) > 0 else {}

    # La fin de période (veille de la paie, ou fin du mois) : le plan jour par jour du Cockpit, sur cette même
    # projection. C'est le seul « fin de cycle » : tuile et son détail, courbe, repère de rythme, Le point.
    # Mode organisation : la fin du mois civil du simulateur.
    from app.services.forecast_tracking import period_forecast
    cycle_detail = period_forecast(db, account_id, run=sim_result)

    cycle_summary = {
        "cycle_type": "pay" if next_pay_date else "calendar",
        "next_pay_date": next_pay_date.strftime("%Y-%m-%d") if next_pay_date else None,
        "projected_income": m0_data.get("baseline_income", 0.0),
        "fixed_charges": m0_data.get("baseline_fixed", 0.0),
        "variable_allocated": m0_data.get("baseline_variable", 0.0),
        "total_expenses": m0_data.get("baseline_expense", 0.0),
        "projected_net": m0_data.get("baseline_net", 0.0),
        "projected_end_balance": m0_data.get("baseline_end_balance", 0.0),
        "end_of_cycle_balance": cycle_detail["end_balance"] if cycle_detail else m0_data.get("baseline_end_balance"),
        "detail": cycle_detail,
        "initial_balance": sim_result.get("initial_balance", 0.0)
    }

    # 3. Horizon 3 : Trajectoire (M+1 à M+3)
    trajectory_months = []
    for m_item in monthly_data:
        trajectory_months.append({
            "month": m_item.get("month"),
            "month_label": m_item.get("month_label"),
            "start_balance": m_item.get("start_balance_baseline"),
            "income": m_item.get("baseline_income"),
            "fixed_expense": m_item.get("baseline_fixed"),
            "variable_expense": m_item.get("baseline_variable"),
            "total_expense": m_item.get("baseline_expense"),
            "net_savings": m_item.get("baseline_net"),
            "end_balance": m_item.get("baseline_end_balance"),
            "optimistic_balance": m_item.get("optimistic_end_balance"),
            "pessimistic_balance": m_item.get("pessimistic_end_balance"),
            "seasonal_tag": m_item.get("seasonal_tag"),
            "seasonal_pct": m_item.get("seasonal_pct")
        })

    total_3m_savings = sum(m.get("net_savings", 0.0) for m in trajectory_months)
    start_bal = sim_result.get("initial_balance", 0.0)
    final_balance_3m = trajectory_months[-1].get("end_balance") if trajectory_months else start_bal

    trend = "stable"
    if final_balance_3m > start_bal + 50:
        trend = "growing"
    elif final_balance_3m < start_bal - 50:
        trend = "declining"

    trajectory_summary = {
        "months": trajectory_months,
        "total_3m_savings": round(total_3m_savings, 2),
        "start_balance": round(start_bal, 2),
        "final_balance_3m": round(final_balance_3m, 2),
        "trend": trend,
        "min_balance": sim_result.get("min_baseline_balance"),
        "min_balance_date": sim_result.get("min_baseline_date")
    }

    # 4. Horizon Mois Prochain (M+1) : Indicateurs clés épurés (Fixes, Variables avec saisonnalité, Reste à vivre)
    next_period = next_period_month(db, today, monthly_data)
    m1_data = (next_period if next_period else
               monthly_data[1] if len(monthly_data) > 1 else (monthly_data[0] if len(monthly_data) > 0 else {}))
    savings = round(float(m1_data.get("savings_out") or 0.0), 2)
    next_month_summary = {
        "month": m1_data.get("month"),
        "month_label": m1_data.get("month_label"),
        "projected_income": m1_data.get("baseline_income", 0.0),
        # Un virement planifié vers un autre compte à soi est de l'argent mis de côté : il quitte les charges fixes et
        # la marge (recettes - charges - dépenses) se lit avant lui ; le solde final, lui, en tient compte
        "fixed_charges": round(m1_data.get("baseline_fixed", 0.0) - savings, 2),
        "variable_expenses": m1_data.get("baseline_variable", 0.0),
        "total_expenses": round(m1_data.get("baseline_expense", 0.0) - savings, 2),
        "projected_net": round(m1_data.get("baseline_net", 0.0) + savings, 2),
        "savings_transfers": savings,
        # Détail des recettes : la paie attendue et son origine, le planifié, les autres rentrées habituelles
        "income_pay": m1_data.get("income_pay"),
        "income_planned": m1_data.get("income_planned"),
        "income_usual": m1_data.get("income_usual"),
        "pay_month": m1_data.get("pay_month", m1_data.get("month")),
        "pay_basis": m1_data.get("pay_basis"),
        "seasonality_mode": sim_result.get("seasonality_mode"),
        "start_balance": m1_data.get("start_balance_baseline", 0.0),
        "base_variable": m1_data.get("base_variable_projected", 0.0),
        "projected_end_balance": m1_data.get("baseline_end_balance", 0.0),
        "optimistic_end_balance": m1_data.get("optimistic_end_balance"),
        "pessimistic_end_balance": m1_data.get("pessimistic_end_balance"),
        "seasonal_tag": m1_data.get("seasonal_tag"),
        "seasonal_pct": m1_data.get("seasonal_pct", 0),
        "has_seasonality": bool(m1_data.get("seasonal_pct", 0) != 0),
        # Mode personnel : la prochaine période de paie, projetée par le mois qui en couvre le plus de jours
        "period_start": next_period["start"] if next_period else None,
        "period_end": next_period["end"] if next_period else None,
    }
    # La prochaine période s'ouvre sur le solde où finit la période en cours (tuile « Fin de cycle ») : ses soldes suivent
    shift = next_period_shift(next_period, cycle_detail)
    for key in ("start_balance", "projected_end_balance", "optimistic_end_balance", "pessimistic_end_balance"):
        if shift and next_month_summary.get(key) is not None:
            next_month_summary[key] = round(next_month_summary[key] + shift, 2)
    square_lines(next_month_summary)

    return {
        "next_month": next_month_summary,
        "short_term_7d": {
            "incoming": incoming_7d,
            "outgoing": outgoing_7d,
            "net": net_7d,
            "count": len(items_7d),
            "operations": items_7d[:8]
        },
        "cycle_forecast": cycle_summary,
        "trajectory_3m": trajectory_summary
    }

