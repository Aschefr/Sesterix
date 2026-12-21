"""
OmniBank-Local — Routeur Chat API.
Contrôleur déclaratif pour les sessions de discussion IA, l'envoi de messages en streaming SSE,
les actions interactives, les faits financiers mémorisés et l'auto-catégorisation.
"""

import json
import logging
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.database import get_db
from app.services import phone_access
from app.models import AIFact, Category, ChatMessage, ChatSession, OrgUser
from app.schemas.api_schemas import (
    AIFactCreate,
    AIFactOut,
    ChatContextUpdate,
    ChatMessageUpdate,
    ChatMessageVariantSwitch,
    ChatRegenerateContext,
    ChatSendMessage,
    ChatSessionCreate,
    ChatSessionUpdate,
    ChatSessionsBulkDelete,
)

# ─── Re-exports depuis les sous-modules pour rétrocompatibilité ──────────────
from app.services.chat.ollama_client import (  # noqa: F401
    call_ollama_async,
    call_ollama_sync,
    get_ollama_config,
)
from app.services.chat.chat_tools import *  # noqa: F401,F403
from app.services.purchase_capture.creation import live_actions
from app.services.chat.chat_tools import TOOLS, get_tools_for_role  # noqa: F401

from app.services.chat.chat_prompt import load_system_prompt, system_prompt_for_gauge  # noqa: F401
from app.services.chat.chat_snapshot import build_entity_snapshots  # noqa: F401
from app.services.chat.chat_compression import (  # noqa: F401
    context_usage,
    estimate_payload_tokens,
    estimate_tokens,
    generate_session_title,
    start_compression,
)
from app.services.chat.chat_orchestrator import (  # noqa: F401
    _generating_sessions,
    _notify_on_complete,
    autocategorize_transaction,
    detect_mentioned_month_year,
    execute_chat_action,
    generate_chat_stream,
    is_session_generating,
    register_notify_on_complete,
    cancel_notify_on_complete,
    stop_session_generation,
)

# Alias de compatibilité
_detect_mentioned_month_year = detect_mentioned_month_year

router = APIRouter(prefix="/api/chat", tags=["chat"])
logger = logging.getLogger(__name__)


# ─── Prompt système (Configuration › Assistant IA) ──────────────────────────

@router.get("/prompt/personality-default")
async def get_default_personality(lang: str = "fr"):
    """Textes par défaut des couches modifiables, pour les boutons « Restaurer » de Configuration.
    Le guide de l'interface dépend de la langue (libellés affichés à l'écran)."""
    from app.services.chat.chat_prompt import DEFAULT_PERSONALITY, default_app_guide
    return {"default": DEFAULT_PERSONALITY, "guide": default_app_guide(lang)}


@router.get("/prompt/preview")
async def preview_system_prompt(role: str = "advisor", lang: str = "fr", user_name: Optional[str] = None, db: Session = Depends(get_db)):
    """Prompt système final tel qu'envoyé au modèle, couche par couche, avec une estimation en tokens."""
    from app.services.chat.chat_prompt import build_system_prompt_layers
    categories = [c.name for c in db.query(Category).order_by(Category.name).all()]
    layers = build_system_prompt_layers(role, categories, lang, db=db, user_name=user_name)
    cfg = get_ollama_config(db)
    model = cfg.get("model")
    tools_tokens = estimate_payload_tokens([], get_tools_for_role(role), model)
    out = [{"id": l["id"], "text": l["text"], "tokens": estimate_payload_tokens([{"content": l["text"]}], None, model)} for l in layers]
    return {
        "role": role,
        "layers": out,
        "prompt_tokens": sum(l["tokens"] for l in out),
        "tools_tokens": tools_tokens,
        "num_ctx": cfg["num_ctx"],
    }


# ─── Sessions ───────────────────────────────────────────────────────────────

