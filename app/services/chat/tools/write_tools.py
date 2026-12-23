"""
app/services/chat/tools/write_tools.py — Outils de mutation CRUD (transactions, budgets, récurrences, catégories, facts).
"""
import json
import logging
import calendar
import statistics as _stats
from datetime import date, datetime, timedelta
from typing import List, Optional, Any, Dict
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
from app.services.smart_label.operation_names import mark_corrected

logger = logging.getLogger(__name__)

def _normalize_name(s: str) -> str:
    import unicodedata
    if not s:
        return ""
    return ''.join(c for c in unicodedata.normalize('NFD', str(s)) if unicodedata.category(c) != 'Mn').strip().lower()


def _only_match(db: Session, description, amount, date_operation) -> Optional[Transaction]:
    """La seule opération de ce montant exact dont le libellé contient tous les mots donnés (et cette date, si donnée)."""
    words = _normalize_name(description or "").split()
    try:
        target = abs(float(amount))
    except (ValueError, TypeError):
        return None
    if not words:
        return None
    found = [t for t in db.query(Transaction).filter(Transaction.amount.between(target - 0.005, target + 0.005)).all()
             if all(w in f"{_normalize_name(t.description)} {_normalize_name(t.raw_description)}" for w in words)
             and (not date_operation or str(t.date_operation) == str(date_operation).strip()[:10])]
    return found[0] if len(found) == 1 else None


def _find_transaction(
    db: Session,
    transaction_id: Optional[int] = None,
    description: Optional[str] = None,
    amount: Optional[float] = None,
    date_operation: Optional[str] = None,
    exact: bool = False
) -> Optional[Transaction]:
    """
    Recherche résiliente d'une transaction :
    1. Par transaction_id direct si fourni et valide.
    2. En repli multi-critères : montant (tolérance ±0.02 €), sous-chaîne ou mots-clés normalisés
       du libellé (description ou raw_description), et proximité de date.
    """
    from app.models import Transaction
    from datetime import date as dt_date

    # 1. Direct ID lookup
    if transaction_id is not None:
        try:
            tx = db.query(Transaction).filter(Transaction.id == int(transaction_id)).first()
            if tx:
                return tx
        except (ValueError, TypeError):
            pass

        if exact:  # carte validée avec un numéro faux : seule l'opération relue, reconnue sans doute possible
            return _only_match(db, description, amount, date_operation)

    # 2. Fallback search
    if not description and amount is None and not date_operation:
        return None

    query = db.query(Transaction)
    target_amt = None
    if amount is not None:
        try:
            target_amt = abs(float(amount))
            query = query.filter(Transaction.amount.between(target_amt - 0.05, target_amt + 0.05))
        except (ValueError, TypeError):
            pass

    target_date = None
    if date_operation:
        try:
            target_date = dt_date.fromisoformat(str(date_operation).strip())
        except Exception:
            pass

    # Fetch candidates (recent first)
    candidates = query.order_by(Transaction.date_operation.desc()).limit(100).all()
    if not candidates and target_amt is not None:
        # Fallback to broader search if amount filter was too strict or amount changed
        candidates = db.query(Transaction).order_by(Transaction.date_operation.desc()).limit(150).all()

    best_cand = None
    best_score = -1

    desc_norm = _normalize_name(description) if description else ""
    desc_tokens = [w for w in desc_norm.split() if len(w) > 2] if desc_norm else []

    for c in candidates:
        score = 0
        if target_amt is not None and c.amount is not None:
            diff = abs(c.amount - target_amt)
            if diff < 0.01:
                score += 50
            elif diff < 0.05:
                score += 30

        c_desc = _normalize_name(c.description or "")
        c_raw = _normalize_name(c.raw_description or "")
        if desc_norm:
            if desc_norm == c_desc or desc_norm in c_desc or c_desc in desc_norm:
                score += 40
            elif desc_norm in c_raw:
                score += 35
            elif desc_tokens:
                matching_words = sum(1 for w in desc_tokens if (w in c_desc or w in c_raw))
                score += matching_words * 12

        if target_date and c.date_operation:
            day_diff = abs((c.date_operation - target_date).days)
            if day_diff == 0:
                score += 30
            elif day_diff <= 3:
                score += 20
            elif day_diff <= 15:
                score += 10
        elif c.date_operation:
            days_ago = abs((dt_date.today() - c.date_operation).days)
            if days_ago <= 30:
                score += 5

        if score > best_score and score >= 25:
            best_score = score
            best_cand = c

    return best_cand


