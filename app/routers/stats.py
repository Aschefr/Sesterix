from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session
from sqlalchemy import func
from datetime import date, timedelta
import calendar

from app.database import get_db
from app.models import Account, Transaction
from app.schemas.api_schemas import AccountOut
from app.services.finance_engine import (
    calculate_balances,
    get_net_worth,
    get_liquid_net_worth,
    calculate_rest_to_live,
    overdue_echeances,
    get_overdraft_warning,
    debits_until,
    predict_next_paycheck,
    rest_to_live_per_day,
    piggy_banks,
    savings_overflow as compute_savings_overflow,
    get_main_account,
    get_anticipated_candidate_charges,
    calculate_rhythm_averages,
)
from app.services import stats_cache
from app.profile_manager import get_active_profile

router = APIRouter(prefix="/api/stats", tags=["stats"])


from app.utils.date_utils import safe_parse_date as _safe_date, require_date as _require_date

@router.get("/accounts")
def get_accounts(db: Session = Depends(get_db)):
    # PERF: Vérifier le cache avant de calculer
    profile_id = get_active_profile()["id"]
    cached = stats_cache.get(profile_id, "accounts")
    if cached is not None:
        return cached

    accounts = db.query(Account).all()
    # User wants only reconciled transactions for current balance
    balances = calculate_balances(db, only_reconciled=True)
    
    result = []
    for acc in accounts:
        is_loan = bool(acc.type and any(k in acc.type.lower() for k in ['prêt', 'pret', 'emprunt', 'loan', 'crédit', 'credit']))
        result.append({
            "id": acc.id,
            "name": acc.name,
            "type": acc.type,
            "is_closed": acc.is_closed,
            "color": acc.color,
            "currency": getattr(acc, "currency", "EUR") or "EUR",
            "balance": balances.get(acc.id, 0.0),
            "interest_rate": getattr(acc, "interest_rate", None),
            "monthly_payment": getattr(acc, "monthly_payment", None),
            "borrowed_amount": getattr(acc, "borrowed_amount", None),
            "loan_insurance": getattr(acc, "loan_insurance", None),
            "is_loan": is_loan
        })
    
    stats_cache.set(profile_id, "accounts", result)
    return result

def _echeance_items(rows):
    """Échéance, récurrence et date : de quoi ouvrir la page Récurrences dessus."""
    return [{"id": t.id, "template_id": t.recurrence_id, "date": str(t.date_operation)} for t in rows]


def _pay_periods(db: Session, today, pay_info: dict) -> list:
    from app.services.budget_service import pay_periods
    return pay_periods(db, today, info=pay_info)


