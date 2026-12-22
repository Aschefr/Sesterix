"""
OmniBank-Local — Chat Orchestrator Service.
Gère l'orchestration du streaming SSE, l'exécution des actions IA, le cycle de vie
des sessions de discussion et l'auto-catégorisation via Ollama.
"""

import asyncio
import json
import logging
import re
import threading
from datetime import date, datetime, timezone
from typing import Any, AsyncGenerator, Dict, List, Optional, Tuple

import httpx
from fastapi import HTTPException, Request
from sqlalchemy.orm import Session, sessionmaker

from app.database import get_engine, SessionLocal
from app.models import Account, Budget, Category, ChatMessage, ChatSession, GlobalConfig, Notification, OrgUser
from app.schemas.api_schemas import ChatSendMessage
from app.services.chat.chat_compression import (
    build_replay_messages,
    clean_for_replay,
    compaction_threshold,
    context_usage,
    estimate_payload_tokens,
    generate_session_title,
    record_real_usage,
    start_compression,
)
from app.services.chat.announced_action_fill import fill_announced_actions
from app.services.chat.answer_guard import (announces_decided_action, claims_done_action, done_claim_notice,
                                            lookup_notice, lookup_nudge, strip_internal_refs,
                                            unbacked_lookup_claim)
from app.services.chat.chat_prompt import load_system_prompt
from app.services.chat.chat_snapshot import build_entity_snapshots
from app.services.chat.tools.dispatch import UnknownTool, run_tool
from app.services.chat.thinking import THINK_RE as _THINK_RE, split_thinking, without_thinking
from app.services.chat.memory_guard import (MEMORY_TOOLS, PENDING_MEMORY_RESULT, memory_card, memory_notice, memory_nudge,
                                            pending_memory_notice, unsaved_memory_claim)
from app.services.chat.chat_tools import (
    TOOLS,
    get_tools_for_role,
    WRITE_TOOL_NAMES,
    ACTION_NAMES,
    ROLE_ACTION_NAMES,
    InvalidWriteCall,
    to_card_action,
)
from app.services.chat.ollama_client import get_ollama_config, missing_model_message, normalize_num_ctx, post_chat_async, strip_thinking
from app.services.chat.text_tool_calls import extract_text_tool_calls

logger = logging.getLogger(__name__)

def _without_server_blocks(text: str) -> str:
    """Les blocs « purchase » et « captures » sont faits par le serveur : écrits par le modèle, ils ne valent rien."""
    return re.sub(r'```[ \t]*(purchase|captures)\b', '```text', text, flags=re.IGNORECASE)


def _resolve_profile_id(profile_id: Optional[str] = None) -> str:
    if profile_id:
        return profile_id
    # Profil supprimé entre-temps : une erreur, jamais le profil par défaut (son PIN n'a pas été vérifié)
    from app.profile_manager import get_active_profile
    return get_active_profile()["id"]

# Ensembles en mémoire pour le suivi des générations en cours et notifications : {(profile_id, session_id)}
_generating_sessions = set()
_notify_on_complete = set()
_running_tasks: Dict[Tuple[str, int], asyncio.Task] = {}


def is_session_generating(session_id: int, profile_id: Optional[str] = None) -> bool:
    """Indique si une génération IA est actuellement en cours pour cette session dans le profil donné."""
    pid = _resolve_profile_id(profile_id)
    key = (pid, session_id)
    task = _running_tasks.get(key)
    if task and task.done():
        _running_tasks.pop(key, None)
        _generating_sessions.discard(key)
        return False
    return key in _generating_sessions


def stop_session_generation(session_id: int, profile_id: Optional[str] = None) -> bool:
    """Arrête immédiatement la génération IA en cours pour une session donnée."""
    pid = _resolve_profile_id(profile_id)
    key = (pid, session_id)
    _generating_sessions.discard(key)
    _notify_on_complete.discard(key)
    task = _running_tasks.pop(key, None)
    if task and not task.done():
        task.cancel()
        logger.info(f"[Chat] Tâche de génération annulée pour session {session_id} (profil={pid})")
        return True
    return False


def register_notify_on_complete(session_id: int, db: Session, profile_id: Optional[str] = None) -> dict:
    """Enregistre qu'une notification doit être créée lorsque la réponse IA est prête."""
    pid = _resolve_profile_id(profile_id)
    key = (pid, session_id)
    if key in _generating_sessions:
        _notify_on_complete.add(key)
    else:
        logger.info(f"[Chat] Génération déjà terminée pour la session {session_id} (profil={pid}) — notification immédiate")
        notif = Notification(
            type="system",
            title="Réponse IA disponible 💬",
            content="Votre conseiller IA a terminé sa réponse. Retrouvez-la dans votre conversation.",
            link_data=json.dumps({"session_id": session_id}),
            is_read=False,
            created_at=datetime.now(timezone.utc),
        )
        db.add(notif)
        db.commit()
    return {"ok": True}


def cancel_notify_on_complete(session_id: int, profile_id: Optional[str] = None) -> dict:
    """Annule la demande de notification de fin de génération si l'utilisateur est revenu sur la vue."""
    pid = _resolve_profile_id(profile_id)
    key = (pid, session_id)
    _notify_on_complete.discard(key)
    return {"ok": True}


def detect_mentioned_month_year(text: str, default_year: int, default_month: int, require_month: bool = False) -> Tuple[int, int]:
    """
    Détecte les mentions de mois/années dans une question utilisateur ou une réponse.
    Protège strictement contre les collisions avec des montants financiers (ex: '2036 € dépensés', '2000 € alloués').
    `require_month` (texte de la réponse) : une année seule ne change pas la période. Une réponse qui cite
    « Impôts - Complément 2025 » montrait sinon ses étiquettes avec les chiffres de l'an passé.
    """
    if not text:
        return default_year, default_month
    text_lower = text.lower()

    # 1. Mots-clés temporels relatifs
    if re.search(r'\b(le mois prochain|mois prochain)\b', text_lower):
        if default_month == 12:
            return default_year + 1, 1
        return default_year, default_month + 1
    if re.search(r'\b(le mois dernier|mois dernier|mois pr[eé]c[eé]dent)\b', text_lower):
        if default_month == 1:
            return default_year - 1, 12
        return default_year, default_month - 1
    if re.search(r'\b(l\'ann[eé]e prochaine|ann[eé]e prochaine)\b', text_lower):
        return default_year + 1, default_month
    if re.search(r'\b(l\'ann[eé]e derni[eè]re|l\'an pass[eé]|ann[eé]e pass[eé]e)\b', text_lower):
        return default_year - 1, default_month

    months_map = {
        "janvier": 1, "january": 1, "janv": 1,
        "février": 2, "fevrier": 2, "february": 2, "fevr": 2, "févr": 2,
        "mars": 3, "march": 3,
        "avril": 4, "april": 4, "avr": 4,
        "mai": 5, "may": 5,
        "juin": 6, "june": 6,
        "juillet": 7, "july": 7, "juil": 7,
        "août": 8, "aout": 8, "august": 8,
        "septembre": 9, "september": 9, "sept": 9,
        "octobre": 10, "october": 10, "oct": 10,
        "novembre": 11, "november": 11, "nov": 11,
        "décembre": 12, "decembre": 12, "december": 12, "dec": 12, "déc": 12,
    }

    # 2. Formats combinés stricts (Mois / Année explicites)
    # Ex: 10/2026 ou 10-2026
    m_slash = re.search(r'\b(0?[1-9]|1[0-2])[\/\-](202[0-9]|203[0-9])\b', text_lower)
    if m_slash:
        return int(m_slash.group(2)), int(m_slash.group(1))

    # Ex: 2026-10
    y_slash = re.search(r'\b(202[0-9]|203[0-9])[\/\-](0?[1-9]|1[0-2])\b', text_lower)
    if y_slash:
        return int(y_slash.group(1)), int(y_slash.group(2))

    # Ex: 'octobre 2026'
    for name, m_num in months_map.items():
        m_combo = re.search(r'\b' + name + r'\s+(202[0-9]|203[0-9])\b', text_lower)
        if m_combo:
            return int(m_combo.group(1)), m_num

    # 3. Détection séparée du mois
    detected_month = None
    for name, m_num in months_map.items():
        if re.search(r'\b' + name + r'\b', text_lower):
            detected_month = m_num
            break

    if require_month and detected_month is None:
        return default_year, default_month

    # 4. Détection prudente de l'année (exclusion absolue des montants financiers)
    detected_year = default_year
    # Recherche prioritaire : année précédée d'un marqueur temporel ('en 2026', 'pour 2026', 'année 2026')
    y_explicit = re.search(r'\b(?:en|pour|ann[eé]e|exercice|sur|de)\s+(202[0-9]|203[0-9])\b(?!\s*(?:€|eur|euros?|\$|k€|\%))', text_lower)
    if y_explicit:
        detected_year = int(y_explicit.group(1))
    else:
        for match in re.finditer(r'\b(202[0-9]|203[0-9])\b', text_lower):
            cand_y = int(match.group(1))
            start, end = match.span()
            after_str = text_lower[end:end+25]
            before_str = text_lower[max(0, start-25):start]

            # Exclure si suivi d'une devise ou d'un terme financier
            if re.match(r'^\s*(?:€|eur|euros?|\$|k€|\%|d[eé]pens[eé]s?|allou[eé]s?|engag[eé]s?|restants?|factur[eé]s?|pay[eé]s?)', after_str):
                continue
            # Exclure si précédé par des indicateurs de montant (+, -, €, 'de', 'soit', 'dépassement de')
            if re.search(r'(?:[+–-]|€|\$|de|soit|atteignant|d[eé]passement\s+de)\s*$', before_str):
                continue

            detected_year = cand_y
            break

    return detected_year, detected_month or default_month


