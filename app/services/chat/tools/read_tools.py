"""
app/services/chat/tools/read_tools.py — Outils RAG en lecture seule (aucune mutation DB).
"""
import json
import logging
import calendar
import statistics as _stats
from datetime import date, timedelta
from typing import Any, Dict, List, Optional
from collections import defaultdict
from sqlalchemy.orm import Session

from app.models import (
    Transaction, Account, Category, RecurrenceTemplate,
    Budget, BudgetAllocation, AIFact, OrgUser, ActionHistory, GlobalConfig
)
from app.services.finance_engine import (
    calculate_balances, get_net_worth, calculate_rest_to_live,
    predict_next_paycheck, get_main_account
)
from app.services.history_service import record_action, snapshot_entity

logger = logging.getLogger(__name__)

def get_balances_tool(db: Session, *args, **kwargs) -> dict:
    accounts = {a.id: a.name for a in db.query(Account).all()}
    
    rec_b = calculate_balances(db, only_reconciled=True)
    proj_b = calculate_balances(db, end_date=date.today(), only_reconciled=False)
    
    return {
        "reconciled_balances": {accounts.get(k, f"Compte {k}"): v for k, v in rec_b.items()},
        "projected_balances_today": {accounts.get(k, f"Compte {k}"): v for k, v in proj_b.items()},
        "net_worth": {
            "reconciled_euros": get_net_worth(db, only_reconciled=True),
            "projected_today_euros": get_net_worth(db, end_date=date.today(), only_reconciled=False),
        },
    }

get_account_balances_tool = get_balances_tool

def get_upcoming_expenses_tool(
    db: Session,
    days: int = 30,
    min_amount: float = None,
    sort_by: str = "date",
    account_id: int = None
) -> dict:
    """
    Retourne la liste unifiée et dédoublonnée des prochaines dépenses et échéances bancaires prévues :
    - Transactions programmées/non rapprochées déjà enregistrées en base (dépenses ponctuelles, impôts, factures).
    - Prochaines occurrences des modèles de récurrence actifs (prêts, abonnements, charges fixes).
    - Classement par date chronologique ou par montant décroissant (pour identifier la prochaine grosse dépense).
    """
    from datetime import date, timedelta
    from app.models import Transaction, RecurrenceTemplate, Account
    from app.services.finance_engine import debits_until, predict_next_paycheck

    try:
        days = int(days) if days is not None else 30
    except (ValueError, TypeError):
        days = 30
    days = max(1, min(days, 180))

    today = date.today()
    end_date = today + timedelta(days=days)

    paycheck = predict_next_paycheck(db)
    raw_pay_date = paycheck.get("date")
    next_pay_date_obj = None
    next_pay_str = None
    if raw_pay_date:
        if isinstance(raw_pay_date, date):
            next_pay_date_obj = raw_pay_date
            next_pay_str = raw_pay_date.isoformat()
        else:
            try:
                next_pay_str = str(raw_pay_date)
                next_pay_date_obj = date.fromisoformat(next_pay_str)
            except Exception:
                pass
    debits_before = debits_until(next_pay_date_obj, today)

    accounts = {a.id: a.name for a in db.query(Account).all()}

    # 1. Opérations déjà planifiées en base (Transaction avec date >= today et non rapprochées)
    tx_query = db.query(Transaction).filter(
        Transaction.date_operation >= today,
        Transaction.date_operation <= end_date,
        (Transaction.reconciliation_date == None),
        Transaction.type.in_(("expense_fixed", "expense_var", "transfer")),
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
        Transaction.counted_cross_profile()
    )
    if account_id:
        tx_query = tx_query.filter(Transaction.from_account_id == account_id)

    planned_txs = tx_query.order_by(Transaction.date_operation.asc()).all()

    items = []
    existing_rec_keys = set()  # (recurrence_id, month_key)
    # Une échéance déjà inscrite ce mois-là n'est pas reproposée, même sautée ou déjà pointée (comme le simulateur)
    for rec_id, day in db.query(Transaction.recurrence_id, Transaction.date_operation).filter(
            Transaction.recurrence_id != None, Transaction.date_operation >= today.replace(day=1),
            Transaction.date_operation <= end_date):
        existing_rec_keys.add((rec_id, day.strftime("%Y-%m")))

    for t in planned_txs:
        amt = abs(t.amount or 0.0)
        if min_amount is not None and amt < float(min_amount):
            continue

        if t.recurrence_id and t.date_operation:
            m_key = t.date_operation.strftime("%Y-%m")
            existing_rec_keys.add((t.recurrence_id, m_key))

        is_before_pay = bool(debits_before and t.date_operation < debits_before)
        acc_name = accounts.get(t.from_account_id, "Compte principal") if t.from_account_id else "Compte principal"

        items.append({
            "id": t.id,
            "date": t.date_operation.isoformat() if t.date_operation else None,
            "description": t.description,
            "amount": round(amt, 2),
            "category": t.category or "Sans catégorie",
            "type": t.type,
            "account": acc_name,
            "is_recurrent": bool(t.recurrence_id),
            "source": "scheduled_transaction",
            "is_before_next_paycheck": is_before_pay,
            "status": "Prévu en banque"
        })

    # 2. Modèles de récurrences actifs qui n'ont pas encore d'occurrence générée dans la période
    active_templates = db.query(RecurrenceTemplate).filter(
        RecurrenceTemplate.is_closed == False,
        RecurrenceTemplate.type.in_(("expense_fixed", "expense_var", "transfer"))
    ).all()
    if account_id:
        active_templates = [tpl for tpl in active_templates if tpl.from_account_id == account_id]

    # Mois de la dernière opération de chaque récurrence : le même repère que le simulateur
    from app.services.simulator_engine import recurrence_paid_months
    paid_months = recurrence_paid_months(db)

    for tpl in active_templates:
        amt = abs(tpl.amount or 0.0)
        if min_amount is not None and amt < float(min_amount):
            continue

        applicable_months, _, cand_next_date_str = _compute_recurrence_schedule(tpl, paid_months.get(tpl.id))

        if cand_next_date_str:
            try:
                cand_dt = date.fromisoformat(cand_next_date_str)
                if today <= cand_dt <= end_date:
                    m_key = cand_dt.strftime("%Y-%m")
                    if (tpl.id, m_key) not in existing_rec_keys:
                        is_before_pay = bool(debits_before and cand_dt < debits_before)
                        acc_name = accounts.get(tpl.from_account_id, "Compte principal") if tpl.from_account_id else "Compte principal"
                        items.append({
                            "id": None,
                            "recurrence_id": tpl.id,
                            "date": cand_dt.isoformat(),
                            "description": tpl.description,
                            "amount": round(amt, 2),
                            "category": tpl.category or "Sans catégorie",
                            "type": tpl.type,
                            "account": acc_name,
                            "is_recurrent": True,
                            "source": "projected_recurrence",
                            "is_before_next_paycheck": is_before_pay,
                            "status": "Récurrence planifiée"
                        })
            except Exception:
                pass

    # Tri
    if str(sort_by).lower() in ("amount", "montant"):
        items.sort(key=lambda x: x["amount"], reverse=True)
    else:
        items.sort(key=lambda x: (x["date"] or "9999-12-31", -x["amount"]))

    items_before_pay = [it for it in items if it["is_before_next_paycheck"]]
    items_after_pay = [it for it in items if not it["is_before_next_paycheck"]]

    by_amt_all = sorted(items, key=lambda x: x["amount"], reverse=True)
    by_amt_before = sorted(items_before_pay, key=lambda x: x["amount"], reverse=True)

    biggest_overall = by_amt_all[0] if by_amt_all else None
    biggest_before_pay = by_amt_before[0] if by_amt_before else None

    # Chronologically next expense
    by_date = sorted(items, key=lambda x: x["date"] or "9999-12-31")
    next_immediate = by_date[0] if by_date else None

    return {
        "period": {
            "start_date": today.isoformat(),
            "end_date": end_date.isoformat(),
            "days_ahead": days
        },
        "next_paycheck": {
            "date": next_pay_str,
            "amount_euros": paycheck.get("expected_amount", paycheck.get("amount", 0.0))
        },
        "summary": {
            "total_upcoming_expenses_count": len(items),
            "total_upcoming_expenses_euros": round(sum(it["amount"] for it in items), 2),
            "count_before_next_paycheck": len(items_before_pay),
            "total_before_next_paycheck_euros": round(sum(it["amount"] for it in items_before_pay), 2),
            "biggest_upcoming_expense_before_paycheck": {
                "description": biggest_before_pay["description"],
                "amount": biggest_before_pay["amount"],
                "date": biggest_before_pay["date"]
            } if biggest_before_pay else None,
            "biggest_upcoming_expense_overall": {
                "description": biggest_overall["description"],
                "amount": biggest_overall["amount"],
                "date": biggest_overall["date"]
            } if biggest_overall else None,
            "next_immediate_expense": {
                "description": next_immediate["description"],
                "amount": next_immediate["amount"],
                "date": next_immediate["date"]
            } if next_immediate else None
        },
        "upcoming_expenses_before_paycheck": items_before_pay,
        "upcoming_expenses_after_paycheck": items_after_pay,
        "all_upcoming_expenses": items
    }