@router.get("/dashboard")
def get_dashboard_stats(db: Session = Depends(get_db)):
    # PERF: Vérifier le cache avant de calculer
    profile_id = get_active_profile()["id"]
    cached = stats_cache.get(profile_id, "dashboard")
    if cached is not None:
        return cached

    today = date.today()
    
    # PERF: Calculer les soldes rapprochés une seule fois pour tout le dashboard
    balances_reconciled = calculate_balances(db, only_reconciled=True)

    # User wants net worth to be based only on reconciled transactions
    net_worth = get_net_worth(db, only_reconciled=True, precomputed_balances=balances_reconciled)
    liquid_net_worth, loan_total = get_liquid_net_worth(db, only_reconciled=True, precomputed_balances=balances_reconciled)
    
    pay_info = predict_next_paycheck(db)
    next_pay_date = pay_info["date"]
    # Montant affiché : la paie attendue (même règle que le simulateur), pas la moyenne des paies
    next_pay_amount = pay_info.get("expected_amount", pay_info["amount"])
    is_pay_override = pay_info["is_override"]
    is_pay_validated = pay_info.get("is_period_validated", False)
    validated_pay_date = pay_info.get("validated_pay_date", None)
    pay_history = pay_info.get("history", [])
        
    rest_to_live = calculate_rest_to_live(db, today, next_pay_date, precomputed_balances=balances_reconciled)
    
    # Use dynamic main account
    main_acc = get_main_account(db)
    warning = get_overdraft_warning(db, precomputed_balances=balances_reconciled) if main_acc else None
    
    # Calculate unreconciled expenses before next pay
    # Transfers (to_account_id IS NOT NULL) are excluded — they are internal movements,
    # not real expenses. This matches the Historique table filter: !tx.from_account_id || tx.to_account_id
    unreconciled_expenses = 0.0
    until = debits_until(next_pay_date, today)
    if next_pay_date and main_acc:
        unrec_txs = db.query(Transaction).filter(
            Transaction.date_operation < until,
            Transaction.reconciliation_date.is_(None),
            Transaction.from_account_id == main_acc.id,
            Transaction.to_account_id.is_(None),  # Exclude transfers
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
            Transaction.counted_cross_profile()
        ).all()
        unreconciled_expenses = sum(tx.amount for tx in unrec_txs)

    # Échéances passées non prélevées : en attente de saut (plus déduites du reste à vivre) ou en retard
    skip_pending, late = overdue_echeances(db, main_acc.id, today, until) if main_acc else ([], [])
    skip_pending_ids = {t.id for t in skip_pending}
    if next_pay_date:
        unreconciled_expenses -= sum(t.amount for t in skip_pending if t.to_account_id is None)
        
    total_unreconciled_expenses = 0.0
    if main_acc:
        all_unrec_txs = db.query(Transaction).filter(
            Transaction.reconciliation_date.is_(None),
            Transaction.from_account_id == main_acc.id,
            Transaction.to_account_id.is_(None),  # Exclude transfers
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
            Transaction.counted_cross_profile()
        ).all()
        total_unreconciled_expenses = sum(tx.amount for tx in all_unrec_txs)

    # Calculate unreconciled income before next pay (or overall)
    unreconciled_income = 0.0
    if next_pay_date and main_acc:
        unrec_inc_txs = db.query(Transaction).filter(
            Transaction.date_operation < next_pay_date,
            Transaction.reconciliation_date.is_(None),
            Transaction.to_account_id == main_acc.id,
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
            Transaction.counted_cross_profile()
        ).all()
        unreconciled_income = round(sum(tx.amount for tx in unrec_inc_txs), 2)
    elif main_acc:
        unrec_inc_txs = db.query(Transaction).filter(
            Transaction.reconciliation_date.is_(None),
            Transaction.to_account_id == main_acc.id,
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
            Transaction.counted_cross_profile()
        ).all()
        unreconciled_income = round(sum(tx.amount for tx in unrec_inc_txs), 2)

    total_unreconciled_income = 0.0
    if main_acc:
        all_unrec_inc = db.query(Transaction).filter(
            Transaction.reconciliation_date.is_(None),
            Transaction.to_account_id == main_acc.id,
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
            Transaction.counted_cross_profile()
        ).all()
        total_unreconciled_income = round(sum(tx.amount for tx in all_unrec_inc), 2)

    rest_to_live_with_income = round(rest_to_live + unreconciled_income, 2)
        
    # Hide overdraft warning if the risk date is after the next predicted pay date
    if warning and next_pay_date:
        if warning["date"] > max(next_pay_date, today):
            warning = None
            
    # Calculate global budget summary grouped by period type for sidebar bars
    from app.services.budget_service import budget_display_prefs, execution_curve, get_budget_status_data, is_org_mode
    from app.models import Account
    org_mode = is_org_mode(db)
    # Même période que la page Budgets (cycle de paie en mode personnel) et même « dépensé à date »
    budget_data = get_budget_status_data(cycle_offset=0, db=db, with_daily=org_mode)
    budget_prefs = budget_display_prefs(db)
    exclude_fixed = budget_prefs["totals_exclude_fixed"] and not org_mode
    counted = {}
    pinned_ids = budget_prefs["pinned_ids"]
    budget_pinned = []
    fixed_excluded = {}
    period_groups = {}
    savings_summary = {"funded": 0, "goal": 0, "balance": 0, "count": 0}
    savings_list = []
    over_budgets = []
    today_iso = today.isoformat()
    for b in budget_data["budgets"]:
        # Separate savings (tirelire) from spending
        if (b.get("envelope_type") or "spending") == "savings":
            savings_summary["funded"] += b.get("funded", 0)
            savings_summary["goal"] += b.get("budget_amount", 0)
            savings_summary["balance"] += b.get("balance", 0)
            savings_summary["count"] += 1
            savings_list.append({
                "id": b.get("id"),
                "name": b.get("name"),
                "balance": b.get("balance", 0),
                "goal": b.get("budget_amount", 0),
                "percent": b.get("percent", 0),
                "is_closed": b.get("is_closed", False),
                "icon": b.get("icon"),
            })
            continue

        # Dépassées : les mêmes enveloppes que la liste « À surveiller » de la page Budgets (projets, mensuelles,
        # annuelles, datées en cours ; pas le long terme ni les datées terminées)
        period_kind = b.get("period") or "monthly"
        ended = period_kind == "custom" and b.get("end_date") and str(b["end_date"])[:10] < today_iso
        if b.get("status") == "over" and (b.get("is_project") or (period_kind != "indefinite" and not ended)):
            over_budgets.append({"id": b.get("id"), "name": b.get("name"),
                                 "amount": round((b.get("spent_to_date") or 0) - (b.get("budget_amount") or 0), 2)})

        if b.get("id") in pinned_ids and not b.get("is_closed"):
            budget_pinned.append({k: b.get(k) for k in (
                "id", "name", "period", "budget_amount", "spent_to_date", "planned", "status",
                "expected_percent", "is_fixed_charges", "account_ids", "end_date", "icon", "categories")})
        # Seules les enveloppes du groupe « Charges prévues » (mensuelles ou annuelles, hors projets) sont écartées
        if (exclude_fixed and b.get("is_fixed_charges") and not b.get("is_project")
                and b.get("period", "monthly") in ("monthly", "yearly")):
            fixed_excluded[b.get("period", "monthly")] = fixed_excluded.get(b.get("period", "monthly"), 0) + 1
            continue

        p = b.get("period", "monthly")
        if p not in period_groups:
            period_groups[p] = {"target": 0, "expenses": 0, "reconciled_expenses": 0, "accounts": {}}
        spent_now = b.get("spent_to_date", b.get("reconciled_expenses", 0))
        spent_total = spent_now + b.get("planned", 0)
        period_groups[p]["target"] += b["budget_amount"]
        period_groups[p]["expenses"] += spent_total
        period_groups[p]["reconciled_expenses"] += spent_now
        counted.setdefault(p, []).append(b)

        # Improvement_04: Sub-group by account scope
        acc_ids = b.get("account_ids") or []
        acc_key = ",".join(str(x) for x in sorted(acc_ids)) if acc_ids else "__global__"
        if acc_key not in period_groups[p]["accounts"]:
            period_groups[p]["accounts"][acc_key] = {
                "target": 0, "expenses": 0, "reconciled_expenses": 0,
                "account_ids": acc_ids
            }
        period_groups[p]["accounts"][acc_key]["target"] += b["budget_amount"]
        period_groups[p]["accounts"][acc_key]["expenses"] += spent_total
        period_groups[p]["accounts"][acc_key]["reconciled_expenses"] += spent_now

    # Resolve account names for sidebar display
    all_acc_ids = set()
    for pg in period_groups.values():
        for sub in pg["accounts"].values():
            all_acc_ids.update(sub.get("account_ids") or [])
    if all_acc_ids:
        acc_map = {a.id: {"name": a.name, "color": a.color} for a in db.query(Account).filter(Account.id.in_(list(all_acc_ids))).all()}
        for pg in period_groups.values():
            for sub in pg["accounts"].values():
                sub["account_names"] = [acc_map.get(aid, {}).get("name", f"#{aid}") for aid in (sub.get("account_ids") or [])]
                first_acc = acc_map.get((sub.get("account_ids") or [None])[0]) if sub.get("account_ids") else None
                sub["accent_color"] = first_acc["color"] if first_acc and first_acc.get("color") else None
    
    # Calculate savings_overflow metadata if rest_to_live is negative
    savings_overflow = compute_savings_overflow(rest_to_live, piggy_banks(db)) if rest_to_live < 0 else None

    # Historique court (premier relevé) : des charges régulières manquent encore, le reste à vivre est provisoire
    from app.services.simulator_engine import RECENT_HISTORY_MONTHS, history_months
    months_known = history_months(db, today)
    recent_history = months_known is not None and months_known < RECENT_HISTORY_MONTHS and not is_org_mode(db)

    result = {
        "history_months": months_known,
        "recent_history": recent_history,
        "net_worth": net_worth,
        "liquid_net_worth": liquid_net_worth,
        "loan_total": loan_total,
        "rest_to_live": rest_to_live,
        "rest_to_live_with_income": rest_to_live_with_income,
        # Reste à vivre par jour jusqu'à la paie : le calcul unique, affiché tel quel par le Cockpit
        "rest_to_live_per_day": rest_to_live_per_day(rest_to_live, next_pay_date, today)["per_day"],
        "next_pay_date": next_pay_date,
        "next_pay_amount": next_pay_amount,
        "is_pay_override": is_pay_override,
        "is_pay_validated": is_pay_validated,
        "validated_pay_date": validated_pay_date,
        "pay_history": pay_history,
        # Périodes de paie du serveur (en cours, puis les précédentes) : le Journal a les mêmes bornes que le Cockpit
        "pay_periods": _pay_periods(db, today, pay_info),
        "logical_period": pay_info.get("logical_period"),
        "overdraft_warning": warning,
        "unreconciled_expenses": round(unreconciled_expenses, 2),
        "skip_pending_echeances": {
            "total": round(sum(t.amount for t in skip_pending), 2),
            "count": len(skip_pending),
            "ids": sorted(skip_pending_ids),
            "items": _echeance_items(skip_pending),
        },
        "late_echeances": {
            "total": round(sum(t.amount for t in late), 2),
            "count": len(late),
            "items": _echeance_items(late),
        },
        "total_unreconciled_expenses": total_unreconciled_expenses,
        "unreconciled_income": unreconciled_income,
        "total_unreconciled_income": total_unreconciled_income,
        "main_account_id": main_acc.id if main_acc else None,
        "anticipated_recurrences": get_anticipated_candidate_charges(db, main_acc.id if main_acc else None, today, next_pay_date),
        "budget_summary": period_groups,
        # Mode organisation : le cumul jour par jour de ce que la tuile « Budget engagé » additionne (les groupes
        # dotés d'un montant), pour que sa courbe finisse sur son chiffre. La fiche trace au plus l'exercice ou 3 mois
        "budget_execution": execution_curve(
            [b for p, group in counted.items() if period_groups[p]["target"] > 0 for b in group],
            since=min(date(today.year, 1, 1), today - timedelta(days=92))) if org_mode else None,
        "budget_pinned": sorted(budget_pinned, key=lambda x: pinned_ids.index(x["id"])),
        # Une seule ligne dans « À faire » : le nombre d'enveloppes dépassées et la plus dépassée
        "budget_over": {"count": len(over_budgets), **max(over_budgets, key=lambda x: x["amount"])} if over_budgets else None,
        "budget_display": {
            "show_totals": budget_prefs["sidebar_totals"],
            "fixed_excluded": fixed_excluded,
            "period_kind": (budget_data.get("period") or {}).get("kind"),
        },
        "savings_summary": savings_summary,
        "savings_details": savings_list,
        "savings_overflow": savings_overflow,
    }
    stats_cache.set(profile_id, "dashboard", result)
    return result