def _visible_answer(text: str) -> str:
    """La réponse telle qu'affichée : sans le raisonnement du modèle (<think>, même non refermé) ni les marqueurs."""
    text = without_thinking(text, unclosed=True)
    return re.sub(r'<!--.*?-->', '', text, flags=re.DOTALL)


# Outils du modèle qui préparent une carte, et actions des cartes (un modèle qui se souvient d'un ancien nom)
WRITE_TOOLS = set(WRITE_TOOL_NAMES) | ACTION_NAMES


_ACTIONS_IN_FLIGHT: set = set()
_ACTIONS_LOCK = threading.Lock()


def execute_chat_action(
    db: Session,
    action: str,
    params: dict,
    message_id: Optional[int] = None,
    action_id: Optional[str] = None,
    user_name: Optional[str] = None,
    vault_token: Optional[str] = None,
    server_vault: bool = False
) -> dict:
    """
    Exécute de manière transactionnelle une action interactive validée par l'utilisateur.
    Garantit l'idempotence (anti-double application, y compris requêtes concurrentes),
    la traçabilité et l'invalidation de cache.
    """
    if not (message_id and action_id):
        return _execute_chat_action_unlocked(db, action, params, message_id, action_id, user_name=user_name, vault_token=vault_token, server_vault=server_vault)

    key = (_resolve_profile_id(), message_id, action_id)
    with _ACTIONS_LOCK:
        if key in _ACTIONS_IN_FLIGHT:
            logger.info(f"[Chat Action] Action {action_id} déjà en cours d'exécution (message {message_id}). Rejet concurrent.")
            raise HTTPException(status_code=409, detail="Action déjà en cours d'exécution.")
        _ACTIONS_IN_FLIGHT.add(key)
    try:
        return _execute_chat_action_unlocked(db, action, params, message_id, action_id, user_name=user_name, vault_token=vault_token, server_vault=server_vault)
    finally:
        with _ACTIONS_LOCK:
            _ACTIONS_IN_FLIGHT.discard(key)


def _execute_chat_action_unlocked(
    db: Session,
    action: str,
    params: dict,
    message_id: Optional[int] = None,
    action_id: Optional[str] = None,
    user_name: Optional[str] = None,
    vault_token: Optional[str] = None,
    server_vault: bool = False
) -> dict:
    # Validation du mode Organisation (audit point #9)
    from app.services.budget_service import is_org_mode as _org_mode_active
    is_org_mode = _org_mode_active(db)
    if is_org_mode:
        active_users = db.query(OrgUser).filter(OrgUser.is_active == True).all()
        if active_users:
            effective_user = (user_name or (params.get("user_name") if isinstance(params, dict) else None) or "").strip()
            if not effective_user:
                raise HTTPException(status_code=403, detail="Action non autorisée : veuillez sélectionner un utilisateur actif en mode Organisation.")
            matched = next((u for u in active_users if u.name.strip().lower() == effective_user.lower()), None)
            if not matched:
                raise HTTPException(status_code=403, detail=f"Action non autorisée : l'utilisateur '{effective_user}' est inactif ou introuvable en mode Organisation.")
            user_name = matched.name
    elif not user_name and isinstance(params, dict):
        user_name = params.get("user_name")

    if user_name and isinstance(user_name, str):
        user_name = user_name.strip() or None

    msg = None
    if message_id:
        msg = db.query(ChatMessage).filter(ChatMessage.id == message_id).first()
        if msg and action_id:
            try:
                applied = json.loads(msg.applied_actions) if msg.applied_actions else []
            except Exception:
                applied = []
            if action_id in applied:
                logger.info(f"[Chat Action] Action {action_id} déjà appliquée sur le message {message_id}. Rejet idempotent.")
                return {
                    "success": True,
                    "already_applied": True,
                    "message": "Cette action a déjà été exécutée.",
                    "action_id": action_id
                }

    if action not in ACTION_NAMES and action not in MEMORY_TOOLS:
        raise HTTPException(status_code=400, detail=f"Action '{action}' non reconnue")
    res = run_tool(db, action, params, force_write=True, user_name=user_name or params.get("user_name"),
                   session_id=params.get("session_id"), vault_token=vault_token, server_vault=server_vault)

    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "Erreur lors de l'exécution"))

    # Invalidation du cache statistique de bord de l'application (Zero F5)
    try:
        from app.services import stats_cache
        stats_cache.invalidate()
    except Exception as e:
        logger.warning(f"[Chat Action] Échec invalidation cache stats: {e}")

    # Enregistrement de l'action appliquée sur le message
    if msg and action_id:
        try:
            applied = json.loads(msg.applied_actions) if msg.applied_actions else []
        except Exception:
            applied = []
        if action_id not in applied:
            applied.append(action_id)
            msg.applied_actions = json.dumps(applied)
            db.commit()

    return res