def search_transactions_tool(
    db: Session,
    description_query: str = None,
    category: str = None,
    type: str = None,
    start_date: str = None,
    end_date: str = None,
    min_amount: float = None,
    max_amount: float = None,
    limit: int = 50,
    *args,
    **kwargs
) -> dict:
    description_query = description_query or kwargs.get("query")
    start_date = start_date or kwargs.get("date_min")
    end_date = end_date or kwargs.get("date_max")
    account_id = kwargs.get("account_id")
    try:
        if min_amount is not None:
            min_amount = float(min_amount)
        if max_amount is not None:
            max_amount = float(max_amount)
        if limit is not None:
            limit = int(limit)
    except (ValueError, TypeError):
        return {"error": "Invalid min_amount, max_amount or limit. Expected numeric values."}
        
    query = db.query(Transaction).filter(Transaction.counted_cross_profile())
    if account_id:
        try:
            acc = int(account_id)
            query = query.filter((Transaction.from_account_id == acc) | (Transaction.to_account_id == acc))
        except (ValueError, TypeError):
            pass
    if description_query:
        query = query.filter(Transaction.description.ilike(f"%{description_query}%"))
    if category:
        query = query.filter(Transaction.category == category)
    if type:
        query = query.filter(Transaction.type == type)
    if start_date:
        try:
            query = query.filter(Transaction.date_operation >= date.fromisoformat(str(start_date)))
        except (ValueError, TypeError):
            pass
    if end_date:
        try:
            query = query.filter(Transaction.date_operation <= date.fromisoformat(str(end_date)))
        except (ValueError, TypeError):
            pass
    if min_amount is not None:
        query = query.filter(Transaction.amount >= min_amount)
    if max_amount is not None:
        query = query.filter(Transaction.amount <= max_amount)
    
    from sqlalchemy import func
    # Compte et totaux de toutes les opérations trouvées, au-delà de la limite : additionner 50 lignes à la main
    # donnait un cumul faux (dépenses d'une catégorie sur l'année : ~960 € au lieu de 2 270 €)
    totals = query.with_entities(Transaction.type, func.count(Transaction.id), func.sum(Transaction.amount)) \
        .group_by(Transaction.type).order_by(None).all()
    txs = query.order_by(Transaction.date_operation.desc()).limit(limit).all()
    return {
        "matching_count": sum(n for _t, n, _s in totals),
        "totals_by_type_euros": {t or "unknown": round(abs(v or 0.0), 2) for t, _n, v in totals},
        "transactions_shown": len(txs),
        "transactions": [
        {
            "id": tx.id,
            "date": tx.date_operation.isoformat() if tx.date_operation else None,
            "description": tx.description,
            "amount": tx.amount,
            "type": tx.type,
            "category": tx.category,
            "status": "Rapproché" if tx.reconciliation_date else "Non Rapproché"
        }
        for tx in txs
    ]}