def apply_transaction_correction_tool(
    db: Session,
    transaction_id: int = None,
    category: str = None,
    description: str = None,
    amount: float = None,
    type: str = None,
    date_operation: str = None,
    force_write: bool = False,
    user_name: Optional[str] = None
) -> dict:
    from app.models import Transaction, Category
    from app.services.history_service import record_action, snapshot_entity
    from datetime import date as dt_date

    tx = _find_transaction(
        db,
        transaction_id=transaction_id,
        description=description,
        amount=amount,
        date_operation=date_operation,
        exact=force_write
    )
    if not tx:
        return {"success": False, "error": "Transaction not found"}

    if not force_write:
        return {
            "success": True,
            "pending_validation": True,
            "transaction_id": tx.id,
            "description": tx.description,
            "amount": tx.amount,
            "category": category or tx.category,
            "type": type or tx.type,
            "date_operation": date_operation or (tx.date_operation.isoformat() if tx.date_operation else None)
        }

    old_snapshot = snapshot_entity(tx)
    changes = {}
    if category is not None and category != tx.category:
        cat_exists = db.query(Category).filter(Category.name == category).first()
        if not cat_exists:
            new_cat = Category(name=category, type=type or tx.type or "expense_var")
            db.add(new_cat)
            db.flush()
        tx.category = category
        changes["category"] = category

    if description is not None and _normalize_name(description) != _normalize_name(tx.description):
        tx.description = description
        changes["description"] = description
    if changes:
        mark_corrected(tx)

    if amount is not None and abs(float(amount) - (tx.amount or 0.0)) > 0.01:
        tx.amount = float(amount)
        changes["amount"] = float(amount)

    if type is not None and type != tx.type:
        tx.type = type
        changes["type"] = type

    if date_operation is not None:
        try:
            parsed_date = dt_date.fromisoformat(str(date_operation).strip())
            if parsed_date != tx.date_operation:
                tx.date_operation = parsed_date
                changes["date_operation"] = parsed_date.isoformat()
        except Exception:
            pass

    if changes:
        if user_name:
            tx.modified_by = user_name
            tx.modified_at = datetime.now().strftime("%Y-%m-%d %H:%M")
        db.flush()
        action_id = record_action(db, "transaction", tx.id, "UPDATE", old_snapshot, snapshot_entity(tx), user_name=user_name)
        db.commit()
        return {"success": True, "transaction_id": tx.id, "updated_fields": changes, "action_id": action_id}

    return {"success": True, "transaction_id": tx.id, "message": "Aucune modification nécessaire"}


def create_budget_envelope_tool(db: Session, name: str, monthly_amount: float, period: str = "monthly", categories: list = None, is_project: bool = False, force_write: bool = False, user_name: Optional[str] = None) -> dict:
    from app.models import Budget
    
    dup = db.query(Budget).filter(Budget.name == name, Budget.is_closed == False).first()
    if dup:
        return {"success": False, "error": f"L'enveloppe de budget '{name}' existe déjà."}
    from app.services.budget_service import envelope_validation_error
    error = envelope_validation_error(db, categories=categories, envelope_type="spending", is_project=is_project,
                                      period=period or "monthly")
    if error:
        return {"success": False, "error": error}

    if not force_write:
        return {"success": True, "pending_validation": True}

    from app.models import BudgetCategory
    from app.services.history_service import record_action, snapshot_entity
    b = Budget(
        name=name,
        monthly_amount=float(monthly_amount),
        period=period or "monthly",
        is_project=is_project,
        is_closed=False
    )
    db.add(b)
    db.flush()
    
    if categories:
        for cat_name in categories:
            db.add(BudgetCategory(budget_id=b.id, category_name=cat_name))
        db.flush()
        
    action_id = record_action(db, "budget", b.id, "CREATE", None, snapshot_entity(b, db), user_name=user_name)
    db.commit()
    return {"success": True, "budget_id": b.id, "name": name, "action_id": action_id}



