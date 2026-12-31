import re
import logging
import statistics
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple
from dateutil.relativedelta import relativedelta
from sqlalchemy.orm import Session
from sqlalchemy import func
from app.models import Account, Transaction, GlobalConfig, ExchangeRate

logger = logging.getLogger(__name__)

def get_base_currency(db: Session) -> str:
    conf = db.query(GlobalConfig).filter(GlobalConfig.key == "base_currency").first()
    return conf.value.upper() if conf and conf.value else "EUR"

DEFAULT_EXCHANGE_RATES = {
    ("USD", "EUR"): 0.92,
    ("EUR", "USD"): 1.087,
    ("GBP", "EUR"): 1.17,
    ("EUR", "GBP"): 0.855,
    ("CHF", "EUR"): 1.05,
    ("EUR", "CHF"): 0.952,
    ("CAD", "EUR"): 0.68,
    ("EUR", "CAD"): 1.47,
    ("AUD", "EUR"): 0.60,
    ("EUR", "AUD"): 1.66,
    ("JPY", "EUR"): 0.006,
    ("EUR", "JPY"): 166.67,
}

def convert_currency(db: Session, amount: float, from_curr: str, to_curr: str) -> float:
    if not amount or not from_curr or not to_curr or from_curr.upper() == to_curr.upper():
        return amount
    from_curr = from_curr.upper().strip()
    to_curr = to_curr.upper().strip()
    
    # Direct rate
    rate_obj = db.query(ExchangeRate).filter(ExchangeRate.from_currency == from_curr, ExchangeRate.to_currency == to_curr).first()
    if rate_obj and rate_obj.rate:
        return amount * rate_obj.rate
        
    # Reverse rate
    rev_obj = db.query(ExchangeRate).filter(ExchangeRate.from_currency == to_curr, ExchangeRate.to_currency == from_curr).first()
    if rev_obj and rev_obj.rate:
        return amount / rev_obj.rate

    # Default fallback rate
    if (from_curr, to_curr) in DEFAULT_EXCHANGE_RATES:
        return amount * DEFAULT_EXCHANGE_RATES[(from_curr, to_curr)]
    if (to_curr, from_curr) in DEFAULT_EXCHANGE_RATES:
        return amount / DEFAULT_EXCHANGE_RATES[(to_curr, from_curr)]
        
    return amount

def calculate_balances(db: Session, end_date: date = None, only_reconciled: bool = False):
    """
    Calculate the balance of each account.
    If end_date is provided, only include transactions with date_operation <= end_date.
    If only_reconciled is True, only include transactions that have a reconciliation_date.
    Returns a dict: {account_id: balance}
    """
    accounts = db.query(Account).all()
    balances = {a.id: a.initial_balance for a in accounts}
    
    query = db.query(Transaction.amount, Transaction.from_account_id, Transaction.to_account_id)
    query = query.filter((Transaction.is_skipped == False) | (Transaction.is_skipped == None))
    query = query.filter(Transaction.counted_cross_profile())
    if end_date:
        query = query.filter(Transaction.date_operation <= end_date)
    if only_reconciled:
        query = query.filter(Transaction.reconciliation_date != None)
        
    transactions = query.all()
    
    for t in transactions:
        amount = t.amount
        
        # Rule: Depuis -> negative impact
        if t.from_account_id and t.from_account_id in balances:
            balances[t.from_account_id] -= amount
            
        # Rule: Vers -> positive impact
        if t.to_account_id and t.to_account_id in balances:
            balances[t.to_account_id] += amount
            
    # Return formatted to 2 decimals to avoid float precision issues
    return {k: round(v, 2) for k, v in balances.items()}

def get_net_worth(db: Session, end_date: date = None, only_reconciled: bool = False, precomputed_balances: dict = None):
    balances = precomputed_balances if precomputed_balances is not None else calculate_balances(db, end_date, only_reconciled)
    accounts = db.query(Account).all()
    base_curr = get_base_currency(db)
    acc_map = {a.id: a for a in accounts}
    
    total = 0.0
    for acc_id, balance in balances.items():
        acc = acc_map.get(acc_id)
        if acc and not acc.is_closed:
            acc_currency = getattr(acc, "currency", None) or base_curr
            converted_bal = convert_currency(db, balance, acc_currency, base_curr)
            total += converted_bal
            
    return round(total, 2)

def get_liquid_net_worth(db: Session, end_date: date = None, only_reconciled: bool = False, precomputed_balances: dict = None):
    balances = precomputed_balances if precomputed_balances is not None else calculate_balances(db, end_date, only_reconciled)
    accounts = db.query(Account).all()
    base_curr = get_base_currency(db)
    acc_map = {a.id: a for a in accounts}
    
    liquid_total = 0.0
    loan_total = 0.0
    for acc_id, balance in balances.items():
        acc = acc_map.get(acc_id)
        if acc and not acc.is_closed:
            is_loan = bool(acc.type and any(k in acc.type.lower() for k in ['prêt', 'pret', 'emprunt', 'loan', 'crédit', 'credit']))
            acc_currency = getattr(acc, "currency", None) or base_curr
            converted_bal = convert_currency(db, balance, acc_currency, base_curr)
            if is_loan:
                loan_total += abs(converted_bal)
            else:
                liquid_total += converted_bal
            
    return round(liquid_total, 2), round(loan_total, 2)


# Compte principal choisi par l'utilisateur alors que des opérations existaient déjà : jamais remplacé tout seul
MAIN_ACCOUNT_KEPT_KEY = "main_account_kept"


def get_main_account(db: Session):
    """
    Returns the main checking account.
    Priority: 1) GlobalConfig key 'main_account_id', 2) auto-detect (account with most transactions).
    """
    conf = db.query(GlobalConfig).filter(GlobalConfig.key == "main_account_id").first()
    if conf and conf.value:
        try:
            acc = db.query(Account).filter(Account.id == int(conf.value)).first()
            if acc:
                return acc
        except (ValueError, TypeError) as e:
            logger.warning(f"Configuration 'main_account_id' invalide ('{conf.value}'): {e}")
        except Exception as e:
            logger.error(f"Erreur inattendue lors de la récupération du compte principal: {e}", exc_info=True)
    # Auto-detect: account with most outgoing transactions
    from sqlalchemy import func as sqlfunc
    result = db.query(
        Transaction.from_account_id,
        sqlfunc.count(Transaction.id).label('cnt')
    ).filter(Transaction.from_account_id != None).group_by(Transaction.from_account_id).order_by(sqlfunc.count(Transaction.id).desc()).first()
    if result:
        return db.query(Account).filter(Account.id == result.from_account_id).first()
    return db.query(Account).first()

