"""Solde de départ d'un compte à son premier relevé.

Un compte créé depuis la banque reçoit son solde du jour comme solde de départ. Son premier relevé importe ensuite le
mois d'historique que ce solde contenait déjà : les opérations comptaient deux fois et le solde pointé s'écartait du
solde de la banque. Au premier relevé d'un compte (aucune opération pointée avant lui), le solde de départ est donc
recalé pour que le solde pointé égale celui de la banque, comme le fait déjà la validation du Sas.

Un virement que l'autre compte a confirmé avant ce premier relevé n'est pas un historique : sans cela, le mois importé
comptait deux fois dès qu'un virement vers le nouveau compte avait été pointé.
"""
import json
import logging
from datetime import date, timedelta
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

from sqlalchemy import and_
from sqlalchemy.orm import Session

from app.models import Account, GlobalConfig, Transaction, bank_line_account, bank_line_accounts
from app.services import reconciliation_tolerances as tol
from app.services.history_service import record_action, snapshot_entity

logger = logging.getLogger(__name__)

_WAITING_KEY = "opening_balance_waiting_lines"


def _own_lines(db: Session, tx: Transaction, acc_id: int, owners: dict) -> Optional[Set[str]]:
    """Lignes passées de ce compte (pas les annonces) retenues par un virement entre deux comptes. None si une ligne de l'autre compte ne suffit
    pas à expliquer son pointage : pointé à la main, importé d'un fichier, ligne d'origine inconnue."""
    lines = [line for line in (tx.csv_id, tx.mirror_csv_id) if line]
    if tx.from_account_id is None or tx.to_account_id is None or not lines:
        return None
    held = {line: bank_line_account(db, line, owners) for line in lines}
    if None in held.values():
        return None
    return {line for line, owner in held.items() if owner == acc_id and not line.startswith("woob_coming_")}


def accounts_without_bank_history(db: Session, account_ids: Iterable[int], in_statement: Optional[Set[str]] = None) -> Set[int]:
    """Comptes sans aucune opération passée à la banque : leur prochain relevé est le premier. Avec `in_statement` (lignes du
    relevé en cours), les virements que seuls l'autre compte ou ce relevé ont confirmés ne comptent pas."""
    first = set()
    owners = bank_line_accounts(db) if in_statement is not None else {}
    for acc_id in {a for a in account_ids if a}:
        pointed = db.query(Transaction).filter(
            # Passée à la banque, même dépointée depuis par l'utilisateur
            Transaction.reconciliation_date.isnot(None) | and_(Transaction.csv_id.like("woob_%"), ~Transaction.csv_id.like("woob_coming_%")),
            Transaction.is_skipped.isnot(True), Transaction.not_refused_cross_profile(),  # rien n'est passé
            (Transaction.from_account_id == acc_id) | (Transaction.to_account_id == acc_id),
        )
        ordinary = pointed.filter(Transaction.from_account_id.is_(None) | Transaction.to_account_id.is_(None))
        has_history = (pointed if in_statement is None else ordinary).first() is not None
        if not has_history and in_statement is not None:
            own = (_own_lines(db, tx, acc_id, owners) for tx in pointed.yield_per(200))
            has_history = any(lines is None or lines - in_statement for lines in own)
        if not has_history:
            first.add(acc_id)
    return first


def first_statement_accounts(db: Session, preview_accounts: List[Dict[str, Any]]) -> Set[int]:
    """Comptes de ce relevé dont c'est le premier : vus sans historique à sa lecture (`first_statement`), et toujours
    sans autre opération que celles de ce relevé. Un compte dont la banque ne donne que le solde (prêt, plan d'épargne)
    n'y est jamais : rien ne dirait si ce solde contient déjà un virement."""
    flagged = [acc.get("account_id") for acc in preview_accounts if acc.get("first_statement")
               and any(not tx.get("is_coming") for tx in acc.get("transactions") or [])]
    lines = {tx.get("csv_id") for acc in preview_accounts for tx in acc.get("transactions") or []}
    return accounts_without_bank_history(db, flagged, in_statement=lines) if flagged else set()