@router.get("/sessions")
async def list_sessions(db: Session = Depends(get_db)):
    from sqlalchemy import func
    # Sous-requête pour récupérer la date du dernier message échangé par session
    last_msg_sub = (
        db.query(
            ChatMessage.session_id,
            func.max(ChatMessage.timestamp).label("max_ts")
        )
        .group_by(ChatMessage.session_id)
        .subquery()
    )

    results = (
        db.query(
            ChatSession,
            func.coalesce(last_msg_sub.c.max_ts, ChatSession.created_at).label("last_activity")
        )
        .outerjoin(last_msg_sub, ChatSession.id == last_msg_sub.c.session_id)
        .order_by(func.coalesce(last_msg_sub.c.max_ts, ChatSession.created_at).desc())
        .all()
    )

    return [{
        "id": s.id,
        "title": s.title,
        "role": s.role,
        "created_at": s.created_at.isoformat() if s.created_at else None,
        "last_activity_at": (last_act.isoformat() if last_act else (s.created_at.isoformat() if s.created_at else None)),
        "has_compressed_context": bool(s.compressed_context),
    } for s, last_act in results]


@router.post("/sessions")
async def create_session(req: ChatSessionCreate, db: Session = Depends(get_db)):
    session = ChatSession(role=req.role)
    if req.title:
        session.title = req.title
    db.add(session)
    db.commit()
    db.refresh(session)
    return {
        "id": session.id,
        "title": session.title,
        "role": session.role,
        "created_at": session.created_at.isoformat() if session.created_at else None,
        "has_compressed_context": False,
    }


@router.put("/sessions/{id}")
async def update_session(id: int, req: ChatSessionUpdate, db: Session = Depends(get_db)):
    session = db.query(ChatSession).filter(ChatSession.id == id).first()
    if not session:
        raise HTTPException(status_code=404, detail="Session non trouvée")
    if req.title is not None:
        session.title = req.title
    if req.role is not None:
        session.role = req.role
    db.commit()
    return {"ok": True}


@router.delete("/sessions/{id}")
async def delete_session(id: int, db: Session = Depends(get_db)):
    session = db.query(ChatSession).filter(ChatSession.id == id).first()
    if not session:
        raise HTTPException(status_code=404, detail="Session non trouvée")
    db.delete(session)
    db.commit()
    return {"ok": True}


@router.post("/sessions/bulk-delete")
async def bulk_delete_sessions(req: ChatSessionsBulkDelete, db: Session = Depends(get_db)):
    """Supprime un lot de sessions de discussion et leurs messages associés."""
    if not req.session_ids:
        return {"deleted_count": 0}
    sessions = db.query(ChatSession).filter(ChatSession.id.in_(req.session_ids)).all()
    count = len(sessions)
    for s in sessions:
        db.delete(s)
    db.commit()
    return {"deleted_count": count}


@router.post("/sessions/{id}/regenerate-title")
async def regenerate_session_title_endpoint(id: int, db: Session = Depends(get_db)):
    """Régénère un titre concis (3 à 5 mots) à la demande pour une session donnée."""
    session = db.query(ChatSession).filter(ChatSession.id == id).first()
    if not session:
        raise HTTPException(status_code=404, detail="Session non trouvée")

    messages = db.query(ChatMessage).filter(ChatMessage.session_id == id).order_by(ChatMessage.timestamp.asc()).all()
    first_user_msg = next((m.content for m in messages if m.role == "user"), "")
    first_asst_msg = next((m.content for m in messages if m.role == "assistant"), "")
    context_hint = first_asst_msg[:300] if first_asst_msg else None

    from app.services.chat.chat_compression import extract_fallback_title, clean_llm_title, title_prompt
    from app.services.chat.ollama_client import get_ollama_config, call_ollama_sync

    new_title = extract_fallback_title(first_user_msg, context_hint=context_hint)
    cfg = get_ollama_config(db)

    prompt = title_prompt(first_user_msg, context_hint)
    try:
        # IA désactivée (adresse et modèle parfois encore enregistrés) : titre heuristique seulement
        raw = call_ollama_sync(prompt, cfg, extra_options={"temperature": 0.2, "num_predict": 30, "think": False}) if cfg.get("enabled") else ""
        cleaned = clean_llm_title(raw)
        if cleaned:
            new_title = cleaned
    except Exception as e:
        logger.debug(f"[Chat] Erreur regénération titre LLM pour session {id}: {e}")

    session.title = new_title
    db.commit()
    return {"id": session.id, "title": new_title}