def update_budget_envelope_tool(db: Session, budget_id: int = None, name: str = None, monthly_amount: float = None, period: str = None, categories: list = None, is_closed: bool = None, force_write: bool = False, user_name: Optional[str] = None) -> dict:
    from app.models import Budget
    
    b = None
    if budget_id is not None:
        try:
            b = db.query(Budget).filter(Budget.id == int(budget_id)).first()
        except (ValueError, TypeError):
            pass

    # Fallback resolution by name if budget_id not found or hallucinated
    if not b and name:
        target_norm = _normalize_name(name)
        all_budgets = db.query(Budget).all()
        for cand in all_budgets:
            if cand.name and _normalize_name(cand.name) == target_norm:
                b = cand
                break
        if not b:
            for cand in all_budgets:
                if cand.name and (target_norm in _normalize_name(cand.name) or _normalize_name(cand.name) in target_norm):
                    b = cand
                    break

    # Fallback resolution by category
    if not b and categories:
        from app.models import BudgetCategory
        all_cats = db.query(BudgetCategory).all()
        for cat in categories:
            cat_norm = _normalize_name(str(cat))
            for bc in all_cats:
                if bc.category_name and _normalize_name(bc.category_name) == cat_norm:
                    b = db.query(Budget).filter(Budget.id == bc.budget_id).first()
                    if b:
                        break
            if b:
                break

    if not b:
        return {"success": False, "error": "Budget envelope not found"}
        
    if categories is not None or period is not None:
        from app.models import BudgetCategory
        from app.services.budget_service import envelope_validation_error, parse_account_ids
        final_cats = categories if categories is not None else [
            c.category_name for c in db.query(BudgetCategory).filter(BudgetCategory.budget_id == b.id).all()]
        error = envelope_validation_error(
            db, categories=final_cats, envelope_type=b.envelope_type, is_project=b.is_project,
            period=period or b.period, start=b.start_date, end=b.end_date,
            account_ids=parse_account_ids(b.account_ids), exclude_id=b.id)
        if error:
            return {"success": False, "error": error}

    if not force_write:
        return {"success": True, "pending_validation": True, "budget_id": b.id}

    from app.models import BudgetCategory
    from app.services.history_service import record_action, snapshot_entity
    old_snapshot = snapshot_entity(b, db)

    if name is not None and _normalize_name(b.name) != _normalize_name(name):
        b.name = name
    if monthly_amount is not None:
        b.monthly_amount = float(monthly_amount)
    if period is not None:
        b.period = period
    if monthly_amount is not None or period is not None:
        # Même règle que l'appli (Auto-Pilote, écran Budgets) : la borne annuelle suit le plafond et la période
        b.base_annual_amount = (b.monthly_amount or 0.0) * (1 if b.period == "yearly" else 12)
    if is_closed is not None:
        b.is_closed = is_closed
        
    if categories is not None:
        db.query(BudgetCategory).filter(BudgetCategory.budget_id == b.id).delete()
        for cat_name in categories:
            db.add(BudgetCategory(budget_id=b.id, category_name=cat_name))
            
    db.flush()
    action_id = record_action(db, "budget", b.id, "UPDATE", old_snapshot, snapshot_entity(b, db), user_name=user_name)
    db.commit()
    return {"success": True, "budget_id": b.id, "action_id": action_id}


def delete_budget_envelope_tool(db: Session, budget_id: int = None, name: str = None, force_write: bool = False, user_name: Optional[str] = None) -> dict:
    from app.models import Budget
    
    b = None
    if budget_id is not None:
        try:
            b = db.query(Budget).filter(Budget.id == int(budget_id)).first()
        except (ValueError, TypeError):
            pass

    if not b and name:
        target_norm = _normalize_name(name)
        for cand in db.query(Budget).all():
            if cand.name and (_normalize_name(cand.name) == target_norm or target_norm in _normalize_name(cand.name)):
                b = cand
                break

    if not b:
        return {"success": False, "error": "Budget envelope not found"}
        
    if not force_write:
        return {"success": True, "pending_validation": True, "budget_id": b.id}

    from app.models import BudgetCategory
    from app.services.history_service import record_action, snapshot_entity
    old_snapshot = snapshot_entity(b, db)
    
    b_id = b.id
    db.query(BudgetCategory).filter(BudgetCategory.budget_id == b_id).delete()
    db.delete(b)
    db.flush()
    
    action_id = record_action(db, "budget", b_id, "DELETE", old_snapshot, None, user_name=user_name)
    db.commit()
    return {"success": True, "budget_id": b_id, "action_id": action_id}