def _past_lines(db: Session, acc: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Lignes passées de ce relevé, sans celles que l'utilisateur a écartées (un nouveau relevé ne le sait pas encore)."""
    from app.services.bank_sync.pending_store import get_dismissed_transactions
    dismissed = get_dismissed_transactions(db)
    return [tx for tx in acc.get("transactions") or [] if tx.get("csv_id") not in dismissed
            and not (tx.get("is_coming") or tx.get("is_dismissed") or tx.get("is_auto_dismissed"))]


def accounts_to_align(db: Session, preview_accounts: List[Dict[str, Any]], sent: Set[int]) -> Set[int]:
    """Comptes à recaler quand l'utilisateur enregistre ces lignes : ceux qui en reçoivent une, et ceux qui n'ont plus
    rien à enregistrer. Les autres gardent leur solde tant que leur propre historique attend."""
    asked = {acc.get("account_id") for acc in preview_accounts for tx in _past_lines(db, acc) if not tx.get("matched_db_id")}
    return {acc_id for acc_id in first_statement_accounts(db, preview_accounts) if acc_id in sent or acc_id not in asked}


def _gap_with_the_bank(db: Session, acc_id: int, lines: List[Dict[str, Any]], owners: dict) -> Tuple[float, Dict[str, float]]:
    """Écart normal entre le solde pointé et celui de la banque, à la fin de ce relevé :
    - en plus, les virements récents que l'autre compte a passés et que ce relevé ne montre pas encore ;
    - en moins, les lignes du relevé que rien ne compte encore (à enregistrer par l'utilisateur, ou reconnues dans un
      virement qui n'est lui-même qu'annoncé). Une ligne écartée ne comptera jamais.
    Renvoie aussi ces lignes en attente."""
    if not lines:  # la banque ne montre que le solde : il fait foi tel quel, rien ne dit qu'un virement y manque
        return 0.0, {}
    matched = {tx.get("matched_db_id") for tx in lines} - {None}
    pointed = [tx for tx in db.query(Transaction).filter(Transaction.id.in_(matched)) if tx.settled]
    settled = {tx.id: _own_lines(db, tx, acc_id, owners) for tx in pointed}
    # Reconnue dans une opération pointée sur un autre compte seulement (l'autre côté d'un virement, pas encore relié) :
    # rien ne compte encore cette ligne ici
    elsewhere = {tx.id for tx in pointed if acc_id not in (tx.from_account_id, tx.to_account_id)}
    csv_ids = {tx.get("csv_id") for tx in lines} - {None}
    carried = Transaction.carried_lines(db, Transaction.carries_line(*csv_ids), Transaction.reconciliation_date.isnot(None),
                                        Transaction.is_skipped.isnot(True)) if csv_ids else set()
    waiting = {tx.get("csv_id"): float(tx.get("raw_amount") or 0) for tx in lines
               if tx.get("csv_id") not in carried
               # Un virement qui retient déjà une autre ligne de ce compte ne compte pas celle-ci
               and (tx.get("matched_db_id") not in settled or settled[tx.get("matched_db_id")]
                    or tx.get("matched_db_id") in elsewhere)}
    gap = -sum(waiting.values())
    for tx in db.query(Transaction).filter(
            Transaction.reconciliation_date.isnot(None), Transaction.is_skipped.isnot(True),
            Transaction.date_operation >= date.today() - timedelta(days=tol.TRANSFER_DAYS),
            (Transaction.from_account_id == acc_id) | (Transaction.to_account_id == acc_id)):
        if tx.id not in settled and _own_lines(db, tx, acc_id, owners) == set():
            gap += tx.amount if tx.to_account_id == acc_id else -tx.amount
    return gap, waiting


def _waiting_lines(db: Session) -> Dict[str, Dict[str, Any]]:
    """{compte: {"opening": solde de départ posé par le recalage, "lines": {ligne à enregistrer: montant}}}"""
    cfg = db.query(GlobalConfig).filter(GlobalConfig.key == _WAITING_KEY).first()
    return json.loads(cfg.value) if cfg and cfg.value else {}


def _remember_waiting_lines(db: Session, acc: Account, lines: Dict[str, float]) -> None:
    known = _waiting_lines(db)
    if not lines and str(acc.id) not in known:
        return
    known[str(acc.id)] = {"opening": acc.initial_balance, "lines": lines}
    cfg = db.query(GlobalConfig).filter(GlobalConfig.key == _WAITING_KEY).first()
    if not cfg:
        cfg = GlobalConfig(key=_WAITING_KEY)
        db.add(cfg)
    cfg.value = json.dumps(known)


def _move_opening_balance(db: Session, acc: Account, delta: float) -> None:
    before = snapshot_entity(acc)
    acc.initial_balance = round((acc.initial_balance or 0.0) + delta, 2)
    record_action(db, "account", acc.id, "UPDATE", before, snapshot_entity(acc), user_name="Automatisme (Solde de départ)")


def waiting_line_dismissed(db: Session, csv_id: str, dismissed: bool = True) -> None:
    """Le recalage comptait sur cette ligne du premier relevé, encore à enregistrer. L'utilisateur l'écarte (ou la
    reprend) : elle entre dans le solde de départ (ou en ressort), et le solde pointé égale toujours la banque. Un solde
    de départ changé depuis (corrigé par l'utilisateur, recalage annulé) n'est plus touché."""
    for acc_id, known in _waiting_lines(db).items():
        lines = known["lines"]
        acc = db.query(Account).filter(Account.id == int(acc_id)).first() if csv_id in lines else None
        if acc and abs((acc.initial_balance or 0.0) - (known["opening"] or 0.0)) < 0.005 \
                and not Transaction.carried_lines(db, Transaction.carries_line(csv_id)):
            _move_opening_balance(db, acc, lines[csv_id] if dismissed else -lines[csv_id])
            _remember_waiting_lines(db, acc, lines)


def settle_old_twins(db: Session, preview_accounts: List[Dict[str, Any]], first_ids: Set[int]) -> int:
    """Deux achats identiques le même jour ne comptaient que pour un avant la version 1.23.7. Le second, lu maintenant, était
    déjà dans le solde de départ s'il datait du premier relevé : le compter à son tour écarte le solde pointé de celui de
    la banque, d'exactement son montant. Il en ressort. Un achat vraiment oublié, lui, comble l'écart : rien ne bouge."""
    from app.services.finance_engine import calculate_balances
    settled = 0
    for acc_data in preview_accounts:
        acc_id, bank_balance = acc_data.get("account_id"), acc_data.get("bank_balance")
        twins = [tx for tx in acc_data.get("transactions") or [] if tx.get("same_day_twin") and not tx.get("already_reconciled")]
        if not twins or not acc_id or acc_id in first_ids or bank_balance is None:
            continue
        db.flush()
        counted = Transaction.carried_lines(db, Transaction.carries_line(*[tx["csv_id"] for tx in twins]),
                                            Transaction.reconciliation_date.isnot(None), Transaction.is_skipped.isnot(True))
        twins = sorted((tx for tx in twins if tx["csv_id"] in counted), key=lambda tx: str(tx["date_operation"]))
        acc = db.query(Account).filter(Account.id == acc_id).first() if twins else None
        if not acc:
            continue
        gap, _waiting = _gap_with_the_bank(db, acc_id, _past_lines(db, acc_data), bank_line_accounts(db))
        delta = round(float(bank_balance) + gap - calculate_balances(db, only_reconciled=True).get(acc_id, 0.0), 2)
        # Les plus anciens d'abord : ce sont eux que le premier relevé contenait
        if delta and any(abs(delta + sum(float(tx["raw_amount"]) for tx in twins[:n])) < 0.005 for n in range(1, len(twins) + 1)):
            _move_opening_balance(db, acc, delta)
            settled += 1
            logger.info(f"[BankSync] '{acc.name}' : achats identiques déjà contenus dans le solde de départ, qui passe à {acc.initial_balance:.2f} €")
    return settled


def align_opening_balances(db: Session, preview_accounts: List[Dict[str, Any]], first_ids: Set[int]) -> int:
    """Recale le solde de départ des comptes à leur premier relevé. Renvoie le nombre de comptes recalés."""
    if not first_ids:
        return 0
    from app.services.finance_engine import calculate_balances

    db.flush()
    balances = calculate_balances(db, only_reconciled=True)
    owners = bank_line_accounts(db)
    fixed = 0
    for acc_data in preview_accounts:
        acc_id = acc_data.get("account_id")
        bank_balance = acc_data.get("bank_balance")
        if acc_id not in first_ids or bank_balance is None:
            continue
        acc = db.query(Account).filter(Account.id == acc_id).first()
        if not acc:
            continue
        gap, waiting = _gap_with_the_bank(db, acc_id, _past_lines(db, acc_data), owners)
        target = float(bank_balance) + gap
        delta = round(target - balances.get(acc_id, acc.initial_balance or 0.0), 2)
        if abs(delta) >= 0.01:
            _move_opening_balance(db, acc, delta)
        # Les lignes déjà écartées aussi : reprises plus tard, elles ressortiront du solde de départ
        past = {tx.get("csv_id") for tx in _past_lines(db, acc_data)}
        ignored = {tx["csv_id"]: float(tx.get("raw_amount") or 0) for tx in acc_data.get("transactions") or []
                   if tx.get("csv_id") and tx["csv_id"] not in past and not (tx.get("is_coming") or tx.get("is_auto_dismissed"))}
        _remember_waiting_lines(db, acc, {**waiting, **ignored})
        if abs(delta) < 0.01:
            continue
        fixed += 1
        logger.info(f"[AutoPilot] Premier relevé de '{acc.name}' : solde de départ recalé à {acc.initial_balance:.2f} € "
                    f"pour égaler la banque ({float(bank_balance):.2f} €)")
    return fixed