def adopt_main_account(db: Session, account_ids) -> Optional[int]:
    """Le compte principal choisi au démarrage n'a jamais servi (créé à la main, avant de relier la banque) : le compte
    courant qui vient de recevoir ses opérations prend sa place, sinon le reste à vivre porte sur un compte vide.
    Un compte choisi alors que des opérations existaient déjà est gardé."""
    from sqlalchemy import or_
    main = get_main_account(db)
    chosen = db.query(GlobalConfig).filter(GlobalConfig.key == MAIN_ACCOUNT_KEPT_KEY).first()
    if not main or (chosen and chosen.value == str(main.id)) or (main.initial_balance or 0):
        return None
    from app.models import bank_line_accounts
    if main.id in bank_line_accounts(db).values():  # relié à la banque : ses opérations vont arriver
        return None

    def used(acc_id):
        return db.query(Transaction.id).filter(or_(Transaction.from_account_id == acc_id,
                                                   Transaction.to_account_id == acc_id)).count()
    if used(main.id):
        return None
    candidates = [a for a in db.query(Account).filter(Account.id.in_(list(account_ids or [])),
                                                      Account.type == "Compte courant") if not a.is_closed and used(a.id)]
    best = max(candidates, key=lambda a: used(a.id), default=None)
    if not best:
        return None
    conf = db.query(GlobalConfig).filter(GlobalConfig.key == "main_account_id").first()
    if conf:
        conf.value = str(best.id)
    else:
        db.add(GlobalConfig(key="main_account_id", value=str(best.id)))
    db.flush()
    logger.info(f"[FinanceEngine] Compte principal vide #{main.id} remplacé par le compte #{best.id}")
    return best.id


def overdue_echeances(db: Session, account_id: int, current_date: date, next_pay_date: Optional[date] = None):
    """
    Échéances récurrentes passées et non prélevées du compte : (en attente de saut, en retard).
    En attente de saut = délai écoulé et aucune opération du sas ne peut être leur prélèvement ;
    le reste à vivre ne les déduit plus. En retard = encore déduites.
    """
    try:
        from app.services.recurrence_detector import overdue_unpaid_echeances, pending_bank_ops
        ready, _held, late = overdue_unpaid_echeances(db, account_id, current_date, pending_bank_ops(db, None, account_id))
    except Exception as e:
        logger.warning(f"[FinanceEngine] Échéances en retard non évaluées : {e}")
        return [], []
    if next_pay_date:
        ready = [t for t in ready if t.date_operation < next_pay_date]
        late = [t for t in late if t.date_operation < next_pay_date]
    return ready, late


def piggy_banks(db: Session, budgets: Optional[list] = None) -> Dict[int, dict]:
    """Tirelires : le seul calcul de leur solde, lu par l'écran Budgets, le reste à vivre, les soldes disponibles des
    comptes, le débordement sur l'épargne et l'assistant. budgets : les enveloppes d'épargne à compter (par défaut
    celles qui sont ouvertes).
    Solde = versements (opérations de revenu rattachées + allocations positives) - retraits (autres opérations
    rattachées + allocations négatives). Une opération partagée encore en attente chez l'autre profil ne compte pas ;
    une enveloppe limitée à des comptes ne compte que les opérations de ces comptes.
    by_account : où l'argent est posé (revenu -> compte crédité, retrait -> compte débité, allocation sans compte ->
    compte principal)."""
    from app.models import Budget, BudgetAllocation
    from app.services.budget_service import parse_account_ids
    if budgets is None:
        budgets = db.query(Budget).filter(Budget.envelope_type == "savings", Budget.is_closed == False).all()  # noqa: E712
    ids = [b.id for b in budgets]
    if not ids:
        return {}
    main = get_main_account(db)
    main_id = main.id if main else None
    allocs_by: Dict[int, list] = {}
    for a in db.query(BudgetAllocation).filter(BudgetAllocation.budget_id.in_(ids)).all():
        allocs_by.setdefault(a.budget_id, []).append(a)
    txs_by: Dict[int, list] = {}
    for t in db.query(Transaction).filter(
            Transaction.budget_id.in_(ids),
            Transaction.counted_cross_profile()).all():  # noqa: E711
        txs_by.setdefault(t.budget_id, []).append(t)
    out: Dict[int, dict] = {}
    for b in budgets:
        only = set(parse_account_ids(b.account_ids))
        funded = withdrawn = reconciled_withdrawn = 0.0
        by_account: Dict[Any, float] = {}
        for t in txs_by.get(b.id, []):
            if only and t.from_account_id not in only and t.to_account_id not in only:
                continue
            amount = abs(t.amount)
            if t.type == "income":
                funded += amount
                if t.to_account_id:
                    by_account[t.to_account_id] = by_account.get(t.to_account_id, 0.0) + amount
            else:
                withdrawn += amount
                if t.reconciliation_date:
                    reconciled_withdrawn += amount
                if t.from_account_id:
                    by_account[t.from_account_id] = by_account.get(t.from_account_id, 0.0) - amount
        for a in allocs_by.get(b.id, []):
            if a.amount > 0:
                funded += a.amount
            else:
                withdrawn += abs(a.amount)
                reconciled_withdrawn += abs(a.amount)
            acc = a.account_id if a.account_id is not None else main_id
            if acc:
                by_account[acc] = by_account.get(acc, 0.0) + a.amount
        out[b.id] = {"funded": round(funded, 2), "withdrawn": round(withdrawn, 2),
                     "reconciled_withdrawn": round(reconciled_withdrawn, 2),
                     "balance": round(funded - withdrawn, 2), "by_account": by_account}
    return out


def piggy_banks_total(banks: Dict[int, dict]) -> float:
    """Argent réellement mis de côté : les tirelires à solde positif (une tirelire à découvert ne finance rien)."""
    return round(sum(max(p["balance"], 0.0) for p in banks.values()), 2)


def piggy_banks_on_account(banks: Dict[int, dict], account_id) -> float:
    """Part des tirelires posée sur ce compte (jamais négative)."""
    return round(max(sum(p["by_account"].get(account_id, 0.0) for p in banks.values()), 0.0), 2)


def savings_overflow(rest_to_live: float, banks: Dict[int, dict]) -> Optional[dict]:
    """Débordement sur l'épargne : quand le reste à vivre est négatif, la somme qui entame les tirelires.
    Le même pour la barre latérale et l'écran Budgets."""
    if rest_to_live >= 0 or not banks:
        return None
    total = piggy_banks_total(banks)
    overflow = round(abs(rest_to_live), 2)
    return {"overflow_amount": overflow, "total_savings": total, "fully_consumed": overflow >= total}


