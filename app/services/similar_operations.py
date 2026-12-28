"""Opérations semblables : ce que l'Auto-Pilote regroupe dans « À vérifier » et propose de corriger d'un coup.

Un premier relevé sans IA laisse des centaines d'opérations à vérifier, dont beaucoup se répètent. Chacune porte une
clé de ressemblance : les retraits et les chèques forment chacun une famille, les autres se rassemblent par
commerçant, sans la ville, les dates ni les références. Rien n'est appliqué sans l'accord de l'utilisateur.
"""
from typing import Any, Dict, FrozenSet, List, Optional

from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.models import Account, Transaction
from app.services.history_service import grouped_action, record_action, snapshot_entity
from app.services.smart_label.bank_movements import cheque_number, is_cash_withdrawal
from app.services.smart_label.categories import _clean_token_str
from app.services.smart_label.gateway import gateway_of_label
from app.services.smart_label.normalization import _GENERIC_TOKENS, is_multi_category_merchant, normalize_raw_label
from app.services.smart_label.operation_names import USER_CONFIDENCE, proposed_name
from app.services.smart_label.places import is_place_token, place_words

_WITHDRAWALS, _CHEQUES = "retraits", "cheques"


def _flow(tx: Transaction) -> str:
    return "income" if tx.type == "income" else ("transfer" if tx.type == "transfer" else "expense")


def similarity_key(raw: Optional[str], flow: str, places: FrozenSet[str]) -> Optional[str]:
    """Clé commune aux opérations semblables, ou None quand le libellé ne permet pas de le dire (PayPal seul)."""
    raw = (raw or "").strip()
    if not raw or flow == "transfer":
        return None
    if flow == "expense" and is_cash_withdrawal(raw):
        return f"{flow}:{_WITHDRAWALS}"
    if flow == "expense" and cheque_number(raw):
        return f"{flow}:{_CHEQUES}"
    if gateway_of_label(raw):
        return None
    words: List[str] = []
    for word in normalize_raw_label(raw).split():
        if word in words or word in _GENERIC_TOKENS or any(c.isdigit() for c in word):
            continue
        words.append(word)
    # La ville termine le libellé ; le premier mot désigne le commerçant même s'il ressemble à un lieu
    merchant = words[:1] + [w for w in words[1:] if not is_place_token(w, places)]
    return f"{flow}:{' '.join(merchant)}" if merchant else None


def key_of(tx: Transaction, places: FrozenSet[str]) -> Optional[str]:
    return similarity_key(tx.raw_description, _flow(tx), places)


def _each_its_own(key: str, raw: str) -> bool:
    """Chèques et enseignes qui vendent de tout : chaque achat a sa catégorie, rien n'est coché d'avance."""
    return key.endswith(f":{_CHEQUES}") or is_multi_category_merchant(normalize_raw_label(raw))


def _candidates(db: Session, source: Transaction) -> List[Transaction]:
    """Opérations semblables à `source` que personne n'a validées. Une opération en attente d'une prévision (à venir,
    doublon possible) ou d'une autre récurrence demande son propre examen."""
    places = place_words(db)
    key = key_of(source, places)
    if not key:
        return []
    rows = db.query(Transaction).filter(
        Transaction.id != source.id, Transaction.raw_description.isnot(None),
        Transaction.reconciliation_date.isnot(None),
        or_(Transaction.needs_review == True,  # noqa: E712
            Transaction.confidence_score < USER_CONFIDENCE),
    ).order_by(Transaction.date_operation.desc(), Transaction.id.desc()).all()
    return [t for t in rows if (t.recurrence_id is None or t.recurrence_id == source.recurrence_id)
            and key_of(t, places) == key]


def _words(text: Optional[str]) -> set:
    return set(_clean_token_str(text or "").split())


def _shared_name(db: Session, source: Transaction, own: bool) -> str:
    """Nom que la correction peut donner aux autres : « PixelShop - Clavier » décrit cet achat, pas les suivants."""
    if not own:
        return source.description
    return proposed_name(db, source.description, normalize_raw_label(source.raw_description or ""), bool(source.recurrence_id))