@router.get("/sessions/{id}/generating")
async def is_session_generating_endpoint(id: int):
    """Vérifie si une réponse IA est actuellement en cours de génération pour cette session."""
    return {"generating": is_session_generating(id)}


@router.post("/sessions/{id}/notify-on-complete")
async def notify_on_complete_endpoint(id: int, db: Session = Depends(get_db)):
    """Enregistre qu'une notification doit être créée lorsque la génération se termine."""
    return register_notify_on_complete(id, db)


@router.post("/sessions/{id}/cancel-notify-on-complete")
async def cancel_notify_on_complete_endpoint(id: int):
    """Annule la demande de notification si l'utilisateur est revenu sur la vue du chat."""
    return cancel_notify_on_complete(id)


@router.post("/sessions/{id}/stop")
async def stop_generation_endpoint(id: int):
    """Arrête immédiatement la génération IA en cours pour cette session."""
    stopped = stop_session_generation(id)
    return {"ok": True, "stopped": stopped}


# ─── Messages & Contexte ───────────────────────────────────────────────────

@router.get("/sessions/{id}/messages")
async def get_session_messages(id: int, user_name: Optional[str] = None, lang: str = "fr", db: Session = Depends(get_db)):
    session = db.query(ChatSession).filter(ChatSession.id == id).first()
    if not session:
        raise HTTPException(status_code=404, detail="Session non trouvée")
    messages = db.query(ChatMessage).filter(ChatMessage.session_id == id).order_by(ChatMessage.timestamp.asc()).all()

    cfg = get_ollama_config(db)
    sys_prompt = system_prompt_for_gauge(db, session.role, lang, session.id, user_name,
                                         lambda: [c.name for c in db.query(Category).order_by(Category.name).all()])
    usage = context_usage(sys_prompt, session, messages, get_tools_for_role(session.role), cfg)

    return {
        "compressed_context": session.compressed_context,
        "compressing": bool(session.compressing),
        "last_compressed_message_id": session.last_compressed_message_id,
        "bubble_after_id": session.bubble_after_id,
        "compression_stack": session.compression_stack,
        "messages": [{
            "id": m.id,
            "role": m.role,
            "content": m.content,
            "timestamp": m.timestamp.isoformat() if m.timestamp else None,
            "entity_snapshots": json.loads(m.entity_snapshots) if m.entity_snapshots else None,
            "applied_actions": live_actions(db, json.loads(m.applied_actions)) if m.applied_actions else [],
            "variants": m.get_variants_list() if m.variants else None,
            "active_variant_index": m.active_variant_index or 0,
        } for m in messages],
        "token_usage": usage,
    }


@router.put("/sessions/{id}/context")
async def update_session_context(id: int, req: ChatContextUpdate, db: Session = Depends(get_db)):
    session = db.query(ChatSession).filter(ChatSession.id == id).first()
    if not session:
        raise HTTPException(status_code=404, detail="Session non trouvée")
    session.compressed_context = req.compressed_context
    db.commit()
    return {"ok": True}


@router.delete("/sessions/{id}/compressed-context")
async def delete_compressed_context(id: int, db: Session = Depends(get_db)):
    """Réinitialise le résumé de contexte compressé pour revenir en mode brut."""
    session = db.query(ChatSession).filter(ChatSession.id == id).first()
    if not session:
        raise HTTPException(status_code=404, detail="Session non trouvée")
    session.compressed_context = None
    session.last_compressed_message_id = None
    session.bubble_after_id = None
    session.compression_stack = None
    session.compressing = False
    db.commit()
    return {"ok": True}


@router.get("/sessions/{id}/compression-status")
async def get_compression_status(id: int, db: Session = Depends(get_db)):
    """Retourne l'état actuel de la compression en cours pour le polling frontend."""
    session = db.query(ChatSession).filter(ChatSession.id == id).first()
    if not session:
        raise HTTPException(status_code=404, detail="Session non trouvée")
    return {
        "compressing": bool(session.compressing),
        "compressed_context": session.compressed_context,
        "last_compressed_message_id": session.last_compressed_message_id,
        "bubble_after_id": session.bubble_after_id,
        "compression_stack": session.compression_stack,
    }


