"""Recherche des débits bancaires qui correspondent aux achats lus sur une capture.

Montant exact au centime, dépenses seulement, dans une fenêtre de dates autour de la commande et de la livraison.
Les boutiques en ligne débitent souvent à l'expédition : chaque colis est cherché seul, puis le total de la commande
si aucun colis n'est trouvé. Le nom de la boutique dans le libellé départage deux débits du même montant.
L'IA n'intervient pas ici : elle a seulement recopié la capture.
"""
import re
import unicodedata
from datetime import date, timedelta
from typing import Any, Dict, List, Optional, Set

from sqlalchemy.orm import Session

from app.models import Account, Transaction

EXPENSE_TYPES = ("expense_fixed", "expense_var", "expense", "Dépenses fixes", "Dépenses variables")
DAYS_BEFORE = 1      # un débit peut précéder d'un jour la date affichée (fuseau, date de valeur)
DAYS_AFTER = 7       # débit à l'expédition ou ticket débité quelques jours plus tard
# Aucune date de livraison lue (titre sauté par l'OCR, « date indisponible ») : l'achat a pu être expédié jusqu'à
# aujourd'hui, au plus UNDATED_DAYS jours après la commande
UNDATED_DAYS = 30


def _fold(text: Optional[str]) -> str:
    text = unicodedata.normalize("NFKD", text or "")
    return "".join(c for c in text if not unicodedata.combining(c)).lower()


def _shop_tokens(shop: str) -> List[str]:
    return [token for token in re.split(r"[^a-z0-9]+", _fold(shop)) if len(token) >= 3]


LABEL_MAX = 90


ITEM_MAX = 45
_DETAILS = re.compile(r", | \| | [–—-] ")


def _short(label: str) -> str:
    """Nom d'article sans ses précisions : coupé au premier « , », « | » ou « – » entouré d'espaces (les titres Amazon
    sont très longs ; « 2,5L » et « Wi-Fi » restent entiers), puis à ITEM_MAX caractères sur un mot."""
    name = _DETAILS.split(label.strip(), maxsplit=1)[0].strip() or label.strip()
    if len(name) <= ITEM_MAX:
        return name
    return name[:ITEM_MAX].rsplit(" ", 1)[0].rstrip(" ,;:/") + "…"


def purchase_label(shop: str, items: List[dict]) -> str:
    """Nouveau libellé de l'opération : la boutique si elle est écrite, puis les articles ; au-delà de LABEL_MAX
    caractères, les derniers articles sont comptés (« +2 »)."""
    prefix = f"{shop.strip()} : " if shop and shop.strip() else ""
    names = [_short(item["label"]) for item in items]
    for kept in range(len(names), 0, -1):
        rest = len(names) - kept
        text = prefix + ", ".join(names[:kept]) + (f" +{rest}" if rest else "")
        if len(text) <= LABEL_MAX or kept == 1:
            return text if len(text) <= LABEL_MAX else text[:LABEL_MAX - 1].rstrip() + "…"
    return prefix.rstrip(" :")


def already_noted(tx: Transaction, items: List[dict]) -> bool:
    """Le libellé de l'opération reprend déjà ces articles (capture déjà appliquée)."""
    label = _fold(tx.description)
    return bool(label) and bool(items) and all(_fold(_short(item["label"]))[:30] in label for item in items[:2])


def _candidates(db: Session, amount: float, start: date, end: date, shop: str,
                excluded: Set[int], today: date) -> List[Transaction]:
    rows = (db.query(Transaction)
            .filter(Transaction.amount >= amount - 0.005, Transaction.amount <= amount + 0.005,
                    Transaction.type.in_(EXPENSE_TYPES),
                    Transaction.date_operation >= start, Transaction.date_operation <= end)
            .order_by(Transaction.date_operation.asc(), Transaction.id.asc()).all())
    # Après aujourd'hui, seule une ligne venue de la banque compte (débit différé daté de demain), pas une prévision
    rows = [tx for tx in rows if tx.id not in excluded and not tx.is_skipped
            and (tx.date_operation <= today or tx.csv_id or tx.reconciliation_date)]
    # Une ligne venue de la banque (ou rapprochée) l'emporte sur une saisie manuelle du même achat
    banked = [tx for tx in rows if tx.csv_id or tx.reconciliation_date]
    rows = banked or rows
    tokens = _shop_tokens(shop)
    if tokens and len(rows) > 1:
        named = [tx for tx in rows if any(t in _fold(f"{tx.description} {tx.raw_description or ''}") for t in tokens)]
        if named:
            rows = named
    return rows


