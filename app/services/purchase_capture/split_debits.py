"""Achat créé depuis une capture, puis débité en plusieurs fois (un débit par vendeur ou par colis).

La capture donne le prix de chaque article. Quand des débits de la même boutique sont exactement ces articles,
répartis d'une seule façon possible, chaque débit prend le nom de ses articles et la catégorie de l'achat, et l'achat
prévu disparaît : sans cela il resterait compté en plus de ses débits. Un débit ne sert qu'à un seul achat, et
après « Annuler » ces débits-là ne sont plus jamais repris.
"""
import json
import logging
from collections import Counter
from datetime import date, timedelta
from typing import Dict, Iterable, Iterator, List, Optional, Set, Tuple

from sqlalchemy.orm import Session

from app.models import ActionHistory, Category, ChatMessage, Transaction
from app.services.purchase_capture.content import PURCHASE_BLOCK_RE
from app.services.purchase_capture.creation import PAYMENT_DELAY_DAYS, _CREATED_RE
from app.services.purchase_capture.matcher import (DAYS_BEFORE, EXPENSE_TYPES, _fold, _shop_tokens, already_noted,
                                                   purchase_label)
from app.services.smart_label.operation_names import _NOT_A_MERCHANT, USER_CONFIDENCE
from app.services.smart_label.normalization import _GENERIC_TOKENS
from app.services.smart_label.places import _words

logger = logging.getLogger(__name__)

SPLIT_USER = "Automatisme (Achat en plusieurs débits)"
# Au-delà, trop de répartitions possibles pour qu'une seule soit une preuve
MAX_ITEMS = 6
# Un achat prévu plus ancien n'attend plus son débit
LOOKBACK_DAYS = 60
_EXPENSE_KINDS = ("expense_var", "expense_fixed")
# Ce que l'automatisme change sur un débit, et rien d'autre : « Annuler » ne touche pas à ce que la banque a fait
# du débit entre-temps (ligne confirmée, pointage, montant)
# Mots d'un libellé de banque qui ne disent rien de la boutique
_NOT_A_SHOP = _NOT_A_MERCHANT | {"DEBIT", "DÉBIT", "DIFFERE", "DIFFÉRÉ", "PAR"}
# Un retrait, un virement, un prélèvement ou un chèque n'est pas le paiement d'une commande
_NOT_A_PURCHASE = {"retrait", "dab", "gab", "especes", "virement", "vir", "prlv", "prelevement", "cheque", "wero"}
_CHANGED = ("description", "raw_description", "category", "type", "attachments", "comment", "budget_id")


def _cents(value) -> Optional[int]:
    try:
        return round(float(str(value).replace(",", ".")) * 100)
    except (TypeError, ValueError, OverflowError):
        return None


def _card_of(db: Session, tx: Transaction) -> Optional[Tuple[ChatMessage, int, dict]]:
    """La carte d'achat (message, rang, contenu) qui a créé cette opération."""
    rows = db.query(ChatMessage).filter(ChatMessage.applied_actions.like(f'%created_%_{tx.id}"%')).all()
    for message in rows:
        for action in json.loads(message.applied_actions or "[]"):
            found = _CREATED_RE.match(str(action))
            if not found or int(found.group(2)) != tx.id:
                continue
            block = PURCHASE_BLOCK_RE.search(message.content or "")
            try:
                cards = json.loads(block.group(1)).get("cards") or [] if block else []
            except (ValueError, AttributeError):
                cards = []
            index = int(found.group(1))
            if 0 <= index < len(cards) and isinstance(cards[index], dict):
                return message, index, cards[index]
    return None


def _partitions(items: List[int]) -> Iterator[List[List[int]]]:
    """Toutes les façons de répartir ces articles (leurs rangs) en groupes."""
    if not items:
        yield []
        return
    first, rest = items[0], items[1:]
    for smaller in _partitions(rest):
        for i, group in enumerate(smaller):
            yield smaller[:i] + [[first] + group] + smaller[i + 1:]
        yield [[first]] + smaller


def _merchant_words(tx: Transaction) -> Set[str]:
    """Mots de la boutique dans le libellé de la banque, sans le moyen de paiement ni les numéros."""
    raw = tx.raw_description or tx.description or ""
    if _NOT_A_PURCHASE & set("".join(c if c.isalnum() else " " for c in _fold(raw)).split()):
        return set()
    return {word for word in _words(raw) - _GENERIC_TOKENS - _NOT_A_SHOP if word.isalpha()}