def allocate_savings_funds_tool(db: Session, budget_id: int = None, amount: float = 0.0, note: str = None, name: str = None, force_write: bool = False, user_name: Optional[str] = None) -> dict:
    from app.models import Budget
    
    b = None
    if budget_id is not None:
        try:
            b = db.query(Budget).filter(Budget.id == int(budget_id)).first()
        except (ValueError, TypeError):
            pass

    if not b and name:
        target_norm = _normalize_name(name)
        for cand in db.query(Budget).all():
            if cand.name and (_normalize_name(cand.name) == target_norm or target_norm in _normalize_name(cand.name)):
                b = cand
                break

    if not b:
        return {"success": False, "error": "Savings envelope not found"}
    if (b.envelope_type or "spending") != "savings":
        return {"success": False, "error": "This budget envelope is not a savings (tirelire) envelope."}
        
    if not force_write:
        return {"success": True, "pending_validation": True, "budget_id": b.id}

    from app.models import BudgetAllocation
    from app.services.history_service import record_action, snapshot_entity
    alloc = BudgetAllocation(
        budget_id=b.id,
        amount=float(amount),
        note=note or "Allocation IA"
    )
    db.add(alloc)
    db.flush()
    
    action_id = record_action(db, "budget_allocation", alloc.id, "CREATE", None, snapshot_entity(alloc), user_name=user_name)
    db.commit()
    return {"success": True, "budget_id": b.id, "allocation_id": alloc.id, "amount": amount, "action_id": action_id}


def create_recurrence_template_tool(db: Session, amount: float, description: str, frequency: str, category: str, type: str, day_of_month: int, force_write: bool = False, user_name: Optional[str] = None, start_date: Optional[str] = None, *args, **kwargs) -> dict:
    if not force_write:
        return {"success": True, "pending_validation": True}

    from datetime import date as _date
    from app.models import RecurrenceTemplate
    from app.services.finance_engine import get_main_account
    from app.services.history_service import record_action, snapshot_entity
    from app.services.recurrence_schedule import normalize_frequency
    # La première échéance cale le mois des fréquences non mensuelles (une charge annuelle de mars tombe en mars)
    # et, à défaut de jour donné, le jour du mois
    first = None
    if start_date:
        try:
            first = _date.fromisoformat(str(start_date)[:10])
        except ValueError:
            first = None
    day = day_of_month if day_of_month not in (None, "") else (first.day if first else _date.today().day)
    # Comme à l'écran : un revenu arrive sur le compte principal, une charge en part
    main = get_main_account(db)
    main_id = main.id if main else None
    is_income = type == "income"
    tpl = RecurrenceTemplate(
        amount=abs(float(amount)),  # Montants toujours positifs : le type dit revenu ou charge
        description=description,
        frequency=normalize_frequency(frequency),
        category=category,
        type=type,
        day_of_month=int(day),
        month_of_year=first.month if first else None,
        is_closed=False,
        from_account_id=None if is_income else main_id,
        to_account_id=main_id if is_income else None,
    )
    db.add(tpl)
    db.flush()
    
    action_id = record_action(db, "recurrence_template", tpl.id, "CREATE", None, snapshot_entity(tpl), user_name=user_name)
    db.commit()
    return {"success": True, "template_id": tpl.id, "description": description, "action_id": action_id}


def update_recurrence_template_tool(db: Session, template_id: int = None, amount: float = None, description: str = None, frequency: str = None, category: str = None, type: str = None, day_of_month: int = None, is_active: bool = None, force_write: bool = False, user_name: Optional[str] = None) -> dict:
    from app.models import RecurrenceTemplate
    
    tpl = None
    if template_id is not None:
        try:
            tpl = db.query(RecurrenceTemplate).filter(RecurrenceTemplate.id == int(template_id)).first()
        except (ValueError, TypeError):
            pass

    if not tpl and description:
        target_norm = _normalize_name(description)
        for cand in db.query(RecurrenceTemplate).all():
            if cand.description and (_normalize_name(cand.description) == target_norm or target_norm in _normalize_name(cand.description) or _normalize_name(cand.description) in target_norm):
                tpl = cand
                break

    if not tpl:
        return {"success": False, "error": "Recurrence template not found"}
        
    if not force_write:
        return {
            "success": True,
            "pending_validation": True,
            "template_id": tpl.id,
            "description": tpl.description,
            "amount": amount if amount is not None else tpl.amount,
            "is_active": is_active
        }

    from app.services.history_service import record_action, snapshot_entity
    old_snapshot = snapshot_entity(tpl)
    old_amount = tpl.amount

    if amount is not None:
        tpl.amount = abs(float(amount))
    if description is not None and _normalize_name(tpl.description) != _normalize_name(description):
        tpl.description = description
    if frequency is not None:
        from app.services.recurrence_schedule import normalize_frequency
        tpl.frequency = normalize_frequency(frequency)
    if category is not None:
        tpl.category = category
    if type is not None:
        tpl.type = type
    if day_of_month is not None:
        tpl.day_of_month = int(day_of_month)
    if is_active is not None:
        tpl.is_closed = not bool(is_active)

    db.flush()
    from app.services.history_service import action_group
    from app.services.recurrence_links import follow_amount
    with action_group():
        action_id = record_action(db, "recurrence_template", tpl.id, "UPDATE", old_snapshot, snapshot_entity(tpl), user_name=user_name)
        # Les prévisions encore à l'ancien montant suivent la récurrence
        follow_amount(db, tpl, old_amount)
    db.commit()
    return {"success": True, "template_id": tpl.id, "action_id": action_id}