@router.get("/rhythm")
def get_rhythm(
    lookback: str = Query("6m"),
    account_id: Optional[int] = Query(None),
    sensitivity: int = Query(2),
    account_ids: Optional[str] = Query(None),
    date_start: Optional[str] = Query(None),
    date_end: Optional[str] = Query(None),
    db: Session = Depends(get_db)
):
    """
    Retourne les moyennes et le rythme financier historiques (revenus, charges fixes, dépenses variables et cadence propre).
    Calculé directement côté serveur avec mise en cache optimisée.
    """
    profile_id = get_active_profile()["id"]
    cache_key = f"rhythm_averages_{lookback}_{account_id or 'all'}_{sensitivity}_{account_ids}_{date_start}_{date_end}"
    cached = stats_cache.get(profile_id, cache_key)
    if cached is not None:
        return cached

    # Synthèse : comptes cochés et période choisie en haut de la page
    ids = [int(x) for x in account_ids.split(',') if x.strip()] if account_ids else None
    d_start = _require_date(date_start, "date_start") if date_start else None
    d_end = _require_date(date_end, "date_end") if date_end else None
    result = calculate_rhythm_averages(
        db=db,
        lookback=lookback,
        account_id=account_id,
        sensitivity=sensitivity,
        account_ids=ids,
        date_start=d_start,
        date_end=d_end,
    )
    stats_cache.set(profile_id, cache_key, result)
    return result


