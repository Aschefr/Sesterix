"""Livre de chiffres de l'assistant : chaque chiffre est calculé ici une seule fois, à partir des services de l'appli,
puis repris tel quel par le résumé de départ (chat_briefing) et par les outils.
"""
from datetime import date, timedelta
from typing import Dict, List, Optional

from sqlalchemy.orm import Session

from app.models import Account, Budget

_LOAN_WORDS = ("prêt", "pret", "emprunt", "loan", "crédit", "credit")
_SAVINGS_TYPE_WORDS = ("livret", "épargne", "epargne", "savings")
_SAVINGS_NAME_WORDS = ("livret", "épargne", "epargne", "csl", "ldd", "lep", "pel", "cel")
VITAL_DAILY_ALLOWANCE = 15.0  # plancher réaliste pour l'alimentation et les trajets, par jour jusqu'à la paie


def pay_period(db: Session, today: Optional[date] = None) -> dict:
    """Prochaine paie, reste à vivre jusqu'à elle, jours restants et plafond par jour (moteur de l'appli)."""
    from app.services.finance_engine import calculate_rest_to_live, predict_next_paycheck, rest_to_live_per_day
    today = today or date.today()
    paycheck = predict_next_paycheck(db)
    next_pay_date = paycheck.get("date")
    rtl = calculate_rest_to_live(db, today, next_pay_date)
    # Le calcul du Cockpit et du point ; sans date de paie connue, sur 30 jours
    per_day = rest_to_live_per_day(rtl, next_pay_date if next_pay_date else today + timedelta(days=30), today)
    return {"paycheck": paycheck, "next_pay_date": next_pay_date, "pay_amount": paycheck.get("expected_amount", paycheck.get("amount", 0.0)),
            "rest_to_live": rtl, "days_until_paycheck": per_day["days"], "daily_budget": per_day["per_day"]}


def split_accounts(db: Session, balances: Dict[int, float], main_acc=None) -> dict:
    """Comptes ouverts hors compte principal et hors crédits : livrets d'épargne d'un côté, autres comptes de l'autre.
    L'épargne disponible ne compte que les livrets (soldes pointés positifs)."""
    savings, secondary = [], []
    for acc in db.query(Account).filter(Account.is_closed == False).all():  # noqa: E712
        if main_acc and acc.id == main_acc.id:
            continue
        acc_type = (acc.type or "").lower()
        acc_name = (acc.name or "").lower()
        if any(k in acc_type for k in _LOAN_WORDS):
            continue
        if any(k in acc_type for k in _SAVINGS_TYPE_WORDS) or any(k in acc_name for k in _SAVINGS_NAME_WORDS):
            savings.append(acc)
        else:
            secondary.append(acc)
    return {"savings": savings, "secondary": secondary,
            "available_savings": sum(max(balances.get(a.id, 0.0), 0.0) for a in savings)}


def piggy_banks(db: Session) -> dict:
    """Tirelires (enveloppes d'épargne ouvertes) : montant mis de côté dans chacune et total positif (calcul commun
    du moteur, le même que l'écran Budgets)."""
    from app.services.finance_engine import piggy_banks as engine_piggy_banks, piggy_banks_total
    budgets = db.query(Budget).filter(Budget.envelope_type == "savings", Budget.is_closed == False).all()  # noqa: E712
    banks = engine_piggy_banks(db, budgets)
    goals: List[dict] = []
    for sb in budgets:
        saved = banks[sb.id]["balance"]
        if saved > 0 or (sb.monthly_amount and sb.monthly_amount > 0):
            goals.append({"name": sb.name, "saved": saved, "target": sb.monthly_amount,
                          "pct": round(saved / sb.monthly_amount * 100, 1) if sb.monthly_amount and sb.monthly_amount > 0 else 0.0})
    return {"total": piggy_banks_total(banks), "goals": goals}


def overdraft(db: Session, next_pay_date) -> dict:
    """Alerte de découvert du moteur, classée : réelle avant la paie, après la paie, ou couverte par des recettes prévues."""
    from app.services.finance_engine import get_overdraft_warning
    warning = get_overdraft_warning(db)
    after_pay = covered = real = False
    if warning:
        after_pay = bool(warning.get("is_after_next_paycheck")
                         or (isinstance(next_pay_date, date) and warning["date"] > max(next_pay_date, date.today())))
        covered = bool(warning.get("covered_by_income"))
        real = not after_pay and not covered
    return {"warning": warning, "real": real, "after_pay": after_pay, "covered": covered}