@router.post("/sessions/{id}/regenerate-compressed-context")
async def regenerate_compressed_context(id: int, req: ChatRegenerateContext, lang: str = "fr", db: Session = Depends(get_db)):
    """Relance la compression avec une instruction optionnelle personnalisée."""
    session = db.query(ChatSession).filter(ChatSession.id == id).first()
    if not session:
        raise HTTPException(status_code=404, detail="Session non trouvée")

    cfg = get_ollama_config(db)
    if not cfg["enabled"] or not cfg["url"] or not cfg["model"]:
        raise HTTPException(status_code=400, detail="Ollama URL ou Modèle non configuré.")

    messages = db.query(ChatMessage).filter(ChatMessage.session_id == id).order_by(ChatMessage.timestamp.asc()).all()

    session.last_compressed_message_id = None
    session.bubble_after_id = None
    session.compression_stack = None
    db.commit()

    new_context = await start_compression(db, session, messages, cfg, lang=lang, custom_instruction=req.instruction)
    if new_context is None:
        raise HTTPException(status_code=500, detail="La compression a échoué. Vérifiez votre configuration Ollama.")

    return {"compressed_context": new_context}


@router.delete("/messages/{id}")
async def delete_message(id: int, db: Session = Depends(get_db)):
    message = db.query(ChatMessage).filter(ChatMessage.id == id).first()
    if not message:
        raise HTTPException(status_code=404, detail="Message non trouvé")

    session_id = message.session_id

    subsequent = db.query(ChatMessage).filter(
        ChatMessage.session_id == session_id,
        ChatMessage.timestamp > message.timestamp,
    ).all()
    for m in subsequent:
        db.delete(m)

    db.delete(message)

    session = db.query(ChatSession).filter(ChatSession.id == session_id).first()
    if session and session.last_compressed_message_id and message.id <= session.last_compressed_message_id:
        session.compressed_context = None
        session.last_compressed_message_id = None
        session.bubble_after_id = None
        session.compression_stack = None

    db.commit()
    return {"ok": True}


@router.post("/messages/{id}/recover-actions")
async def recover_message_actions(id: int, lang: str = "fr", db: Session = Depends(get_db)):
    """
    Bouton « Générer les cartes d'actions » : redemande au modèle l'appel d'outil de l'action annoncée
    dans un message assistant, ajoute les cartes au message en base et les retourne pour affichage immédiat.
    """
    message = db.query(ChatMessage).filter(ChatMessage.id == id).first()
    if not message:
        raise HTTPException(status_code=404, detail="Message non trouvé")
    if message.role != "assistant":
        raise HTTPException(status_code=400, detail="Seuls les messages de l'assistant peuvent être analysés")

    from app.services.chat.chat_orchestrator import recover_actions_with_model, append_recovered_actions
    try:
        actions = await recover_actions_with_model(db, message, lang)
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))
    if not actions:
        return {"ok": False, "message": "Le modèle n'a préparé aucune action pour ce message.", "actions": []}

    new_content = append_recovered_actions(message.content, actions)
    message.content = new_content
    db.commit()

    return {
        "ok": True,
        "actions": actions,
        "new_content": new_content
    }


@router.post("/sessions/{id}/system-message")
async def add_system_message(id: int, req: ChatSendMessage, db: Session = Depends(get_db)):
    """Insère un message système ou assistant sans déclencher de génération IA."""
    session = db.query(ChatSession).filter(ChatSession.id == id).first()
    if not session:
        raise HTTPException(status_code=404, detail="Session non trouvée")

    if req.update_last_assistant:
        last_msg = db.query(ChatMessage).filter(ChatMessage.session_id == id).order_by(ChatMessage.timestamp.desc()).first()
        if last_msg and last_msg.role == "assistant":
            last_msg.content = req.content
            db.commit()
            return {"ok": True}

    msg = ChatMessage(session_id=id, role=req.role or "assistant", content=req.content)
    db.add(msg)
    db.commit()
    return {"ok": True}