def close_recurrence_template_tool(db: Session, template_id: int = None, description: str = None, closure_date: str = None, force_write: bool = False, user_name: Optional[str] = None) -> dict:
    from app.models import RecurrenceTemplate, Transaction
    from datetime import date
    
    tpl = None
    if template_id is not None:
        try:
            tpl = db.query(RecurrenceTemplate).filter(RecurrenceTemplate.id == int(template_id)).first()
        except (ValueError, TypeError):
            pass

    if not tpl and description:
        target_norm = _normalize_name(description)
        for cand in db.query(RecurrenceTemplate).all():
            if cand.description and (_normalize_name(cand.description) == target_norm or target_norm in _normalize_name(cand.description) or _normalize_name(cand.description) in target_norm):
                tpl = cand
                break

    if not tpl:
        return {"success": False, "error": "Recurrence template not found"}
        
    if not force_write:
        return {
            "success": True,
            "pending_validation": True,
            "template_id": tpl.id,
            "description": tpl.description,
            "amount": tpl.amount,
            "is_closed": True
        }

    from app.services.history_service import record_action, snapshot_entity
    old_snapshot = snapshot_entity(tpl)
    tpl.is_closed = True
    
    cutoff_date = date.fromisoformat(closure_date) if closure_date else date.today()
    
    # Purge future unreconciled transactions strictly after cutoff date
    deleted_count = db.query(Transaction).filter(
        Transaction.recurrence_id == tpl.id,
        Transaction.reconciliation_date == None,
        Transaction.date_operation > cutoff_date
    ).delete()
    
    db.flush()
    action_id = record_action(db, "recurrence_template", tpl.id, "CLOSE", old_snapshot, snapshot_entity(tpl), user_name=user_name)
    db.commit()
    return {
        "success": True,
        "template_id": tpl.id,
        "description": tpl.description,
        "is_closed": True,
        "action_id": action_id,
        "future_transactions_purged": deleted_count
    }


def delete_recurrence_template_tool(db: Session, template_id: int = None, description: str = None, force_write: bool = False, user_name: Optional[str] = None) -> dict:
    from app.models import RecurrenceTemplate
    
    tpl = None
    if template_id is not None:
        try:
            tpl = db.query(RecurrenceTemplate).filter(RecurrenceTemplate.id == int(template_id)).first()
        except (ValueError, TypeError):
            pass

    if not tpl and description:
        target_norm = _normalize_name(description)
        for cand in db.query(RecurrenceTemplate).all():
            if cand.description and (_normalize_name(cand.description) == target_norm or target_norm in _normalize_name(cand.description) or _normalize_name(cand.description) in target_norm):
                tpl = cand
                break

    if not tpl:
        return {"success": False, "error": "Recurrence template not found"}
        
    if not force_write:
        return {
            "success": True,
            "pending_validation": True,
            "template_id": tpl.id,
            "description": tpl.description,
            "amount": tpl.amount
        }

    from app.services.history_service import record_action, snapshot_entity
    old_snapshot = snapshot_entity(tpl)
    tpl_id = tpl.id
    db.delete(tpl)
    db.flush()
    
    action_id = record_action(db, "recurrence_template", tpl_id, "DELETE", old_snapshot, None, user_name=user_name)
    db.commit()
    return {"success": True, "template_id": tpl_id, "action_id": action_id}


def create_category_tool(db: Session, name: str, type: str, force_write: bool = False, user_name: Optional[str] = None) -> dict:
    from app.models import Category
    
    dup = db.query(Category).filter(Category.name == name).first()
    if dup:
        return {"success": False, "error": f"La catégorie '{name}' existe déjà."}
        
    if not force_write:
        return {"success": True, "pending_validation": True}

    from app.services.history_service import record_action, snapshot_entity
    cat = Category(name=name, type=type)
    db.add(cat)
    db.flush()
    
    action_id = record_action(db, "category", cat.id, "CREATE", None, snapshot_entity(cat), user_name=user_name)
    db.commit()
    return {"success": True, "category_id": cat.id, "name": name, "action_id": action_id}


