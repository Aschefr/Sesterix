"""Captures d'achats envoyées à l'assistant : enregistrement, lecture, recherche des débits, application.

Rien n'est écrit sur une opération sans « Appliquer » : la réponse de l'assistant ne contient que des propositions.
"""
import json
import logging
import os
import uuid
from datetime import date, datetime
from typing import Any, Dict, List, Optional, Tuple

import httpx
from sqlalchemy.orm import Session

from app.models import Category, ChatMessage, ChatSession, GlobalConfig, Transaction
from app.services.chat.ollama_client import get_ollama_config, post_chat
from app.services.purchase_capture import content
from app.services.purchase_capture.matcher import EXPENSE_TYPES, match_orders, purchase_label
from app.services.purchase_capture.reader import (MAX_IMAGE_BYTES, CaptureError, is_supported_image,
                                                  model_reads_images, read_capture, read_text_capture)

logger = logging.getLogger(__name__)

MAX_CAPTURES = 4
CAPTURES_DIR = "captures"


def _uploads_dir() -> str:
    from app.database import get_current_uploads_dir
    return get_current_uploads_dir()


def save_capture(data: bytes) -> str:
    """Enregistre l'image dans le dossier du profil ; renvoie son chemin « uploads/captures/… »."""
    folder = os.path.join(_uploads_dir(), CAPTURES_DIR)
    os.makedirs(folder, exist_ok=True)
    extension = "png" if data.startswith(b"\x89PNG") else "jpg"
    name = f"{uuid.uuid4().hex[:12]}.{extension}"
    with open(os.path.join(folder, name), "wb") as handle:
        handle.write(data)
    return f"uploads/{CAPTURES_DIR}/{name}"


def _expense_categories(db: Session) -> List[str]:
    rows = (db.query(Category.name)
            .filter(Category.is_closed.isnot(True), Category.type.in_(EXPENSE_TYPES)).order_by(Category.name).all())
    return [name for (name,) in rows if name]


def suggest_categories(db: Session, cfg: dict, cards: List[dict]) -> None:
    """Catégorie proposée pour chaque carte, choisie par le modèle parmi les catégories de dépenses existantes.
    Une simple suggestion (modifiable sur la carte) ; sans réponse du modèle, la carte n'en propose pas."""
    targets = [card for card in cards if card["status"] in ("matched", "ambiguous")]
    names = _expense_categories(db)
    if not targets or not names:
        return
    lines = "\n".join(f"{i}. " + "; ".join(item["label"] for item in card["items"]) for i, card in enumerate(targets))
    schema = {"type": "object", "properties": {"categories": {"type": "array", "items": {"type": "string", "enum": names + [""]}}},
              "required": ["categories"]}
    payload = {
        "model": cfg["model"], "stream": False, "think": False, "format": schema, "options": {"temperature": 0},
        "messages": [{"role": "user", "content": (
            "For each numbered purchase below, pick the best matching expense category from this list, or an empty "
            f"string if none fits. Answer with one category per purchase, in order.\nCategories: {json.dumps(names, ensure_ascii=False)}\n"
            f"Purchases:\n{lines}")}],
    }
    try:
        resp = post_chat(f"{cfg['url'].rstrip('/')}/api/chat", payload, timeout=httpx.Timeout(120.0, connect=10.0))
        picked = json.loads(resp.json()["message"]["content"]).get("categories") or []
    except Exception as exc:
        logger.warning(f"[Captures] Catégories non proposées : {exc}")
        return
    for card, name in zip(targets, picked):
        if name in names:
            card["category"] = name


def _read(data: bytes, text: str, cfg: dict, vision: bool, today: Optional[date]) -> Dict[str, Any]:
    """Modèle qui lit les images : il lit la capture, le texte de l'OCR en appui. Sans lui (IA coupée, modèle sans
    vision, Ollama injoignable) : règles appliquées au texte lu par l'OCR de l'appareil."""
    if vision:
        try:
            return {**read_capture(data, cfg, today=today, ocr_text=text), "source": "ai"}
        except CaptureError as exc:
            if exc.key != "capture_err_ollama" or not text.strip():
                raise
            logger.warning("[Captures] Ollama injoignable : lecture sans IA à partir du texte de l'OCR")
    return read_text_capture(text, today=today)