def debits_until(next_pay_date: Optional[date], today: date) -> Optional[date]:
    """Jour (exclu) jusqu'où les sorties prévues pèsent sur le reste à vivre : la prochaine paie. Attendue aujourd'hui
    ou en retard, elle n'a encore rien payé : les sorties comptent alors jusqu'à aujourd'hui inclus."""
    return max(next_pay_date, today + timedelta(days=1)) if next_pay_date else next_pay_date


def rest_to_live_per_day(rest_to_live: float, horizon, today: date) -> dict:
    """Reste à vivre par jour jusqu'à horizon (la prochaine paie) : le seul calcul, lu par le Cockpit, Le point et
    l'assistant. Jours : jours pleins jusqu'à horizon, au moins 1 (None sans horizon). Montant par jour : 0 quand le
    reste à vivre est nul ou négatif (aucun montant par jour n'est alors affiché)."""
    if isinstance(horizon, datetime):
        horizon = horizon.date()
    days = max(1, (horizon - today).days) if isinstance(horizon, date) else None
    per_day = round(rest_to_live / days, 2) if days and rest_to_live > 0 else 0.0
    return {"days": days, "per_day": per_day}


def calculate_rest_to_live(db: Session, current_date: date, next_pay_date: date, precomputed_balances: dict = None):
    """
    Reste à vivre = solde rapproché du compte principal - dépenses futures avant prochaine paie.
    """
    until = debits_until(next_pay_date, current_date)
    account = get_main_account(db)
    if not account:
        return 0.0
        
    # Current balance (reconciled only)
    balances_now = precomputed_balances if precomputed_balances is not None else calculate_balances(db, only_reconciled=True)
    current_balance = balances_now.get(account.id, 0.0)
    
    # All unreconciled expenses before next pay date (exclude skipped and pending cross-profile)
    future_tx = db.query(Transaction).filter(
        Transaction.reconciliation_date == None,
        Transaction.date_operation < until,
        Transaction.from_account_id == account.id,
        Transaction.to_account_id == None, # Expense
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
        Transaction.counted_cross_profile()
    ).all()
    
    future_transfers = db.query(Transaction).filter(
        Transaction.reconciliation_date == None,
        Transaction.date_operation < until,
        Transaction.from_account_id == account.id,
        Transaction.to_account_id != None, # Transfer out
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
        Transaction.counted_cross_profile()
    ).all()
    
    expenses_sum = sum(t.amount for t in future_tx) + sum(t.amount for t in future_transfers)

    # Échéances dont le délai de saut est écoulé : elles ne seront plus prélevées
    ready, _late = overdue_echeances(db, account.id, current_date, until)
    expenses_sum -= sum(t.amount for t in ready)

    # Anticipation dynamique des charges récurrentes candidates (N >= 2, niveau 1 Auto-Pilote)
    # Déduites sans écriture en base avec filtre anti-doublon si déjà débitées dans le cycle en cours
    candidate_charges_sum = 0.0
    try:
        from app.services.recurrence_detector import detect_candidate_recurring_expenses
        candidates = detect_candidate_recurring_expenses(db, account.id, current_date, next_pay_date)
        candidate_charges_sum = sum(float(c.get("amount", 0.0) or 0.0) for c in candidates)
    except Exception as rec_err:
        logger.debug(f"[FinanceEngine] Erreur lors de l'anticipation des charges récurrentes candidates: {rec_err}")

    # L'argent des tirelires posé sur le compte principal est réservé
    reserved = piggy_banks_on_account(piggy_banks(db), account.id)
    return round(current_balance - expenses_sum - candidate_charges_sum - reserved, 2)


def get_anticipated_candidate_charges(
    db: Session,
    account_id: Optional[int] = None,
    current_date: Optional[date] = None,
    next_pay_date: Optional[date] = None
) -> List[Dict[str, Any]]:
    """
    Retourne la liste des charges récurrentes candidates anticipées (N >= 2)
    pour la restitution visuelle (Dashboard / Centre de Contrôle) et le Reste à Vivre.
    """
    if account_id is None:
        acc = get_main_account(db)
        if not acc:
            return []
        account_id = acc.id

    c_date = current_date or date.today()
    if next_pay_date is None:
        pay_info = predict_next_paycheck(db)
        next_pay_date = pay_info.get("date") or (c_date + relativedelta(months=1))

    try:
        from app.services.recurrence_detector import detect_candidate_recurring_expenses
        return detect_candidate_recurring_expenses(db, account_id, c_date, next_pay_date)
    except Exception as e:
        logger.warning(f"[FinanceEngine] Erreur lors de la récupération des charges candidates: {e}")
        return []


def get_accounts_available_balances(db: Session, precomputed_balances: dict = None):
    """
    Calculates the real and available (virtual) balance for all accounts.
    Available balance = Real balance (reconciled only) - active savings allocated to that account.
    """
    # 1. Real balances (reconciled)
    real_balances = precomputed_balances if precomputed_balances is not None else calculate_balances(db, only_reconciled=True)
    # 2. Part des tirelires posée sur chaque compte
    banks = piggy_banks(db)
    accounts = db.query(Account).filter(Account.is_closed == False).all()
    results = {}
    for acc in accounts:
        real_bal = real_balances.get(acc.id, 0.0)
        sav_bal = piggy_banks_on_account(banks, acc.id)
        avail_bal = round(real_bal - sav_bal, 2)
        results[acc.id] = {
            "account_id": acc.id,
            "name": acc.name,
            "type": acc.type,
            "color": acc.color,
            "real_balance": real_bal,
            "savings_allocated": round(sav_bal, 2),
            "available_balance": avail_bal
        }
    return results