def delete_category_tool(db: Session, name: str, force_write: bool = False, user_name: Optional[str] = None) -> dict:
    from app.models import Category
    
    cat = db.query(Category).filter(Category.name == name).first()
    if not cat:
        return {"success": False, "error": "Category not found"}
        
    if not force_write:
        return {"success": True, "pending_validation": True}

    from app.services.history_service import record_action, snapshot_entity
    old_snapshot = snapshot_entity(cat)
    db.delete(cat)
    db.flush()
    
    action_id = record_action(db, "category", cat.id, "DELETE", old_snapshot, None, user_name=user_name)
    db.commit()
    return {"success": True, "name": name, "action_id": action_id}


def delete_transaction_tool(
    db: Session,
    transaction_id: int = None,
    description: str = None,
    amount: float = None,
    date_operation: str = None,
    force_write: bool = False,
    user_name: Optional[str] = None
) -> dict:
    from app.models import Transaction
    from app.services.history_service import record_action, snapshot_entity

    tx = _find_transaction(
        db,
        transaction_id=transaction_id,
        description=description,
        amount=amount,
        date_operation=date_operation,
        exact=force_write
    )
    if not tx:
        return {"success": False, "error": "Transaction introuvable avec ces critères"}

    if not force_write:
        return {
            "success": True,
            "pending_validation": True,
            "transaction_id": tx.id,
            "description": tx.description,
            "amount": tx.amount,
            "date_operation": tx.date_operation.isoformat() if tx.date_operation else None
        }

    old_snapshot = snapshot_entity(tx)
    real_id = tx.id
    db.delete(tx)
    db.flush()

    action_id = record_action(db, "transaction", real_id, "DELETE", old_snapshot, None, user_name=user_name)
    db.commit()
    return {"success": True, "transaction_id": real_id, "action_id": action_id}


def set_predicted_paycheck_tool(db: Session, amount: float, day_of_month: int, date_override: str = None, force_write: bool = False, user_name: Optional[str] = None) -> dict:
    if not force_write:
        return {"success": True, "pending_validation": True}

    from app.models import GlobalConfig
    from app.services.finance_engine import predict_next_paycheck
    from app.services.history_service import record_action
    import calendar

    # Use the actual logical period so the override applies to the right month
    pay_info = predict_next_paycheck(db)
    period = pay_info.get("logical_period")

    from datetime import date as dt
    today = dt.today()

    # Build override date from date_override or day_of_month in the logical period's month
    if date_override:
        actual_date_override = date_override
    elif period:
        y, m = period.split("-")
        try:
            actual_date_override = dt(int(y), int(m), day_of_month).isoformat()
        except ValueError:
            last_day = calendar.monthrange(int(y), int(m))[1]
            actual_date_override = dt(int(y), int(m), last_day).isoformat()
    else:
        actual_date_override = today.isoformat()

    def _set(key, val):
        row = db.query(GlobalConfig).filter(GlobalConfig.key == key).first()
        old_val = row.value if row else None
        if not row:
            row = GlobalConfig(key=key, value=str(val))
            db.add(row)
        else:
            row.value = str(val)
        return old_val

    old_amount = _set("override_paycheck_amount", amount)
    old_period = _set("override_paycheck_period", period)
    old_date = _set("override_paycheck_date", actual_date_override)

    record_action(db, "paycheck_override", 0, "UPDATE", {
        "override_paycheck_amount": old_amount,
        "override_paycheck_period": old_period,
        "override_paycheck_date": old_date,
    }, {
        "override_paycheck_amount": str(amount),
        "override_paycheck_period": period,
        "override_paycheck_date": actual_date_override,
        "amount": amount,
    }, user_name=user_name)
        
    db.flush()
    db.commit()
    return {
        "success": True,
        "amount": amount,
        "day_of_month": day_of_month,
        "date_override": date_override,
        "previous_amount": old_amount,
    }

