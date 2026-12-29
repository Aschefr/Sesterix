"""
app/services/chat/tools/analysis_tools.py — Outils d'analyse approfondie (anomalies, audit intégrité).
"""
import json
import logging
import calendar
import statistics as _stats
from datetime import date, timedelta
from typing import List, Optional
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
from app.services.chat.tools.read_tools import get_active_recurrence_templates

logger = logging.getLogger(__name__)

def detect_anomalies_and_subscriptions_tool(db: Session) -> dict:
    from app.models import Transaction, Account, RecurrenceTemplate
    from datetime import date, timedelta
    from collections import defaultdict
    import statistics
    from app.services.finance_engine import get_overdraft_warning
    
    today = date.today()
    six_months_ago = today - timedelta(days=180)
    thirty_days_ago = today - timedelta(days=30)
    
    accounts_map = {a.id: a.name for a in db.query(Account).all()}
    
    txs = db.query(Transaction).filter(
        Transaction.date_operation >= six_months_ago,
        Transaction.date_operation <= today,
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
        Transaction.counted_cross_profile()
    ).order_by(Transaction.date_operation.desc(), Transaction.id.desc()).all()
    
    # 1. Abonnements et charges récurrentes : prélèvements réels seulement, hausses sur un prix d'abord stable,
    # charges qui démarrent ou s'arrêtent (voir recurring_audit)
    from app.services.chat.tools.recurring_audit import recurring_charges
    recurring = recurring_charges(db, today)

    # 2. Recent Spending Spikes (outliers vs category median OR budget envelope ratio)
    from app.models import Budget, BudgetCategory
    budget_cats = db.query(BudgetCategory).all()
    cat_to_budget_obj = {}
    for bc in budget_cats:
        if bc.category_name and bc.budget_id:
            b_obj = db.query(Budget).filter(Budget.id == bc.budget_id, Budget.is_closed == False).first()
            if b_obj:
                cat_to_budget_obj[bc.category_name.strip().lower()] = b_obj

    recent_txs = [t for t in txs if t.date_operation >= thirty_days_ago and t.type in ("expense_var", "expense_fixed")]
    by_cat = defaultdict(list)
    for t in txs:
        if t.category and t.type in ("expense_var", "expense_fixed"):
            by_cat[t.category.strip().lower()].append(t.amount)
            
    recent_spikes = []
    for t in recent_txs:
        cat_key = (t.category or "").strip().lower()
        cat_amounts = by_cat.get(cat_key, [])
        is_spike = False
        spike_detail = {}
        
        # Method A: Historical statistical outlier (>= 5 charges)
        if len(cat_amounts) >= 5 and t.amount > 50.0:
            cat_med = statistics.median(cat_amounts)
            if t.amount > max(cat_med * 3.0, 100.0):
                is_spike = True
                spike_detail = {
                    "detection_basis": "historical_median_outlier",
                    "category_median_euros": round(cat_med, 2),
                    "note": f"Dépense > 3x la médiane habituelle ({cat_med:.2f} €) de la catégorie."
                }
        # Method B: Fallback on Budget Envelope (Cold start / few transactions)
        elif cat_key in cat_to_budget_obj and t.amount >= 50.0:
            b_obj = cat_to_budget_obj[cat_key]
            b_limit = b_obj.monthly_amount or 0.0
            if b_limit > 0 and t.amount >= (0.40 * b_limit):
                pct_env = round((t.amount / b_limit) * 100, 1)
                is_spike = True
                spike_detail = {
                    "detection_basis": "budget_envelope_consumption",
                    "envelope_name": b_obj.name,
                    "envelope_monthly_limit_euros": b_limit,
                    "consumed_envelope_percent": f"{pct_env}%",
                    "note": f"Achat isolé consommant {pct_env}% de l'enveloppe mensuelle '{b_obj.name}'."
                }
                
        if is_spike:
            spike_data = {
                "transaction_id": t.id,
                "date": t.date_operation.isoformat() if t.date_operation else None,
                "description": t.description,
                "amount_euros": t.amount,
                "category": t.category,
            }
            spike_data.update(spike_detail)
            recent_spikes.append(spike_data)

    # 3. Overdraft Warning from Engine
    overdraft_info = None
    try:
        from app.services.finance_engine import predict_next_paycheck
        pay_info = predict_next_paycheck(db)
        next_pay = pay_info.get("date") if pay_info else None
        pay_amount = float(pay_info.get("expected_amount", pay_info.get("amount", 0.0)) or 0.0) if pay_info else 0.0

        od = get_overdraft_warning(db)
        if od:
            is_after_pay = bool(od.get("is_after_next_paycheck") or (next_pay and od["date"] > max(next_pay, date.today())))
            is_covered = bool(od.get("covered_by_income"))

            if is_after_pay:
                overdraft_info = {
                    "will_overdraft": False,
                    "scheduled_after_next_paycheck": True,
                    "next_paycheck_date": next_pay.isoformat() if isinstance(next_pay, date) else str(next_pay),
                    "next_paycheck_amount_euros": pay_amount,
                    "projected_date": od["date"].isoformat() if isinstance(od["date"], date) else str(od["date"]),
                    "transaction_description": od["transaction_description"],
                    "transaction_amount_euros": od["transaction_amount"],
                    "status_note": f"L'opération a lieu le {od['date']} après la prochaine paie du {next_pay} ({pay_amount:.2f} €). Le salaire crédité avant cette échéance absorbe la dépense sans aucun découvert."
                }
            elif is_covered:
                overdraft_info = {
                    "will_overdraft": False,
                    "covered_by_income": True,
                    "projected_date": od["date"].isoformat() if isinstance(od["date"], date) else str(od["date"]),
                    "transaction_description": od["transaction_description"],
                    "planned_income_before_risk_euros": od.get("planned_income_before_risk", 0.0),
                    "projected_balance_with_income_euros": od.get("projected_balance_with_income", 0.0),
                    "status_note": "Creux de trésorerie temporaire absorbé par des recettes prévues d'ici cette date. Aucun découvert réel."
                }
            else:
                overdraft_info = {
                    "will_overdraft": True,
                    "projected_date": od["date"].isoformat() if isinstance(od["date"], date) else str(od["date"]),
                    "transaction_description": od["transaction_description"],
                    "transaction_amount_euros": od["transaction_amount"],
                    "projected_negative_balance_euros": od.get("with_income_risk_amount", od["projected_balance"]),
                    "transaction_id": od.get("transaction_id")
                }
    except Exception as e:
        logger.warning(f"[detect_anomalies] Error calculating overdraft warning: {e}")

    # 4. Duplicate detection with accounting & bank reconciliation awareness
    duplicates = []
    seen = {}
    for t in txs:
        if t.type in ("expense_var", "expense_fixed"):
            acc_id = t.from_account_id or t.to_account_id
            acc_name = accounts_map.get(acc_id, "Compte courant")
            is_rec = t.reconciliation_date is not None
            key = (acc_id, t.date_operation, t.description.strip().lower(), round(t.amount, 2))
            
            if key in seen:
                orig = seen[key]
                orig_rec = orig.reconciliation_date is not None
                
                if orig_rec and is_rec:
                    continue
                
                if not orig_rec and is_rec:
                    rec_status = "one_unreconciled_phantom_one_bank"
                    target_delete_id = orig.id
                    accounting_advice = (
                        f"Saisie manuelle/prévisionnelle #{orig.id} en doublon avec l'opération bancaire réelle #{t.id} sur {acc_name}. "
                        f"La suppression de la saisie manuelle #{orig.id} nettoiera le doublon sans impacter le solde bancaire officiel."
                    )
                elif orig_rec and not is_rec:
                    rec_status = "one_bank_one_unreconciled_phantom"
                    target_delete_id = t.id
                    accounting_advice = (
                        f"Saisie manuelle/prévisionnelle #{t.id} en doublon avec l'opération bancaire réelle #{orig.id} sur {acc_name}. "
                        f"La suppression de la saisie manuelle #{t.id} nettoiera le doublon sans impacter le solde bancaire officiel."
                    )
                else:
                    rec_status = "both_unreconciled"
                    target_delete_id = t.id
                    accounting_advice = (
                        f"Deux saisies manuelles ou prévisionnelles non rapprochées sur {acc_name}. "
                        f"La suppression de l'une d'elles (#{t.id}) est sûre et évite un double décompte prévisionnel."
                    )
                
                duplicates.append({
                    "original_transaction_id": orig.id,
                    "original_date": orig.date_operation.isoformat(),
                    "original_is_reconciled": orig_rec,
                    "duplicate_transaction_id": t.id,
                    "duplicate_date": t.date_operation.isoformat(),
                    "duplicate_is_reconciled": is_rec,
                    "target_unreconciled_id_to_delete": target_delete_id,
                    "account_name": acc_name,
                    "description": t.description,
                    "amount_euros": t.amount,
                    "reconciliation_status": rec_status,
                    "accounting_advice": accounting_advice
                })
            else:
                seen[key] = t
                
    from app.services.chat import figures
    return {
        "overdraft_warning": overdraft_info,
        **recurring,
        "planned_recurring_expenses_monthly_equivalent_euros": figures.commitments(db)["monthly_equivalent_total"],
        "charges_per_month_note": "For « how much are my charges per month », quote planned_recurring_expenses_monthly_equivalent_euros "
                                  "(all active recurring expenses, loans and insurance included, a yearly charge counts for 1/12). "
                                  "It is not a subscriptions total: for subscriptions, list the subscriptions, not loans.",
        "recent_spending_spikes": recent_spikes[:5],
        "potential_duplicate_charges": duplicates
    }