def _describe(db: Session, tx: Transaction) -> Dict[str, Any]:
    account = db.get(Account, tx.from_account_id) if tx.from_account_id else None
    return {"id": tx.id, "description": tx.description or tx.raw_description or "", "amount": round(tx.amount, 2),
            "date": tx.date_operation.isoformat() if tx.date_operation else None,
            "account": account.name if account else "", "category": tx.category or ""}


def _search(db: Session, amount: float, around: Optional[date], order_date: Optional[date], shop: str,
            excluded: Set[int], today: date) -> List[Transaction]:
    around = around or order_date
    if not around:  # aucune date sur la capture : un achat récent, cherché sur son montant exact
        return _candidates(db, amount, today - timedelta(days=UNDATED_DAYS), today + timedelta(days=DAYS_AFTER), shop, excluded, today)
    try:
        start = min(around, order_date or around) - timedelta(days=DAYS_BEFORE)
        end = around + timedelta(days=DAYS_AFTER)
    except OverflowError:  # date aberrante lue sur la capture
        return []
    return _candidates(db, amount, start, end, shop, excluded, today)


def without_payment(card: Dict[str, Any]) -> bool:
    """Aucun débit ne correspond : l'opération peut être créée (une lecture incomplète garde le total affiché)."""
    return card["status"] in ("not_found", "incomplete") and not card["candidates"]


def match_orders(db: Session, reading: Dict[str, Any], capture: str, today: Optional[date] = None) -> List[dict]:
    """Cartes de proposition : une par colis ou par commande, avec son état.

    matched   : un seul débit possible (candidates[0]) ;
    ambiguous : plusieurs débits possibles, l'utilisateur choisit ;
    not_found : aucun débit (pas encore passé, ou payé autrement) ;
    noted     : le libellé du débit trouvé reprend déjà ces articles ;
    incomplete: les articles lus ne font pas le total affiché, rien n'est appliqué ; les débits de ce total sont
                donnés pour ne pas créer l'achat en double.
    """
    today = today or date.today()
    shop = reading.get("shop") or ""
    used: Set[int] = set()
    cards: List[dict] = []

    def card(kind, order, status, amount, when, items, found=()):
        return {"kind": kind, "status": status, "shop": shop, "number": order["number"], "capture": capture,
                "new_label": purchase_label(shop, items), "priced": order.get("priced", True),
                "source": reading.get("source", "ai"),
                "order_date": order["order_date"].isoformat() if order["order_date"] else None,
                "date": when.isoformat() if when else None, "amount": amount, "items": items,
                "candidates": [_describe(db, tx) for tx in found]}

    def settle(kind, order, amount, when, items, found):
        noted = [tx for tx in found if already_noted(tx, items)]
        if noted:
            used.add(noted[0].id)
            return card(kind, order, "noted", amount, when, items, noted[:1])
        if len(found) == 1:
            used.add(found[0].id)
            return card(kind, order, "matched", amount, when, items, found)
        return card(kind, order, "ambiguous", amount, when, items, found[:4])

    for order in reading.get("orders") or []:
        all_items = [item for group in order["groups"] for item in group["items"]]
        if not order["complete"]:
            day = order["order_date"]
            paid = _search(db, order["total"], day, day, shop, used, today) if day and order["total"] else []
            cards.append({**card("order", order, "incomplete", order["total"], day, all_items, paid[:4]),
                          "items_sum": order["items_sum"]})
            continue
        groups = order["groups"]
        if len(groups) > 1 and order.get("priced", True):
            found = [_search(db, g["sum"], g["date"], order["order_date"], shop, used, today) for g in groups]
            if any(found):
                for group, rows in zip(groups, found):
                    rows = [tx for tx in rows if tx.id not in used]
                    cards.append(settle("parcel", order, group["sum"], group["date"], group["items"], rows) if rows
                                 else card("parcel", order, "not_found", group["sum"], group["date"], group["items"]))
                continue
        delivered = [group["date"] for group in groups if group["date"] and group.get("dated", True)]
        when = max(delivered) if delivered else order["order_date"]
        around = when if delivered or not when else max(when, when + min(today - when, timedelta(days=UNDATED_DAYS)))
        rows = _search(db, order["total"], around, order["order_date"], shop, used, today)
        cards.append(settle("order", order, order["total"], when, all_items, rows) if rows
                     else card("order", order, "not_found", order["total"], when, all_items))
    return cards
