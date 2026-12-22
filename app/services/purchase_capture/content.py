"""Messages de conversation produits par l'envoi de captures d'achats.

Message de l'utilisateur : son texte + un bloc ```captures [chemins]``` (vignettes dans l'interface).
Réponse : une phrase de bilan + un bloc ```purchase {cards}``` que l'interface affiche en cartes « Appliquer ».
Renvoyés au modèle lors des échanges suivants, ces blocs deviennent un court texte (voir replay_text).
"""
import json
import re
from typing import List

CAPTURES_BLOCK_RE = re.compile(r"```captures\s*([\s\S]*?)```\n?")
PURCHASE_BLOCK_RE = re.compile(r"```purchase\s*([\s\S]*?)```\n?")

_TEXT = {
    "fr": {
        "default_prompt": "Relier ces achats à mes comptes",
        "read": "{orders} commande(s) lue(s), {items} article(s).",
        "totals_ok": "Les totaux affichés correspondent aux articles lus.",
        "totals_bad": "Une lecture est incomplète : voir ci-dessous.",
        "totals_none": "La capture n'affiche pas le prix des articles : chaque commande est cherchée sur son total.",
        "nothing": "Aucun achat lisible sur cette capture. Une capture plus nette, ou recadrée sur la commande, aide la lecture.",
        "summary": "{matched} débit(s) retrouvé(s) à confirmer, {other} à vérifier.",
        "ocr": "Lu sans IA, à partir du texte de la capture : les noms d'articles peuvent être approximatifs, le libellé actuel est donc gardé par défaut.",
    },
    "en": {
        "default_prompt": "Link these purchases to my accounts",
        "read": "{orders} order(s) read, {items} item(s).",
        "totals_ok": "The displayed totals match the items read.",
        "totals_bad": "One reading is incomplete: see below.",
        "totals_none": "The screenshot shows no item prices: each order is searched by its total.",
        "nothing": "No readable purchase on this screenshot. A sharper screenshot, or one cropped to the order, helps.",
        "summary": "{matched} payment(s) found to confirm, {other} to check.",
        "ocr": "Read without AI, from the screenshot's text: item names may be approximate, so the current label is kept by default.",
    },
}


def text(lang: str, key: str, **values) -> str:
    return _TEXT.get(lang, _TEXT["en"])[key].format(**values)


def user_content(prompt: str, captures: List[str], lang: str) -> str:
    return f"{(prompt or '').strip() or text(lang, 'default_prompt')}\n\n```captures\n{json.dumps(captures)}\n```"


def reply_content(cards: List[dict], orders: int, lang: str) -> str:
    if not cards:
        return text(lang, "nothing")
    items = sum(len(card["items"]) for card in cards)
    incomplete = any(card["status"] == "incomplete" for card in cards)
    matched = sum(card["status"] == "matched" for card in cards)
    totals = ("totals_bad" if incomplete else "totals_ok" if any(card.get("priced", True) for card in cards)
              else "totals_none")
    lines = [text(lang, "read", orders=orders, items=items) + " " + text(lang, totals),
             text(lang, "summary", matched=matched, other=len(cards) - matched)]
    if any(card.get("source") == "ocr" for card in cards):
        lines.append(text(lang, "ocr"))
    # Un accent grave lu sur le ticket ne doit pas pouvoir fermer le bloc et ajouter du texte à la réponse
    block = json.dumps({"cards": cards}, ensure_ascii=False).replace("`", "\\u0060")
    return "\n\n".join(lines) + f"\n\n```purchase\n{block}\n```"


def _replay_purchase(match: re.Match) -> str:
    """Bloc de cartes → texte court pour le modèle (sans identifiants ni chemins de fichiers)."""
    try:
        cards = json.loads(match.group(1)).get("cards") or []
    except (ValueError, AttributeError):
        return ""
    lines = []
    for card in cards:
        items = ", ".join(item["label"] for item in card.get("items") or [])
        lines.append(f"- {card.get('amount')} EUR, {card.get('date') or '?'} ({card.get('status')}): {items}")
    return "[Purchases read from the screenshot]\n" + "\n".join(lines) + "\n"


def replay_text(content: str) -> str:
    content = CAPTURES_BLOCK_RE.sub("[purchase screenshot attached]\n", content or "")
    return PURCHASE_BLOCK_RE.sub(_replay_purchase, content)