def audit_transactions_integrity_tool(db: Session) -> dict:
    from app.models import Transaction, RecurrenceTemplate
    from datetime import date, timedelta
    
    today = date.today()
    thirty_days_ago = today - timedelta(days=30)
    forty_five_days_ago = today - timedelta(days=45)
    
    # 1. Past unreconciled transactions (> 30 days old)
    past_unreconciled = db.query(Transaction).filter(
        Transaction.reconciliation_date == None,
        Transaction.date_operation < thirty_days_ago,
        Transaction.counted_cross_profile(),
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
    ).order_by(Transaction.date_operation.desc()).limit(20).all()
    
    past_unrec_list = [
        {
            "id": t.id,
            "date": t.date_operation.isoformat() if t.date_operation else None,
            "description": t.description,
            "amount_euros": t.amount,
            "category": t.category,
            "days_overdue": (today - t.date_operation).days if t.date_operation else 0
        }
        for t in past_unreconciled
    ]
    
    # 2. Uncategorized transactions
    uncategorized = db.query(Transaction).filter(
        (Transaction.category == None) | (Transaction.category == "") | (Transaction.category == "Sans catégorie"),
        Transaction.counted_cross_profile(),
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
    ).order_by(Transaction.date_operation.desc()).limit(20).all()
    
    uncat_list = [
        {
            "id": t.id,
            "date": t.date_operation.isoformat() if t.date_operation else None,
            "description": t.description,
            "amount_euros": t.amount,
            "type": t.type
        }
        for t in uncategorized
    ]
    
    # 3. Suspicious or inverted transactions
    suspicious = []
    recent_txs = db.query(Transaction).filter(
        Transaction.date_operation >= today - timedelta(days=90),
        Transaction.counted_cross_profile(),
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
    ).all()
    
    for t in recent_txs:
        issue = None
        if t.amount is None or t.amount <= 0:
            issue = "Montant nul ou négatif invalide"
        elif t.type == "income" and any(k in (t.description or "").lower() for k in ["retrait", "carte", "cb ", "paiement", "prelevement"]):
            issue = "Recette potentiellement classée par erreur en débit"
        elif t.type in ("expense_var", "expense_fixed") and any(k in (t.description or "").lower() for k in ["salaire", "remboursement", "virement reçu", "caf", "cpam"]):
            issue = "Dépense potentiellement classée par erreur (semble être un revenu ou remboursement)"
            
        if issue:
            suspicious.append({
                "id": t.id,
                "date": t.date_operation.isoformat() if t.date_operation else None,
                "description": t.description,
                "amount_euros": t.amount,
                "current_type": t.type,
                "potential_issue": issue
            })

    # 4. Missing expected recurring charges
    active_templates = get_active_recurrence_templates(db, template_types=("expense_fixed", "expense_var"))
    
    missing_recurrences = []
    for tpl in active_templates:
        tx_found = db.query(Transaction).filter(
            Transaction.date_operation >= forty_five_days_ago,
            (Transaction.recurrence_id == tpl.id) | (Transaction.description.ilike(f"%{tpl.description}%"))
        ).first()
        if not tx_found:
            missing_recurrences.append({
                "template_id": tpl.id,
                "description": tpl.description,
                "expected_amount_euros": tpl.amount,
                "frequency": tpl.frequency,
                "day_of_month": tpl.day_of_month,
                "note": "Aucun débit constaté sur les 45 derniers jours pour ce modèle récurrent actif."
            })
            
    return {
        "summary": {
            "unreconciled_past_count": len(past_unrec_list),
            "uncategorized_count": len(uncat_list),
            "suspicious_entries_count": len(suspicious),
            "missing_recurring_charges_count": len(missing_recurrences)
        },
        "unreconciled_past_transactions": past_unrec_list,
        "uncategorized_transactions": uncat_list,
        "suspicious_transactions": suspicious[:10],
        "missing_recurring_charges": missing_recurrences
    }