from pydantic import BaseModel

class PaycheckOverride(BaseModel):
    date: str
    amount: float

@router.post("/override_paycheck")
def override_paycheck(data: PaycheckOverride, db: Session = Depends(get_db)):
    from app.services.finance_engine import predict_next_paycheck
    from app.models import GlobalConfig
    
    pay_info = predict_next_paycheck(db)
    logical_period = pay_info.get("logical_period")
    
    # Save or update date override
    conf_date = db.query(GlobalConfig).filter(GlobalConfig.key == "override_paycheck_date").first()
    if conf_date:
        conf_date.value = data.date
    else:
        db.add(GlobalConfig(key="override_paycheck_date", value=data.date))
        
    # Save or update amount override
    conf_amount = db.query(GlobalConfig).filter(GlobalConfig.key == "override_paycheck_amount").first()
    if conf_amount:
        conf_amount.value = str(data.amount)
    else:
        db.add(GlobalConfig(key="override_paycheck_amount", value=str(data.amount)))
        
    # Save logical period for this override
    if logical_period:
        conf_period = db.query(GlobalConfig).filter(GlobalConfig.key == "override_paycheck_period").first()
        if conf_period:
            conf_period.value = logical_period
        else:
            db.add(GlobalConfig(key="override_paycheck_period", value=logical_period))
            
    db.commit()
    stats_cache.invalidate()
    return {"ok": True}


@router.post("/validate_pay_period")
def validate_pay_period(action: str = None, period: str = None, db: Session = Depends(get_db)):
    from app.models import GlobalConfig
    from app.services.finance_engine import predict_next_paycheck
    from datetime import date
    import calendar
    
    conf = db.query(GlobalConfig).filter(GlobalConfig.key == "last_validated_pay_period").first()
    conf_date = db.query(GlobalConfig).filter(GlobalConfig.key == "last_validated_pay_date").first()
    
    if action == "reset":
        if conf:
            db.delete(conf)
        if conf_date:
            db.delete(conf_date)
        if conf or conf_date:
            db.commit()
            stats_cache.invalidate()
        return {"ok": True, "period": None, "action": "reset"}
        
    if period:
        try:
            y, m = map(int, period.split('-'))
            conf_day = db.query(GlobalConfig).filter(GlobalConfig.key == "base_pay_day").first()
            base_pay_day = int(conf_day.value) if conf_day and conf_day.value else 28
            last_day = calendar.monthrange(y, m)[1]
            next_pay_date = date(y, m, min(base_pay_day, last_day))
            period_str = period
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Invalid period format: {e}")
    else:
        # Get the currently predicted next paycheck date to validate that period!
        pay_info = predict_next_paycheck(db)
        next_pay_date = pay_info["date"]
        period_str = pay_info.get("logical_period")
        if not period_str:
            period_str = f"{next_pay_date.year:04d}-{next_pay_date.month:02d}"
        
    if conf:
        conf.value = period_str
    else:
        db.add(GlobalConfig(key="last_validated_pay_period", value=period_str))
        
    if action == "force":
        # The user forced the month without receiving a paycheck. 
        # Inject an override with amount 0 for this logical period so it affects history estimations.
        conf_ov_date = db.query(GlobalConfig).filter(GlobalConfig.key == "override_paycheck_date").first()
        if conf_ov_date:
            conf_ov_date.value = next_pay_date.isoformat()
        else:
            db.add(GlobalConfig(key="override_paycheck_date", value=next_pay_date.isoformat()))
            
        conf_ov_amt = db.query(GlobalConfig).filter(GlobalConfig.key == "override_paycheck_amount").first()
        if conf_ov_amt:
            conf_ov_amt.value = "0.0"
        else:
            db.add(GlobalConfig(key="override_paycheck_amount", value="0.0"))
            
        conf_ov_per = db.query(GlobalConfig).filter(GlobalConfig.key == "override_paycheck_period").first()
        if conf_ov_per:
            conf_ov_per.value = period_str
        else:
            db.add(GlobalConfig(key="override_paycheck_period", value=period_str))
        
    today_str = date.today().isoformat()
    if conf_date:
        conf_date.value = today_str
    else:
        db.add(GlobalConfig(key="last_validated_pay_date", value=today_str))
    
    db.commit()
    stats_cache.invalidate()
    return {"ok": True, "period": period_str, "action": action}

