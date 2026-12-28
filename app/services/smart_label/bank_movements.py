"""
OmniBank-Local — Smart Label : mouvements qu'aucun commerçant ne signe (retraits d'espèces, chèques émis).

normalize_raw_label efface « RETRAIT », « DAB » et « CHEQUE » comme bruit bancaire : d'un retrait il ne restait que la
ville du distributeur, prise pour un commerçant. Chaque distributeur faisait alors une opération à part, sans nom
lisible ni catégorie, et corriger un retrait n'apprenait rien des autres.
"""

import re
from collections import Counter
from typing import Optional, Tuple

from sqlalchemy import or_
from sqlalchemy.orm import Session

WITHDRAWAL_NAME = "Retrait d'espèces"
WITHDRAWAL_CATEGORY = "Retraits"
_WITHDRAWAL_CATEGORY_WORDS = ("retrait", "espece", "liquide")

_HEAD = r"^(?:[\d/.\-]+\s+)?(?:CB\s+|CARTE\s+)?"  # date ou moyen de paiement devant le mot utile
_WITHDRAWAL = re.compile(_HEAD + r"(?:RETRAIT\b|RET\.?\s+DAB\b)|\bDAB\b|\bRETRAIT\s+(?:D\W?\s*)?ESP[EÈ]CES?\b", re.IGNORECASE)
# Frais prélevés sur un retrait, argent sorti d'un livret, commande retirée en magasin : pas des espèces
_NOT_CASH = re.compile(r"\b(?:FRAIS|COMMISSIONS?|COM|COTISATIONS?|LIVRET|LDDS?|EPARGNE|ÉPARGNE|PEL|CEL|COLIS|DRIVE|MAGASIN|"
                       r"COMMANDE)\b", re.IGNORECASE)
_CHEQUE = re.compile(_HEAD + r"(?:EMISSION\s+(?:DE\s+)?|PAIEMENT\s+(?:PAR\s+)?)?(?:CH[EÈ]QUE|CHQ)(?:\s+EMIS)?"
                     r"\s*(?:N\s*[°ºO]?\s*)?(\d{3,})\b", re.IGNORECASE)


def is_cash_withdrawal(raw: Optional[str], tx_type: Optional[str] = None) -> bool:
    text = (raw or "").strip()
    return tx_type != "income" and bool(_WITHDRAWAL.search(text)) and not _NOT_CASH.search(text)


def cheque_number(raw: Optional[str]) -> Optional[str]:
    """Numéro d'un chèque émis (« CHEQUE 1234567 »), None pour tout autre libellé."""
    m = _CHEQUE.match((raw or "").strip())
    return m.group(1) if m else None


def movement_name(raw: Optional[str]) -> Optional[str]:
    """Nom lisible d'un retrait ou d'un chèque, None pour tout autre libellé."""
    if is_cash_withdrawal(raw):
        return WITHDRAWAL_NAME
    number = cheque_number(raw)
    return f"Chèque {number}" if number else None


def withdrawal_names(db: Session) -> Tuple[str, str, bool]:
    """(nom, catégorie, catégorie à créer) d'un retrait : ce que l'utilisateur a choisi pour les siens, sinon une
    catégorie existante qui parle de retraits ou d'espèces, sinon « Retraits »."""
    from app.models import Category, Transaction
    from .normalization import _tokenize, normalize_raw_label
    from .operation_names import USER_CONFIDENCE

    open_categories = [n for n, t in db.query(Category.name, Category.type).filter(
        or_(Category.is_closed == False, Category.is_closed.is_(None))).all() if n and t == "expense_var"]  # noqa: E712
    chosen = db.query(Transaction.raw_description, Transaction.description, Transaction.category).filter(
        Transaction.needs_review == False, Transaction.type == "expense_var",  # noqa: E712
        Transaction.confidence_score >= USER_CONFIDENCE,
        or_(Transaction.raw_description.ilike("%RETRAIT%"), Transaction.raw_description.ilike("%DAB%")),
    ).order_by(Transaction.date_operation.desc(), Transaction.id.desc()).limit(200).all()
    chosen = [c for c in chosen if is_cash_withdrawal(c.raw_description)]

    # « Retrait Villeneuve » ne vaut que pour ce distributeur : seul un nom sans la ville passe aux autres
    names = Counter(c.description.strip() for c in chosen if (c.description or "").strip()
                    and not _tokenize(normalize_raw_label(c.description)) & _tokenize(normalize_raw_label(c.raw_description)))
    categories = Counter(c.category for c in chosen if c.category in open_categories)
    name = names.most_common(1)[0][0] if names else WITHDRAWAL_NAME
    if categories:
        return name, categories.most_common(1)[0][0], False
    from .categories import _clean_token_str
    same = [n for n in open_categories if any(w in _clean_token_str(n) for w in _WITHDRAWAL_CATEGORY_WORDS)]
    if same:
        return name, min(same, key=len), False
    return name, WITHDRAWAL_CATEGORY, True