# ─── Actions & Streaming SSE ───────────────────────────────────────────────

class ChatApplyActionRequest(BaseModel):
    action: str
    params: dict
    message_id: Optional[int] = None
    action_id: Optional[str] = None
    user_name: Optional[str] = None


@router.post("/apply-action")
async def apply_chat_action(req: ChatApplyActionRequest, request: Request, db: Session = Depends(get_db)):
    """Exécute une action financière interactive validée par l'utilisateur."""
    user_name = req.user_name or request.headers.get("x-user-name")
    if user_name:
        from urllib.parse import unquote
        user_name = unquote(user_name).strip()
    return execute_chat_action(
        db,
        req.action,
        req.params,
        message_id=req.message_id,
        action_id=req.action_id,
        user_name=user_name,
        vault_token=request.headers.get("x-omnibank-vault-token"),
        # Téléphone associé de l'accès Wi-Fi : un relevé peut s'appuyer sur le coffre ouvert sur le PC
        server_vault=phone_access.paired_phone(request.client.host if request.client else None,
                                               request.cookies.get(phone_access.DEVICE_COOKIE)),
    )


@router.post("/sessions/{id}/message")
async def send_message(id: int, req: ChatSendMessage, request: Request = None, db: Session = Depends(get_db)):
    """Envoie un message utilisateur et diffuse la réponse IA en flux SSE."""
    return StreamingResponse(
        generate_chat_stream(id, req, request, db),
        media_type="text/event-stream",
        headers={"X-Accel-Buffering": "no"},
    )


@router.post("/sessions/{id}/regenerate")
async def regenerate_response(id: int, lang: str = "fr", request: Request = None, db: Session = Depends(get_db)):
    """Régénère la dernière réponse de l'assistant sous forme d'une nouvelle variante sans perdre l'ancienne."""
    session = db.query(ChatSession).filter(ChatSession.id == id).first()
    if not session:
        raise HTTPException(status_code=404, detail="Session non trouvée")

    last_assistant_msg = db.query(ChatMessage).filter(
        ChatMessage.session_id == id,
        ChatMessage.role == "assistant"
    ).order_by(ChatMessage.timestamp.desc()).first()

    last_user_msg = db.query(ChatMessage).filter(
        ChatMessage.session_id == id,
        ChatMessage.role == "user"
    ).order_by(ChatMessage.timestamp.desc()).first()
    if not last_user_msg:
        raise HTTPException(status_code=400, detail="Aucun message utilisateur à régénérer")

    # Cibler le message assistant existant pour créer une variante v2, v3... sans supprimer l'historique
    target_id = last_assistant_msg.id if last_assistant_msg else None
    req = ChatSendMessage(content=last_user_msg.content, target_message_id=target_id, lang=lang)
    return await send_message(id, req, request=request, db=db)


@router.patch("/messages/{id}/variant")
async def switch_message_variant(id: int, req: ChatMessageVariantSwitch, db: Session = Depends(get_db)):
    """Bascule la variante active d'un message assistant et synchronise son contenu affiché."""
    message = db.query(ChatMessage).filter(ChatMessage.id == id).first()
    if not message:
        raise HTTPException(status_code=404, detail="Message non trouvé")
    if not message.set_active_variant(req.variant_index):
        raise HTTPException(status_code=400, detail="Index de variante invalide")
    db.commit()
    return {
        "ok": True,
        "message_id": message.id,
        "active_variant_index": message.active_variant_index,
        "content": message.content
    }