def budget_messages_for_context(
    messages: List[Dict[str, Any]],
    num_ctx: int,
    min_headroom: int = 3500,
    tools: Optional[List[Dict[str, Any]]] = None,
    model: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    Garantit que le payload envoyé à Ollama ne sature pas la fenêtre de contexte num_ctx,
    en réservant au moins min_headroom tokens pour la réflexion et la génération de la réponse,
    ainsi que l'empreinte mémoire des outils (tools schema).
    1. Déduit l'empreinte des outils du budget total disponible.
    2. Tronque les retours d'outils massifs (> 4000 caractères).
    3. Si le total reste excessif, condense les messages intermédiaires d'historique.
    """
    tools_tokens = estimate_payload_tokens([], tools, model) if tools else 0
    max_prompt_tokens = max(1000, num_ctx - min_headroom - tools_tokens)

    def _weight(msgs):
        return estimate_payload_tokens(msgs, None, model)

    pruned = [dict(m) for m in messages]
    current_tokens = _weight(pruned)
    if current_tokens <= max_prompt_tokens:
        return pruned

    logger.info(f"[Chat Context Budget] Poids initial {current_tokens} tokens (+ {tools_tokens} tokens outils) > limite {max_prompt_tokens} (num_ctx={num_ctx}). Optimisation du payload...")

    # Passe 1 : Réduire les sorties d'outils massives (> 4000 chars)
    for m in pruned:
        if m.get("role") == "tool" and isinstance(m.get("content"), str):
            c = m["content"]
            if len(c) > 4000:
                logger.info(f"[Chat Context Budget] Rognage outil '{m.get('name')}' : {len(c)} chars -> 4000 chars")
                m["content"] = c[:4000] + "\n[...données tronquées pour respecter la fenêtre mémoire...]"

    current_tokens = _weight(pruned)
    if current_tokens <= max_prompt_tokens:
        logger.info(f"[Chat Context Budget] Payload optimisé à {current_tokens} tokens après rognage d'outils")
        return pruned

    # Passe 2 : Prunage de l'historique conversationnel intermédiaire
    sys_msg = pruned[0] if pruned and pruned[0].get("role") == "system" else None
    rest = pruned[1:] if sys_msg else pruned

    # Les messages récents (les 3 derniers : requête utilisateur active + tool calls actuels) sont intangibles
    preserve_count = min(3, len(rest))
    tail = rest[-preserve_count:]
    middle = rest[:-preserve_count]

    while middle and _weight([sys_msg] + middle + tail if sys_msg else middle + tail) > max_prompt_tokens:
        removed = middle.pop(0)
        logger.info(f"[Chat Context Budget] Élagage message ancien ({removed.get('role')}) pour libérer de la mémoire")

    summary_notice = {"role": "system", "content": "[Historique antérieur condensé pour respecter la fenêtre de contexte]"}
    final_msgs = ([sys_msg] if sys_msg else []) + ([summary_notice] if len(middle) < len(rest) - preserve_count else []) + middle + tail
    final_tokens = _weight(final_msgs)
    logger.info(f"[Chat Context Budget] Payload final ajusté à {final_tokens} tokens (marge garantie: {num_ctx - final_tokens - tools_tokens} tokens)")
    return final_msgs


# Plafond de la réponse du tour de synthèse forcée (sans outils ni réflexion)
SYNTHESIS_MAX_TOKENS = 2048


def _norm_paragraph(p: str) -> str:
    return re.sub(r'[\W_]+', ' ', p.lower()).strip()


def merge_phase_texts(accumulated: str, new: str) -> str:
    """
    Fusionne le texte d'un nouveau tour de génération avec l'analyse déjà produite.
    Les modèles reprennent souvent tout ou partie de leur analyse après un appel d'outil :
    les paragraphes déjà présents (à la ponctuation/casse près) ne sont pas répétés.
    Seul le texte visible est comparé paragraphe par paragraphe. Un bloc de réflexion reste entier : découpé, son
    </think> passerait pour un doublon du précédent et la réflexion déborderait dans la réponse.
    """
    acc = (accumulated or "").strip()
    new = (new or "").strip()
    if not acc:
        return new
    if not new:
        return acc

    def _pieces(text):
        for is_thinking, part in split_thinking(text):
            for p in [part] if is_thinking else re.split(r'\n\s*\n', part):
                if _norm_paragraph(p):
                    yield (is_thinking, _norm_paragraph(p)), p.strip()

    seen = {key for key, _ in _pieces(acc)}
    kept = [p for key, p in _pieces(new) if key not in seen]
    if not kept:
        return acc
    if without_thinking(acc) != without_thinking(acc, unclosed=True):
        acc += "\n</think>"
    return acc + "\n\n" + "\n\n".join(kept)


_PROMISE_RE = re.compile(
    r"\bj['’]ai (?:également |aussi )?prépar[ée]|\bje (?:vous )?(?:ai |viens d['’])?prépar[ée]|valider ci-dessous|"
    r"\bi(?: have|'ve) (?:also )?prepared\b|validate (?:it |them )?below|review and (?:validate|confirm)",
    re.IGNORECASE,
)
# « Souhaitez-vous que je prépare… ? » propose une action, elle ne l'annonce pas
_OFFER_RE = re.compile(r"\bque je (?:vous )?prépare\b", re.IGNORECASE)

_NUDGE_FR = (
    "[Message automatique] Votre réponse indique qu'une action a été préparée ou faite, mais aucun outil n'a été appelé : "
    "aucune carte de validation n'existe. Appelez maintenant l'outil correspondant avec exactement les valeurs "
    "de votre réponse (comptes, montant, date, sens). N'écrivez aucun texte."
)
_NUDGE_EN = (
    "[Automatic message] Your answer says an action was prepared or done, but no tool was called, so no validation card "
    "exists. Call the matching tool now with exactly the values from your answer (accounts, amount, date, direction). "
    "Do not write any text."
)


def announces_prepared_action(text: str) -> bool:
    """Le texte affirme avoir préparé une action à valider (hors raisonnement interne)."""
    return bool(_PROMISE_RE.search(_OFFER_RE.sub('', _THINK_RE.sub('', text or ''))))


def announces_action(text: str) -> bool:
    """Une action dite préparée, faite (« je viens de le clôturer ») ou décidée (« nous allons suspendre ») :
    dans les trois cas, une carte de validation doit exister."""
    return announces_prepared_action(text) or claims_done_action(text) or announces_decided_action(text)


def write_action_from_call(fn_name: str, fn_args: Any, allowed_actions=None) -> Dict[str, Any]:
    """Carte d'action à valider par l'utilisateur pour un appel d'outil d'écriture du modèle. Un outil regroupé
    (manage_envelope…) devient l'action de la carte ; lève InvalidWriteCall si l'appel ne peut pas en faire une."""
    fn_name, params = to_card_action(fn_name, fn_args if isinstance(fn_args, dict) else {}, allowed_actions)
    if fn_name == "create_planned_transfer":
        if not params.get("description"):
            params["description"] = f"Virement prévisionnel {params.get('from_account', '')} -> {params.get('to_account', '')}".strip()
        if not params.get("category"):
            params["category"] = "Virement interne"
        if not params.get("date_operation"):
            params["date_operation"] = date.today().isoformat()
    return {"action": fn_name, "params": params}


async def fill_announced_write_actions(db: Session, cfg: Dict[str, Any], request_text: str, answer_text: str,
                                      lang: str = "fr") -> List[Dict[str, Any]]:
    """Cartes des actions annoncées sans appel d'outil, remplies par le modèle en JSON structuré."""
    accounts = [a.name for a in db.query(Account).filter(Account.is_closed.isnot(True)).order_by(Account.name).all()]
    categories = [c.name for c in db.query(Category).filter(Category.is_closed.isnot(True)).order_by(Category.name).all()]
    envelopes = [b.name for b in db.query(Budget).filter(Budget.is_closed.isnot(True)).order_by(Budget.name).all() if b.name]
    filled = await fill_announced_actions(cfg, request_text, answer_text, accounts, categories, lang, envelopes)
    return [write_action_from_call(name, params) for name, params in filled]


_ACTION_BLOCK_JSON_RE = re.compile(r'```action\s*([\s\S]*?)```')
_UNPREPARED_NOTICE_RE = re.compile(r'\n*\*\(⚠️ (?:L\'action annoncée|The announced action)[^\n]*\)\*')


async def recover_actions_with_model(db: Session, message: ChatMessage, lang: str = "fr") -> List[Dict[str, Any]]:
    """Bouton « Générer les cartes d'actions » : redemande au modèle l'appel d'outil de l'action annoncée
    dans ce message (même relance que pendant la génération). S'il répond encore sans appel, il remplit
    l'action annoncée en JSON structuré (fill_announced_write_actions). Lève RuntimeError si Ollama n'est pas
    configuré ou injoignable."""
    session = db.query(ChatSession).filter(ChatSession.id == message.session_id).first()
    cfg = get_ollama_config(db)
    if not session or not cfg["enabled"] or not cfg["url"] or not cfg["model"]:
        raise RuntimeError("Ollama URL ou modèle non configuré.")
    # Toutes les actions, pas seulement celles du rôle : le modèle a pu annoncer une action que le rôle n'offre
    # pas, et chaque carte reste à valider par l'utilisateur
    tools = [t for t in TOOLS if t["function"]["name"] in WRITE_TOOLS]

    history = db.query(ChatMessage).filter(
        ChatMessage.session_id == session.id, ChatMessage.id <= message.id
    ).order_by(ChatMessage.timestamp.asc()).all()
    categories = [c.name for c in db.query(Category).order_by(Category.name).all()]
    sys_prompt = load_system_prompt(session.role, categories, lang, db=db, session_id=session.id)
    msgs = build_replay_messages(sys_prompt, session, history)
    if msgs[-1]["role"] != "assistant":  # message déjà couvert par le résumé de la conversation
        msgs.append({"role": "assistant", "content": clean_for_replay(message.content)})
    msgs.append({"role": "user", "content": _NUDGE_EN if lang == "en" else _NUDGE_FR})

    payload = {
        "model": cfg["model"], "messages": msgs, "tools": tools, "stream": False, "think": False,
        "options": {"temperature": 0.1, "num_ctx": cfg["num_ctx"]}, "keep_alive": "30m",
    }
    url = cfg["url"].rstrip("/") + "/api/chat"
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(600.0, connect=15.0)) as client:
            resp = await post_chat_async(client, url, payload)
        resp.raise_for_status()
    except httpx.HTTPError as e:
        raise RuntimeError(f"Ollama injoignable : {e}") from e

    existing = []
    for block in _ACTION_BLOCK_JSON_RE.findall(message.content or ""):
        try:
            existing.append(json.loads(block))
        except ValueError:
            pass
    actions = []
    for call in (resp.json().get("message") or {}).get("tool_calls") or []:
        fn = call.get("function") or {}
        args = fn.get("arguments")
        if isinstance(args, str):
            try:
                args = json.loads(args)
            except ValueError:
                args = {}
        if fn.get("name") in WRITE_TOOLS:
            try:
                action = write_action_from_call(fn["name"], args)
            except InvalidWriteCall:
                continue
            if action not in existing and action not in actions:
                actions.append(action)
    if not actions:
        request = next((m.content for m in reversed(history) if m.role == "user"), "")
        try:
            answer = _UNPREPARED_NOTICE_RE.sub("", message.content or "")
            filled = await fill_announced_write_actions(db, cfg, request, answer, lang)
        except httpx.HTTPError as e:
            raise RuntimeError(f"Ollama injoignable : {e}") from e
        actions = [a for a in filled if a not in existing]
    return actions


def append_recovered_actions(content: str, actions: List[Dict[str, Any]]) -> str:
    """Ajoute les cartes au message et retire l'avis « action non préparée » devenu faux."""
    content = _UNPREPARED_NOTICE_RE.sub("", content or "").rstrip()
    for action in actions:
        content += f"\n\n```action\n{json.dumps(action, ensure_ascii=False)}\n```"
    return content


def _read_context(msgs) -> Optional[str]:
    """Ce que le modèle a lu pour répondre (résumé, conversation, consultations) : les badges ne retiennent que ce
    qu'il y a vu. Rien de lisible (génération interrompue avant la préparation des messages) : pas de filtre."""
    if not msgs:
        return None
    return "\n".join(m.get("content") or "" for m in msgs if isinstance(m, dict) and isinstance(m.get("content"), str))


