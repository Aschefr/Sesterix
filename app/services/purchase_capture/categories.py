"""Catégorie proposée pour un achat lu sur une capture.

Le modèle seul, devant la liste complète des catégories, rangeait un accessoire informatique dans « Cadeaux ». Il
reçoit maintenant les habitudes de l'utilisateur : la catégorie habituelle de la boutique et ses achats passés les plus
proches. Une catégorie déjà choisie à la main pour l'opération n'est jamais remplacée.
"""
import json
import logging
import re
from collections import Counter
from typing import Any, Dict, List, Optional, Set

import httpx
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.models import Category, Transaction
from app.services.chat.ollama_client import post_chat
from app.services.purchase_capture.matcher import _fold, without_payment

logger = logging.getLogger(__name__)

# Un achat ponctuel est une dépense variable ; les catégories fixes restent disponibles dans le sélecteur
VARIABLE_TYPES = ("expense_var", "expense", "Dépenses variables")
HISTORY_LIMIT = 600
EXAMPLES_PER_CATEGORY = 3
SIMILAR_EXAMPLES = 8
# Rayon fourre-tout : ne dit rien de l'achat, une meilleure catégorie peut le remplacer
_CATCH_ALL = {"", "divers", "depenses diverses", "autre", "autres", "non categorise", "a categoriser", "shopping", "achats"}
# Mots des libellés bancaires qui ne nomment pas la boutique
_BANK_WORDS = {"carte", "paiement", "payment", "payments", "achat", "facture", "prlv", "sepa", "virement", "paypal",
               "europe", "france", "sarl", "succursale", "mktp", "marketplace"}


def _words(text: Optional[str]) -> Set[str]:
    return {w.rstrip("s") for w in re.split(r"[^a-z0-9]+", _fold(text)) if len(w) >= 4}


def _merchant(shop: str, candidate: Dict[str, Any], raw: str) -> str:
    """Mot qui désigne la boutique : son nom s'il est écrit sur la capture, sinon le premier mot parlant du libellé."""
    for text in (shop, raw, candidate.get("description") or ""):
        for word in re.split(r"[^a-z0-9]+", _fold(text)):
            if len(word) >= 4 and not word.isdigit() and word not in _BANK_WORDS:
                return "amazon" if word.startswith("amzn") else word
    return ""


def _merchant_history(db: Session, merchant: str, exclude: Set[int], names: Set[str]) -> List[Transaction]:
    """Achats passés dans cette boutique, les plus récents d'abord, dans une catégorie de dépense variable ouverte."""
    if not merchant:
        return []
    like = f"%{merchant}%"
    rows = (db.query(Transaction)
            .filter(or_(Transaction.description.ilike(like), Transaction.raw_description.ilike(like)),
                    Transaction.category.in_(names), Transaction.type.in_(VARIABLE_TYPES))
            .order_by(Transaction.date_operation.desc(), Transaction.id.desc()).limit(HISTORY_LIMIT).all())
    return [tx for tx in rows if tx.id not in exclude]


def usual_category(history: List[Transaction]) -> str:
    """Catégorie la plus fréquente de la boutique, si elle domine vraiment (au moins 3 achats et 40 %)."""
    counts = Counter(tx.category for tx in history)
    if not counts:
        return ""
    name, count = counts.most_common(1)[0]
    return name if count >= 3 and count >= 0.4 * len(history) else ""


def _examples(history: List[Transaction], items: List[str]) -> List[Transaction]:
    """Achats passés utiles au modèle : les plus proches par les mots, puis quelques-uns de chaque catégorie."""
    wanted = set().union(*(_words(label) for label in items)) if items else set()
    scored = sorted(((len(wanted & _words(tx.description)), i) for i, tx in enumerate(history)), key=lambda s: (-s[0], s[1]))
    picked = [history[i] for score, i in scored if score][:SIMILAR_EXAMPLES]
    seen = {_fold(tx.description) for tx in picked}
    per_category: Counter = Counter()
    for tx in history:
        label = _fold(tx.description)
        if label not in seen and per_category[tx.category] < EXAMPLES_PER_CATEGORY:
            per_category[tx.category] += 1
            seen.add(label)
            picked.append(tx)
    return picked