def _same_shop(debits: List[Transaction], shop: str) -> bool:
    """Une commande est débitée par une seule boutique : les libellés de la banque la nomment tous de la même façon
    (le plus court tient dans les autres, jusqu'aux initiales : deux enseignes d'une même ville ne passent pas), et
    portent le nom lu sur la capture quand il y en a un."""
    words = sorted((_merchant_words(tx) for tx in debits), key=len)
    if not any(len(word) >= 3 for word in words[0]) or any(not words[0] <= other for other in words[1:]):
        return False
    tokens = _shop_tokens(shop)
    return not tokens or all(any(token in _fold(f"{tx.raw_description or ''} {tx.description or ''}") for token in tokens)
                             for tx in debits)


def _used_debits(db: Session) -> Set[int]:
    """Débits déjà attribués à un achat par cet automatisme. Ils ne servent à aucun autre, même après « Annuler » :
    l'utilisateur a dit que ces débits-là n'étaient pas cet achat."""
    return {entity_id for (entity_id,) in db.query(ActionHistory.entity_id).filter(
        ActionHistory.entity_type == "transaction", ActionHistory.action_type == "UPDATE",
        ActionHistory.user_name == SPLIT_USER)}


def _debits(db: Session, purchase: Transaction, used: Set[int]) -> List[Transaction]:
    """Débits venus de la banque autour de l'achat, sur son compte, que personne n'a nommés ni validés, et qui ne
    sont pas déjà ceux d'un autre achat."""
    start = purchase.date_operation - timedelta(days=DAYS_BEFORE)
    end = purchase.date_operation + timedelta(days=PAYMENT_DELAY_DAYS)
    rows = (db.query(Transaction)
            .filter(Transaction.from_account_id == purchase.from_account_id, Transaction.to_account_id.is_(None),
                    Transaction.type.in_(EXPENSE_TYPES), Transaction.csv_id.isnot(None),
                    Transaction.recurrence_id.is_(None), Transaction.id != purchase.id,
                    Transaction.date_operation >= start, Transaction.date_operation <= end,
                    Transaction.created_by.like("Automatisme (%"))
            .order_by(Transaction.date_operation, Transaction.id).all())
    return [tx for tx in rows if tx.id not in used and not tx.modified_by and not tx.is_skipped
            and (tx.confidence_score or 0) < USER_CONFIDENCE]


def _split(purchase: Transaction, card: dict, debits: List[Transaction]) -> Optional[List[Tuple[Transaction, List[dict]]]]:
    """(débit, ses articles) pour chaque débit, si une seule répartition des articles donne les débits de la banque."""
    items = card.get("items") or []
    if not 2 <= len(items) <= MAX_ITEMS or any(not isinstance(item, dict) or not str(item.get("label") or "").strip()
                                               for item in items):
        return None
    prices = [_cents(item.get("price")) for item in items]
    total = _cents(purchase.amount)
    if None in prices or min(prices) <= 0 or sum(prices) != total:
        return None
    by_amount: Dict[int, List[Transaction]] = {}
    for tx in debits:
        if not already_noted(tx, items):
            by_amount.setdefault(_cents(tx.amount), []).append(tx)
    if total in by_amount:          # débité en une fois : c'est le rapprochement habituel qui s'en occupe
        return None
    # Chaque répartition possible : pour chaque montant débité, le nom des articles qu'il porterait
    ways: Dict[Tuple[Tuple[int, str], ...], List[List[int]]] = {}
    for groups in _partitions(list(range(len(items)))):
        if len(groups) < 2:
            continue
        sums = [sum(prices[i] for i in group) for group in groups]
        if all(len(by_amount.get(amount, ())) >= count for amount, count in Counter(sums).items()):
            named = sorted((amount, purchase_label("", [items[i] for i in group])) for amount, group in zip(sums, groups))
            ways.setdefault(tuple(named), groups)
    if len(ways) != 1:              # aucune, ou plusieurs : rien ne dit quel débit porte quels articles
        return None
    (named, groups), = ways.items()
    counts = Counter(amount for amount, _ in named)
    # Un débit de trop à l'un de ces montants : impossible de dire lequel est l'achat
    if any(len(by_amount[amount]) != count for amount, count in counts.items()):
        return None
    # Deux débits du même montant pour des articles différents : impossible de dire lequel porte quoi
    if len(set(named)) != len(counts):
        return None
    if not _same_shop([tx for amount in counts for tx in by_amount[amount]], card.get("shop") or ""):
        return None
    left = {amount: list(rows) for amount, rows in by_amount.items()}
    return [(left[sum(prices[i] for i in group)].pop(0), [items[i] for i in group]) for group in groups]