async def _run_generation_task(
    session_id: int,
    req: ChatSendMessage,
    queue: asyncio.Queue,
    status: dict,
    active_pid: str,
    user_msg_id: int,
):
    session_key = (active_pid, session_id)
    _generating_sessions.add(session_key)

    eng = get_engine(active_pid)
    SessionMaker = sessionmaker(autocommit=False, autoflush=False, bind=eng)
    db = SessionMaker()

    async def _emit(chunk: str):
        if not status.get("client_disconnected"):
            try:
                queue.put_nowait(chunk)
            except Exception:
                pass

    final_text = ""
    _response_saved = False
    _done_sent = False
    error_yielded = False
    _tools_meta = ""
    target_period_override = {"year": None, "month": None}

    try:
        session = db.query(ChatSession).filter(ChatSession.id == session_id).first()
        if not session:
            await _emit(f"data: {json.dumps({'error': 'Session non trouvée'})}\n\n")
            return

        cfg = get_ollama_config(db)
        if not cfg["enabled"] or not cfg["url"] or not cfg["model"]:
            await _emit(f"data: {json.dumps({'error': 'Ollama URL ou Modèle non configuré.'})}\n\n")
            return

        url = cfg["url"].rstrip("/")
        model = cfg["model"]

        messages = db.query(ChatMessage).filter(ChatMessage.session_id == session_id).order_by(ChatMessage.timestamp.asc()).all()
        user_msgs_count = sum(1 for m in messages if m.role == "user")
        current_title = (session.title or "").strip()
        is_default_title = (
            not current_title
            or current_title in (
                "Nouvelle conversation",
                "New conversation",
                "Approfondissement Bilan IA",
                "AI Financial Report Deepening",
            )
            or current_title.startswith("Nouvelle conversation")
            or current_title.startswith("Approfondissement")
            or current_title.startswith("AI Financial Report")
        )
        needs_auto_title = is_default_title and (user_msgs_count == 1)

        categories = [c.name for c in db.query(Category).order_by(Category.name).all()]
        sys_prompt = load_system_prompt(session.role, categories, req.lang, db=db, session_id=session.id, user_name=req.user_name, user_query=req.content)
        options = {"temperature": cfg["temperature"], "num_ctx": cfg["num_ctx"]}
        think_kw = {} if cfg.get("think", True) else {"think": False}

        session_tools = get_tools_for_role(session.role)
        ollama_msgs = build_replay_messages(sys_prompt, session, messages)
        needs_compression = estimate_payload_tokens(ollama_msgs, session_tools, model) > compaction_threshold(cfg["num_ctx"])

        if needs_compression:
            session.compressing = True
            db.commit()
            await _emit(f"data: {json.dumps({'compressing': True})}\n\n")

            new_context = await start_compression(db, session, messages, cfg, lang=req.lang, trigger_msg_id=user_msg_id)
            db.refresh(session)

            updated_messages = db.query(ChatMessage).filter(
                ChatMessage.session_id == session_id
            ).order_by(ChatMessage.timestamp.asc()).all()
            ollama_msgs = build_replay_messages(sys_prompt, session, updated_messages)
            usage_post = context_usage(sys_prompt, session, updated_messages, session_tools, cfg)

            await _emit(f"data: {json.dumps({'compressing': False, 'compressed_context': new_context or '', 'last_compressed_message_id': session.last_compressed_message_id, 'bubble_after_id': session.bubble_after_id, 'compression_stack': session.compression_stack, 'token_usage': usage_post})}\n\n")

        init_status = "Consultation de l'assistant IA..." if req.lang == "fr" else "Consulting AI assistant..."
        await _emit(f"data: {json.dumps({'status': init_status})}\n\n")

        async with httpx.AsyncClient() as client:
            tool_desc_map_fr = {
                "get_financial_summary": "Analyse du reste à vivre et des prévisions de salaire...",
                "get_net_worth": "Consultation du patrimoine net global...",
                "get_account_balances": "Interrogation du solde des comptes...",
                "search_transactions": "Recherche de transactions...",
                "get_spending_analytics": "Calcul des statistiques de dépenses...",
                "get_budgets_status": "Vérification de l'état des budgets...",
                "get_recurrence_templates": "Examen des charges récurrentes...",
                "get_upcoming_expenses": "Consultation des prochaines dépenses et échéances prévues...",
                "get_net_worth_history": "Analyse de l'historique du patrimoine...",
                "get_envelopes_impact": "Simulation de l'impact sur vos enveloppes budgétaires...",
                "suggest_transaction_category": "Recherche d'une suggestion de catégorie...",
                "forecast_balances_history": "Calcul des prévisions de solde...",
                "detect_anomalies_and_subscriptions": "Recherche d'abonnements et de doublons...",
                "apply_transaction_correction": "Application de la modification sur l'opération...",
                "get_saving_recommendations": "Génération de vos préconisations d'épargne...",
                "search_similar_past_spends": "Analyse comparative des dépenses passées...",
                "generate_csv_export_link": "Génération du lien de téléchargement CSV...",
                "simulate_loan_amortization": "Simulation d'amortissement de prêt...",
                "create_budget_envelope": "Création de la nouvelle enveloppe de budget...",
                "update_budget_envelope": "Mise à jour de l'enveloppe de budget...",
                "delete_budget_envelope": "Suppression de l'enveloppe de budget...",
                "allocate_savings_funds": "Enregistrement de l'alimentation/retrait de la tirelire...",
                "create_recurrence_template": "Création du modèle de transaction récurrente...",
                "update_recurrence_template": "Mise à jour du modèle de récurrence...",
                "close_recurrence_template": "Clôture de la charge récurrente...",
                "delete_recurrence_template": "Suppression du modèle de récurrence...",
                "create_category": "Création de la nouvelle catégorie...",
                "delete_category": "Suppression de la catégorie...",
                "set_predicted_paycheck": "Mise à jour de la date/montant théorique de salaire...",
                "get_monthly_overview": "Récupération de l'aperçu budgétaire mensuel...",
                "get_spending_trends": "Analyse des tendances et moyennes historiques de dépenses...",
                "get_dashboard_synthesis": "Consultation de la synthèse mensuelle du tableau de bord...",
                "audit_transactions_integrity": "Audit de l'intégrité des opérations et des récurrences...",
                "simulate_financial_scenario": "Simulation financière avancée (What-If)...",
                "get_application_knowledge": "Consultation de la documentation et des règles Sesterix...",
                "create_planned_transfer": "Préparation du virement prévisionnel dans Sesterix...",
                "trigger_bank_sync": "Lancement du relevé et de la synchronisation bancaire...",
                "store_financial_fact": "Mémorisation de l'information...",
                "forget_financial_fact": "Mise à jour de la mémoire...",
            }
            tool_desc_map_en = {
                "get_financial_summary": "Analyzing left-to-live and paycheck forecasts...",
                "get_net_worth": "Consulting global net worth...",
                "get_account_balances": "Checking account balances...",
                "search_transactions": "Searching transactions...",
                "get_spending_analytics": "Calculating spending statistics...",
                "get_budgets_status": "Verifying budget envelopes...",
                "get_recurrence_templates": "Checking recurring charges...",
                "get_upcoming_expenses": "Fetching upcoming planned expenses and bills...",
                "get_net_worth_history": "Analyzing net worth history...",
                "get_envelopes_impact": "Simulating budget impact...",
                "suggest_transaction_category": "Looking for category suggestion...",
                "forecast_balances_history": "Calculating balance forecasts...",
                "detect_anomalies_and_subscriptions": "Searching for subscriptions and duplicates...",
                "apply_transaction_correction": "Applying transaction update...",
                "get_saving_recommendations": "Generating savings recommendations...",
                "search_similar_past_spends": "Comparing past spends...",
                "generate_csv_export_link": "Generating CSV export link...",
                "simulate_loan_amortization": "Simulating loan amortization...",
                "create_budget_envelope": "Creating new budget envelope...",
                "update_budget_envelope": "Updating budget envelope...",
                "delete_budget_envelope": "Deleting budget envelope...",
                "allocate_savings_funds": "Recording piggy bank deposit/withdrawal...",
                "create_recurrence_template": "Creating recurring transaction template...",
                "update_recurrence_template": "Updating recurrence template...",
                "close_recurrence_template": "Closing recurring charge...",
                "delete_recurrence_template": "Deleting recurrence template...",
                "create_category": "Creating new category...",
                "delete_category": "Deleting category...",
                "set_predicted_paycheck": "Updating predicted paycheck day/amount...",
                "get_monthly_overview": "Fetching monthly budget overview...",
                "get_spending_trends": "Analyzing spending trends and multi-month averages...",
                "get_dashboard_synthesis": "Consulting monthly dashboard synthesis...",
                "audit_transactions_integrity": "Auditing transaction data integrity...",
                "simulate_financial_scenario": "Running financial What-If simulation...",
                "get_application_knowledge": "Looking up Sesterix documentation and feature rules...",
                "create_planned_transfer": "Preparing planned transfer in Sesterix...",
                "trigger_bank_sync": "Triggering online bank statement synchronization...",
                "store_financial_fact": "Remembering this information...",
                "forget_financial_fact": "Updating memory...",
            }
            tool_desc_map = tool_desc_map_en if req.lang == "en" else tool_desc_map_fr

            async def _stream_ollama(payload_data):
                collected_text = ""
                collected_tool_calls = []
                in_thinking = False
                done_reason = None
                prompt_tokens = None

                async with client.stream("POST", f"{url}/api/chat", json=payload_data, timeout=httpx.Timeout(300.0, connect=15.0)) as stream_resp:
                    if stream_resp.status_code == 400 and "think" in payload_data:
                        body = (await stream_resp.aread()).decode("utf-8", "replace").lower()
                        if "think" in body:
                            # Modèle sans mode raisonnement : même appel sans le paramètre
                            retry = {k: v for k, v in payload_data.items() if k != "think"}
                            async for chunk in _stream_ollama(retry):
                                yield chunk
                            return
                    if stream_resp.status_code != 200:
                        body = (await stream_resp.aread()).decode("utf-8", "replace")
                        err = (missing_model_message(stream_resp.status_code, body, payload_data.get("model", ""), req.lang)
                               or 'Erreur Ollama (HTTP ' + str(stream_resp.status_code) + ')')
                        yield f"data: {json.dumps({'error': err})}\n\n"
                        return
                    async for line in stream_resp.aiter_lines():
                        if not line:
                            continue
                        try:
                            json_chunk = json.loads(line)
                        except json.JSONDecodeError:
                            continue

                        if "error" in json_chunk:
                            err_msg = json_chunk["error"]
                            logger.error(f"[Chat] Erreur Ollama reçue dans le flux: {err_msg}")
                            yield f"data: {json.dumps({'error': f'Erreur Ollama: {err_msg}'})}\n\n"
                            return

                        msg_obj = json_chunk.get("message", {})
                        tc_list = msg_obj.get("tool_calls")
                        if tc_list:
                            collected_tool_calls.extend(tc_list)
                            continue

                        # Support both reasoning_content and Ollama native thinking field
                        reasoning = msg_obj.get("reasoning_content") or msg_obj.get("thinking") or ""
                        content = msg_obj.get("content", "")

                        chunk_to_send = ""
                        if reasoning:
                            if not in_thinking:
                                chunk_to_send += "<think>\n"
                                in_thinking = True
                            chunk_to_send += reasoning
                        else:
                            if in_thinking:
                                chunk_to_send += "\n</think>\n\n"
                                in_thinking = False
                            chunk_to_send += content

                        if chunk_to_send:
                            collected_text += chunk_to_send
                            yield f"data: {json.dumps({'content': chunk_to_send})}\n\n"

                        if json_chunk.get("done"):
                            done_reason = json_chunk.get("done_reason")
                            prompt_tokens = json_chunk.get("prompt_eval_count")
                            if done_reason == "length":
                                logger.warning("[Chat] Génération Ollama interrompue par la limite de contexte (done_reason=length)")

                if in_thinking:
                    collected_text += "\n</think>\n\n"
                    yield f"data: {json.dumps({'content': chr(10) + '</think>' + chr(10) + chr(10)})}\n\n"

                yield {"_result": collected_text, "_tool_calls": collected_tool_calls, "_done_reason": done_reason, "_prompt_tokens": prompt_tokens}

            _WRITE_TOOLS = WRITE_TOOLS
            _CACHEABLE_READ_TOOLS = {
                "get_financial_summary", "get_net_worth", "get_account_balances",
                "search_transactions", "get_spending_analytics", "get_budgets_status",
                "get_monthly_overview", "get_recurrence_templates", "get_upcoming_expenses", "get_net_worth_history",
                "get_saving_recommendations", "search_similar_past_spends",
                "detect_anomalies_and_subscriptions", "get_spending_trends",
                "get_dashboard_synthesis", "audit_transactions_integrity",
                "simulate_financial_scenario"
            }
            MAX_TOOL_ITERATIONS = 4
            all_tool_names = []
            detected_write_actions = []
            loop_read_cache = {}
            iteration = 0
            target_period_override = {"year": None, "month": None}
            accumulated_substantive_text = ""
            context_length_reached = False
            last_iteration_phase_text = ""
            error_yielded = False
            # Relance unique quand le texte annonce une action sans l'avoir appelée
            nudge_pending = False
            nudge_done = False
            # Une seule reprise quand la réponse dit « j'ai vérifié » sans aucune consultation
            lookup_redo_done = False
            session_can_write = any(t["function"]["name"] in _WRITE_TOOLS for t in session_tools)
            role_actions = ROLE_ACTION_NAMES.get((session.role or "advisor").strip().lower())
            session_tool_names = {t["function"]["name"] for t in session_tools}
            session_can_memorise = "store_financial_fact" in session_tool_names

            async def _replace_on_screen(text):
                await _emit(f"data: {json.dumps({'clear_text': True})}\n\n")
                if text:
                    await _emit(f"data: {json.dumps({'content': text})}\n\n")
            while iteration < MAX_TOOL_ITERATIONS + (1 if nudge_pending else 0):
                # Dynamic context budgeting: ensure ollama_msgs leaves sufficient headroom for thinking & generation
                budgeted_msgs = budget_messages_for_context(ollama_msgs, cfg["num_ctx"], tools=session_tools, model=model)
                payload = {
                    "model": model,
                    "messages": budgeted_msgs,
                    "tools": session_tools,
                    "stream": True,
                    "options": options,
                    "keep_alive": "30m",
                    **think_kw,
                }

                phase_text = ""
                detected_tool_calls = []
                text_before_phase = final_text
                async for chunk in _stream_ollama(payload):
                    if isinstance(chunk, dict) and "_result" in chunk:
                        phase_text = chunk["_result"]
                        detected_tool_calls = chunk["_tool_calls"]
                        last_iteration_phase_text = phase_text
                        if chunk.get("_done_reason") == "length":
                            context_length_reached = True
                        if iteration == 0:
                            # Décompte exact d'Ollama pour le premier envoi (historique + question) : corrige l'estimation
                            record_real_usage(model, budgeted_msgs, session_tools, chunk.get("_prompt_tokens"))
                    else:
                        is_content = False
                        if isinstance(chunk, str) and chunk.startswith('data: '):
                            try:
                                d = json.loads(chunk[6:].strip())
                                if d.get('content'):
                                    is_content = True
                                    if not nudge_pending:
                                        final_text += d['content']
                                if d.get('error'):
                                    error_yielded = True
                            except Exception:
                                pass
                        if not (nudge_pending and is_content):
                            await _emit(chunk)

                if not detected_tool_calls and phase_text:
                    # Appel d'outil écrit en texte (<tool_call name="..."/>) : l'exécuter s'il existe, ne jamais l'afficher
                    text_calls, cleaned_phase = extract_text_tool_calls(phase_text, session_tool_names)
                    if cleaned_phase != phase_text:
                        logger.warning(f"[Chat] Appel d'outil écrit en texte par le modèle — repris : {[c['function']['name'] for c in text_calls]}")
                        phase_text = last_iteration_phase_text = cleaned_phase
                        detected_tool_calls = text_calls
                        if not nudge_pending:
                            final_text = text_before_phase + cleaned_phase
                            await _replace_on_screen(final_text)

                if nudge_pending:
                    # Tour de relance : on garde la réponse déjà affichée, on ne retient que les appels d'actions
                    nudge_pending = False
                    nudge_done = True
                    final_text = accumulated_substantive_text
                    detected_tool_calls = [tc for tc in detected_tool_calls
                                           if tc["function"]["name"] in _WRITE_TOOLS | MEMORY_TOOLS]
                    if not detected_tool_calls:
                        break
                    phase_text = ""

                if not detected_tool_calls:
                    final_text = merge_phase_texts(accumulated_substantive_text, phase_text)
                    if (not lookup_redo_done and not error_yielded and iteration < MAX_TOOL_ITERATIONS - 1
                            and unbacked_lookup_claim(final_text, all_tool_names)):
                        # « J'ai vérifié votre enveloppe » sans rien consulter : les chiffres peuvent être inventés.
                        # La réponse affichée est retirée et le modèle refait la consultation, puis la réponse
                        logger.info("[Chat] Consultation annoncée sans appel d'outil — relance pour la faire")
                        lookup_redo_done = True
                        ollama_msgs.append({"role": "assistant", "content": _THINK_RE.sub('', phase_text).strip()})
                        ollama_msgs.append({"role": "user", "content": lookup_nudge(req.lang)})
                        accumulated_substantive_text = final_text = ""
                        await _replace_on_screen("")
                        iteration += 1
                        continue
                    announced = (session_can_write and not detected_write_actions
                                 and announces_action(final_text))
                    unsaved = unsaved_memory_claim(final_text, session_can_memorise, all_tool_names)
                    if not nudge_done and not error_yielded and (announced or unsaved):
                        logger.info(f"[Chat] Réponse qui annonce sans appel d'outil (action={announced}, mémoire={unsaved})"
                                    " — relance du modèle pour obtenir l'appel")
                        accumulated_substantive_text = final_text
                        nudges = ([_NUDGE_EN if req.lang == "en" else _NUDGE_FR] if announced else []) + \
                                 ([memory_nudge(req.lang)] if unsaved else [])
                        ollama_msgs.append({"role": "assistant", "content": _THINK_RE.sub('', phase_text).strip()})
                        ollama_msgs.append({"role": "user", "content": "\n\n".join(nudges)})
                        nudge_pending = True
                        iteration += 1
                        continue
                    break

                # We have tool calls. Check if the text emitted in this phase was a substantial analysis or just a transient scratchpad/preamble.
                is_substantive = False
                clean_phase = phase_text.strip()
                if len(clean_phase) >= 120 or any(m in clean_phase for m in ["\n#", "##", "\n*", "\n- ", "\n1.", "```", "|"]):
                    is_substantive = True

                if is_substantive:
                    # Preserve this substantive analysis across iterations so it is never erased from the user's screen or message history!
                    accumulated_substantive_text = merge_phase_texts(accumulated_substantive_text, clean_phase)
                    final_text = accumulated_substantive_text
                    sep_payload = json.dumps({'content': '\n\n'})
                    await _emit(f"data: {sep_payload}\n\n")
                elif nudge_done:
                    pass
                else:
                    # Transient preamble (e.g. "Checking accounts..."): clear it so the real answer begins cleanly
                    final_text = ""
                    await _emit(f"data: {json.dumps({'clear_text': True, 'iteration': iteration + 1})}\n\n")

                ollama_msgs.append({"role": "assistant", "tool_calls": detected_tool_calls, "content": _THINK_RE.sub('', phase_text).strip()})

                for tool_call in detected_tool_calls:
                    fn_name = tool_call["function"]["name"]
                    fn_args = tool_call["function"].get("arguments", {})
                    if isinstance(fn_args, str):
                        try:
                            fn_args = json.loads(fn_args)
                        except Exception:
                            fn_args = {}

                    if isinstance(fn_args, dict):
                        if fn_args.get("year"):
                            try:
                                target_period_override["year"] = int(fn_args["year"])
                            except Exception:
                                pass
                        if fn_args.get("month"):
                            try:
                                target_period_override["month"] = int(fn_args["month"])
                            except Exception:
                                pass

                    card_action = None
                    tool_result = None
                    if fn_name in _WRITE_TOOLS:
                        try:
                            card = write_action_from_call(fn_name, fn_args, role_actions)
                            detected_write_actions.append(card)
                            card_action = card["action"]
                        except InvalidWriteCall as bad:
                            # Pas de carte : le modèle reçoit ce qui manque et peut rappeler l'outil
                            tool_result = {"error": "invalid_call", "message": str(bad)}
                    elif fn_name in MEMORY_TOOLS:
                        # Souvenir : une carte à confirmer, rien n'est écrit ni effacé avant le clic
                        try:
                            card = memory_card(fn_name, fn_args, session.id)
                            detected_write_actions.append(card)
                            card_action = card["action"]
                            tool_result = dict(PENDING_MEMORY_RESULT)
                        except InvalidWriteCall as bad:
                            tool_result = {"error": "invalid_call", "message": str(bad)}

                    desc_status = tool_desc_map.get(card_action or fn_name) or ("Looking at your data..." if req.lang == "en" else "Consultation de vos données...")
                    await _emit(f"data: {json.dumps({'status': desc_status})}\n\n")
                    await asyncio.sleep(0)

                    if fn_name in _CACHEABLE_READ_TOOLS:
                        cache_key = f"{fn_name}:{json.dumps(fn_args, sort_keys=True)}"
                        if cache_key in loop_read_cache:
                            tool_result = loop_read_cache[cache_key]
                            logger.info(f"[Chat Cache] Outil '{fn_name}' servi depuis le cache de boucle")

                    if tool_result is None:
                        try:
                            try:
                                tool_result = run_tool(db, fn_name, fn_args, session_id=session.id, user_name=req.user_name)
                            except UnknownTool:
                                tool_result = {"error": f"Tool '{fn_name}' is not supported or defined."}
                        except Exception as tool_err:
                            logger.error(f"[Chat] Échec de l'outil {fn_name} : {tool_err}", exc_info=True)
                            db.rollback()
                            tool_result = {
                                "error": "tool_failed",
                                "message": "This data could not be retrieved due to an internal error. Tell the user plainly that this information is temporarily unavailable, answer with the other data you have, and do not retry the same call.",
                            }

                        if isinstance(tool_result, dict):
                            if "target_period" in tool_result:
                                tp = tool_result["target_period"]
                                if tp.get("year") and tp.get("month"):
                                    target_period_override["year"] = tp["year"]
                                    target_period_override["month"] = tp["month"]

                            if card_action in ("apply_transaction_correction", "delete_transaction") and detected_write_actions:
                                if tool_result.get("transaction_id"):
                                    last_action = detected_write_actions[-1]
                                    if last_action.get("action") == card_action:
                                        last_action["params"]["transaction_id"] = tool_result["transaction_id"]
                                        if tool_result.get("description") and not last_action["params"].get("description"):
                                            last_action["params"]["description"] = tool_result["description"]
                                        if tool_result.get("amount") is not None and last_action["params"].get("amount") is None:
                                            last_action["params"]["amount"] = tool_result["amount"]

                        if fn_name in _CACHEABLE_READ_TOOLS and not (isinstance(tool_result, dict) and tool_result.get("error") == "tool_failed"):
                            cache_key = f"{fn_name}:{json.dumps(fn_args, sort_keys=True)}"
                            loop_read_cache[cache_key] = tool_result

                    # L'action de la carte plutôt que l'outil regroupé : badges des messages et suivi inchangés
                    all_tool_names.append(card_action or fn_name)
                    ollama_msgs.append({
                        "role": "tool",
                        "name": fn_name,
                        "content": json.dumps(tool_result, ensure_ascii=False),
                    })

                if nudge_done:
                    final_text = accumulated_substantive_text
                    break

                if is_substantive and detected_tool_calls and all(tc["function"]["name"] in _WRITE_TOOLS for tc in detected_tool_calls):
                    final_text = accumulated_substantive_text
                    break

                iteration += 1

            # P1.6: Tour de synthèse forcée si le nombre maximal d'itérations a été atteint sans texte final
            clean_check = without_thinking(final_text).strip()
            if not clean_check and all_tool_names and not error_yielded and not context_length_reached:
                logger.info(f"[Chat] Limite d'itérations ({MAX_TOOL_ITERATIONS}) atteinte sans texte final — Déclenchement de la synthèse forcée sans outil")
                status_synth = "Synthèse finale de vos données en cours..." if req.lang != "en" else "Synthesizing final answer..."
                await _emit(f"data: {json.dumps({'status': status_synth})}\n\n")
                synth_instruction = (
                    "Rédigez maintenant la réponse finale pour l'utilisateur à partir des données collectées ci-dessus, "
                    "en le vouvoyant et en respectant les consignes de longueur. N'appelez plus aucun outil."
                    if req.lang != "en" else
                    "Synthesize now a clear, complete and helpful final answer for the user based on all the financial data collected above. Do not call any tools."
                )
                ollama_msgs.append({"role": "user", "content": synth_instruction})
                budgeted_synth = budget_messages_for_context(ollama_msgs, cfg["num_ctx"], tools=None, model=model)
                # Sans outils, un modèle qui réfléchit peut tourner sans fin en voulant en rappeler un :
                # ce tour ne fait que rédiger à partir des données déjà lues, donc sans réflexion et borné.
                synth_payload = {
                    "model": model,
                    "messages": budgeted_synth,
                    "stream": True,
                    "options": {**options, "num_predict": SYNTHESIS_MAX_TOKENS},
                    "keep_alive": "30m",
                    "think": False,
                }
                text_before_synth = final_text
                synth_text = ""
                async for chunk in _stream_ollama(synth_payload):
                    if isinstance(chunk, dict) and "_result" in chunk:
                        synth_text = chunk["_result"]
                    else:
                        if isinstance(chunk, str) and chunk.startswith('data: '):
                            try:
                                d = json.loads(chunk[6:].strip())
                                if d.get('content'):
                                    final_text += d['content']
                            except Exception:
                                pass
                        await _emit(chunk)
                if synth_text:
                    _, cleaned_synth = extract_text_tool_calls(synth_text, ())
                    if cleaned_synth != synth_text:
                        logger.warning("[Chat] Appel d'outil écrit en texte pendant la synthèse sans outil — retiré")
                        synth_text = cleaned_synth
                        await _replace_on_screen(text_before_synth + cleaned_synth)
                    final_text = merge_phase_texts(accumulated_substantive_text, synth_text)

            if all_tool_names:
                _tools_meta = f"<!-- TOOLS_USED: {','.join(all_tool_names)} -->\n"

            # « Fibre (ID 3) », appel d'outil recopié en JSON : retirés de la réponse affichée et enregistrée
            cleaned_refs = strip_internal_refs(final_text)
            if cleaned_refs != final_text:
                logger.info("[Chat] Identifiants internes retirés de la réponse")
                final_text = cleaned_refs
                await _replace_on_screen(final_text)

            # Action annoncée mais toujours pas appelée après la relance : le modèle la remplit en JSON structuré,
            # et s'il n'y arrive pas, le dire
            if final_text and session_can_write and not detected_write_actions and announces_action(final_text):
                status_fill = "Preparing the validation card..." if req.lang == "en" else "Préparation de la carte de validation..."
                await _emit(f"data: {json.dumps({'status': status_fill})}\n\n")
                try:
                    filled = await fill_announced_write_actions(db, cfg, req.content, final_text, req.lang)
                except Exception as e:
                    logger.warning(f"[Chat] Remplissage JSON de l'action annoncée impossible : {e}")
                    filled = []
                logger.info(f"[Chat] Action annoncée sans appel d'outil, remplie en JSON : {[a['action'] for a in filled]}")
                detected_write_actions.extend(filled)
            action_notice = False
            if final_text and session_can_write and not detected_write_actions and announces_action(final_text):
                action_notice = True
                notice = (
                    "\n\n*(⚠️ The announced action could not be prepared. Ask for it again to get the validation card.)*"
                    if req.lang == "en" else
                    "\n\n*(⚠️ L'action annoncée n'a pas pu être préparée. Redemandez-la pour obtenir la carte de validation.)*"
                )
                final_text += notice
                await _emit(f"data: {json.dumps({'content': notice})}\n\n")

            # « Je viens de le clôturer » : rien n'est fait avant la carte, ou rien du tout sans carte
            if final_text and not action_notice and claims_done_action(final_text):
                notice = done_claim_notice(req.lang, bool(detected_write_actions))
                final_text += notice
                await _emit(f"data: {json.dumps({'content': notice})}\n\n")

            # « J'ai vérifié » sans aucune consultation, même après la reprise : le dire
            if final_text and not error_yielded and unbacked_lookup_claim(final_text, all_tool_names):
                notice = lookup_notice(req.lang)
                final_text += notice
                await _emit(f"data: {json.dumps({'content': notice})}\n\n")

            # « C'est noté » sans enregistrement réel, même après la relance : le dire
            if final_text and unsaved_memory_claim(final_text, session_can_memorise, all_tool_names):
                notice = memory_notice(req.lang)
                final_text += notice
                await _emit(f"data: {json.dumps({'content': notice})}\n\n")
            elif final_text and (notice := pending_memory_notice(final_text, detected_write_actions, req.lang)):
                final_text += notice
                await _emit(f"data: {json.dumps({'content': notice})}\n\n")

            if detected_write_actions:
                # N'émettre et concaténer que les actions qui ne sont pas déjà sérialisées dans final_text
                actions_to_emit = []
                for action in detected_write_actions:
                    act_json = json.dumps(action, ensure_ascii=False)
                    if act_json not in final_text:
                        actions_to_emit.append(action)

                if actions_to_emit:
                    action_str = ""
                    for action in actions_to_emit:
                        action_str += f"\n\n```action\n{json.dumps(action, ensure_ascii=False)}\n```"
                    if action_str:
                        final_text += action_str
                        await _emit(f"data: {json.dumps({'content': action_str})}\n\n")

            clean_answer = without_thinking(final_text).strip()
            if not clean_answer and not error_yielded:
                if context_length_reached:
                    err_msg = (
                        "La fenêtre de contexte du modèle a été atteinte pendant l'analyse ou la réflexion. "
                        "Vous pouvez augmenter la taille de contexte (ex: 64K ou 128K) dans la Configuration Ollama, "
                        "ou reformuler votre demande de manière plus ciblée."
                    )
                    await _emit(f"data: {json.dumps({'error': err_msg})}\n\n")
                    error_yielded = True
                elif not final_text:
                    await _emit(f"data: {json.dumps({'error': 'Le modèle n a pas fourni de réponse. Vérifiez votre configuration Ollama.'})}\n\n")
                    error_yielded = True

        # Sauvegarde de la réponse finale
        if final_text and clean_answer and not error_yielded:
            now_dt = date.today()
            snap_y = target_period_override["year"]
            snap_m = target_period_override["month"]
            if not snap_y or not snap_m:
                user_y, user_m = detect_mentioned_month_year(req.content, now_dt.year, now_dt.month)
                if (user_y, user_m) != (now_dt.year, now_dt.month):
                    snap_y, snap_m = user_y, user_m
                else:
                    snap_y, snap_m = detect_mentioned_month_year(_visible_answer(final_text), now_dt.year, now_dt.month, require_month=True)
            snapshots = build_entity_snapshots(final_text, db, snap_y, snap_m, context=_read_context(locals().get("ollama_msgs")))
            snapshots_json = json.dumps(snapshots, ensure_ascii=False) if snapshots else None
            if snapshots:
                await _emit(f"data: {json.dumps({'entity_snapshots': snapshots})}\n\n")
            clean_final_text = re.sub(r'<!--\s*TOOLS_USED:[^>]*-->\n?', '', final_text)
            clean_final_text = _without_server_blocks(clean_final_text)
            new_content = _tools_meta + clean_final_text

            target_msg = None
            if getattr(req, "target_message_id", None):
                target_msg = db.query(ChatMessage).filter(ChatMessage.id == req.target_message_id).first()

            if target_msg:
                # Ajout de la nouvelle variante tout en préservant l'historique de la réponse précédente
                v_list = target_msg.get_variants_list()
                v_list.append({
                    "content": new_content,
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                    "origin": "regenerated"
                })
                target_msg.variants = json.dumps(v_list, ensure_ascii=False)
                target_msg.active_variant_index = len(v_list) - 1
                target_msg.content = new_content
                target_msg.entity_snapshots = snapshots_json
                db.commit()
                bot_msg = target_msg
            else:
                initial_v = [{
                    "index": 0,
                    "content": new_content,
                    "created_at": datetime.now(timezone.utc).isoformat(),
                    "origin": "initial"
                }]
                bot_msg = ChatMessage(
                    session_id=session_id,
                    role="assistant",
                    content=new_content,
                    entity_snapshots=snapshots_json,
                    variants=json.dumps(initial_v, ensure_ascii=False),
                    active_variant_index=0
                )
                db.add(bot_msg)
                db.commit()
            _response_saved = True

        final_messages = db.query(ChatMessage).filter(ChatMessage.session_id == session_id).order_by(ChatMessage.timestamp.asc()).all()
        usage = context_usage(sys_prompt, session, final_messages, session_tools, cfg)
        await _emit(f"data: {json.dumps({'token_usage': usage})}\n\n")

        if needs_auto_title:
            context_hint = None
            assistant_intro = next((m.content for m in messages if m.role == "assistant"), None)
            if assistant_intro:
                lines = [l.strip("#* \t") for l in assistant_intro.split("\n") if l.strip("#* \t")]
                if lines:
                    context_hint = lines[0][:120]
            logger.info(f"[Chat] Lancement de la génération de titre intelligente pour session {session_id} (profil={active_pid})")
            from app.request_profile import bind_profile
            threading.Thread(
                target=bind_profile(generate_session_title, active_pid),
                args=(active_pid, session_id, req.content, cfg, context_hint),
                daemon=True,
            ).start()

        await _emit("data: [DONE]\n\n")
        _done_sent = True
        status["stream_completed_normally"] = True

    except asyncio.CancelledError:
        logger.info(f"[Chat] Génération annulée pour session {session_id}")
    except Exception as e:
        logger.error(f"[Chat] Erreur inattendue dans la génération IA pour session {session_id} : {e}", exc_info=True)
        await _emit(f"data: {json.dumps({'error': str(e)})}\n\n")

    finally:
        if final_text and not _response_saved:
            try:
                now_dt = date.today()
                snap_y = target_period_override["year"]
                snap_m = target_period_override["month"]
                if not snap_y or not snap_m:
                    user_y, user_m = detect_mentioned_month_year(req.content, now_dt.year, now_dt.month)
                    if (user_y, user_m) != (now_dt.year, now_dt.month):
                        snap_y, snap_m = user_y, user_m
                    else:
                        snap_y, snap_m = detect_mentioned_month_year(_visible_answer(final_text), now_dt.year, now_dt.month, require_month=True)
                snapshots = build_entity_snapshots(final_text, db, snap_y, snap_m, context=_read_context(locals().get("ollama_msgs")))
                snapshots_json = json.dumps(snapshots, ensure_ascii=False) if snapshots else None
                clean_final_text = _without_server_blocks(re.sub(r'<!--\s*TOOLS_USED:[^>]*-->\n?', '', final_text))
                if not _done_sent or error_yielded:
                    # Marqueur de réponse incomplète (uniquement si non achevé et non annulé)
                    badge = (
                        "\n\n*(⚠️ Réponse incomplète — génération interrompue. Vous pouvez relancer la question.)*"
                        if req.lang != "en" else
                        "\n\n*(⚠️ Incomplete response — generation was interrupted. You can retry the question.)*"
                    )
                    if badge not in clean_final_text:
                        clean_final_text += badge
                bot_msg = ChatMessage(session_id=session_id, role="assistant", content=_tools_meta + clean_final_text, entity_snapshots=snapshots_json)
                db.add(bot_msg)
                db.commit()
                _response_saved = True
                logger.info(f"[Chat] Réponse partielle sauvegardée avec résilience pour la session {session_id}")
            except Exception as save_err:
                logger.error(f"[Chat] Échec de sauvegarde de la réponse partielle : {save_err}")

        # Une notification n'est envoyée que si le client s'est déconnecté prématurément avant la fin normale du flux
        # (ex: F5, fermeture d'onglet, changement de vue) ou s'il a expressément demandé d'être notifié en quittant la vue
        # et que le flux n'a pas pu être achevé en direct vers son navigateur.
        should_notify = (
            status.get("client_disconnected") or
            ((session_key in _notify_on_complete) and not status.get("stream_completed_normally"))
        )
        if should_notify and _response_saved:
            _notify_on_complete.discard(session_key)
            try:
                logger.info(f"[Chat] Génération achevée pour la session {session_id} (profil={active_pid}) — création de notification")
                notif = Notification(
                    type="system",
                    title="Réponse IA disponible 💬",
                    content="Votre conseiller IA a terminé sa réponse. Retrouvez-la dans votre conversation.",
                    link_data=json.dumps({"session_id": session_id}),
                    is_read=False,
                    created_at=datetime.now(timezone.utc),
                )
                db.add(notif)
                db.commit()
            except Exception as notif_err:
                logger.error(f"[Chat] Échec de création de la notification de complétion : {notif_err}")

        _generating_sessions.discard(session_key)
        _running_tasks.pop(session_key, None)
        db.close()
        try:
            queue.put_nowait(None)
        except Exception:
            pass