def generate_csv_export_link_tool(
    db: Session,
    category: str = None,
    start_date: str = None,
    end_date: str = None,
    type: str = None,
    *args,
    **kwargs
) -> dict:
    import uuid
    import pandas as pd
    from app.models import Transaction
    from datetime import date

    start_date = start_date or kwargs.get("date_min")
    end_date = end_date or kwargs.get("date_max")
    account_id = kwargs.get("account_id")
    
    query = db.query(Transaction).filter(Transaction.counted_cross_profile())
    if account_id:
        try:
            acc = int(account_id)
            query = query.filter((Transaction.from_account_id == acc) | (Transaction.to_account_id == acc))
        except (ValueError, TypeError):
            pass
    if category:
        query = query.filter(Transaction.category == category)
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
    if type:
        query = query.filter(Transaction.type == type)
        
    txs = query.all()

    
    from app.utils.csv_formula import neutralize_formula
    # Build dataframe
    records = []
    for t in txs:
        records.append({
            "Date": t.date_operation.isoformat() if t.date_operation else "",
            "Description": neutralize_formula(t.description),
            "Montant": t.amount,
            "Type": neutralize_formula(t.type),
            "Catégorie": neutralize_formula(t.category)
        })
        
    if not records:
        return {"error": "Aucune opération trouvée avec ces critères."}
        
    import os
    from app.database import get_current_uploads_dir
    uploads_dir = get_current_uploads_dir()
    exports_dir = os.path.join(uploads_dir, "exports")
    os.makedirs(exports_dir, exist_ok=True)
    filename = f"export_{uuid.uuid4().hex[:8]}.csv"
    filepath = os.path.join(exports_dir, filename)
    df = pd.DataFrame(records)
    df.to_csv(filepath, index=False, sep=";", encoding="utf-8-sig")
    
    return {
        "download_url": f"/uploads/exports/{filename}",
        "matching_records_count": len(records)
    }

def store_financial_fact_tool(db: Session, key: str, value: str, private_to_session: bool = False, session_id: int = None, user_name: str = None, valid_until: str = None) -> dict:
    from app.services.chat.facts import MAX_FACT_KEY, MAX_FACT_VALUE, upsert_fact
    key, value = str(key or "").strip(), str(value or "").strip()
    if not key or not value or len(key) > MAX_FACT_KEY or len(value) > MAX_FACT_VALUE:
        return {"success": False, "ok": False,
                "error": f"key (1-{MAX_FACT_KEY} characters) and value (1-{MAX_FACT_VALUE} characters) are required."}
    try:
        logger.info(f"[store_financial_fact_tool] private={private_to_session}, session_id={session_id}, valid_until={valid_until}")
        fact = upsert_fact(db, key, value, user_name=user_name, session_id=session_id,
                           private_to_session=private_to_session, valid_until=valid_until)
        logger.info(f"[store_financial_fact_tool] Fact '{key}' successfully saved.")
        res = {"success": True, "ok": True, "message": f"Fact '{key}' successfully saved."}
        if valid_until and not fact.valid_until:
            res["note"] = "valid_until ignored: expected YYYY-MM-DD."
        return res
    except Exception as e:
        logger.error(f"[store_financial_fact_tool] Error saving fact '{key}': {e}", exc_info=True)
        return {"success": False, "ok": False, "error": str(e)}

def forget_financial_fact_tool(db: Session, key: str, private_to_session: bool = False, session_id: int = None, user_name: str = None) -> dict:
    from app.services.chat.facts import forget_fact
    try:
        if forget_fact(db, key, user_name=user_name, session_id=session_id, private_to_session=private_to_session):
            return {"success": True, "ok": True, "message": f"Fact '{key}' successfully forgotten."}
        return {"success": False, "ok": False, "message": f"Fact '{key}' not found."}
    except Exception as e:
        return {"success": False, "ok": False, "error": str(e)}