@router.delete("/override_paycheck")
def delete_override_paycheck(clear_validation: bool = False, db: Session = Depends(get_db)):
    from app.models import GlobalConfig
    keys = ["override_paycheck_date", "override_paycheck_amount", "override_paycheck_period"]
    if clear_validation:
        keys.extend(["last_validated_pay_period", "last_validated_pay_date"])
        
    for key in keys:
        override = db.query(GlobalConfig).filter(GlobalConfig.key == key).first()
        if override:
            db.delete(override)
    db.commit()
    stats_cache.invalidate()
    return {"ok": True}


@router.get("/pay_candidates")
def get_paycheck_candidates(rejected_tx_id: int = None, period: str = None, db: Session = Depends(get_db)):
    from app.models import Transaction, GlobalConfig
    from datetime import date, timedelta
    import calendar
    
    # Get base pay day from config
    conf_day = db.query(GlobalConfig).filter(GlobalConfig.key == "base_pay_day").first()
    try:
        base_pay_day = int(conf_day.value) if conf_day and conf_day.value else 28
    except ValueError:
        base_pay_day = 28
        
    if rejected_tx_id:
        rejected_tx = db.query(Transaction).filter(Transaction.id == rejected_tx_id).first()
        if not rejected_tx:
            raise HTTPException(status_code=404, detail="Rejected transaction not found")
        tx_date = rejected_tx.date_operation
        period_str = f"{tx_date.year:04d}-{tx_date.month:02d}"
    elif period:
        try:
            y, m = map(int, period.split('-'))
            last_day = calendar.monthrange(y, m)[1]
            tx_date = date(y, m, min(base_pay_day, last_day))
            period_str = period
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Invalid period format: {e}")
    else:
        raise HTTPException(status_code=400, detail="Either rejected_tx_id or period must be provided")

    # Window: +/- 10 days around tx_date
    window_start = tx_date - timedelta(days=10)
    window_end = tx_date + timedelta(days=10)
    
    # Query all income transactions within that window
    query = db.query(Transaction).filter(
        Transaction.type == "income",
        Transaction.date_operation >= window_start,
        Transaction.date_operation <= window_end
    )
    candidates = query.order_by(Transaction.date_operation.desc()).all()
    
    return {
        "period": period_str,
        "candidates": [
            {
                "id": c.id,
                "date": c.date_operation.isoformat(),
                "description": c.description,
                "amount": c.amount,
                "category": c.category,
                "is_salary": c.is_salary
            }
            for c in candidates
        ]
    }



@router.get("/main_account")
def get_main_account_info(db: Session = Depends(get_db)):
    """Returns the currently detected main account (auto or user-set)."""
    from app.services.finance_engine import get_main_account
    acc = get_main_account(db)
    if not acc:
        return None
    return {"id": acc.id, "name": acc.name, "type": acc.type}


@router.post("/main_account/{account_id}")
def set_main_account(account_id: int, db: Session = Depends(get_db)):
    """Override the auto-detected main account."""
    from app.models import GlobalConfig
    conf = db.query(GlobalConfig).filter(GlobalConfig.key == "main_account_id").first()
    if conf:
        conf.value = str(account_id)
    else:
        db.add(GlobalConfig(key="main_account_id", value=str(account_id)))
    from app.services.finance_engine import MAIN_ACCOUNT_KEPT_KEY
    if db.query(Transaction.id).first():
        kept = db.query(GlobalConfig).filter(GlobalConfig.key == MAIN_ACCOUNT_KEPT_KEY).first()
        if kept:
            kept.value = str(account_id)
        else:
            db.add(GlobalConfig(key=MAIN_ACCOUNT_KEPT_KEY, value=str(account_id)))
    db.commit()
    stats_cache.invalidate()
    return {"ok": True}