async def generate_chat_stream(
    session_id: int,
    req: ChatSendMessage,
    request: Optional[Request],
    db: Session,
) -> AsyncGenerator[str, None]:
    """
    Générateur de flux SSE pour l'orchestration complète d'une réponse de conseiller IA :
    1. Vérification configuration Ollama & récupération des messages
    2. Enregistrement immédiat du message utilisateur en base
    3. Lancement d'une tâche d'arrière-plan résiliente aux déconnexions client (F5, navigation)
    4. Diffusion des événements SSE via queue asyncio avec gestion gracieuse de GeneratorExit
    """
    session = db.query(ChatSession).filter(ChatSession.id == session_id).first()
    if not session:
        raise HTTPException(status_code=404, detail="Session non trouvée")

    cfg = get_ollama_config(db)
    if not cfg["enabled"] or not cfg["url"] or not cfg["model"]:
        raise HTTPException(status_code=400, detail="Ollama URL ou Modèle non configuré.")

    # Enregistrer le message utilisateur immédiatement (sauf si régénération ciblée où le message user existe déjà)
    if not getattr(req, "target_message_id", None):
        user_msg = ChatMessage(session_id=session_id, role="user", content=req.content)
        db.add(user_msg)
        db.commit()
        db.refresh(user_msg)
        user_msg_id = user_msg.id
    else:
        existing_user_msg = db.query(ChatMessage).filter(
            ChatMessage.session_id == session_id,
            ChatMessage.role == "user"
        ).order_by(ChatMessage.timestamp.desc()).first()
        user_msg_id = existing_user_msg.id if existing_user_msg else 0

    active_pid = _resolve_profile_id()
    session_key = (active_pid, session_id)
    _generating_sessions.add(session_key)

    queue: asyncio.Queue = asyncio.Queue()
    status = {"client_disconnected": False}

    task = asyncio.create_task(
        _run_generation_task(
            session_id=session_id,
            req=req,
            queue=queue,
            status=status,
            active_pid=active_pid,
            user_msg_id=user_msg_id,
        )
    )
    _running_tasks[session_key] = task

    try:
        while True:
            chunk = await queue.get()
            if chunk is None:
                break
            yield chunk
    except GeneratorExit:
        if not status.get("stream_completed_normally"):
            status["client_disconnected"] = True
            logger.info(f"[Chat] Client SSE déconnecté prématurément pour session {session_id} — la génération continue en tâche de fond pour notification")
        else:
            logger.debug(f"[Chat] Clôture normale du flux SSE pour session {session_id}")
    except Exception as e:
        logger.error(f"[Chat] Erreur flux SSE pour session {session_id} : {e}")