def _settle(db: Session, purchase: Transaction, message: ChatMessage, index: int, card: dict,
            pairs: List[Tuple[Transaction, List[dict]]]) -> None:
    from app.services.history_service import action_group, record_action, snapshot_entity

    category = db.query(Category).filter(Category.name == purchase.category).first() if purchase.category else None
    # Sans boutique lue sur la capture, le nom déjà donné au débit reste devant les articles : c'est lui qui nomme
    # les prochains débits de cette boutique, pas les articles de cet achat
    labels = [purchase_label(card.get("shop") or debit.description or "", items) for debit, items in pairs]
    with action_group():
        for (debit, _), label in zip(pairs, labels):
            before = {field: getattr(debit, field) for field in _CHANGED}
            if not debit.raw_description:
                debit.raw_description = debit.description
            debit.description = label
            if category:
                debit.category = category.name
                if category.type in _EXPENSE_KINDS and debit.type in _EXPENSE_KINDS:
                    debit.type = category.type
            paths = [p for p in (debit.attachments or "").split(",") if p]
            for path in (purchase.attachments or "").split(","):
                if path and path not in paths:
                    paths.append(path)
            debit.attachments = ",".join(paths) or None
            if purchase.comment and not debit.comment:
                debit.comment = purchase.comment
            if purchase.budget_id and not debit.budget_id:
                debit.budget_id = purchase.budget_id
            db.flush()
            record_action(db, "transaction", debit.id, "UPDATE", before,
                          {field: getattr(debit, field) for field in _CHANGED}, user_name=SPLIT_USER)
        record_action(db, "transaction", purchase.id, "DELETE", snapshot_entity(purchase), None, user_name=SPLIT_USER)
        # La carte reste « créée » : elle désigne maintenant le premier débit (l'ancienne marque revit avec « Annuler »)
        applied = json.loads(message.applied_actions or "[]")
        mark = f"created_{index}_{pairs[0][0].id}"
        if mark not in applied:
            message.applied_actions = json.dumps(applied + [mark])
        logger.info(f"[Captures] Achat prévu {purchase.id} débité en {len(pairs)} fois : "
                    f"débits {[debit.id for debit, _ in pairs]} nommés, achat prévu retiré")
        db.delete(purchase)
        db.flush()


def settle_split_purchases(db: Session, account_ids: Iterable[Optional[int]], today: Optional[date] = None) -> int:
    """Achats prévus de ces comptes, créés depuis une capture, que la banque a débités article par article : chaque
    débit prend le nom de ses articles et la catégorie de l'achat, l'achat prévu est supprimé. Rend leur nombre.
    Une seule annulation défait l'ensemble d'un achat."""
    ids = {account_id for account_id in account_ids if account_id}
    if not ids:
        return 0
    today = today or date.today()
    purchases = (db.query(Transaction)
                 .filter(Transaction.from_account_id.in_(ids), Transaction.to_account_id.is_(None),
                         Transaction.type.in_(EXPENSE_TYPES), Transaction.csv_id.is_(None),
                         Transaction.mirror_csv_id.is_(None), Transaction.reconciliation_date.is_(None),
                         Transaction.recurrence_id.is_(None),
                         Transaction.date_operation >= today - timedelta(days=LOOKBACK_DAYS))
                 .order_by(Transaction.date_operation, Transaction.id).all())
    used = None
    done = 0
    for purchase in purchases:
        if purchase.is_skipped:
            continue
        try:
            found = _card_of(db, purchase)
            if not found:
                continue
            if used is None:
                used = _used_debits(db)
            pairs = _split(purchase, found[2], _debits(db, purchase, used))
            if not pairs:
                continue
            db.flush()
            with db.begin_nested():     # tout ou rien pour cet achat
                _settle(db, purchase, found[0], found[1], found[2], pairs)
        except Exception as error:
            logger.warning(f"[Captures] Achat prévu {purchase.id} débité en plusieurs fois, non traité : {error}",
                           exc_info=True)
            continue
        used.update(debit.id for debit, _ in pairs)
        done += 1
    return done