def get_budgets_status_tool(db: Session, year: int = None, month: int = None, purchase_amount: float = None,
                            budget_id: int = None, *args, **kwargs) -> dict:
    from datetime import date, timedelta
    import calendar
    from app.models import Transaction, BudgetCategory
    today = date.today()
    try:
        y = int(year) if year is not None else (int(kwargs.get("year")) if kwargs.get("year") is not None else today.year)
        m = int(month) if month is not None else (int(kwargs.get("month")) if kwargs.get("month") is not None else today.month)
        if y <= 12 and m > 31:
            y, m = m, y
    except (ValueError, TypeError):
        return {"error": "Invalid year or month format. Expected integers."}

    
    from app.services.chat import figures
    status_data = figures.envelopes(db, figures.budget_offset(y, m, today))
    period_info = status_data.get("period") or {}
    last_day = calendar.monthrange(y, m)[1]
    start_date_str = period_info.get("start") or f"{y:04d}-{m:02d}-01"
    end_date_str = period_info.get("end") or f"{y:04d}-{m:02d}-{last_day:02d}"
    is_future = (y > today.year) or (y == today.year and m > today.month)
    is_past = (y < today.year) or (y == today.year and m < today.month)
    is_current = (y == today.year and m == today.month)

    french_months = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"]
    period_label = f"{french_months[m-1]} {y}"

    target_period = {
        "year": y,
        "month": m,
        "start_date": start_date_str,
        "end_date": end_date_str,
        "is_future": is_future,
        "is_past": is_past,
        "is_current": is_current,
        "period_label": period_label
    }


    
    # Pre-calculate 3-month and 6-month historical spending by budget envelope and categories
    three_months_ago = today - timedelta(days=90)
    six_months_ago = today - timedelta(days=180)
    
    past_txs_6m = db.query(Transaction).filter(
        Transaction.date_operation >= six_months_ago,
        Transaction.date_operation <= today,
        Transaction.type.in_(("expense_var", "expense_fixed")),
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
        Transaction.counted_cross_profile()
    ).all()
    
    # Map category names to budget ids
    budget_cats = db.query(BudgetCategory).all()
    cat_to_budget = {bc.category_name.strip().lower(): bc.budget_id for bc in budget_cats if bc.category_name}
    
    # Accumulate spending per budget
    spent_by_b_3m = defaultdict(float)
    spent_by_b_6m = defaultdict(float)
    for t in past_txs_6m:
        b_id = t.budget_id
        if not b_id and t.category:
            b_id = cat_to_budget.get(t.category.strip().lower())
        if b_id:
            spent_by_b_6m[b_id] += t.amount
            if t.date_operation >= three_months_ago:
                spent_by_b_3m[b_id] += t.amount

    envelopes = []
    total_budgeted = 0.0
    total_spent_committed = 0.0
    total_spent_reconciled = 0.0
    total_income = 0.0

    monthly_budgeted = 0.0
    monthly_spent = 0.0
    monthly_planned = 0.0
    monthly_spent_committed = 0.0
    monthly_spent_reconciled = 0.0

    yearly_budgeted = 0.0
    yearly_spent_committed = 0.0

    indefinite_budgeted = 0.0
    indefinite_spent_committed = 0.0

    for b in status_data.get("budgets", []):
        b_id = b.get("id")
        limit_val = b.get("budget_amount", 0.0)
        actual_spent = b.get("expenses", 0.0)
        reconciled_spent = b.get("reconciled_expenses", 0.0)
        income_val = b.get("income", 0.0)
        period = (b.get("period") or "monthly").lower()

        is_savings = b.get("envelope_type") == "savings"
        # Comme l'écran Budgets (render.ts) : dépensé à ce jour, « Reste » = plafond − dépensé à ce jour, opérations prévues à part.
        # Pour une tirelire : ce qui reste à épargner et la part déjà épargnée (inchangé).
        display_spent = actual_spent if is_savings else float(b.get("spent_to_date", actual_spent) or 0.0)
        planned_val = 0.0 if is_savings else round(float(b.get("planned") or 0.0), 2)
        if is_savings:
            remaining_val = round(b["remaining"], 2) if b.get("remaining") is not None else round(limit_val - display_spent, 2)
            pct_val = round(b["percent"], 1) if b.get("percent") is not None else round((display_spent / limit_val * 100) if limit_val > 0 else 0.0, 1)
        else:
            remaining_val = round(limit_val - display_spent, 2)
            pct_val = round((display_spent / limit_val * 100) if limit_val > 0 else 0.0, 1)

        if period == "yearly":
            yearly_budgeted += limit_val
            yearly_spent_committed += display_spent + planned_val
            period_label_fr = f"Annuel (plafond annuel de {limit_val:.2f} € et cumul année complète)"
        elif period in ("indefinite", "custom") or b.get("is_project"):
            indefinite_budgeted += limit_val
            indefinite_spent_committed += display_spent + planned_val
            period_label_fr = f"Projet / Indéfini (plafond global de {limit_val:.2f} € sur toute la durée)"
        else: # monthly
            monthly_budgeted += limit_val
            monthly_spent += display_spent
            monthly_planned += planned_val
            monthly_spent_committed += display_spent + planned_val
            monthly_spent_reconciled += reconciled_spent
            period_label_fr = f"Mensuel (plafond mensuel de {limit_val:.2f} €)"

        total_budgeted += limit_val
        total_spent_committed += display_spent + planned_val
        total_spent_reconciled += reconciled_spent
        total_income += income_val

        avg_3m = round(spent_by_b_3m.get(b_id, 0.0) / 3.0, 2) if b_id else 0.0
        avg_6m = round(spent_by_b_6m.get(b_id, 0.0) / 6.0, 2) if b_id else 0.0

        envelope_entry = {
            "id": b_id,
            "name": b.get("name"),
            "envelope_type": b.get("envelope_type", "spending"),
            "limit": limit_val,
            "spent": round(display_spent, 2),
            **({} if is_savings else {"planned": planned_val, "remaining_after_planned": round(remaining_val - planned_val, 2)}),
            "reconciled_spent": reconciled_spent,
            "remaining": remaining_val,
            "percent": pct_val,
            **({"saved": round(b.get("balance") or 0.0, 2)} if is_savings else {}),
            "is_future_period": is_future,
            "period": period,
            "period_label": period_label_fr,
            "is_annual": period == "yearly",
            "is_indefinite": period in ("indefinite", "custom") or bool(b.get("is_project")),
            "status": "exceeded" if display_spent > limit_val else ("warning" if pct_val >= 80 else "ok"),
            "categories": b.get("categories", []),
            "historical_monthly_avg_spent_3m": avg_3m,
            "historical_monthly_avg_spent_6m": avg_6m
        }
        envelopes.append(envelope_entry)

    # For a monthly view, total budgeted and total committed MUST reflect the monthly envelopes of that month,
    # and NEVER blend in the entire multi-thousand euro yearly ceilings or indefinite project totals!
    summary = {
        "monthly_envelopes_budgeted": round(monthly_budgeted, 2),
        "monthly_envelopes_spent_to_date": round(monthly_spent, 2),
        "monthly_envelopes_planned": round(monthly_planned, 2),
        "monthly_envelopes_remaining": round(monthly_budgeted - monthly_spent, 2),
        "monthly_envelopes_spent_committed": round(monthly_spent_committed, 2),
        "yearly_envelopes_annual_budgeted": round(yearly_budgeted, 2),
        "yearly_envelopes_annual_spent_ytd": round(yearly_spent_committed, 2),
        "indefinite_envelopes_total_target": round(indefinite_budgeted, 2),
        "indefinite_envelopes_cumulative_spent": round(indefinite_spent_committed, 2),
        "total_budgeted": round(monthly_budgeted, 2),
        "total_spent_committed": round(monthly_spent_committed, 2),
        "total_spent_reconciled": round(monthly_spent_reconciled, 2),
        "total_income": round(total_income, 2),
        "total_remaining": round(monthly_budgeted - monthly_spent, 2),
        "all_envelopes_raw_sum": {
            "all_periods_limits_sum": round(total_budgeted, 2),
            "all_periods_spent_sum": round(total_spent_committed, 2)
        }
    }

    if is_future:
        summary["future_period_note"] = (
            f"Période future ({period_label}) : le budget MENSUEL engagé pour cette période est de {monthly_spent_committed:.2f} € "
            f"(sur {monthly_budgeted:.2f} € de plafond mensuel), échéances prévues comprises. "
            f"Les enveloppes annuelles et les projets ont des plafonds sur l'année ou sur toute leur durée : leurs montants "
            f"sont des cumuls et ne doivent pas être comptés comme des dépenses de la seule période {period_label}."
        )

    # Calculate suggested 50/30/20 reference if history is insufficient
    total_avg_6m = sum(b["historical_monthly_avg_spent_6m"] for b in envelopes)
    from app.services.finance_engine import predict_next_paycheck
    try:
        paycheck = predict_next_paycheck(db)
        salary = paycheck.get("amount", 0.0) if paycheck else 0.0
    except Exception as e:
        logger.warning(f"Erreur lors de la prédiction du salaire dans get_budget_summary_tool: {e}")
        salary = 0.0
        
    reference_guidance = None
    if total_avg_6m < 50.0 and salary > 0:
        reference_guidance = {
            "basis": "prudential_rule_50_30_20",
            "monthly_income_reference_euros": salary,
            "recommended_needs_50pct_euros": round(salary * 0.50, 2),
            "recommended_wants_30pct_euros": round(salary * 0.30, 2),
            "recommended_savings_20pct_euros": round(salary * 0.20, 2),
            "note": "Historique réel récent insuffisant. Étalonnage standard 50/30/20 proposé à titre indicatif."
        }

    res_dict = {
        "target_period": target_period,
        "year": y,
        "month": m,
        "summary": summary,
        "budgets": envelopes,
    }
    if reference_guidance:
        res_dict["reference_guidance"] = reference_guidance
    if purchase_amount not in (None, ""):
        res_dict["purchase_impact"] = _purchase_impact(db, float(purchase_amount), budget_id, envelopes)
    return res_dict


