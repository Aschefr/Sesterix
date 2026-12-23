"""Captures d'achats envoyées à l'assistant : enregistrement, lecture, recherche des débits, application.

Rien n'est écrit sur une opération sans « Appliquer » : la réponse de l'assistant ne contient que des propositions.
"""
import json
import logging
import os
import uuid
from datetime import date, datetime
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy.orm import Session

from app.models import Category, ChatMessage, ChatSession, GlobalConfig, Transaction
from app.services.chat.ollama_client import get_ollama_config
from app.services.purchase_capture import content
from app.services.purchase_capture.categories import suggest_categories
from app.services.purchase_capture.creation import mark_created, prepare_creation
from app.services.purchase_capture.matcher import match_orders, purchase_label
from app.services.smart_label.operation_names import mark_corrected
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
    prepare_creation(db, cards)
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


def note_created(db: Session, message_id: int, index: int, transaction_id: int) -> None:
    """L'opération créée depuis une carte : la carte ne la propose plus, même après un rechargement."""
    message = db.get(ChatMessage, message_id)
    cards = _cards_of(message) if message and message.role == "assistant" else []
    if not 0 <= index < len(cards) or not db.get(Transaction, transaction_id):
        raise CaptureError("capture_err_card")
    mark_created(db, message, index, transaction_id)


LABEL_LIMIT = 200
_EXPENSE_KINDS = ("expense_var", "expense_fixed")


def _set_category(db: Session, tx: Transaction, name: str) -> None:
    """Change la catégorie ; une dépense suit le type (fixe ou variable) de sa nouvelle catégorie. « » la retire."""
    if name == (tx.category or ""):
        return
    if name:
        category = db.query(Category).filter(Category.name == name).first()
        if not category:
            raise CaptureError("capture_err_category")
        if category.type in _EXPENSE_KINDS and tx.type in _EXPENSE_KINDS:
            tx.type = category.type
    tx.category = name or None


def _apply_one(db: Session, message_id: int, cards: List[dict], choice: Dict[str, Any], attach: bool,
               user_name: Optional[str]) -> Dict[str, Any]:
    from app.services.history_service import record_action, snapshot_entity

    index, transaction_id = choice["index"], choice["transaction_id"]
    if not 0 <= index < len(cards):
        raise CaptureError("capture_err_card")
    card = cards[index]
    if card["status"] not in ("matched", "ambiguous") or transaction_id not in [c["id"] for c in card["candidates"]]:
        raise CaptureError("capture_err_card")
    tx = db.get(Transaction, transaction_id)
    if not tx:
        raise CaptureError("capture_err_card")

    before = snapshot_entity(tx)
    typed = " ".join((choice.get("label") or "").split())[:LABEL_LIMIT]
    new_label = typed or card.get("new_label") or purchase_label(card.get("shop") or "", card["items"])
    if not choice.get("keep_label") and new_label:      # aucun article reconnu : le libellé reste celui de l'opération
        if not tx.raw_description:
            tx.raw_description = tx.description
        tx.description = new_label
    if choice.get("category") is not None:
        _set_category(db, tx, choice["category"])
    if (tx.description, tx.category) != (before.get("description"), before.get("category")):
        mark_corrected(tx)
    if attach and card.get("capture"):
        existing = [p for p in (tx.attachments or "").split(",") if p]
        if card["capture"] not in existing:
            tx.attachments = ",".join(existing + [card["capture"]])
    if user_name:
        tx.modified_by = user_name
        tx.modified_at = datetime.now().strftime("%Y-%m-%d %H:%M")
    db.flush()
    record_action(db, "transaction", tx.id, "UPDATE", before, snapshot_entity(tx), user_name=user_name)
    logger.info(f"[Captures] Carte {index} du message {message_id} appliquée sur l'opération {tx.id}")
    return {"index": index, "action_id": f"purchase_{index}", "transaction_id": tx.id,
            "attached": bool(attach and card.get("capture")), "description": tx.description}


def apply_cards(db: Session, message_id: int, choices: List[Dict[str, Any]],
                user_name: Optional[str] = None) -> List[Dict[str, Any]]:
    """Applique les propositions retenues, toutes ou aucune : libellé (celui des articles, celui que l'utilisateur a
    écrit, ou l'actuel avec keep_label), catégorie (None : inchangée) et capture jointe. Le libellé de la banque reste
    dans raw_description (comme pour les libellés intelligents). « Annuler » défait l'ensemble en une fois.
    Seule une opération proposée par la carte est acceptée ; une carte ne s'applique qu'une fois."""
    from app.services.history_service import action_group

    message = db.get(ChatMessage, message_id)
    cards = _cards_of(message) if message and message.role == "assistant" else []
    applied = json.loads(message.applied_actions) if message and message.applied_actions else []
    results: List[Dict[str, Any]] = []
    todo = []
    for choice in choices:
        action_id = f"purchase_{choice['index']}"
        if action_id in applied:
            results.append({"index": choice["index"], "action_id": action_id, "already_applied": True})
        else:
            todo.append(choice)
    if len({c["transaction_id"] for c in todo}) < len(todo) or len({c["index"] for c in todo}) < len(todo):
        raise CaptureError("capture_err_same_payment")
    try:
        attach = _attachments_enabled(db)
        with action_group():
            done = [_apply_one(db, message_id, cards, choice, attach, user_name) for choice in todo]
        if done:
            message.applied_actions = json.dumps(applied + [result["action_id"] for result in done])
        db.commit()
    except Exception:
        db.rollback()
        raise
    try:
        from app.services import stats_cache
        stats_cache.invalidate()
    except Exception as exc:
        logger.warning(f"[Captures] Échec invalidation cache stats : {exc}")
    return results + done


def apply_card(db: Session, message_id: int, index: int, transaction_id: int, category: Optional[str],
               user_name: Optional[str] = None, keep_label: bool = False) -> Dict[str, Any]:
    """Une seule carte : appli de téléphone pas encore à jour."""
    choice = {"index": index, "transaction_id": transaction_id, "category": category or None, "keep_label": keep_label}
    return {"success": True, **apply_cards(db, message_id, [choice], user_name)[0]}