def ask_model(cfg: dict, names: List[str], purchases: List[Dict[str, Any]]) -> Dict[int, str]:
    """Catégorie choisie par le modèle pour chaque achat (numéro → nom), vide quand rien ne convient."""
    schema = {"type": "object", "properties": {"purchases": {"type": "array", "items": {
        "type": "object", "properties": {"n": {"type": "integer"}, "what": {"type": "string", "description": "kind of product, 2-4 words"},
                                         "category": {"type": "string", "enum": names + [""]}},
        "required": ["n", "what", "category"]}}}, "required": ["purchases"]}
    examples: Dict[str, str] = {}
    for purchase in purchases:
        for tx in purchase["examples"]:
            examples.setdefault(str(tx.description or "")[:70], tx.category)
    past = "\n".join(f"- {label} => {category}" for label, category in examples.items())
    lines = "\n".join(f"{i}. {purchase['text']}" + (f" (usual category for this shop: {purchase['usual']})" if purchase["usual"] else "")
                      for i, purchase in enumerate(purchases, 1))
    prompt = (
        "Pick the expense category of each numbered purchase, the way this user already files purchases.\n"
        "Rules:\n"
        "- First say what kind of product it is, then choose the category whose name covers that kind of product.\n"
        "- Follow the user's past purchases below when one is the same kind of product.\n"
        "- Never pick a gift category unless the purchase text itself says it is a gift: an item name alone never tells "
        "who it is for.\n"
        "- When no category clearly covers the product, use the usual category for this shop, or an empty string if none is given.\n"
        f"Categories: {json.dumps(names, ensure_ascii=False)}\n"
        + (f"Past purchases of this user:\n{past}\n" if past else "") + f"Purchases:\n{lines}")
    payload = {"model": cfg["model"], "stream": False, "think": False, "format": schema,
               "options": {"temperature": 0, "num_ctx": max(int(cfg.get("num_ctx") or 0), 8192)},
               "messages": [{"role": "user", "content": prompt}]}
    try:
        resp = post_chat(f"{cfg['url'].rstrip('/')}/api/chat", payload, timeout=httpx.Timeout(120.0, connect=10.0))
        rows = json.loads(resp.json()["message"]["content"]).get("purchases") or []
        return {int(row["n"]): row["category"] for row in rows if row.get("category") in names}
    except Exception as exc:
        logger.warning(f"[Captures] Catégories non proposées : {exc}")
        return {}


def suggest_categories(db: Session, cfg: dict, cards: List[dict]) -> None:
    """Pose card["category"] : la catégorie déjà choisie pour l'opération si elle est précise, sinon celle du modèle,
    sinon l'habituelle de la boutique. Simple proposition, modifiable sur la carte."""
    names = [name for (name,) in db.query(Category.name).filter(Category.is_closed.isnot(True),
                                                                Category.type.in_(VARIABLE_TYPES)).order_by(Category.name) if name]
    asked, purchases = [], []
    for card in cards:
        payable = card["status"] in ("matched", "ambiguous")
        # Sans débit trouvé, la catégorie sert à pré-remplir l'opération à créer
        if not card["items"] or not (payable or without_payment(card)):
            continue
        first = card["candidates"][0] if payable else {}
        tx = db.get(Transaction, first["id"]) if payable else None
        merchant = _merchant(card.get("shop") or "", first, (tx.raw_description if tx else "") or "")
        history = _merchant_history(db, merchant, {c["id"] for c in card["candidates"]}, set(names))
        usual = usual_category(history)
        current = first.get("category") or ""
        if card["status"] == "matched" and _fold(current) not in _CATCH_ALL and current != usual:
            card["category"] = current      # l'utilisateur (ou une règle) l'a déjà rangée ailleurs que d'habitude
            continue
        labels = [item["label"] for item in card["items"]]
        asked.append((card, usual))
        purchases.append({"text": "; ".join(labels)[:300], "usual": usual, "examples": _examples(history, labels)})
    if not asked or not names:
        return
    picked = ask_model(cfg, names, purchases)
    for i, (card, usual) in enumerate(asked, 1):
        name = picked.get(i) or usual
        if name:
            card["category"] = name