def _purchase_impact(db: Session, amount: float, budget_id, envelopes: list) -> dict:
    """Effet d'un achat sur le reste à vivre et, si une enveloppe est donnée, sur son reste de la période en cours."""
    from app.services.finance_engine import calculate_rest_to_live, predict_next_paycheck
    current_rtl = calculate_rest_to_live(db, date.today(), predict_next_paycheck(db)["date"])
    impact = {
        "purchase_euros": round(amount, 2),
        "left_to_live_before_euros": current_rtl,
        "left_to_live_after_euros": round(current_rtl - amount, 2),
        "is_left_to_live_overdrawn": current_rtl - amount < 0,
    }
    try:
        env = next((e for e in envelopes if budget_id is not None and int(e.get("id")) == int(budget_id)), None)
    except (TypeError, ValueError):
        env = None
    if env:
        # Reste une fois les opérations déjà prévues passées : ce qui est vraiment libre pour l'achat
        remaining = float(env.get("remaining_after_planned", env.get("remaining")) or 0.0)
        impact["envelope"] = {
            "name": env.get("name"),
            "planned_euros": env.get("planned", 0.0),
            "remaining_before_euros": round(remaining, 2),
            "remaining_after_euros": round(remaining - amount, 2),
            "is_envelope_overspent": remaining - amount < 0,
        }
    return impact

def _period_totals(db: Session, start: date, end: date) -> dict:
    """Recettes, charges fixes et variables d'une période, et dépenses par catégorie (opérations non ignorées)."""
    txs = db.query(Transaction).filter(
        Transaction.date_operation >= start,
        Transaction.date_operation <= end,
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
        Transaction.counted_cross_profile()
    ).all()
    inc = sum(t.amount for t in txs if t.type == "income")
    fix = sum(t.amount for t in txs if t.type == "expense_fixed")
    var = sum(t.amount for t in txs if t.type == "expense_var")
    by_cat: Dict[str, float] = {}
    for t in txs:
        if t.type in ("expense_fixed", "expense_var"):
            by_cat[t.category or "Sans catégorie"] = by_cat.get(t.category or "Sans catégorie", 0.0) + t.amount
    return {
        "totals": {
            "income_euros": round(inc, 2),
            "fixed_expenses_euros": round(fix, 2),
            "variable_expenses_euros": round(var, 2),
            "total_expenses_euros": round(fix + var, 2),
            "net_euros": round(inc - fix - var, 2),
            "savings_rate_percent": round((inc - fix - var) / inc * 100, 1) if inc > 0 else 0.0,
        },
        "expenses_by_category_euros": {k: round(v, 2) for k, v in sorted(by_cat.items(), key=lambda kv: -kv[1])},
    }