async def autocategorize_transaction(db: Session, description: str, amount: Optional[float] = None, tx_type: Optional[str] = None) -> dict:
    """Demande à Ollama de suggérer une catégorie pour une transaction en privilégiant les existantes et en respectant strictement le type de flux."""
    ollama_url_conf = db.query(GlobalConfig).filter(GlobalConfig.key == "ollama_url").first()
    ollama_model_conf = db.query(GlobalConfig).filter(GlobalConfig.key == "ollama_model").first()
    ollama_ctx_conf = db.query(GlobalConfig).filter(GlobalConfig.key == "ollama_context").first()

    if not ollama_url_conf or not ollama_url_conf.value or not ollama_model_conf or not ollama_model_conf.value:
        raise HTTPException(status_code=400, detail="Ollama non configuré.")
    if not get_ollama_config(db)["enabled"]:
        raise HTTPException(status_code=400, detail="IA désactivée.")

    url = ollama_url_conf.value.rstrip("/")
    model = ollama_model_conf.value
    ctx = normalize_num_ctx(ollama_ctx_conf.value if ollama_ctx_conf else None)

    cat_query = db.query(Category).filter(
        (Category.is_closed == False) | (Category.is_closed == None)
    )
    if tx_type == "income":
        cat_query = cat_query.filter(Category.type == "income")
    elif tx_type in ("expense_var", "expense_fixed"):
        # Le formulaire d'opération n'accepte que les catégories du type exact (variable ou fixe)
        cat_query = cat_query.filter(Category.type == tx_type)
    elif tx_type == "expense":
        cat_query = cat_query.filter(Category.type.in_(("expense_var", "expense_fixed", "expense")))
    elif tx_type == "transfer":
        cat_query = cat_query.filter(Category.type == "transfer")

    categories = [c.name for c in cat_query.order_by(Category.name).all()]
    cat_list = ", ".join(f'"{c}"' for c in categories)

    type_info = ""
    if tx_type == "income":
        type_info = "Il s'agit d'une RECETTE (entrée d'argent). Choisis obligatoirement une catégorie de recette.\n"
    elif tx_type in ("expense_var", "expense_fixed", "expense"):
        type_info = "Il s'agit d'une DÉPENSE (sortie d'argent). Choisis obligatoirement une catégorie de dépense (jamais de recette).\n"
    elif tx_type == "transfer":
        type_info = "Il s'agit d'un VIREMENT interne entre comptes.\n"

    amount_str = f" de {amount} €" if amount else ""
    prompt = f"""Tu es un assistant de catégorisation financière.
CATÉGORIES EXISTANTES : {cat_list}
{type_info}
Transaction : "{description}"{amount_str}

Réponds UNIQUEMENT avec le nom de la catégorie la plus appropriée, en privilégiant une catégorie existante.
Si aucune ne convient vraiment, propose un nom court (2-3 mots max).
Réponds avec SEULEMENT le nom, sans ponctuation, sans explication."""

    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(300.0, connect=10.0)) as client:
            resp = await client.post(f"{url}/api/chat", json={
                "model": model,
                "messages": [{"role": "user", "content": prompt}],
                "stream": False,
                "think": False,
                "options": {"temperature": 0.1, "num_ctx": ctx, "num_predict": 512},
            })
            resp.raise_for_status()
            data = resp.json()
            raw_content = data.get("message", {}).get("content", "")
            suggested = strip_thinking(raw_content).strip().strip('"').strip("'")

            # Garde-fou strict : si la catégorie suggérée existe dans un type incompatible, l'invalider
            cat_type_map = {c.name.lower(): c.type for c in db.query(Category).all() if c.name}
            sug_type = cat_type_map.get(suggested.lower())
            if sug_type:
                if tx_type == "income" and sug_type != "income":
                    logger.warning(f"[Autocat] Catégorie '{suggested}' ({sug_type}) rejetée pour tx_type='{tx_type}'")
                    suggested = None
                elif tx_type in ("expense_var", "expense_fixed", "expense") and sug_type == "income":
                    logger.warning(f"[Autocat] Catégorie recette '{suggested}' rejetée pour dépense tx_type='{tx_type}'")
                    suggested = None

            return {"category": suggested, "existing_categories": categories}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