@router.get("/categories_by_month")
def get_categories_by_month(months: int = 12, reconciled: str = "all", year: int = None, account_ids: str = None, date_start: str = None, date_end: str = None, db: Session = Depends(get_db)):
    """Returns spending per category per month for the last N months (or a specific year), grouped by transaction type.
    reconciled: 'all' | 'reconciled' | 'unreconciled'
    year: if provided, show Jan-Dec of that year instead of rolling months
    date_start/date_end: YYYY-MM-DD, overrides year and months params for day-granularity custom range
    """
    profile_id = get_active_profile()["id"]
    cache_key = f"categories_by_month_{months}_{reconciled}_{year}_{account_ids}_{date_start}_{date_end}"
    cached = stats_cache.get(profile_id, cache_key)
    if cached is not None:
        return cached

    import calendar
    today = date.today()

    # Custom date range takes priority
    if date_start and date_end:
        d_start = _require_date(date_start, "date_start")
        d_end = _require_date(date_end, "date_end")
        # Garantir que start <= end (échange silencieux si inversés)
        if d_start > d_end:
            d_start, d_end = d_end, d_start

        # Generate month_keys spanning the range
        month_keys = []
        cur_y, cur_m = d_start.year, d_start.month
        while (cur_y, cur_m) <= (d_end.year, d_end.month):
            month_keys.append(f"{cur_y:04d}-{cur_m:02d}")
            cur_m += 1
            if cur_m > 12:
                cur_m = 1
                cur_y += 1

        query = db.query(Transaction).filter(
            Transaction.date_operation >= d_start,
            Transaction.date_operation <= d_end
        )
    elif year:
        # Specific year: all 12 months (including future — unreconciled ops may exist)
        month_keys = [f"{year:04d}-{m:02d}" for m in range(1, 13)]
        date_from = date(year, 1, 1)
        date_to = date(year, 12, 31)
        query = db.query(Transaction).filter(
            Transaction.date_operation >= date_from,
            Transaction.date_operation <= date_to
        )
    else:
        # Rolling N months from today ; 0 = tout l'historique, depuis la première opération
        if months <= 0:
            first = db.query(func.min(Transaction.date_operation)).filter(
                (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
            ).scalar()
            months = 1 if not first or first > today else (today.year - first.year) * 12 + today.month - first.month + 1
        month_keys = []
        for i in range(months - 1, -1, -1):
            m = today.month - i
            y = today.year
            while m <= 0:
                m += 12
                y -= 1
            month_keys.append(f"{y:04d}-{m:02d}")
        query = db.query(Transaction).filter(
            Transaction.date_operation >= date(today.year - (months // 12 + 1), 1, 1)
        )
    # Reconciliation filter
    if reconciled == "reconciled":
        query = query.filter(Transaction.reconciliation_date != None)
    elif reconciled == "unreconciled":
        query = query.filter(Transaction.reconciliation_date == None)

    # Account filter
    acc_ids_list = None
    if account_ids:
        acc_ids_list = [int(x) for x in account_ids.split(',') if x.strip()]
        if acc_ids_list:
            from sqlalchemy import or_
            query = query.filter(or_(
                Transaction.from_account_id.in_(acc_ids_list),
                Transaction.to_account_id.in_(acc_ids_list)
            ))

    txs = query.filter(
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
        Transaction.counted_cross_profile()
    ).all()

    # Group: {type: {category: {month_key: amount}}}
    TYPE_ORDER = ["expense_var", "expense_fixed", "income", "transfer", "neutral"]
    grouped = {t: {} for t in TYPE_ORDER}
    # Comptes filtrés : sens des transferts (reçus / envoyés), que by_type donne sans signe.
    # Un transfert entre deux comptes filtrés ne fait ni entrer ni sortir d'argent.
    transfer_flow = {"in": {mk: 0.0 for mk in month_keys}, "out": {mk: 0.0 for mk in month_keys}}

    for tx in txs:
        mk = tx.date_operation.strftime("%Y-%m")
        if mk not in month_keys:
            continue

        tx_type = tx.type or "neutral"
        cat = tx.category or "Sans cat\u00e9gorie"
        amount = abs(tx.amount)

        # Pour les opérations bi-directionnelles (avec from + to),
        # gérer le type et le montant selon le compte filtré :
        is_bidirectional = tx.from_account_id is not None and tx.to_account_id is not None
        if is_bidirectional:
            if not acc_ids_list:
                # Mode "Tous les comptes" : pour les types de dépenses/recettes, l'impact net sur le patrimoine est nul (0€).
                # Pour les virements explicites (tx_type == 'transfer'), on conserve le montant
                # pour afficher les mouvements dans la section dédiée "Virements" sans altérer le Résultat Net.
                if tx_type != "transfer":
                    amount = 0
            else:
                from_in = tx.from_account_id in acc_ids_list
                to_in = tx.to_account_id in acc_ids_list
                if from_in and to_in:
                    if tx_type != "transfer":
                        amount = 0
                elif to_in:
                    if tx_type != "transfer":
                        tx_type = "income"
                elif from_in:
                    if tx_type == "income":
                        tx_type = "transfer"

        if amount == 0:
            continue

        if acc_ids_list and tx_type == "transfer":
            from_in = tx.from_account_id in acc_ids_list
            to_in = tx.to_account_id in acc_ids_list
            if from_in == to_in:
                continue  # entre deux comptes filtrés : rien n'entre ni ne sort
            side = "in" if to_in else "out"
            transfer_flow[side][mk] = round(transfer_flow[side][mk] + amount, 2)
            # Le tableau montre le sens : reçu en plus, envoyé en moins
            amount = amount if to_in else -amount

        if tx_type not in grouped:
            grouped[tx_type] = {}
        if cat not in grouped[tx_type]:
            grouped[tx_type][cat] = {}

        grouped[tx_type][cat][mk] = round(grouped[tx_type][cat].get(mk, 0.0) + amount, 2)

    # Sort categories within each type by total desc, remove empty types
    result = {}
    for tx_type in TYPE_ORDER:
        cat_data = grouped.get(tx_type, {})
        if not cat_data:
            continue
        totals_per_cat = {cat: sum(v.values()) for cat, v in cat_data.items()}
        sorted_cats = sorted(cat_data.keys(), key=lambda c: -abs(totals_per_cat[c]))
        result[tx_type] = {
            "categories": {cat: cat_data[cat] for cat in sorted_cats},
            "totals_per_cat": totals_per_cat,
            "totals_per_month": {
                mk: round(sum(cat_data[c].get(mk, 0.0) for c in cat_data), 2)
                for mk in month_keys
            },
            "grand_total": round(sum(totals_per_cat.values()), 2)
        }
        if acc_ids_list and tx_type == "transfer":
            result[tx_type]["signed"] = True  # montants signés : + reçu, − envoyé

    # ----- Annual totals: scan ALL years in DB (with same reconciliation filter) -----
    all_query = db.query(Transaction).filter(
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
        Transaction.counted_cross_profile()
    )
    if reconciled == "reconciled":
        all_query = all_query.filter(Transaction.reconciliation_date != None)
    elif reconciled == "unreconciled":
        all_query = all_query.filter(Transaction.reconciliation_date == None)
    all_txs = all_query.all()
    
    # Apply same account filter to annual totals
    if acc_ids_list:
        all_txs = [tx for tx in all_txs if (tx.from_account_id in acc_ids_list or tx.to_account_id in acc_ids_list)]

    # Collect distinct years
    years_set = set()
    for tx in all_txs:
        if tx.date_operation:
            years_set.add(tx.date_operation.year)
    years = sorted(years_set)

    # annual_totals: {type: {category: {year: amount}}}
    annual: dict = {}
    for tx in all_txs:
        if not tx.date_operation:
            continue
        yr = str(tx.date_operation.year)
        tx_type = tx.type or "neutral"
        cat = tx.category or "Sans catégorie"
        amount = abs(tx.amount)

        # Pour les opérations bi-directionnelles (avec from + to),
        # aligner strictement avec la logique mensuelle :
        is_bidirectional = tx.from_account_id is not None and tx.to_account_id is not None
        if is_bidirectional:
            if not acc_ids_list:
                if tx_type != "transfer":
                    amount = 0
            else:
                from_in = tx.from_account_id in acc_ids_list
                to_in = tx.to_account_id in acc_ids_list
                if from_in and to_in:
                    if tx_type != "transfer":
                        amount = 0
                elif to_in:
                    if tx_type != "transfer":
                        tx_type = "income"
                elif from_in:
                    if tx_type == "income":
                        tx_type = "transfer"

        if amount == 0:
            continue

        if acc_ids_list and tx_type == "transfer":
            from_in = tx.from_account_id in acc_ids_list
            to_in = tx.to_account_id in acc_ids_list
            if from_in == to_in:
                continue
            amount = amount if to_in else -amount

        if tx_type not in annual:
            annual[tx_type] = {}
        if cat not in annual[tx_type]:
            annual[tx_type][cat] = {}
        annual[tx_type][cat][yr] = round(annual[tx_type][cat].get(yr, 0.0) + amount, 2)

    # Attach annual totals to result (keep same type/cat structure)
    for tx_type, type_data in result.items():
        ann_type = annual.get(tx_type, {})
        type_data["annual_by_cat"] = {
            cat: {str(y): ann_type.get(cat, {}).get(str(y), 0.0) for y in years}
            for cat in type_data["categories"]
        }
        # Calcule le total annuel sur TOUTES les catégories du type (pas seulement celles
        # visibles dans la période filtrée), pour éviter que les colonnes des années passées
        # soient amputées des catégories non utilisées durant la période courante.
        type_data["annual_totals_per_year"] = {
            str(y): round(sum(cat_amounts.get(str(y), 0.0) for cat_amounts in ann_type.values()), 2)
            for y in years
        }
        # Catégories inactives : présentes dans l'historique global mais absentes de la période filtrée.
        # Triées par total historique décroissant pour un affichage cohérent.
        inactive_cats = {
            cat: {str(y): amounts.get(str(y), 0.0) for y in years}
            for cat, amounts in ann_type.items()
            if cat not in type_data["categories"]
        }
        type_data["inactive_by_cat"] = dict(
            sorted(inactive_cats.items(), key=lambda kv: -sum(kv[1].values()))
        )

    # Types inactifs : présents dans l'historique global mais sans transaction dans la période filtrée.
    # Exposés séparément pour ne pas perturber l'UI (by_type reste inchangé).
    inactive_types: dict = {}
    for tx_type in TYPE_ORDER:
        if tx_type not in result and tx_type in annual:
            ann_type = annual[tx_type]
            inactive_type_cats = dict(
                sorted(
                    {cat: {str(y): amounts.get(str(y), 0.0) for y in years}
                     for cat, amounts in ann_type.items()}.items(),
                    key=lambda kv: -sum(kv[1].values())
                )
            )
            inactive_types[tx_type] = {
                "categories": {},
                "totals_per_cat": {},
                "totals_per_month": {mk: 0.0 for mk in month_keys},
                "grand_total": 0.0,
                "annual_by_cat": {},
                "annual_totals_per_year": {
                    str(y): round(sum(cat_amounts.get(str(y), 0.0) for cat_amounts in ann_type.values()), 2)
                    for y in years
                },
                "inactive_by_cat": inactive_type_cats,
            }

    res = {"months": month_keys, "years": [str(y) for y in years], "by_type": result, "inactive_types": inactive_types}
    if acc_ids_list:
        res["transfer_flow"] = transfer_flow
    stats_cache.set(profile_id, cache_key, res)
    return res


@router.get("/trends/{account_id}")
def get_trends(account_id: str, reconciled: str = "all", db: Session = Depends(get_db)):
    """Returns the historical daily balances for an account, several accounts ("2,5") or 'total'.
    reconciled='reconciled' : seulement les opérations rapprochées, comme le solde des comptes dans la barre latérale."""
    from datetime import timedelta
    today = date.today()

    if account_id != "total" and "," in account_id:
        try:
            wanted = {int(x) for x in account_id.split(",") if x.strip()}
        except ValueError:
            return {"error": "Invalid account id"}
        accounts = db.query(Account).filter(Account.id.in_(wanted)).all()
        if not accounts:
            return {"error": "Account not found"}
        target_account_ids = [a.id for a in accounts]
        starting_balance = sum(a.initial_balance or 0.0 for a in accounts)
        tx_query = db.query(Transaction).filter(
            Transaction.from_account_id.in_(target_account_ids) | Transaction.to_account_id.in_(target_account_ids)
        ).order_by(Transaction.date_operation.asc())
    elif account_id == "total":
        accounts = db.query(Account).all()
        target_account_ids = [a.id for a in accounts]
        starting_balance = sum(a.initial_balance for a in accounts)
        tx_query = db.query(Transaction).order_by(Transaction.date_operation.asc())
    else:
        try:
            acc_id = int(account_id)
        except ValueError:
            return {"error": "Invalid account id"}
        account = db.query(Account).filter(Account.id == acc_id).first()
        if not account:
            return {"error": "Account not found"}
        target_account_ids = [acc_id]
        starting_balance = account.initial_balance
        tx_query = db.query(Transaction).filter(
            (Transaction.from_account_id == acc_id) | (Transaction.to_account_id == acc_id)
        ).order_by(Transaction.date_operation.asc())
        
    if reconciled == "reconciled":
        tx_query = tx_query.filter(Transaction.reconciliation_date != None)
    transactions = tx_query.filter(
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
        Transaction.counted_cross_profile()
    ).all()
    
    if not transactions:
        return {"current_balance": round(starting_balance, 2), "history": [{"date": today.isoformat(), "balance": round(starting_balance, 2)}]}
        
    start_date = transactions[0].date_operation
    if start_date > today:
        start_date = today

    daily_changes = {}
    for tx in transactions:
        d = tx.date_operation.isoformat()
        if d not in daily_changes:
            daily_changes[d] = 0.0
            
        if tx.from_account_id in target_account_ids and tx.to_account_id in target_account_ids:
            pass # Net change is 0
        elif tx.from_account_id in target_account_ids:
            daily_changes[d] -= tx.amount
        elif tx.to_account_id in target_account_ids:
            daily_changes[d] += tx.amount

    history = []
    current_date = start_date
    current_bal = starting_balance
    
    while current_date <= today:
        d_str = current_date.isoformat()
        if d_str in daily_changes:
            current_bal += daily_changes[d_str]
            
        history.append({
            "date": d_str,
            "balance": round(current_bal, 2)
        })
        current_date += timedelta(days=1)
        
    return {"current_balance": round(current_bal, 2), "history": history}

