"""Lecture d'une capture d'achat par le modèle Ollama réglé (qui doit savoir lire les images).

Le modèle recopie seulement ce qu'il voit (commandes, colis, articles, prix, dates telles qu'écrites) : lors des essais
du 20/12/2026, gemma4:e4b lisait tous les prix juste mais convertissait mal les dates et additionnait mal les colis.
Les conversions, les sommes et la vérification des totaux sont faites ici, et une lecture dont les articles ne font pas
le total affiché est refaite une fois.
"""
import base64
import json
import logging
import re
import time
from datetime import date
from typing import Any, Dict, List, Optional

import httpx

from app.services.chat.ollama_client import missing_model_message, post_chat
from app.services.purchase_capture.dates import parse_capture_date

logger = logging.getLogger(__name__)

_ITEM = {"type": "object", "properties": {"label": {"type": "string"},
                                          "price": {"type": "string", "description": "item price copied exactly as written, "
                                                                                     "with its decimals; empty if none"}},
         "required": ["label", "price"]}
SCHEMA = {
    "type": "object",
    "properties": {
        "shop": {"type": "string", "description": "shop or website name, only if written; empty otherwise"},
        "orders": {"type": "array", "items": {"type": "object", "properties": {
            "order_date": {"type": "string", "description": "copied exactly as written"},
            "number": {"type": "string"},
            "total": {"type": "string", "description": "order total copied exactly as written, with its decimals; "
                                                       "empty if none"},
            "groups": {"type": "array", "description": "one group per delivery/parcel block; one group for a receipt",
                       "items": {"type": "object", "properties": {
                           "date": {"type": "string", "description": "copied exactly as written"},
                           "items": {"type": "array", "items": _ITEM}}, "required": ["date", "items"]}}},
            "required": ["order_date", "total", "groups"]}},
    },
    "required": ["shop", "orders"],
}
PROMPT = ("Copy this purchase screenshot (online order page, invoice or shop receipt) exactly as it is, without "
          "computing anything. One order per order block (a receipt is one order): an order starts at its header (order "
          "date, total, order number) and every delivery block below it belongs to that order until the next order "
          "header. Inside each order, one group per "
          "delivery or parcel block, with that block's date. Prices copied exactly as written (for example 7,40 €), empty "
          "when an item shows no price "
          "(many order lists show only the order total). Skip cancelled orders. Dates copied exactly as "
          "written, in the screenshot's language, without converting them. The shop name only if it is written. "
          "Never copy the delivery name or address.")
# Texte lu par l'OCR de l'appareil, donné en appui : banc du 20/12/2026, le modèle range mieux les colis dans leur
# commande (13 commandes sur 13 contre 11) pour le même temps.
OCR_HINT = ("\n\nText read by OCR from this screenshot (it may contain misread characters; use it to copy amounts, "
            "dates and names exactly, the image decides how blocks are grouped):\n")
OCR_MAX_CHARS = 6000