def create_planned_transfer_tool(
    db: Session,
    from_account: str,
    to_account: str,
    amount: float,
    description: str = None,
    date_operation: str = None,
    category: str = "Virement interne",
    force_write: bool = False,
    user_name: Optional[str] = None,
    **kwargs: Any
) -> dict:
    """
    Enregistre une opération de virement prévisionnelle entre deux comptes dans Sesterix.
    Cette action est purement locale à Sesterix pour actualiser les soldes prévisionnels et le Reste à Vivre.
    L'opération réelle en banque doit être effectuée par l'utilisateur.
    """
    from app.models import Transaction, Account
    from app.services.history_service import record_action, snapshot_entity
    from datetime import date as dt_date, datetime as dt_datetime
    
    cat = category or "Virement interne"

    if not force_write:
        return {
            "success": True,
            "pending_validation": True,
            "from_account": from_account,
            "to_account": to_account,
            "amount": float(amount),
            "description": description or f"Virement prévisionnel {from_account} -> {to_account}",
            "date_operation": date_operation or dt_date.today().isoformat(),
            "category": cat
        }

    def _find_acc(acc_identifier):
        if not acc_identifier:
            return None
        try:
            acc_id = int(acc_identifier)
            a = db.query(Account).filter(Account.id == acc_id).first()
            if a:
                return a
        except (ValueError, TypeError):
            pass
        name_lower = str(acc_identifier).strip().lower()
        match = db.query(Account).filter(Account.name.ilike(name_lower)).first()
        if match:
            return match
        return db.query(Account).filter(Account.name.ilike(f"%{name_lower}%")).first()

    from_acc = _find_acc(from_account)
    to_acc = _find_acc(to_account)

    if not from_acc or not to_acc:
        return {"success": False, "error": f"Comptes introuvables : source '{from_account}', destination '{to_account}'"}

    amt = abs(float(amount))
    today = dt_date.today()
    try:
        op_date = dt_date.fromisoformat(date_operation) if date_operation else today
    except Exception:
        op_date = today

    desc = description or f"Virement prévisionnel {from_acc.name} -> {to_acc.name}"

    # Éviter doublon si une transaction de virement identique non rapprochée existe déjà
    existing_dup = db.query(Transaction).filter(
        Transaction.from_account_id == from_acc.id,
        Transaction.to_account_id == to_acc.id,
        Transaction.amount == amt,
        Transaction.reconciliation_date.is_(None)
    ).all()
    for ed in existing_dup:
        if abs((ed.date_operation - op_date).days) <= 2:
            return {
                "success": True,
                "transaction_id": ed.id,
                "from_account": from_acc.name,
                "to_account": to_acc.name,
                "amount": amt,
                "date_operation": ed.date_operation.isoformat(),
                "already_existed": True,
                "action_id": None
            }

    tx = Transaction(
        amount=amt,
        type="transfer",
        category=cat,
        description=desc,
        date_operation=op_date,
        date_saisie=today,
        from_account_id=from_acc.id,
        to_account_id=to_acc.id,
        reconciliation_date=None,  # Non rapproché tant que le relevé bancaire n'est pas synchronisé
        created_by=user_name,
        created_at=dt_datetime.now().strftime("%Y-%m-%d %H:%M") if user_name else None
    )
    db.add(tx)
    db.flush()

    action_id = record_action(db, "transaction", tx.id, "CREATE", None, snapshot_entity(tx), user_name=user_name)
    db.commit()
    return {
        "success": True,
        "transaction_id": tx.id,
        "from_account": from_acc.name,
        "to_account": to_acc.name,
        "amount": amt,
        "date_operation": op_date.isoformat(),
        "action_id": action_id
    }


def trigger_bank_sync_tool(db: Session, force_write: bool = False, vault_token: Optional[str] = None,
                           server_vault: bool = False) -> dict:
    """
    Déclenche une synchronisation et un relevé bancaire en ligne en tâche de fond pour rapprocher les écritures.
    Demande faite depuis un appareil : il faut le jeton de cet appareil, un coffre ouvert ailleurs ne suffit pas.
    server_vault : téléphone associé de l'accès Wi-Fi (il ne tape jamais le mot de passe) : le coffre ouvert sur le
    PC suffit ; il ne reçoit ni jeton ni secret.
    """
    if not force_write:
        return {"success": True, "pending_validation": True}

    from app.profile_manager import get_active_profile
    from app.services.credential_vault import VaultSessionManager
    from app.services.bank_sync.auto_sync import trigger_manual_auto_sync, is_background_sync_running
    from app.models import BankConnection

    pid = get_active_profile().get("id", "default")
    
    conns = db.query(BankConnection).filter(BankConnection.is_active == True).all()
    if not conns:
        return {
            "success": False,
            "error": "Aucune connexion bancaire active n'est configurée dans Sesterix."
        }

    is_unlocked = (bool(vault_token) and VaultSessionManager.is_unlocked(vault_token, profile_id=pid)) or (
        server_vault and VaultSessionManager.is_unlocked(profile_id=pid))
    if not is_unlocked and VaultSessionManager.is_unlocked(profile_id=pid):
        return {
            "success": False,
            "device_locked": True,
            "error": "Coffre-fort verrouillé sur cet appareil. Saisissez le mot de passe maître pour lancer le relevé en ligne."
        }
    if not is_unlocked:
        return {
            "success": False,
            "error": "Le coffre-fort de synchronisation bancaire est actuellement verrouillé. Veuillez le déverrouiller dans l'onglet Banques pour permettre le relevé en ligne."
        }

    if is_background_sync_running(profile_id=pid):
        return {
            "success": True,
            "already_running": True,
            "message": "Une synchronisation bancaire est déjà en cours d'exécution en arrière-plan."
        }

    res = trigger_manual_auto_sync(profile_id=pid, vault_token=vault_token, force=True, db=db, trigger_source="manual",
                                   device_only=not server_vault)
    return {
        "success": res.get("ok", False),
        "message": res.get("message") or res.get("detail", "Relevé bancaire en ligne lancé avec succès en tâche de fond."),
        "connections_count": len(conns)
    }