@router.delete("/messages/{id}/variants/{index}")
async def delete_message_variant(id: int, index: int, db: Session = Depends(get_db)):
    """Supprime une variante spécifique d'un message assistant (si au moins 2 variantes existent)."""
    message = db.query(ChatMessage).filter(ChatMessage.id == id).first()
    if not message:
        raise HTTPException(status_code=404, detail="Message non trouvé")

    v_list = message.get_variants_list()
    if len(v_list) <= 1:
        raise HTTPException(status_code=400, detail="Impossible de supprimer la seule version existante")
    if not (0 <= index < len(v_list)):
        raise HTTPException(status_code=400, detail="Index de variante invalide")

    v_list.pop(index)
    message.variants = json.dumps(v_list, ensure_ascii=False)
    new_active = message.active_variant_index
    if new_active >= len(v_list):
        new_active = len(v_list) - 1
    elif new_active > index:
        new_active -= 1
    message.set_active_variant(new_active)
    db.commit()

    return {
        "ok": True,
        "message_id": message.id,
        "active_variant_index": message.active_variant_index,
        "content": message.content,
        "variants_count": len(v_list)
    }


@router.put("/messages/{id}")
async def edit_message(id: int, req: ChatMessageUpdate, request: Request = None, db: Session = Depends(get_db)):
    message = db.query(ChatMessage).filter(ChatMessage.id == id).first()
    if not message or message.role != "user":
        raise HTTPException(status_code=400, detail="Seuls les messages utilisateur peuvent être édités")

    session_id = message.session_id

    subsequent = db.query(ChatMessage).filter(
        ChatMessage.session_id == session_id,
        ChatMessage.timestamp > message.timestamp,
    ).all()
    for m in subsequent:
        db.delete(m)

    db.delete(message)
    db.commit()

    send_req = ChatSendMessage(content=req.content, lang=req.lang)
    return await send_message(session_id, send_req, request=request, db=db)


# ─── Auto-catégorisation ───────────────────────────────────────────────────

class AutoCatRequest(BaseModel):
    description: str
    amount: float = None
    tx_type: Optional[str] = None
    type: Optional[str] = None


@router.post("/autocategorize")
async def autocategorize(req: AutoCatRequest, db: Session = Depends(get_db)):
    """Suggère une catégorie pour une opération via Ollama en respectant le type de flux."""
    tx_t = req.tx_type or req.type
    return await autocategorize_transaction(db, req.description, req.amount, tx_type=tx_t)


# ─── Faits Financiers (AIFacts) ─────────────────────────────────────────────

@router.get("/facts", response_model=List[AIFactOut])
def get_ai_facts(user_name: Optional[str] = None, db: Session = Depends(get_db)):
    from app.services.chat.facts import is_expired, noted_on
    try:
        user_id = None
        if user_name:
            user = db.query(OrgUser).filter(OrgUser.name == user_name).first()
            if user:
                user_id = user.id

        query = db.query(AIFact)
        if user_id:
            query = query.filter((AIFact.user_id == user_id) | (AIFact.user_id.is_(None)))
        else:
            query = query.filter(AIFact.user_id.is_(None))

        facts = query.all()

        res = []
        for f in facts:
            u_name = None
            if f.user_id:
                u = db.query(OrgUser).filter(OrgUser.id == f.user_id).first()
                if u:
                    u_name = u.name

            res.append(AIFactOut(
                id=f.id,
                fact_key=f.fact_key,
                fact_value=f.fact_value,
                session_id=f.session_id,
                user_id=f.user_id,
                user_name=u_name,
                valid_until=f.valid_until,
                noted_on=noted_on(f),
                expired=is_expired(f),
            ))
        return res
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/facts")
def update_or_create_ai_fact(req: AIFactCreate, db: Session = Depends(get_db)):
    from app.services.chat.facts import KEEP, upsert_fact
    try:
        upsert_fact(db, req.fact_key, req.fact_value, user_name=req.user_name, session_id=req.session_id,
                    private_to_session=bool(req.private_to_session),
                    valid_until=req.valid_until if "valid_until" in req.model_fields_set else KEEP)
        return {"ok": True}
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/facts/{fact_id}")
def delete_ai_fact(fact_id: int, db: Session = Depends(get_db)):
    try:
        fact = db.query(AIFact).filter(AIFact.id == fact_id).first()
        if not fact:
            raise HTTPException(status_code=404, detail="Fait non trouvé")

        db.delete(fact)
        db.commit()
        return {"ok": True}
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=str(e))