MAX_IMAGE_BYTES = 10 * 1024 * 1024
_SIGNATURES = (b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff")


class CaptureError(Exception):
    """Erreur lisible par l'utilisateur (code de traduction + valeurs)."""

    def __init__(self, key: str, **values):
        super().__init__(key)
        self.key = key
        self.values = values


def is_supported_image(data: bytes) -> bool:
    """PNG ou JPEG : les formats qu'Ollama lit à coup sûr (l'interface convertit les autres avant l'envoi)."""
    return bool(data) and any(data.startswith(sig) for sig in _SIGNATURES)


def model_reads_images(cfg: dict) -> Optional[bool]:
    """True/False selon ce que le modèle déclare à Ollama (/api/show), None si Ollama ne répond pas."""
    url = (cfg.get("url") or "").rstrip("/")
    if not url or not cfg.get("model"):
        return None
    try:
        resp = httpx.post(f"{url}/api/show", json={"model": cfg["model"]}, timeout=10.0)
        if resp.status_code != 200:
            return None
        return "vision" in (resp.json().get("capabilities") or [])
    except Exception as exc:
        logger.warning(f"[Captures] Capacités du modèle illisibles : {exc}")
        return None


def _ask_model(image: bytes, cfg: dict, ocr_text: str = "") -> dict:
    url = (cfg.get("url") or "").rstrip("/")
    prompt = PROMPT + (OCR_HINT + ocr_text[:OCR_MAX_CHARS] if ocr_text.strip() else "")
    payload = {
        "model": cfg["model"], "stream": False, "think": False, "format": SCHEMA,
        "options": {"temperature": 0, "num_ctx": max(int(cfg.get("num_ctx") or 0), 8192)},
        "messages": [{"role": "user", "content": prompt, "images": [base64.b64encode(image).decode()]}],
    }
    try:
        resp = post_chat(f"{url}/api/chat", payload, timeout=httpx.Timeout(300.0, connect=10.0))
    except Exception as exc:
        raise CaptureError("capture_err_ollama", detail=str(exc)[:200])
    if resp.status_code != 200:
        missing = missing_model_message(resp.status_code, resp.text, cfg["model"])
        raise CaptureError("capture_err_ollama", detail=missing or (resp.text or "")[:200])
    try:
        return json.loads(resp.json().get("message", {}).get("content") or "{}")
    except (ValueError, TypeError):
        return {}


def _number(value: Any) -> Optional[float]:
    """Montant recopié par le modèle (« 7,40 € », « 1 234,56 », « €12.99 ») → nombre. Le modèle recopie le texte : quand
    il devait rendre un nombre, gemma4:e4b perdait parfois les centimes d'un prix à virgule (7,40 → 7).
    Une liste de paiements (PayPal, appli bancaire) écrit les achats « -9,99 € » : le signe est retiré, c'est un achat."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return abs(round(float(value), 2))
    text = re.sub(r"[^\d,.\-]", "", str(value or ""))
    if not re.search(r"\d", text):
        return None
    if "," in text and "." in text:          # 1.234,56 ou 1,234.56 : le dernier séparateur est la virgule décimale
        text = text.replace(".", "").replace(",", ".") if text.rfind(",") > text.rfind(".") else text.replace(",", "")
    elif "," in text:
        whole, _, decimals = text.rpartition(",")
        text = f"{whole.replace(',', '')}.{decimals}" if len(decimals) <= 2 else text.replace(",", "")
    try:
        return abs(round(float(text), 2))
    except ValueError:
        return None


def normalize(raw: dict, today: Optional[date] = None) -> Dict[str, Any]:
    """Lecture brute du modèle → commandes datées et additionnées par Sesterix.

    Chaque commande porte `items_sum` (somme des articles lus) et `complete` (False si le total affiché ne
    correspond pas aux articles lus : un article a sans doute échappé à la lecture).
    Beaucoup de listes de commandes (Amazon sur ordinateur) n'affichent que le total : une commande sans aucun prix
    d'article est alors complète (`priced` False) et sera cherchée sur son total. Une commande sans total ni prix
    (annulée) est ignorée."""
    orders: List[dict] = []
    for raw_order in (raw or {}).get("orders") or []:
        if not isinstance(raw_order, dict):
            continue
        order_date = parse_capture_date(raw_order.get("order_date"), today=today)
        groups = []
        for raw_group in raw_order.get("groups") or []:
            if not isinstance(raw_group, dict):
                continue
            items = [{"label": str(item.get("label") or "").strip(), "price": _number(item.get("price")) or None}
                     for item in raw_group.get("items") or [] if isinstance(item, dict)]
            items = [item for item in items if item["label"]]
            if not items:
                continue
            delivered = parse_capture_date(raw_group.get("date"), reference=order_date, today=today)
            groups.append({
                "date": delivered or order_date,
                "dated": bool(delivered),
                "items": items,
                "sum": round(sum(item["price"] or 0 for item in items), 2),
            })
        total = _number(raw_order.get("total")) or None
        if not groups:
            if not total:
                continue
            # Total lu sans article reconnu (lecture sans IA) : la commande est quand même cherchée sur son total
            groups = [{"date": order_date, "dated": False, "items": [], "sum": 0.0}]
        items_sum = round(sum(group["sum"] for group in groups), 2)
        priced = any(item["price"] for group in groups for item in group["items"])
        if not priced and not total:
            continue
        orders.append({
            "order_date": order_date or groups[0]["date"],
            "number": str(raw_order.get("number") or "").strip(),
            "total": total or items_sum,
            "items_sum": items_sum,
            "priced": priced,
            "complete": not priced or total is None or abs(total - items_sum) < 0.01,
            "groups": groups,
        })
    return {"shop": str((raw or {}).get("shop") or "").strip(), "orders": orders}


def _order_amount(order: dict) -> Optional[float]:
    """Total affiché d'une commande recopiée, sinon la somme de ses articles."""
    prices = [_number(item.get("price")) or 0 for group in order.get("groups") or [] if isinstance(group, dict)
              for item in group.get("items") or [] if isinstance(item, dict)]
    return _number(order.get("total")) or round(sum(prices), 2) or None


def _order_words(order: dict) -> set:
    return {word for group in order.get("groups") or [] if isinstance(group, dict)
            for item in group.get("items") or [] if isinstance(item, dict)
            for word in re.findall(r"\w{4,}", str(item.get("label") or "").lower())}


def complete_from_ocr(raw: dict, ocr_text: str, today: Optional[date] = None) -> dict:
    """Ajoute à la recopie du modèle les commandes dont le total n'est écrit que dans le texte de l'OCR.

    Le modèle laisse parfois un total vide ou saute une commande ; sans montant, elle disparaissait sans un mot.
    Un total qui diffère entre les deux lectures est une faute de lecture de l'une d'elles, pas une commande en plus."""
    from app.services.purchase_capture.ocr_rules import read_text
    orders = [order for order in (raw or {}).get("orders") or [] if isinstance(order, dict)]
    missing = [order for order in read_text(ocr_text)["orders"] if _number(order["total"]) and not order.get("cancelled")]
    if not missing:
        return raw
    day = lambda order: parse_capture_date(order.get("order_date"), today=today)
    unmatched = []
    for order in orders:
        amount = _order_amount(order)
        same = next((found for found in missing if amount and _number(found["total"]) == amount), None)
        if same:
            missing.remove(same)
        elif amount:
            unmatched.append(order)
    for order in unmatched:
        misread = next((found for found in missing if day(found) == day(order)), missing[0] if missing else None)
        if misread:
            missing.remove(misread)
    for found in missing:
        blank = next((order for order in orders if not _order_amount(order) and day(order) == day(found)
                      and _order_words(order) & _order_words(found)), None)
        if blank:
            blank["total"] = found["total"]
        else:
            orders.append(found)
        logger.info("[Captures] Commande sans total dans la lecture du modèle, complétée par le texte de l'OCR")
    return {**(raw or {}), "orders": orders}


def read_text_capture(ocr_text: str, today: Optional[date] = None) -> Dict[str, Any]:
    """Lecture sans IA : règles appliquées au texte lu par l'OCR de l'appareil."""
    from app.services.purchase_capture.ocr_rules import read_text
    return {**normalize(read_text(ocr_text), today=today), "source": "ocr"}


def read_capture(image: bytes, cfg: dict, today: Optional[date] = None, ocr_text: str = "") -> Dict[str, Any]:
    """Lit une capture (avec le texte de l'OCR en appui s'il y en a) ; relit une fois si rien n'est lu ou si une
    commande est incomplète."""
    best = None
    for attempt in (1, 2):
        started = time.monotonic()
        result = normalize(complete_from_ocr(_ask_model(image, cfg, ocr_text), ocr_text, today=today), today=today)
        complete = bool(result["orders"]) and all(order["complete"] for order in result["orders"])
        logger.info(f"[Captures] Lecture {attempt} : {len(result['orders'])} commande(s), "
                    f"{'complète' if complete else 'incomplète'}, {time.monotonic() - started:.1f} s")
        if complete:
            return result
        if best is None or len(result["orders"]) > len(best["orders"]):
            best = result
    return best