def get_overdraft_warning(db: Session, account_id: int = None, current_date: date = None, precomputed_balances: dict = None):
    """
    Calculate if and when the account will drop below 0 if NO future income is received.
    Also calculates the impact of planned incoming transactions (recettes prévues).
    If account_id is None, uses the main account.
    """
    if account_id is None:
        account = get_main_account(db)
    else:
        account = db.query(Account).filter(Account.id == account_id).first()
    if not account:
        return None
        
    balances_now = precomputed_balances if precomputed_balances is not None else calculate_balances(db, only_reconciled=True)
    initial_balance = balances_now.get(account.id, 0.0)
    simulated_balance = initial_balance
    
    # Get all unreconciled expenses sorted by date (exclude skipped and pending cross-profile)
    future_expenses = db.query(Transaction).filter(
        Transaction.reconciliation_date == None,
        Transaction.from_account_id == account.id,
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
        Transaction.counted_cross_profile()
    ).order_by(Transaction.date_operation.asc()).all()

    conservative_warning = None
    walked_expenses = []
    for t in future_expenses:
        simulated_balance -= t.amount
        walked_expenses.append(t)
        if simulated_balance < 0:
            conservative_warning = {
                "date": t.date_operation,
                "transaction_description": t.description,
                "transaction_amount": t.amount,
                "projected_balance": round(simulated_balance, 2),
                "transaction_id": t.id
            }
            break
            
    if not conservative_warning:
        return None

    # Calculate beneficial impact of planned receipts
    future_income = db.query(Transaction).filter(
        Transaction.reconciliation_date == None,
        Transaction.to_account_id == account.id,
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
        Transaction.counted_cross_profile()
    ).order_by(Transaction.date_operation.asc()).all()

    # Integrate upcoming paycheck if main account and not yet manually entered as unreconciled transaction
    main_acc = get_main_account(db)
    is_main_account = bool(main_acc and account.id == main_acc.id)
    pay_info = predict_next_paycheck(db) if is_main_account else None
    next_pay = pay_info.get("date") if pay_info else None
    pay_amt = float(pay_info.get("amount", 0.0) or 0.0) if pay_info else 0.0

    planned_income_total = sum(t.amount for t in future_income)
    planned_income_before_risk = sum(t.amount for t in future_income if t.date_operation <= conservative_warning["date"])

    # Simulate combined chronological cashflow up to the conservative risk date (income first on same date)
    ops = []
    for t in future_expenses:
        ops.append((t.date_operation, 1, -t.amount, t))
    for t in future_income:
        ops.append((t.date_operation, 0, t.amount, t))

    if is_main_account and next_pay and pay_amt > 0:
        has_pay_tx = any(t.date_operation == next_pay and abs(t.amount - pay_amt) < 1.0 for t in future_income)
        if not has_pay_tx:
            ops.append((next_pay, 0, pay_amt, None))
            planned_income_total += pay_amt
            if next_pay <= conservative_warning["date"]:
                planned_income_before_risk += pay_amt

    ops.sort(key=lambda x: (x[0], x[1]))

    horizon_date = conservative_warning["date"]
    ops_up_to_risk = [op for op in ops if op[0] <= horizon_date]

    sim_with_inc = initial_balance
    min_sim_with_inc = initial_balance
    first_neg_date = None
    first_neg_amount = None

    for op_date, _, delta, _ in ops_up_to_risk:
        sim_with_inc += delta
        if sim_with_inc < min_sim_with_inc:
            min_sim_with_inc = sim_with_inc
        if sim_with_inc < 0 and first_neg_date is None:
            first_neg_date = op_date
            first_neg_amount = sim_with_inc

    covered_by_income = (min_sim_with_inc >= 0)
    today = current_date or date.today()
    # Une paie en retard n'a encore rien couvert : un creux jusqu'à aujourd'hui n'est pas « après la paie »
    is_after_next_paycheck = bool(next_pay and conservative_warning["date"] > max(next_pay, today))

    # Les deux simulations jour par jour jusqu'au creux, pour le graphique du Cockpit.
    # Une opération passée mais pas encore pointée compte aujourd'hui.

    def _by_day(deltas):
        days = {}
        for op_date, delta in deltas:
            day = max(op_date, today)
            days[day] = days.get(day, 0.0) + delta
        return days

    without_income = _by_day((t.date_operation, -t.amount) for t in walked_expenses)
    with_income = _by_day((op[0], op[2]) for op in ops_up_to_risk)
    curve = []
    balance_without = balance_with = initial_balance
    day = today
    while day <= max(horizon_date, today):
        balance_without += without_income.get(day, 0.0)
        balance_with += with_income.get(day, 0.0)
        curve.append({"date": day.isoformat(), "without_income": round(balance_without, 2), "with_income": round(balance_with, 2)})
        day += timedelta(days=1)

    conservative_warning.update({
        "covered_by_income": covered_by_income,
        "is_after_next_paycheck": is_after_next_paycheck,
        "next_paycheck_date": next_pay,
        "next_paycheck_amount": pay_amt,
        "planned_income_total": round(planned_income_total, 2),
        "planned_income_before_risk": round(planned_income_before_risk, 2),
        "projected_balance_with_income": round(min_sim_with_inc, 2),
        "with_income_risk_date": first_neg_date,
        "with_income_risk_amount": round(first_neg_amount, 2) if first_neg_amount is not None else None,
        "curve": curve,
    })

    return conservative_warning

def expected_pay(pays_by_month: Dict[Tuple[int, int], float], overrides: Dict[Tuple[int, int], float],
                 year: int, month: int, fallback: float) -> float:
    """Paie attendue pour une période logique (année, mois) : la seule règle, lue par le simulateur, le Cockpit,
    la barre latérale, le Journal et l'assistant. Un montant saisi à la main pour la période l'emporte ; dès qu'une
    année de paies est connue, celle du même mois l'an passé (demi-13e mois et primes reviennent aux mêmes mois) ;
    sinon la médiane des paies connues, que les primes ne tirent pas vers le haut ; à défaut, fallback."""
    return _expected_pay(pays_by_month, overrides, year, month, fallback)[0]


def expected_pay_basis(pays_by_month: Dict[Tuple[int, int], float], overrides: Dict[Tuple[int, int], float],
                       year: int, month: int) -> Dict[str, Any]:
    """D'où vient expected_pay pour cette période : kind « override » (montant saisi), « same_month » (la paie du même
    mois, avec son année), « median » (médiane des paies connues) ou « fallback » (aucune paie connue)."""
    _, kind, ref_year = _expected_pay(pays_by_month, overrides, year, month, 0.0)
    return {"kind": kind, "year": ref_year}


def _expected_pay(pays_by_month, overrides, year: int, month: int, fallback: float) -> Tuple[float, str, Optional[int]]:
    if (year, month) in overrides:
        return overrides[(year, month)], "override", None
    known = {k: a for k, a in pays_by_month.items() if a > 0}
    if len({m for (_, m) in known}) >= 12:
        same_month = [k for k in sorted(known) if k[1] == month]
        if same_month:
            return known[same_month[-1]], "same_month", same_month[-1][0]
    return (statistics.median(known.values()), "median", None) if known else (fallback, "fallback", None)


def pays_from_history(history: list) -> Tuple[Dict[Tuple[int, int], float], Dict[Tuple[int, int], float]]:
    """Paies connues et montants saisis à la main, par période logique, depuis l'historique de predict_next_paycheck."""
    pays: Dict[Tuple[int, int], float] = {}
    overrides: Dict[Tuple[int, int], float] = {}
    for h in history or []:
        lp = h.get("logical_period")
        if h.get("amount") is None or h.get("is_placeholder") or not lp or "-" not in lp:
            continue
        try:
            key = tuple(map(int, lp.split("-")))
            pays[key] = float(h["amount"])
            if h.get("is_override"):
                overrides[key] = float(h["amount"])
        except (ValueError, TypeError):
            continue
    return pays, overrides