def get_monthly_overview_tool(db: Session, year: int = None, month: int = None, start_date: str = None,
                              end_date: str = None) -> dict:
    """
    Le mois en un seul outil. Mois passé ou en cours : recettes, charges, dépenses par catégorie et écart avec le mois
    précédent. Mois futur : la prévision du Cockpit pour ce mois (période de paie). Avec start_date et end_date sans
    mois : les totaux et les dépenses par catégorie de cette période. Les enveloppes ont leur propre outil.
    """
    import calendar
    today = date.today()
    if year is None and month is None and (start_date or end_date):
        try:
            d_start = date.fromisoformat(str(start_date)) if start_date else date(today.year, today.month, 1)
            d_end = date.fromisoformat(str(end_date)) if end_date else today
        except (ValueError, TypeError):
            return {"error": "Invalid start_date or end_date. Expected YYYY-MM-DD."}
        return {"period": {"start": d_start.isoformat(), "end": d_end.isoformat()}, **_period_totals(db, d_start, d_end)}

    try:
        y = int(year) if year is not None else today.year
        m = int(month) if month is not None else today.month
        if y <= 12 and m > 31:
            y, m = m, y
    except (ValueError, TypeError):
        return {"error": "Invalid year or month format. Expected integers."}

    first, last = date(y, m, 1), date(y, m, calendar.monthrange(y, m)[1])
    is_future = (y, m) > (today.year, today.month)
    french_months = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"]
    result: Dict[str, Any] = {
        "target_period": {
            "year": y,
            "month": m,
            "start_date": first.isoformat(),
            "end_date": last.isoformat(),
            "is_future": is_future,
            "is_past": (y, m) < (today.year, today.month),
            "is_current": (y, m) == (today.year, today.month),
            "period_label": f"{french_months[m-1]} {y}",
        },
    }

    if is_future:
        # Mois futur : la prévision du Cockpit, sur la période de paie qui porte le nom de ce mois
        forecast = forecast_balances_history_tool(db, days=max(30, (last - today).days + 5))
        key = f"{y:04d}-{m:02d}"
        result["cockpit_forecast"] = next((mb for mb in forecast.get("monthly_breakdown", []) if mb.get("period") == key), None)
        result["note"] = ("The income of this period is projected_income_euros: the pay that opens it plus planned incomes "
                          "and usual receipts (see income_breakdown_euros). Do not present expected_pay alone as the income.")
        return result

    prev_y, prev_m = (y - 1, 12) if m == 1 else (y, m - 1)
    cur = _period_totals(db, first, last)
    prev = _period_totals(db, date(prev_y, prev_m, 1), date(prev_y, prev_m, calendar.monthrange(prev_y, prev_m)[1]))["totals"]
    result.update(cur)
    result["comparison_vs_previous_month"] = {
        "previous_month_period": f"{prev_y}-{prev_m:02d}",
        "income_delta_euros": round(cur["totals"]["income_euros"] - prev["income_euros"], 2),
        "expenses_delta_euros": round(cur["totals"]["total_expenses_euros"] - prev["total_expenses_euros"], 2),
        "net_delta_euros": round(cur["totals"]["net_euros"] - prev["net_euros"], 2),
    }
    return result

def get_active_recurrence_templates(db: Session, template_type: str = None, template_types: tuple = None) -> list:
    """
    Returns only truly active recurrence templates, strictly excluding:
    - closed templates (is_closed == True)
    - completed/exhausted templates where max_occurrences is reached.
    """
    from sqlalchemy import func
    from app.models import RecurrenceTemplate, Transaction

    query = db.query(RecurrenceTemplate).filter(
        (RecurrenceTemplate.is_closed == False) | (RecurrenceTemplate.is_closed == None)
    )
    if template_type:
        query = query.filter(RecurrenceTemplate.type == template_type)
    elif template_types:
        query = query.filter(RecurrenceTemplate.type.in_(template_types))

    templates = query.all()
    if not templates:
        return []

    # Count existing non-skipped transactions for each template
    tx_counts = dict(
        db.query(Transaction.recurrence_id, func.count(Transaction.id))
        .filter(
            Transaction.recurrence_id.in_([t.id for t in templates]),
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
        )
        .group_by(Transaction.recurrence_id)
        .all()
    )

    active = []
    for t in templates:
        if t.max_occurrences and tx_counts.get(t.id, 0) >= t.max_occurrences:
            continue
        active.append(t)
    return active

def _compute_recurrence_schedule(t, paid_month: Optional[int] = None) -> tuple:
    """
    Returns (applicable_months: list[int], frequency_human: str, next_expected_date: Optional[str])
    `paid_month` : le mois de la dernière opération de la récurrence (simulator_engine.recurrence_paid_months). Il
    passe avant le mois enregistré, comme dans le simulateur ; sans l'un ni l'autre, janvier.
    """
    from datetime import date
    freq = (t.frequency or "monthly").strip().lower()
    day = t.day_of_month or 1
    base_m = paid_month or t.month_of_year or 1
    
    french_months = [
        "Janvier", "Février", "Mars", "Avril", "Mai", "Juin",
        "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"
    ]
    
    today = date.today()
    applicable_months = []
    freq_human = ""
    next_date = None
    
    if "year" in freq or "annuel" in freq:
        applicable_months = [base_m]
        freq_human = f"Annuel (1 fois par an en {french_months[base_m-1]})"
        cand_year = today.year
        cand = date(cand_year, base_m, min(day, 28))
        if cand <= today:
            cand = date(cand_year + 1, base_m, min(day, 28))
        next_date = cand.isoformat()
    elif "semi" in freq or "semestr" in freq:
        m2 = (base_m + 5) % 12 + 1
        applicable_months = sorted([base_m, m2])
        freq_human = f"Semestriel / 2 fois par an (Tous les 6 mois : {french_months[applicable_months[0]-1]} et {french_months[applicable_months[1]-1]})"
        cands = []
        for y in (today.year, today.year + 1):
            for m in applicable_months:
                cands.append(date(y, m, min(day, 28)))
        future_cands = [c for c in cands if c > today]
        if future_cands:
            next_date = min(future_cands).isoformat()
    elif "quarter" in freq or "trimestr" in freq:
        applicable_months = sorted([(base_m - 1 + 3 * i) % 12 + 1 for i in range(4)])
        months_str = ", ".join(french_months[m-1] for m in applicable_months)
        freq_human = f"Trimestriel / 4 fois par an (Tous les 3 mois : {months_str})"
        cands = []
        for y in (today.year, today.year + 1):
            for m in applicable_months:
                cands.append(date(y, m, min(day, 28)))
        future_cands = [c for c in cands if c > today]
        if future_cands:
            next_date = min(future_cands).isoformat()
    elif "bi-week" in freq or "bi-month" in freq or "quinzain" in freq:
        applicable_months = list(range(1, 13))
        freq_human = "Toutes les 2 semaines (Bi-mensuel)"
    elif "week" in freq or "hebdo" in freq:
        applicable_months = list(range(1, 13))
        freq_human = "Hebdomadaire (Toutes les semaines)"
    else: # monthly
        applicable_months = list(range(1, 13))
        freq_human = f"Mensuel (Tous les mois vers le {day})"
        cand = date(today.year, today.month, min(day, 28))
        if cand <= today:
            m = today.month + 1 if today.month < 12 else 1
            y = today.year if today.month < 12 else today.year + 1
            cand = date(y, m, min(day, 28))
        next_date = cand.isoformat()

    return applicable_months, freq_human, next_date

