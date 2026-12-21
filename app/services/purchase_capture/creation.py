"""Achat lu sur une capture mais sans débit trouvé : de quoi pré-remplir la fenêtre « Ajouter ».

Rien n'est créé ici : l'opération passe par l'enregistrement habituel de la fenêtre, puis la carte est notée « créée ».
"""
import json
import re
from collections import Counter
from typing import Any, Dict, List, Optional, Set

from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.models import Account, Category, ChatMessage, Transaction
from app.services.purchase_capture.categories import VARIABLE_TYPES, _merchant, _merchant_history, usual_category
from app.services.purchase_capture.matcher import EXPENSE_TYPES, without_payment

ACCOUNT_HISTORY = 100
# Délai entre la commande et son débit : les boutiques en ligne débitent souvent à l'expédition
PAYMENT_DELAY_DAYS = 15
_CREATED_RE = re.compile(r"^created_(\d+)_(\d+)$")


def _most_used_account(db: Session, merchant: str) -> Optional[int]:
    """Compte ouvert qui a le plus payé cette boutique, sur ses derniers achats."""
    if not merchant:
        return None
    like = f"%{merchant}%"
    rows = (db.query(Transaction.from_account_id).join(Account, Account.id == Transaction.from_account_id)
            .filter(or_(Transaction.description.ilike(like), Transaction.raw_description.ilike(like)),
                    Transaction.type.in_(EXPENSE_TYPES), Account.is_closed.isnot(True))
            .order_by(Transaction.date_operation.desc(), Transaction.id.desc()).limit(ACCOUNT_HISTORY).all())
    return Counter(account for (account,) in rows).most_common(1)[0][0] if rows else None


def _accounts_of(db: Session, cards: List[dict]) -> Counter:
    ids: Set[int] = {card["candidates"][0]["id"] for card in cards if card["status"] in ("matched", "noted")}
    rows = (db.query(Transaction.from_account_id).join(Account, Account.id == Transaction.from_account_id)
            .filter(Transaction.id.in_(ids), Account.is_closed.isnot(True)).all()) if ids else []
    return Counter(account for (account,) in rows)


def prepare_creation(db: Session, cards: List[dict]) -> None:
    """Pose card["account_id"] : le compte habituel de la boutique, sinon celui des autres achats de l'envoi. Sans l'un
    ni l'autre, rien : une capture ne dit pas avec quel compte l'achat a été payé. Sans IA, la catégorie proposée est
    l'habituelle de la boutique."""
    todo = [card for card in cards if without_payment(card)]
    if not todo:
        return
    beside = _accounts_of(db, cards)
    names = {name for (name,) in db.query(Category.name).filter(Category.is_closed.isnot(True), Category.type.in_(VARIABLE_TYPES))}
    for card in todo:
        merchant = _merchant(card.get("shop") or "", {}, "")
        account = _most_used_account(db, merchant) or (beside.most_common(1)[0][0] if beside else None)
        if account:
            card["account_id"] = account
        usual = "" if card.get("category") else usual_category(_merchant_history(db, merchant, set(), names))
        if usual:
            card["category"] = usual


def mark_created(db: Session, message: ChatMessage, index: int, transaction_id: int) -> None:
    applied = json.loads(message.applied_actions) if message.applied_actions else []
    action = f"created_{index}_{transaction_id}"
    if action not in applied:
        message.applied_actions = json.dumps(applied + [action])
        db.commit()


def comes_from_capture(db: Session, tx: Transaction) -> bool:
    """Opération créée depuis une capture : elle est en pièce jointe, ou la carte de l'achat l'a notée."""
    if "uploads/captures/" in (tx.attachments or ""):
        return True
    marks = db.query(ChatMessage.applied_actions).filter(ChatMessage.applied_actions.like(f'%created_%_{tx.id}"%')).all()
    return any((found := _CREATED_RE.match(str(action))) and int(found.group(2)) == tx.id
               for (raw,) in marks for action in json.loads(raw))


def live_actions(db: Session, actions: List[str]) -> List[str]:
    """Sans les opérations créées puis supprimées ou annulées : leur achat peut être créé à nouveau."""
    created = {action: int(found.group(2)) for action in actions if (found := _CREATED_RE.match(str(action)))}
    if not created:
        return actions
    alive = {tx_id for (tx_id,) in db.query(Transaction.id).filter(Transaction.id.in_(set(created.values())))}
    return [action for action in actions if action not in created or created[action] in alive]