def _previous_pay_is_late(history: list, pay_day: int, today: date) -> bool:
    """La paie du mois dernier peut encore arriver : attendue en fin de mois, elle n'est pas là et le mois a changé.
    L'attente dure autant que la recherche d'une paie (5 jours après le jour prévu, ou la date saisie à la main) et
    suppose une paie connue juste avant. history va du mois en cours au plus ancien."""
    from calendar import monthrange
    if len(history) < 3 or history[1].get("id") or not history[2].get("id"):
        return False
    y, m = map(int, history[1]["logical_period"].split("-"))
    deadline = date(y, m, min(pay_day, monthrange(y, m)[1])) + timedelta(days=5)
    if history[1].get("is_override"):
        try:
            deadline = max(deadline, date.fromisoformat(history[1]["date"][:10]))
        except (ValueError, TypeError):
            pass
    return today <= deadline


# Paie en avance sur la fenêtre habituelle (5 jours autour du jour de paie) : jusqu'où la chercher avant la date où
# elle arrive d'ordinaire, et à partir de quelle part de la paie moyenne (un acompte n'est pas la paie)
EARLY_PAY_DAYS = 7
EARLY_PAY_MIN_SHARE = 0.6


# Versé par l'employeur sans être la paie du mois
_NOT_THE_PAY = re.compile(r"\b(?:PRIMES?|BONUS|13\s*E(?:ME)?|TREIZIEME|INTERESSEMENT|PARTICIPATION|FRAIS|ACOMPTE|AVANCE|REMB\w*)\b", re.IGNORECASE)


def _employer_words(description: Optional[str], places: frozenset = frozenset()) -> set:
    from app.services.recurrence_detector import label_words
    from app.services.smart_label.places import is_place_token
    generic = {"SALAIRE", "SALAIRES", "PAIE", "PAYE", "SAL", "NOTPROVIDED", "NOTPROVIDE", "MOIS", "JANVIER", "FEVRIER", "MARS", "AVRIL",
               "MAI", "JUIN", "JUILLET", "AOUT", "SEPTEMBRE", "OCTOBRE", "NOVEMBRE", "DECEMBRE", "RECU", "RECUE", "FAVEUR",
               "VOTRE", "TIERS", "MOTIF", "INST", "INSTANTANE", "REMUNERATION", "VERSEMENT", "MME", "MLLE", "SARL", "SAS",
               "SASU", "EURL", "FRANCE", "REF"}
    return {w for w in label_words(description)
            if w not in generic and not any(c.isdigit() for c in w) and not is_place_token(w, places)}