def bridge_transfer(rest_to_live: float, od: dict, available_savings: float, days_until_paycheck: int) -> Optional[dict]:
    """Virement de précaution depuis l'épargne : seulement s'il manque de l'argent sur le compte courant avant la paie
    (reste à vivre négatif ou découvert réel). Couvre le manque plus un minimum vital par jour, arrondi à la dizaine."""
    cashflow_deficit = max(0.0, -rest_to_live) if rest_to_live < 0 else 0.0
    od_deficit = 0.0
    if od["real"]:
        w = od["warning"]
        od_deficit = max(0.0, -w.get("with_income_risk_amount", w.get("projected_balance", 0.0)))
    deficit = max(cashflow_deficit, od_deficit)
    if deficit <= 0 or available_savings <= 0:
        return None
    vital_buffer = round(VITAL_DAILY_ALLOWANCE * days_until_paycheck, 2)
    needed = round(deficit + vital_buffer, 0)
    return {"amount": int(((needed + 9) // 10) * 10), "deficit_covered": round(deficit, 2),
            "vital_buffer": vital_buffer, "vital_daily": VITAL_DAILY_ALLOWANCE, "days": days_until_paycheck}


# ── Revenu et dépenses moyens : la moyenne du Cockpit ───────────────────────────────────────────────────────────────
_LOOKBACK_MONTHS = {"1w": 0.25, "1m": 1, "3m": 3, "6m": 6, "12m": 12, "all": None}
_LOOKBACK_LABELS = {"1w": "1-Week", "1m": "1-Month", "3m": "3-Month", "6m": "6-Month", "12m": "12-Month", "all": "All-Time"}
DEBT_RATIO_CEILING = 0.33  # taux d'endettement maximal conseillé (mensualités / revenu)


def cockpit_lookback(db: Session) -> str:
    """Fenêtre de moyenne réglée pour le Cockpit (6 mois par défaut)."""
    from app.models import GlobalConfig
    row = db.query(GlobalConfig).filter(GlobalConfig.key == "overview_stats_lookback").first()
    value = (row.value or "").strip() if row else ""
    return value if value in _LOOKBACK_MONTHS else "6m"


def averages(db: Session, lookback: str = "6m") -> dict:
    """Moyennes mensuelles du Cockpit (calculate_rhythm_averages, sur la durée réellement couverte par l'historique) :
    revenu, charges fixes, dépenses variables, total, épargne nette et taux d'épargne."""
    from app.services.finance_engine import calculate_rhythm_averages
    r = calculate_rhythm_averages(db, lookback=lookback)
    income, fixed, variable = r["income"], r["fixed"], r["variable"]
    expenses = round(fixed + variable, 2)
    net = round(income - expenses, 2)
    return {"lookback": lookback, "label": _LOOKBACK_LABELS.get(lookback, lookback), "months": _LOOKBACK_MONTHS.get(lookback), "income": income, "fixed": fixed,
            "variable": variable, "expenses": expenses, "net": net,
            "savings_rate": round(net / income * 100, 1) if income > 0 else 0.0}


def borrowing_ceiling(monthly_income: float) -> float:
    """Mensualité maximale conseillée : 33 % du revenu mensuel moyen."""
    return round(monthly_income * DEBT_RATIO_CEILING, 2) if monthly_income > 0 else 0.0


# ── Charges récurrentes : lues comme le Cockpit (fréquence, mois d'échéance, mois sans prélèvement) ─────────────────
EXPENSE_TYPES = ("expense_fixed", "expense_var")


def amount_in_month(tpl, month: int, paid_month: Optional[int] = None) -> float:
    """Montant qu'une récurrence prélève sur un mois calendaire (0 si elle n'y tombe pas), comme le simulateur.
    `paid_month` : le mois de sa dernière opération, d'où partent ses échéances annuelles ou trimestrielles."""
    from app.services.simulator_engine import _recurrence_amount_for_month
    return _recurrence_amount_for_month(tpl, month, paid_month) or 0.0


def monthly_equivalent(tpl) -> float:
    """Équivalent mensuel : ce que la récurrence coûte sur douze mois, divisé par douze (une charge annuelle compte
    pour 1/12, une charge toutes les deux semaines pour 26/12)."""
    return round(sum(amount_in_month(tpl, m) for m in range(1, 13)) / 12, 2)


def commitments(db: Session, month: Optional[int] = None) -> dict:
    """Charges récurrentes actives (dépenses fixes et variables) : total en équivalent mensuel, et, si month est
    donné, ce qui tombe vraiment ce mois-là."""
    from app.services.chat.tools.read_tools import get_active_recurrence_templates
    from app.services.simulator_engine import recurrence_paid_months
    paid_months = recurrence_paid_months(db) if month else {}
    items = []
    for t in get_active_recurrence_templates(db, template_types=EXPENSE_TYPES):
        item = {"id": t.id, "description": t.description, "category": t.category, "frequency": t.frequency or "Monthly",
                "amount": abs(t.amount or 0.0), "monthly_equivalent": monthly_equivalent(t)}
        if month:
            item["in_month"] = round(amount_in_month(t, month, paid_months.get(t.id)), 2)
        items.append(item)
    items.sort(key=lambda i: -i["monthly_equivalent"])
    res = {"count": len(items), "monthly_equivalent_total": round(sum(i["monthly_equivalent"] for i in items), 2),
           "items": items}
    if month:
        res["in_month_total"] = round(sum(i["in_month"] for i in items), 2)
    return res


# ── Enveloppes : la période de l'écran Budgets (cycle de paie en cours, mois calendaire au-delà) ─────────────────────
def budget_offset(year: int, month: int, today: Optional[date] = None) -> int:
    """Décalage de période demandé pour un mois : 0 pour le mois en cours (le cycle de paie en cours), -1 le précédent…"""
    today = today or date.today()
    return (year * 12 + month) - (today.year * 12 + today.month)


def envelopes(db: Session, offset: int = 0) -> dict:
    """Consommation des enveloppes telle que l'écran Budgets l'affiche pour cette période (budgets + period)."""
    from app.services.budget_service import get_budget_status_data
    return get_budget_status_data(db=db, cycle_offset=offset)


# ── Prévision : le calcul du Cockpit (mêmes réglages du simulateur), mois par mois ───────────────────────────────────
DAYS_PER_MONTH = 365.25 / 12


def forecast(db: Session, months: int = 3, today: Optional[date] = None) -> dict:
    """Projection du Cockpit sur `months` mois. Le premier mois est la fin du mois en cours ; next_period donne la
    prochaine période de paie et le mois projeté qui la couvre (celui que le Cockpit affiche en « mois prochain »)."""
    from app.services import simulator_engine as se
    today = today or date.today()
    months = max(1, min(int(months or 3), 24))
    sim = se.run_simulation(db=db, horizon_months=months, **se.cockpit_simulation_settings(db))
    data = sim.get("monthly_data") or []
    def _row(m: dict) -> dict:
        return {
            "month": m.get("month"), "label": m.get("month_label"),
            "start_balance": m.get("start_balance_baseline", 0.0),
            "income": m.get("baseline_income", 0.0),
            "income_pay": m.get("income_pay", 0.0), "income_planned": m.get("income_planned", 0.0),
            "income_usual": m.get("income_usual", 0.0),
            "fixed": m.get("baseline_fixed", 0.0), "variable": m.get("baseline_variable", 0.0),
            "expenses": m.get("baseline_expense", 0.0), "net": m.get("baseline_net", 0.0),
            "end_balance": m.get("baseline_end_balance", 0.0),
            "optimistic_end_balance": m.get("optimistic_end_balance"), "pessimistic_end_balance": m.get("pessimistic_end_balance"),
            "seasonal_pct": m.get("seasonal_pct", 0),
            "calendar_end_balance": m.get("calendar_end_balance", m.get("baseline_end_balance", 0.0)),
            "fixed_items": m.get("fixed_items") or [],
        }
    nxt = se.next_period_month(db, today, data)
    if nxt:
        # Comme la carte du Cockpit : la prochaine période s'ouvre sur le solde de fin de la période en cours
        from app.services.forecast_tracking import period_forecast
        shift = se.next_period_shift(nxt, period_forecast(db, None, run=sim if months >= 2 else None, today=today))
        if shift:
            nxt = {**nxt, **{k: round(nxt[k] + shift, 2) for k in ("start_balance_baseline", "baseline_end_balance",
                   "optimistic_end_balance", "pessimistic_end_balance") if nxt.get(k) is not None}}
    # Paie en fin de mois : chaque mois suit le cycle de paie, comme le bloc « mois suivant » du Cockpit (il compte la
    # paie reçue à la fin du mois précédent, et finit avant la sienne) ; la fin de mois calendaire reste à part
    pay_cycle = bool(nxt) and nxt["start"][:7] != nxt.get("month")
    if pay_cycle:
        data = [se.as_pay_period(m, data[i - 1].get("income_pay") if i else 0.0) for i, m in enumerate(data)]
    # Marge reprise sur les lignes affichées, comme la carte du Cockpit : chaque mois, avec ou sans cycle de paie
    rows = [se.square_lines(_row(m), "income", "fixed", "variable", "expenses", "net") for m in data]
    base_var = (data[1] if len(data) > 1 else data[0]).get("base_variable_projected", 0.0) if data else 0.0
    return {
        "initial_balance": sim.get("initial_balance", 0.0),
        "pay_cycle_months": pay_cycle,
        "months": rows,
        "next_period": (se.square_lines({"start": nxt["start"], "end": nxt["end"], **_row(nxt)}, "income", "fixed", "variable", "expenses", "net") if nxt else
                        ({"start": None, "end": None, **rows[1]} if len(rows) > 1 else None)),
        "daily_variable": round(base_var / DAYS_PER_MONTH, 2),
        "min_balance": sim.get("min_baseline_balance"), "min_balance_month": sim.get("min_baseline_date"),
        "is_overdraft_risk": bool(sim.get("is_overdraft_risk")), "first_overdraft_month": sim.get("first_overdraft_date"),
        "excluded_outliers_count": sim.get("excluded_outliers_count", 0),
        "excluded_outliers_total": sim.get("excluded_outliers_total", 0.0),
    }