def get_recurrence_templates_tool(db: Session, include_completed: bool = False, include_closed: bool = True, *args, **kwargs) -> dict:
    from sqlalchemy import func
    from app.services.chat import figures
    from datetime import date
    from app.models import RecurrenceTemplate, Transaction

    today = date.today()
    if "is_active" in kwargs and kwargs["is_active"] is not None:
        include_closed = not bool(kwargs["is_active"])
    if "include_closed" in kwargs and kwargs["include_closed"] is not None:
        include_closed = bool(kwargs["include_closed"])

    query = db.query(RecurrenceTemplate)
    if not include_closed:
        query = query.filter(
            (RecurrenceTemplate.is_closed == False) | (RecurrenceTemplate.is_closed == None)
        )
    templates = query.all()


    tx_counts = dict(
        db.query(Transaction.recurrence_id, func.count(Transaction.id))
        .filter(
            Transaction.recurrence_id.isnot(None),
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
        )
        .group_by(Transaction.recurrence_id)
        .all()
    )

    from app.services.simulator_engine import recurrence_paid_months
    paid_months = recurrence_paid_months(db)

    # Find the most recent reconciled operation
    last_reconciled_map = {}
    for tx in db.query(Transaction).filter(
        Transaction.recurrence_id.isnot(None),
        Transaction.reconciliation_date.isnot(None),
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
    ).order_by(Transaction.date_operation.desc()).all():
        if tx.recurrence_id not in last_reconciled_map:
            last_reconciled_map[tx.recurrence_id] = {
                "date": tx.date_operation.isoformat() if tx.date_operation else None,
                "amount": tx.amount,
            }

    # Find the very next upcoming planned transaction from DB if already scheduled
    next_planned_map = {}
    for tx in db.query(Transaction).filter(
        Transaction.recurrence_id.isnot(None),
        Transaction.reconciliation_date.is_(None),
        Transaction.date_operation >= today,
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
    ).order_by(Transaction.date_operation.asc()).all():
        if tx.recurrence_id not in next_planned_map:
            next_planned_map[tx.recurrence_id] = tx.date_operation.isoformat()

    result = []
    for t in templates:
        occ_count = tx_counts.get(t.id, 0)
        is_completed = bool(t.max_occurrences and occ_count >= t.max_occurrences)
        remaining = max(0, t.max_occurrences - occ_count) if t.max_occurrences else None
        is_closed = bool(t.is_closed)

        if is_completed and not include_completed:
            continue

        last_rec = last_reconciled_map.get(t.id)
        applicable_months, freq_human, computed_next_date = _compute_recurrence_schedule(t, paid_months.get(t.id))
        next_expected_date = next_planned_map.get(t.id, computed_next_date) if not is_closed else None

        tpl_dict = {
            "id": t.id,
            "description": t.description,
            "amount": t.amount,
            "category": t.category,
            "frequency": t.frequency,
            "type": t.type,
            "monthly_equivalent": figures.monthly_equivalent(t),
            "is_completed": is_completed,
            "is_closed": is_closed,
            "status": "closed" if is_closed else ("completed" if is_completed else "active"),
        }
        if t.day_of_month:
            tpl_dict["day_of_month"] = t.day_of_month
        if t.month_of_year:
            tpl_dict["month_of_year"] = t.month_of_year
        if applicable_months and len(applicable_months) < 12:
            tpl_dict["applicable_months"] = applicable_months
        if t.max_occurrences:
            tpl_dict["max_occurrences"] = t.max_occurrences
            tpl_dict["occurrences_generated"] = occ_count
            tpl_dict["remaining_occurrences"] = remaining
        if last_rec and last_rec.get("date"):
            tpl_dict["last_payment_date"] = last_rec["date"]
            tpl_dict["last_payment_amount"] = last_rec["amount"]
        if next_expected_date:
            tpl_dict["next_expected_date"] = next_expected_date

        result.append(tpl_dict)

    total_active = sum(1 for item in result if item["status"] == "active")
    total_closed = sum(1 for item in result if item["is_closed"])
    com = figures.commitments(db)
    return {"templates": result, "total_active": total_active, "total_closed": total_closed,
            "active_recurring_expenses_monthly_equivalent_euros": com["monthly_equivalent_total"],
            "monthly_equivalent_note": "Total of active recurring expenses per month: each one counts for what it costs over "
                                       "a year divided by 12 (a yearly charge for 1/12). Quote this total rather than adding amounts."}

def get_net_worth_history_tool(db: Session, months: int = 12) -> dict:
    try:
        months = int(months) if months is not None else 12
    except (ValueError, TypeError):
        return {"error": "Invalid months format. Expected integer."}
    from app.routers.stats import get_trends
    trends = get_trends("total", db=db)
    if "error" in trends:
        return trends
    
    history = trends.get("history", [])
    monthly_points = {}
    for pt in history:
        date_str = pt["date"]
        month_key = date_str[:7]
        monthly_points[month_key] = pt
        
    sorted_months = sorted(monthly_points.keys())
    result_points = [monthly_points[m] for m in sorted_months[-months:]]
    return {
        "current_balance": trends.get("current_balance"),
        "net_worth_history": result_points
    }

def suggest_transaction_category_tool(db: Session, description: str) -> dict:
    from app.models import Transaction
    if not description:
        return {"suggested_category": None, "confidence": "none"}
        
    # Search history for exact or similar transaction description
    txs = db.query(Transaction.category, Transaction.description).filter(
        Transaction.category.isnot(None),
        Transaction.category != ""
    ).all()
    
    # Simple match
    desc_lower = description.lower()
    matches = {}
    for tx in txs:
        if tx.description and tx.description.lower() in desc_lower or desc_lower in tx.description.lower():
            matches[tx.category] = matches.get(tx.category, 0) + 1
            
    if matches:
        best_cat = max(matches, key=matches.get)
        return {"suggested_category": best_cat, "confidence": "high" if matches[best_cat] > 2 else "medium"}
        
    return {"suggested_category": None, "confidence": "low"}