def _name_for(tx: Transaction, name: str, source: Transaction) -> str:
    """Le nom corrigé, sauf s'il reprend du libellé de la source un mot que `tx` n'a pas : une autre ville, un autre
    numéro de chèque."""
    particular = (_words(name) & _words(source.raw_description)) - _words(tx.raw_description)
    return tx.description if particular else name


def similar_operations(db: Session, tx_id: int) -> Dict[str, Any]:
    """Ce qu'il reste à aligner sur l'opération que l'utilisateur vient de corriger."""
    source = db.query(Transaction).filter(Transaction.id == tx_id).first()
    if not source:
        raise ValueError(f"Transaction #{tx_id} introuvable.")
    empty = {"description": source.description, "category": source.category, "checked": False, "items": []}
    if source.needs_review or not source.category:
        return empty
    rows = _candidates(db, source)
    if not rows:
        return empty
    own = _each_its_own(key_of(source, place_words(db)) or "", source.raw_description or "")
    name = _shared_name(db, source, own)
    names = {t.id: _name_for(t, name, source) for t in rows}
    # Déjà enregistrée sous ce nom et cette catégorie : plus rien à proposer
    rows = [t for t in rows if t.needs_review or t.description != names[t.id] or t.category != source.category]
    accounts = {a.id: a.name for a in db.query(Account.id, Account.name).all()}
    return {
        "description": name,
        "category": source.category,
        "checked": not own,
        "items": [{
            "id": t.id, "date_operation": t.date_operation, "amount": t.amount, "type": t.type,
            "description": names[t.id], "raw_description": t.raw_description, "category": t.category,
            "account_name": accounts.get(t.from_account_id or t.to_account_id), "needs_review": bool(t.needs_review),
        } for t in rows],
    }


@grouped_action
def apply_to_similar(db: Session, source_id: int, tx_ids: List[int]) -> Dict[str, Any]:
    """Donne le nom et la catégorie de `source_id` aux opérations choisies et les valide, en une seule action annulable."""
    from app.services.autopilot_service import mark_decisions_corrected
    source = db.query(Transaction).filter(Transaction.id == source_id).first()
    if not source:
        raise ValueError(f"Transaction #{source_id} introuvable.")
    wanted = set(tx_ids)
    # Relu au moment d'écrire : une opération validée ou liée entre-temps n'est pas touchée
    rows = [t for t in _candidates(db, source) if t.id in wanted]
    own = _each_its_own(key_of(source, place_words(db)) or "", source.raw_description or "")
    name = _shared_name(db, source, own)
    names = {t.id: _name_for(t, name, source) for t in rows}
    for tx in rows:
        before = snapshot_entity(tx)
        tx.description = names[tx.id]
        tx.category = source.category
        # Même nature de dépense que la source (fixe ou variable) : la catégorie en dépend. Jamais de recette en dépense
        if tx.recurrence_id is None and source.recurrence_id is None:
            tx.type = source.type
        tx.needs_review = False
        tx.confidence_score = USER_CONFIDENCE
        db.flush()
        after = snapshot_entity(tx)
        mark_decisions_corrected(db, tx, before)
        record_action(db, "transaction", tx.id, "UPDATE", before, after, user_name="Auto-Pilote (Revue modifiée)")
    db.commit()
    return {"success": True, "updated": len(rows)}


@grouped_action
def validate_many(db: Session, tx_ids: List[int], profile_id: Optional[str] = None) -> Dict[str, Any]:
    """Valide plusieurs opérations telles quelles, en une seule action annulable."""
    from app.services.autopilot_service import validate_review_transaction
    waiting = {i for (i,) in db.query(Transaction.id).filter(Transaction.needs_review == True).all()}  # noqa: E712
    done = 0
    for tx_id in dict.fromkeys(tx_ids):
        if tx_id in waiting:
            validate_review_transaction(db, tx_id, force_keep_current=True, profile_id=profile_id)
            done += 1
    return {"success": True, "updated": done}