def process_captures(db: Session, session_id: int, images: List[bytes], prompt: str, lang: str,
                     today: Optional[date] = None, ocr_texts: Optional[List[str]] = None) -> Tuple[ChatMessage, ChatMessage]:
    """Lit les captures, cherche les débits et ajoute l'échange à la conversation. `ocr_texts` : texte lu sur
    l'appareil pour chaque image (vide si la lecture y a échoué)."""
    session = db.get(ChatSession, session_id)
    if not session:
        raise CaptureError("capture_err_session")
    if not images or len(images) > MAX_CAPTURES:
        raise CaptureError("capture_err_count", max=MAX_CAPTURES)
    for data in images:
        if len(data) > MAX_IMAGE_BYTES:
            raise CaptureError("capture_err_size", max=MAX_IMAGE_BYTES // (1024 * 1024))
        if not is_supported_image(data):
            raise CaptureError("capture_err_format")
    texts = [str(t or "") for t in (ocr_texts or [])][:len(images)]
    texts += [""] * (len(images) - len(texts))
    cfg = get_ollama_config(db)
    ai_on = bool(cfg.get("enabled") and cfg.get("url") and cfg.get("model"))
    vision = ai_on and model_reads_images(cfg) is not False
    if not vision and not any(text.strip() for text in texts):
        raise CaptureError("capture_err_no_text")

    paths, cards, orders = [], [], 0
    for data, text in zip(images, texts):
        path = save_capture(data)
        paths.append(path)
        reading = _read(data, text, cfg, vision, today)
        orders += len(reading["orders"])
        cards.extend(match_orders(db, reading, path, today=today))
    if ai_on:
        suggest_categories(db, cfg, cards)
    logger.info(f"[Captures] {len(images)} capture(s), {orders} commande(s), "
                f"{sum(c['status'] == 'matched' for c in cards)} débit(s) retrouvé(s) sur {len(cards)} carte(s)")

    user = ChatMessage(session_id=session_id, role="user", content=content.user_content(prompt, paths, lang))
    db.add(user)
    db.flush()
    reply = ChatMessage(session_id=session_id, role="assistant", content=content.reply_content(cards, orders, lang))
    db.add(reply)
    db.commit()
    return user, reply


def _cards_of(message: ChatMessage) -> List[dict]:
    found = content.PURCHASE_BLOCK_RE.search(message.content or "")
    if not found:
        return []
    try:
        return json.loads(found.group(1)).get("cards") or []
    except ValueError:
        return []


def _attachments_enabled(db: Session) -> bool:
    row = db.query(GlobalConfig).filter(GlobalConfig.key == "enable_attachments").first()
    return bool(row and row.value == "true")


def apply_card(db: Session, message_id: int, index: int, transaction_id: int, category: Optional[str],
               user_name: Optional[str] = None, keep_label: bool = False) -> Dict[str, Any]:
    """Donne à l'opération choisie le libellé des articles (sauf si l'utilisateur garde le sien sur la carte), pose la
    catégorie et joint la capture. Le libellé de la banque reste dans raw_description (comme pour les libellés
    intelligents).
    Seule une opération proposée par la carte est acceptée ; une carte ne s'applique qu'une fois."""
    from app.services.history_service import record_action, snapshot_entity

    message = db.get(ChatMessage, message_id)
    cards = _cards_of(message) if message and message.role == "assistant" else []
    if not 0 <= index < len(cards):
        raise CaptureError("capture_err_card")
    card = cards[index]
    action_id = f"purchase_{index}"
    applied = json.loads(message.applied_actions) if message.applied_actions else []
    if action_id in applied:
        return {"success": True, "already_applied": True, "action_id": action_id}
    if card["status"] not in ("matched", "ambiguous") or transaction_id not in [c["id"] for c in card["candidates"]]:
        raise CaptureError("capture_err_card")
    tx = db.get(Transaction, transaction_id)
    if not tx:
        raise CaptureError("capture_err_card")

    before = snapshot_entity(tx)
    new_label = card.get("new_label") or purchase_label(card.get("shop") or "", card["items"])
    if not keep_label and new_label:            # aucun article reconnu : le libellé reste celui de l'opération
        if not tx.raw_description:
            tx.raw_description = tx.description
        tx.description = new_label
    if category:
        if not db.query(Category).filter(Category.name == category).first():
            raise CaptureError("capture_err_category")
        tx.category = category
    attached = False
    if _attachments_enabled(db) and card.get("capture"):
        existing = [p for p in (tx.attachments or "").split(",") if p]
        if card["capture"] not in existing:
            tx.attachments = ",".join(existing + [card["capture"]])
        attached = True
    if user_name:
        tx.modified_by = user_name
        tx.modified_at = datetime.now().strftime("%Y-%m-%d %H:%M")
    db.flush()
    record_action(db, "transaction", tx.id, "UPDATE", before, snapshot_entity(tx), user_name=user_name)
    applied.append(action_id)
    message.applied_actions = json.dumps(applied)
    db.commit()
    try:
        from app.services import stats_cache
        stats_cache.invalidate()
    except Exception as exc:
        logger.warning(f"[Captures] Échec invalidation cache stats : {exc}")
    logger.info(f"[Captures] Carte {index} du message {message_id} appliquée sur l'opération {tx.id}")
    return {"success": True, "action_id": action_id, "transaction_id": tx.id, "attached": attached,
            "description": tx.description}