def predict_next_paycheck(db: Session):
    """
    Intelligently predict the next pay date and amount.
    Reads base_pay_day from GlobalConfig.
    Checks recent months for large Recettes around that date to refine prediction.
    Also handles user overrides for the current cycle.
    """
    from app.models import GlobalConfig
    from datetime import date, timedelta
    import calendar
    import statistics
    
    today = date.today()
    
    # 1. Get Base Pay Day from the profile of this database (background tasks walk every profile,
    #    the "active" one is only the UI's), falling back to the active profile, then to config
    try:
        from app.database import profile_id_for_session
        from app.profile_manager import get_active_profile, load_profiles_data
        session_pid = profile_id_for_session(db)
        active_prof = next((p for p in load_profiles_data().get("profiles", []) if p.get("id") == session_pid),
                           None) if session_pid else None
        if active_prof is None:
            active_prof = get_active_profile()
    except Exception as e:
        logger.debug(f"Impossible de récupérer le profil actif pour le cycle de paie: {e}")
        active_prof = None

    if active_prof and active_prof.get("pay_cycle_day"):
        base_pay_day = int(active_prof["pay_cycle_day"])
    else:
        conf_day = db.query(GlobalConfig).filter(GlobalConfig.key == "base_pay_day").first()
        try:
            base_pay_day = int(conf_day.value) if conf_day and conf_day.value else 28
        except ValueError:
            base_pay_day = 28

    conf_cat = db.query(GlobalConfig).filter(GlobalConfig.key == "pay_category").first()
    pay_category = conf_cat.value if conf_cat and conf_cat.value else None

    conf_pct = db.query(GlobalConfig).filter(GlobalConfig.key == "pay_threshold_percent").first()
    try:
        pay_threshold_percent = float(conf_pct.value) if conf_pct and conf_pct.value else 30.0
    except ValueError:
        pay_threshold_percent = 30.0

    # Montant net déclaré dans l'assistant : référence de détection tant qu'aucune paie n'est connue (aucune opération
    # n'est créée à partir de lui)
    conf_declared = db.query(GlobalConfig).filter(GlobalConfig.key == "base_pay_amount").first()
    try:
        declared_pay = float(conf_declared.value) if conf_declared and conf_declared.value else 0.0
    except ValueError:
        declared_pay = 0.0

    # 3. Analyze last 12 months history
    historical_amounts = []
    historical_days = []
    history_records = []
    
    current_month_received = False
    
    # Check if manually validated
    val_period = db.query(GlobalConfig).filter(GlobalConfig.key == "last_validated_pay_period").first()
    current_period_str = f"{today.year:04d}-{today.month:02d}"
    if val_period and val_period.value == current_period_str:
        current_month_received = True
        
    override_date_conf = db.query(GlobalConfig).filter(GlobalConfig.key == "override_paycheck_date").first()
    override_amount_conf = db.query(GlobalConfig).filter(GlobalConfig.key == "override_paycheck_amount").first()
    override_period_conf = db.query(GlobalConfig).filter(GlobalConfig.key == "override_paycheck_period").first()

    # PERF: Bulk-load all reconciled income transactions for the past ~14 months
    # instead of querying 13 times individually in the loop below.
    lookback_date = date(today.year if today.month > 1 else today.year - 1,
                         today.month - 1 if today.month > 1 else 12, 1)
    # Go back 14 months to cover the full window
    for _ in range(13):
        if lookback_date.month == 1:
            lookback_date = lookback_date.replace(year=lookback_date.year - 1, month=12)
        else:
            lookback_date = lookback_date.replace(month=lookback_date.month - 1)
    all_incomes = db.query(
        Transaction.id,
        Transaction.amount,
        Transaction.date_operation,
        Transaction.description,
        Transaction.category,
        Transaction.is_salary,
        Transaction.raw_description
    ).filter(
        Transaction.type == "income",
        Transaction.date_operation >= lookback_date,
        Transaction.reconciliation_date.isnot(None)
    ).all()
    
    pay_offsets = []  # écart, en jours, entre chaque paie retrouvée et le jour de paie prévu

    def _early_pay(target_date, until):
        """Paie versée en avance (avant un week-end, un jour férié) : même employeur, montant proche des paies connues,
        pas déjà comptée pour un autre mois, et pas un second versement régulier (déjà vu à cette date le mois d'avant)."""
        if not historical_amounts or not pay_offsets:
            return None
        from app.services.smart_label.places import place_words
        places = place_words(db)
        # Le libellé de la banque d'abord : le nom affiché a pu être deviné d'après une autre opération
        words_of = lambda tx: _employer_words(tx.raw_description or tx.description, places)
        counted = {h["id"] for h in history_records if h.get("id")}
        employers = [words_of(tx) for tx in all_incomes if tx.id in counted]
        least = statistics.mean(historical_amounts) * EARLY_PAY_MIN_SHARE
        since = target_date + timedelta(days=round(statistics.median(pay_offsets)) - EARLY_PAY_DAYS)
        extra = [tx for tx in all_incomes
                 if tx.is_salary is not False and tx.id not in counted and tx.amount >= least and tx.date_operation <= until
                 and any(words_of(tx) & words for words in employers)]
        early = [tx for tx in extra if tx.date_operation >= since
                 and not _NOT_THE_PAY.search(f"{tx.description or ''} {tx.raw_description or ''}")
                 and not any(26 <= (tx.date_operation - other.date_operation).days <= 35 for other in extra)]
        return max(early, key=lambda tx: tx.amount, default=None)

    # Iterate from OLDEST month (12 months ago) to CURRENT month (i=0).
    # This ensures the historical average is established from real paycheck
    # data before we evaluate the current month — preventing low-amount
    # incomes from passing a fallback threshold.
    for i in range(12, -1, -1):
        # Go back i months
        m = today.month - i
        y = today.year
        while m <= 0:
            m += 12
            y -= 1
            
        period_str = f"{y:04d}-{m:02d}"
            
        # Define window: base_pay_day +/- 5 days
        try:
            target_date = date(y, m, base_pay_day)
        except ValueError:
            # Handle Feb 29 etc.
            last_day = calendar.monthrange(y, m)[1]
            target_date = date(y, m, min(base_pay_day, last_day))
            
        window_start = target_date - timedelta(days=5)
        window_end = target_date + timedelta(days=5)
        
        # 1. Search for real reconciled paycheck in the database first
        hist_avg = statistics.mean(historical_amounts) if historical_amounts else (declared_pay if declared_pay > 0 else 1000.0)
        threshold_value = hist_avg * (pay_threshold_percent / 100.0)

        best_income = None
        for tx in all_incomes:
            # Filter out transactions explicitly marked as not salary
            if tx.is_salary is False:
                continue
            
            # Window boundary check (bypassed if explicitly marked as salary for this calendar month)
            is_in_period = (tx.date_operation.year == y and tx.date_operation.month == m)
            is_in_window = (window_start <= tx.date_operation <= window_end)
            if not (is_in_window or (tx.is_salary is True and is_in_period)):
                continue
            
            # Check if marked explicitly as salary, or matches category filter, or exceeds threshold
            is_valid_salary = False
            if tx.is_salary is True:
                is_valid_salary = True
            elif tx.is_salary is False:
                is_valid_salary = False
            elif pay_category:
                # If user configured a specific salary category, strictly require matching category
                if tx.category == pay_category and tx.amount >= threshold_value:
                    is_valid_salary = True
                elif tx.amount >= threshold_value:
                    # Filet de sécurité intelligent : si le libellé correspond au nom d'un employeur
                    # présent dans l'historique récent des salaires validés
                    past_salary_descriptions = {
                        h.get("description", "").strip().lower()
                        for h in history_records
                        if h.get("description") and not h.get("is_override") and not h.get("is_placeholder")
                    }
                    tx_desc_clean = (tx.description or "").strip().lower()
                    if tx_desc_clean and any(p and (p in tx_desc_clean or tx_desc_clean in p) for p in past_salary_descriptions):
                        is_valid_salary = True
            else:
                # No category filter configured: fall back to amount threshold
                if tx.amount >= threshold_value:
                    is_valid_salary = True

            if is_valid_salary:
                if best_income is None or tx.amount > best_income.amount:
                    best_income = tx
                    
        if best_income is None:
            best_income = _early_pay(target_date, window_start - timedelta(days=1))

        # 2. Check if there is an override for THIS specific period
        has_override_for_period = False
        if override_period_conf and override_period_conf.value == period_str:
            if override_date_conf and override_date_conf.value:
                has_override_for_period = True

        # 3. Apply priority logic
        if best_income:
            # Real database transaction takes priority
            if i == 0:
                current_month_received = True
            historical_amounts.append(best_income.amount)
            historical_days.append(best_income.date_operation.day)
            pay_offsets.append((best_income.date_operation - target_date).days)
            history_records.append({
                "id": best_income.id,
                "date": best_income.date_operation.isoformat(),
                "amount": best_income.amount,
                "description": best_income.description,
                "logical_period": period_str
            })
        elif has_override_for_period:
            # Override applies if no real transaction is reconciled yet.
            # An override is an expected / predicted paycheck: it must NOT mark current_month_received = True
            # so the active cycle remains focused on the expected paycheck until a real transaction is reconciled
            # or the user explicitly validates the period via 'last_validated_pay_period'.
            o_date_str = override_date_conf.value
            o_amount = float(override_amount_conf.value) if override_amount_conf and override_amount_conf.value else 0.0
            historical_amounts.append(o_amount)
            
            try:
                historical_days.append(date.fromisoformat(o_date_str).day)
            except (ValueError, TypeError) as e:
                logger.warning(f"Format de date d'override de salaire invalide '{o_date_str}': {e}")
                historical_days.append(base_pay_day)
            except Exception as e:
                logger.error(f"Erreur inattendue lors de l'extraction du jour d'override '{o_date_str}': {e}")
                historical_days.append(base_pay_day)
                
            history_records.append({
                "date": o_date_str,
                "amount": o_amount,
                "description": "",
                "is_override": True,
                "logical_period": period_str
            })
        elif val_period and val_period.value == period_str:
            # The period was validated but no paycheck was found, and no override exists.
            if i == 0:
                current_month_received = True
            historical_amounts.append(0.0)
            historical_days.append(base_pay_day)
            history_records.append({
                "date": target_date.isoformat(),
                "amount": 0.0,
                "description": "Période forcée",
                "is_override": True,
                "logical_period": period_str
            })
        else:
            # No paycheck found, no override, not validated. Append a placeholder.
            history_records.append({
                "date": target_date.isoformat(),
                "amount": None,
                "description": "Aucune paie détectée",
                "is_placeholder": True,
                "logical_period": period_str
            })

    # Jour de paie en début de mois : la paie du mois prochain a pu arriver ces derniers jours. La suivante est alors
    # celle d'après, sinon la même paie serait à la fois encaissée et attendue jusqu'à la fin du mois.
    next_y, next_m = (today.year + 1, 1) if today.month == 12 else (today.year, today.month + 1)
    next_month_received = False
    if current_month_received and any(h.get("id") and h["logical_period"] == current_period_str for h in history_records):
        next_target = date(next_y, next_m, min(base_pay_day, calendar.monthrange(next_y, next_m)[1]))
        already = _early_pay(next_target - timedelta(days=5), today)
        if already:
            next_month_received = True
            historical_amounts.append(already.amount)
            historical_days.append(already.date_operation.day)
            history_records.append({"id": already.id, "date": already.date_operation.isoformat(), "amount": already.amount,
                                    "description": already.description, "logical_period": f"{next_y:04d}-{next_m:02d}"})

    # Reverse so the most recent entry is first (expected by UI pay history modal)
    history_records.reverse()
            
    # 4. Compute Predictions (move up to establish logical period)
    predicted_amount = 0.0
    if historical_amounts:
        predicted_amount = round(statistics.mean(historical_amounts), 2)
    elif declared_pay > 0:
        predicted_amount = round(declared_pay, 2)
        
    predicted_day = base_pay_day
    if historical_days:
        s_days = sorted(historical_days)
        predicted_day = s_days[len(s_days)//2]
        
    # Calculate exact logical period using a loop to support forcing multiple months forward
    logical_y = today.year
    logical_m = today.month
    if not current_month_received and _previous_pay_is_late(history_records, base_pay_day, today):
        logical_y, logical_m = map(int, history_records[1]["logical_period"].split("-"))
    
    while True:
        current_period_str = f"{logical_y:04d}-{logical_m:02d}"
        is_val = bool(val_period and val_period.value >= current_period_str)
        
        if is_val:
            logical_m += 1
            if logical_m > 12:
                logical_m = 1
                logical_y += 1
            continue
        elif ((logical_y == today.year and logical_m == today.month and current_month_received)
              or ((logical_y, logical_m) == (next_y, next_m) and next_month_received)):
            logical_m += 1
            if logical_m > 12:
                logical_m = 1
                logical_y += 1
            continue
        else:
            break
    if not any(h.get("id") or h.get("is_override") for h in history_records):
        # Aucune paie connue : rien ne peut être en retard. Le jour prévu ce mois-ci est passé, la prochaine est au mois suivant
        due = date(logical_y, logical_m, min(predicted_day, calendar.monthrange(logical_y, logical_m)[1]))
        if due < today:
            logical_y, logical_m = next_y, next_m
            
    logical_period_str = f"{logical_y:04d}-{logical_m:02d}"
    
    # 2. Check for Manual Overrides (if the user manually corrected this month's prediction)
    # We do this after collecting history so the modal can still show history even if overridden
    override_date_conf = db.query(GlobalConfig).filter(GlobalConfig.key == "override_paycheck_date").first()
    override_amount_conf = db.query(GlobalConfig).filter(GlobalConfig.key == "override_paycheck_amount").first()
    override_period_conf = db.query(GlobalConfig).filter(GlobalConfig.key == "override_paycheck_period").first()
    
    if override_date_conf and override_date_conf.value:
        try:
            o_date = date.fromisoformat(override_date_conf.value)
            is_valid_override = False
            if override_period_conf and override_period_conf.value:
                if override_period_conf.value == logical_period_str:
                    is_valid_override = True
            else:
                if o_date >= today - timedelta(days=15):
                    non_override_dates = [date.fromisoformat(h["date"]) for h in history_records if not h.get("is_override")]
                    if not non_override_dates or o_date > max(non_override_dates):
                        is_valid_override = True
                    
            if is_valid_override:
                o_amount = float(override_amount_conf.value) if override_amount_conf and override_amount_conf.value else 0.0
                # Add override as first entry in history for traceability if not already added
                already_added = any(h.get("logical_period") == logical_period_str for h in history_records)
                if not already_added:
                    history_records.insert(0, {
                        "date": o_date.isoformat(),
                        "amount": o_amount,
                        "description": "",
                        "is_override": True,
                        "logical_period": logical_period_str
                    })
                # Check if period is also validated (for widget state)
                is_period_validated = bool(val_period and val_period.value >= logical_period_str)
                val_date = db.query(GlobalConfig).filter(GlobalConfig.key == "last_validated_pay_date").first()
                validated_date = val_date.value if val_date else None
                return {
                    "date": o_date,
                    "amount": o_amount,
                    "expected_amount": o_amount,
                    "is_override": True,
                    "is_period_validated": is_period_validated,
                    "validated_pay_date": validated_date,
                    "history": history_records,
                    "logical_period": logical_period_str
                }
        except (ValueError, TypeError) as e:
            logger.warning(f"Configuration d'override de salaire invalide: {e}")
        except Exception as e:
            logger.error(f"Erreur inattendue lors de l'application de l'override de salaire: {e}", exc_info=True)
            
    try:
        next_pay_date = date(logical_y, logical_m, predicted_day)
    except ValueError:
        last_day = calendar.monthrange(logical_y, logical_m)[1]
        next_pay_date = date(logical_y, logical_m, last_day)
        
    # Check if manually validated for return metadata
    val_period = db.query(GlobalConfig).filter(GlobalConfig.key == "last_validated_pay_period").first()
    current_period_str = f"{today.year:04d}-{today.month:02d}"
    is_period_validated = bool(val_period and val_period.value >= current_period_str)
    
    val_date = db.query(GlobalConfig).filter(GlobalConfig.key == "last_validated_pay_date").first()
    validated_date = val_date.value if val_date else None

    # Montant affiché et projeté : la règle saisonnière commune (amount reste la moyenne, seuil de détection des paies)
    pays, overrides = pays_from_history(history_records)
    expected_amount = round(expected_pay(pays, overrides, logical_y, logical_m, predicted_amount), 2) if predicted_amount > 0 else 0.0
    return {
        "date": next_pay_date,
        "amount": predicted_amount,
        "expected_amount": expected_amount,
        "is_override": False,
        "is_period_validated": is_period_validated,
        "validated_pay_date": validated_date,
        "history": history_records,
        "logical_period": logical_period_str
    }


def calculate_rhythm_averages(
    db: Session,
    lookback: str = "6m",
    account_id: Optional[int] = None,
    sensitivity: int = 2,
    account_ids: Optional[List[int]] = None,
    date_start: Optional[date] = None,
    date_end: Optional[date] = None,
) -> Dict[str, Any]:
    """
    Calcule les moyennes et le rythme financier historiques (revenus, charges fixes, dépenses variables et cadence propre).
    Reproduit fidèlement les métriques de cadence pour le Cockpit et la vue d'ensemble avec filtrage statistique des pics (IQR/Winsorisation).
    Permet une lecture instantanée côté serveur (<100ms et <1ms avec cache) sans forcer le client à rapatrier l'historique complet.
    account_ids / date_start / date_end (Synthèse) : plusieurs comptes et une période explicite, à la place de
    account_id / lookback. Ce qui circule entre deux comptes suivis ne compte ni en entrée ni en sortie.
    Ce qui part d'un compte suivi vers un autre compte du profil se lit comme dans le simulateur : charge fixe si
    c'est un compte de prêt (l'échéance), sinon simple virement entre ses comptes, qui n'est pas une dépense.
    """
    today = date.today()
    ids = set(account_ids) if account_ids else ({account_id} if account_id else None)
    end_date = min(date_end, today) if date_end else today

    start_date = None
    nb_days = 180  # défaut 6m
    if lookback == "1w":
        start_date = today - timedelta(days=7)
        nb_days = 7
    elif lookback == "1m":
        start_date = today - timedelta(days=30)
        nb_days = 30
    elif lookback == "3m":
        start_date = today - timedelta(days=90)
        nb_days = 90
    elif lookback == "6m":
        start_date = today - timedelta(days=180)
        nb_days = 180
    elif lookback == "12m":
        start_date = today - timedelta(days=365)
        nb_days = 365
    elif lookback == "all":
        start_date = date(1900, 1, 1)
    if date_start:
        start_date = date_start
        nb_days = max(1, (end_date - date_start).days + 1)

    query = db.query(
        Transaction.date_operation,
        Transaction.type,
        Transaction.amount,
        Transaction.from_account_id,
        Transaction.to_account_id,
        Transaction.is_skipped
    ).filter(
        (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
        Transaction.date_operation <= end_date
    )

    if start_date:
        query = query.filter(Transaction.date_operation >= start_date)

    if ids:
        query = query.filter(
            Transaction.from_account_id.in_(ids) | Transaction.to_account_id.in_(ids)
        )

    rows = query.order_by(Transaction.date_operation.asc()).all()
    loan_ids = {a.id for a in db.query(Account.id).filter(Account.type == "Prêt / Emprunt").all()}

    total_income = 0.0
    total_fixed = 0.0
    total_var = 0.0
    var_amounts = []
    earliest_date = None

    for tx_date, tx_type, tx_amount, from_id, to_id, is_skipped in rows:
        if is_skipped:
            continue
        if not tx_date:
            continue

        from_match = (from_id in ids) if ids else False
        to_match = (to_id in ids) if ids else False

        if ids and not from_match and not to_match:
            continue

        # Vue globale : un virement entre deux comptes n'est ni une recette ni une dépense, sauf l'échéance versée au
        # compte du prêt, charge fixe comme pour le simulateur et pour un compte choisi
        loan_instalment = bool(to_id in loan_ids and from_id and from_id not in loan_ids)
        if not ids and (from_id and to_id) and not loan_instalment:
            continue

        if not earliest_date or tx_date < earliest_date:
            earliest_date = tx_date

        amt = abs(float(tx_amount or 0.0))

        if ids:
            if from_match and to_match:
                continue
            elif to_match:
                if from_id:
                    continue  # Virement venu d'un autre compte du profil : pas une recette
                total_income += amt
            elif from_match:
                if to_id and to_id not in loan_ids:
                    continue  # Virement vers un autre compte du profil : pas une dépense
                if tx_type == "expense_fixed" or (to_id and tx_type != "expense_var"):
                    total_fixed += amt
                else:
                    total_var += amt
                    var_amounts.append(amt)
        else:
            if tx_type == "income":
                total_income += amt
            elif tx_type == "expense_fixed" or (loan_instalment and tx_type != "expense_var"):
                total_fixed += amt
            elif tx_type == "expense_var":
                total_var += amt
                var_amounts.append(amt)
            elif tx_type != "transfer":
                total_var += amt
                var_amounts.append(amt)

    if lookback == "all" and not date_start:
        if earliest_date:
            diff_days = (today - earliest_date).days
            nb_days = max(diff_days + 1, 1)
        else:
            nb_days = 30
    else:
        # Historique plus court que la période : diviser par les jours réellement couverts, sinon un premier relevé
        # de 34 jours étalé sur 180 donnait une moyenne cinq fois trop basse (et une « surconsommation » de +500 %)
        first_query = db.query(func.min(Transaction.date_operation)).filter(
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
            Transaction.date_operation <= end_date
        )
        if ids:
            first_query = first_query.filter(
                Transaction.from_account_id.in_(ids) | Transaction.to_account_id.in_(ids)
            )
        first_date = first_query.scalar()
        if first_date:
            nb_days = max(1, min(nb_days, (end_date - first_date).days + 1))

    sensitivity_map = {
        1: (1.5, 100.0),
        2: (2.0, 150.0),
        3: (2.5, 200.0),
        4: (3.5, 500.0),
        5: (999.0, 999999.0),
    }
    mult_factor, min_thresh = sensitivity_map.get(sensitivity, (2.0, 150.0))

    if sensitivity < 5 and len(var_amounts) >= 3:
        sorted_vals = sorted(var_amounts)
        mid = len(sorted_vals) // 2
        med = (sorted_vals[mid - 1] + sorted_vals[mid]) / 2.0 if len(sorted_vals) % 2 == 0 else float(sorted_vals[mid])
        if med > 0:
            threshold = max(mult_factor * med, min_thresh)
            total_var_clean = sum(min(v, threshold) for v in var_amounts)
        else:
            total_var_clean = sum(var_amounts)
    else:
        total_var_clean = sum(var_amounts)

    daily_income = total_income / nb_days if nb_days > 0 else 0.0
    daily_fixed = total_fixed / nb_days if nb_days > 0 else 0.0
    daily_var = total_var / nb_days if nb_days > 0 else 0.0
    daily_var_clean = total_var_clean / nb_days if nb_days > 0 else daily_var
    days_in_month = 365.25 / 12.0

    return {
        "income": round(daily_income * days_in_month, 2),
        "fixed": round(daily_fixed * days_in_month, 2),
        "variable": round(daily_var * days_in_month, 2),
        "dailyIncome": round(daily_income, 2),
        "dailyFixed": round(daily_fixed, 2),
        "dailyVar": round(daily_var, 2),
        "dailyVarClean": round(daily_var_clean, 2),
        "nbDays": nb_days,
        "lookback": lookback,
        "account_id": account_id
    }