def forecast_balances_history_tool(db: Session, days: int = 30) -> dict:
    """Prévision de trésorerie : le calcul du Cockpit (simulateur, mêmes réglages), mois par mois."""
    from app.services.finance_engine import calculate_balances, get_liquid_net_worth
    from app.services.chat import figures
    try:
        days = int(days)
    except (ValueError, TypeError):
        days = 30
    months = max(1, min(24, -(-days // 30) + 1))
    fc = figures.forecast(db, months)
    balances = calculate_balances(db, only_reconciled=True)
    liquid_total, _ = get_liquid_net_worth(db, only_reconciled=True, precomputed_balances=balances)

    def _month(r: dict) -> dict:
        return {
            "period": r["month"], "label": r["label"],
            "start_balance_euros": r["start_balance"],
            "projected_income_euros": r["income"],
            "income_breakdown_euros": {"expected_pay": r["income_pay"], "planned_incomes": r["income_planned"],
                                       "usual_other_receipts": r["income_usual"]},
            "fixed_expenses_euros": r["fixed"], "variable_expenses_euros": r["variable"],
            "total_expenses_euros": r["expenses"], "projected_net_euros": r["net"],
            "projected_end_balance_euros": r["end_balance"],
            "optimistic_end_balance_euros": r["optimistic_end_balance"],
            "pessimistic_end_balance_euros": r["pessimistic_end_balance"],
        }

    nxt = fc["next_period"]
    return {
        "basis": "Same projection as the Cockpit (simulator with the user's settings), on the whole treasury (all accounts "
                 "the Cockpit counts), not the checking account alone: for the checking account until payday, use the "
                 "overdraft check. " + (
                     "Months follow the pay cycle, like the Cockpit: a month runs from the pay received at the end of the "
                     "previous month to the day before its own pay, so it counts the previous month's pay and its end "
                     "balance is the one just before its own pay. The first month is the rest of the current pay period. "
                     if fc.get("pay_cycle_months") else "The first month is the rest of the current month. ") +
                 "Income = expected pay + planned incomes (entered or recurring) + usual other receipts." + (
                     " next_pay_period opens on the Cockpit's end-of-cycle balance (its day-by-day forecast): its "
                     "balances can differ from the same month in the monthly breakdown; for the next pay period, "
                     "quote next_pay_period." if nxt and nxt.get("start") else ""),
        "forecast_days": days,
        "horizon_months": months,
        "starting_balance_euros": fc["initial_balance"],
        "total_liquid_savings_cushion_euros": round(liquid_total, 2),
        "daily_average_variable_spend_euros": fc["daily_variable"],
        "next_pay_period": ({"start": nxt["start"], "end": nxt["end"], "projected_month": nxt["month"],
                             **_month(nxt)} if nxt else None),
        "monthly_breakdown": [_month(r) for r in fc["months"]],
        "min_projected_balance_euros": fc["min_balance"],
        "min_projected_balance_month": fc["min_balance_month"],
        "is_overdraft_risk": fc["is_overdraft_risk"],
        "first_overdraft_month": fc["first_overdraft_month"],
        "excluded_exceptional_expenses": {"count": fc["excluded_outliers_count"], "total_euros": fc["excluded_outliers_total"],
                                          "note": "Exceptional past expenses left out of the variable spending average."},
    }

def _rule_50_30_20(db: Session) -> dict:
    """Répartition besoins / envies / épargne des derniers mois face à la règle 50/30/20 (projetée sans historique)."""
    from app.models import Budget
    from app.services.finance_engine import predict_next_paycheck
    
    from app.services.chat import figures

    avg = figures.averages(db, figures.cockpit_lookback(db))
    monthly_income = avg["income"]
    monthly_fixed = avg["fixed"]
    monthly_var = avg["variable"]
    
    # ── CASCADE INTELLIGENTE SI HISTORIQUE INSUFFISANT ──
    data_mode = f"historical_{avg['lookback']}"
    if monthly_income < 100.0:
        sal = 0.0
        try:
            paycheck = predict_next_paycheck(db)
            if paycheck and paycheck.get("amount"):
                sal = float(paycheck.get("amount") or 0.0)
        except Exception as e:
            logger.debug(f"Impossible de récupérer le montant de salaire: {e}")
            sal = 0.0

        if sal > 0:
            monthly_income = sal
            # Fixed charges from active templates
            monthly_fixed = figures.commitments(db)["monthly_equivalent_total"]
            
            # Variable expenses from active budgets
            active_budgets = db.query(Budget).filter(
                Budget.envelope_type == "spending",
                Budget.is_closed == False
            ).all()
            total_b = sum(b.monthly_amount for b in active_budgets if b.monthly_amount)
            if total_b > 0:
                monthly_var = round(total_b, 2)
                data_mode = "projected_envelopes_and_templates"
            else:
                monthly_var = round(sal * 0.35, 2)
                data_mode = "projected_prudential_ratio"
                
    savings = round(monthly_income - monthly_fixed - monthly_var, 2)
    
    # 50/30/20 standard percentages
    needs_pct = round((monthly_fixed / monthly_income * 100) if monthly_income > 0 else 0, 1)
    wants_pct = round((monthly_var / monthly_income * 100) if monthly_income > 0 else 0, 1)
    savings_pct = round((savings / monthly_income * 100) if monthly_income > 0 else 0, 1)
    
    return {
        "data_source_mode": data_mode,
        "monthly_averages": {
            "income_euros": monthly_income,
            "needs_fixed_euros": monthly_fixed,
            "wants_variable_euros": monthly_var,
            "net_savings_euros": savings
        },
        "ratio_50_30_20_actual": {
            "needs_percent": needs_pct,
            "wants_percent": wants_pct,
            "savings_percent": savings_pct
        },
        "target_50_30_20_benchmarks": {
            "target_needs_50pct_euros": round(monthly_income * 0.50, 2),
            "target_wants_30pct_euros": round(monthly_income * 0.30, 2),
            "target_savings_20pct_euros": round(monthly_income * 0.20, 2)
        },
        "recommendation": "Augmenter l'épargne" if savings_pct < 20 else "Structure saine et équilibrée"
    }

def get_financial_summary_tool(db: Session, *args, **kwargs) -> dict:
    from app.services.finance_engine import calculate_balances, get_main_account
    from app.services.chat import figures
    from datetime import date

    period = figures.pay_period(db)
    paycheck = period["paycheck"]
    next_pay_date = period["next_pay_date"]
    rest_to_live = period["rest_to_live"]
    days_until_paycheck = period["days_until_paycheck"]

    # Savings buffer in budgets (tirelires)
    savings_total = figures.piggy_banks(db)["total"]

    # Liquid bank accounts (Livrets & epargne de précaution)
    balances_reconciled = calculate_balances(db, only_reconciled=True)
    split = figures.split_accounts(db, balances_reconciled, get_main_account(db))
    liquid_savings_total = split["available_savings"]
    savings_breakdown = {a.name: round(balances_reconciled.get(a.id, 0.0), 2) for a in split["savings"]}

    bridge = figures.bridge_transfer(rest_to_live, figures.overdraft(db, next_pay_date), liquid_savings_total, days_until_paycheck)
    rec_bridge = None
    if bridge:
        rec_bridge = {
            "recommended_amount_euros": bridge["amount"],
            "deficit_to_cover_euros": bridge["deficit_covered"],
            "vital_living_buffer_euros": bridge["vital_buffer"],
            "days_until_paycheck": days_until_paycheck
        }

    return {
        "current_rest_to_live_euros": rest_to_live,
        "daily_budget_available_euros": period["daily_budget"],
        "days_until_next_paycheck": days_until_paycheck,
        "savings_safety_buffer_euros": round(savings_total, 2),
        "available_liquid_savings_euros": round(liquid_savings_total, 2),
        "liquid_accounts_breakdown": savings_breakdown,
        "recommended_bridge_transfer": rec_bridge,
        "next_predicted_paycheck": {
            "date": next_pay_date.isoformat() if isinstance(next_pay_date, date) else str(next_pay_date),
            "amount": paycheck.get("expected_amount", paycheck["amount"]),
            "is_override": paycheck["is_override"],
            "logical_period": paycheck["logical_period"]
        }
    }

def get_spending_trends_tool(db: Session, months: int = 3, *args, **kwargs) -> dict:
    """
    Computes multi-month historical spending averages (3, 6, 12 months), savings rates,
    and identifies categories with significant spending changes (+/- X%).
    """
    from datetime import date, timedelta
    from collections import defaultdict
    from app.models import Transaction

    today = date.today()

    from app.services.chat import figures

    def _calc_period(days: int, months_count: float):
        lookback = {90: "3m", 180: "6m", 365: "12m"}[days]
        avg = figures.averages(db, lookback)
        start = today - timedelta(days=days)
        txs = db.query(Transaction).filter(
            Transaction.date_operation >= start,
            Transaction.date_operation <= today,
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
            Transaction.counted_cross_profile()
        ).all()
        # Category breakdown
        by_cat = defaultdict(float)
        for t in txs:
            if t.type in ("expense_var", "expense_fixed"):
                cname = t.category or "Sans catégorie"
                by_cat[cname] += t.amount

        return {
            "monthly_avg_income": avg["income"],
            "monthly_avg_fixed_expenses": avg["fixed"],
            "monthly_avg_variable_expenses": avg["variable"],
            "monthly_avg_total_expenses": avg["expenses"],
            "monthly_avg_net_savings": avg["net"],
            "savings_rate_percent": avg["savings_rate"],
            "category_monthly_averages": {k: round(v / months_count, 2) for k, v in by_cat.items()}
        }

    p3m = _calc_period(90, 3.0)
    p6m = _calc_period(180, 6.0)
    p12m = _calc_period(365, 12.0)

    # Detect category shifts between 3m and 6m
    cats_3m = p3m["category_monthly_averages"]
    cats_6m = p6m["category_monthly_averages"]
    
    growing_categories = []
    shrinking_categories = []

    all_cats = set(cats_3m.keys()) | set(cats_6m.keys())
    for cat in all_cats:
        avg3 = cats_3m.get(cat, 0.0)
        avg6 = cats_6m.get(cat, 0.0)
        if avg6 > 20.0 or avg3 > 20.0:  # Ignore negligible amounts
            delta = avg3 - avg6
            pct_change = round((delta / avg6 * 100), 1) if avg6 > 0 else 100.0
            if pct_change >= 15.0 and delta >= 20.0:
                growing_categories.append({
                    "category": cat,
                    "avg_monthly_3m_euros": avg3,
                    "avg_monthly_6m_euros": avg6,
                    "increase_euros": round(delta, 2),
                    "change_percent": f"+{pct_change}%"
                })
            elif pct_change <= -15.0 and delta <= -20.0:
                shrinking_categories.append({
                    "category": cat,
                    "avg_monthly_3m_euros": avg3,
                    "avg_monthly_6m_euros": avg6,
                    "decrease_euros": round(abs(delta), 2),
                    "change_percent": f"{pct_change}%"
                })

    growing_categories.sort(key=lambda x: x["avg_monthly_3m_euros"], reverse=True)
    shrinking_categories.sort(key=lambda x: x["avg_monthly_6m_euros"], reverse=True)

    return {
        "averages_3_months": {
            "monthly_income_euros": p3m["monthly_avg_income"],
            "monthly_expenses_euros": p3m["monthly_avg_total_expenses"],
            "monthly_fixed_euros": p3m["monthly_avg_fixed_expenses"],
            "monthly_variable_euros": p3m["monthly_avg_variable_expenses"],
            "monthly_savings_euros": p3m["monthly_avg_net_savings"],
            "savings_rate_percent": p3m["savings_rate_percent"]
        },
        "averages_6_months": {
            "monthly_income_euros": p6m["monthly_avg_income"],
            "monthly_expenses_euros": p6m["monthly_avg_total_expenses"],
            "monthly_fixed_euros": p6m["monthly_avg_fixed_expenses"],
            "monthly_variable_euros": p6m["monthly_avg_variable_expenses"],
            "monthly_savings_euros": p6m["monthly_avg_net_savings"],
            "savings_rate_percent": p6m["savings_rate_percent"]
        },
        "averages_12_months": {
            "monthly_income_euros": p12m["monthly_avg_income"],
            "monthly_expenses_euros": p12m["monthly_avg_total_expenses"],
            "savings_rate_percent": p12m["savings_rate_percent"]
        },
        "notable_spending_changes": {
            "growing_categories_recent": growing_categories[:5],
            "shrinking_categories_recent": shrinking_categories[:5]
        },
        "rule_50_30_20": _rule_50_30_20(db),
    }

def get_application_knowledge_tool(topic: str = None) -> dict:
    """
    Look up authoritative Sesterix documentation, formulas, and operational rules.
    Topics include: 'reste_a_vivre', 'autopilot', 'budgets', 'simulateur', 'comptes_imports', 'confidentialite_modes'.
    """
    from app.services.chat.knowledge_service import get_application_knowledge
    return get_application_knowledge(topic)



