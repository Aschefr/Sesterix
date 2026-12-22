"""Action annoncée sans appel d'outil : le modèle la remplit en JSON structuré.

Certains modèles (gemma4:e4b) écrivent « J'ai préparé le virement » sans jamais appeler l'outil, même relancés.
Ils remplissent en revanche très bien un formulaire imposé par le paramètre `format` d'Ollama. On leur demande
donc, à partir de la demande et de leur réponse, quelle action ils ont annoncée, puis ses valeurs.

Limites voulues :
- des créations et la modification d'une enveloppe, désignées par des noms : aucune action qui vise un élément
  par son identifiant (que le modèle ne voit pas ici) ni aucune suppression ;
- les comptes, catégories et enveloppes sont imposés parmi ceux qui existent ;
- une carte qui ne ressemble pas à la réponse est écartée : un nom d'action pris pour un nom, une enveloppe
  « créée » sous le nom d'une enveloppe existante, un montant absent de la réponse ;
- le résultat reste une carte que l'utilisateur valide ou refuse.
"""
import copy
import json
import logging
import re
from datetime import date
from typing import Any, Dict, List, Tuple

import httpx

from app.services.chat.chat_compression import clean_for_replay
from app.services.chat.ollama_client import post_chat_async
from app.services.chat.tools import TOOL_MAP
from app.services.chat.tools.write_tools import _normalize_name

logger = logging.getLogger(__name__)

FILLABLE_ACTIONS = (
    "create_planned_transfer",
    "create_recurrence_template",
    "create_budget_envelope",
    "create_category",
    "set_predicted_paycheck",
    "update_budget_envelope",
)
_CHANGES = ("monthly_amount", "period", "categories", "is_closed")
_AMOUNT_KEYS = ("amount", "monthly_amount")
_NUMBER_RE = re.compile(r"\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?")
_NONE = "none"


def _params_schema(name: str, accounts: List[str], categories: List[str], envelopes: List[str] = ()) -> Dict[str, Any]:
    schema = copy.deepcopy(TOOL_MAP[name]["function"]["parameters"])
    props = schema["properties"]
    if name == "update_budget_envelope":
        # Désignée par son nom, parmi les enveloppes existantes : l'identifiant n'est pas visible ici
        props.pop("budget_id", None)
        props["name"] = {"type": "string", "enum": list(envelopes)} if envelopes else {"type": "string"}
        schema["required"] = ["name"]
        if categories:
            props["categories"] = {"type": "array", "items": {"type": "string", "enum": categories}}
    if name == "create_planned_transfer" and accounts:
        for key in ("from_account", "to_account"):
            props[key] = {"type": "string", "enum": accounts}
    if name == "create_recurrence_template" and categories:
        props["category"] = {"type": "string", "enum": categories}
    if name == "create_budget_envelope" and categories:
        props["categories"] = {"type": "array", "items": {"type": "string", "enum": categories}}
    return schema


def _is_complete(name: str, params: Dict[str, Any]) -> bool:
    if name == "update_budget_envelope":
        return bool(params.get("name")) and any(params.get(k) not in (None, "", []) for k in _CHANGES)
    required = TOOL_MAP[name]["function"]["parameters"].get("required", [])
    if any(params.get(k) in (None, "", []) for k in required):
        return False
    if name == "create_planned_transfer":
        return params["from_account"] != params["to_account"] and float(params["amount"]) > 0
    return True


def _answer_numbers(text: str) -> List[float]:
    out = []
    for raw in _NUMBER_RE.findall(text or ""):
        raw = re.sub(r"[ \u00a0\u202f]", "", raw)
        raw = raw.replace(",", "") if "," in raw and "." in raw else raw.replace(",", ".")
        try:
            out.append(float(raw))
        except ValueError:
            pass
    return out


def mismatch(name: str, params: Dict[str, Any], answer: str, envelopes: List[str] = ()) -> str:
    """Raison d'écarter une carte remplie qui ne correspond pas à la réponse, ou « » si elle y correspond."""
    values = [v for val in params.values() for v in (val if isinstance(val, list) else [val])]
    if any(isinstance(v, str) and v.strip() in TOOL_MAP for v in values):
        return "un nom d'action pris pour une valeur"
    if name == "create_budget_envelope" and _normalize_name(params.get("name")) in {_normalize_name(e) for e in envelopes}:
        return "création d'une enveloppe qui existe déjà"
    numbers = _answer_numbers(answer)
    for key in _AMOUNT_KEYS:
        try:
            amount = abs(float(params[key])) if params.get(key) is not None else None
        except (TypeError, ValueError):
            return f"{key} illisible"
        if amount is not None and not any(abs(amount - n) < 0.01 for n in numbers):
            return f"{key} {amount:g} absent de la réponse"
    return ""


async def _ask_json(client: httpx.AsyncClient, cfg: Dict[str, Any], prompt: str, schema: Dict[str, Any]) -> Dict[str, Any]:
    payload = {
        "model": cfg["model"], "messages": [{"role": "user", "content": prompt}], "format": schema,
        "stream": False, "think": False, "keep_alive": "30m",
        "options": {"temperature": 0, "num_ctx": cfg["num_ctx"]},
    }
    url = cfg["url"].rstrip("/") + "/api/chat"
    resp = await post_chat_async(client, url, payload)
    resp.raise_for_status()
    try:
        data = json.loads((resp.json().get("message") or {}).get("content") or "{}")
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


async def fill_announced_actions(
    cfg: Dict[str, Any], request_text: str, answer_text: str,
    accounts: List[str], categories: List[str], lang: str = "fr", envelopes: List[str] = (),
) -> List[Tuple[str, Dict[str, Any]]]:
    """(outil, paramètres) des actions que la réponse dit avoir préparées. Lève httpx.HTTPError si Ollama échoue."""
    answer = clean_for_replay(answer_text)
    en = lang == "en"
    context = (
        f"User request: {request_text}\n\nAssistant answer:\n{answer}\n\n" if en else
        f"Demande de l'utilisateur : {request_text}\n\nRéponse de l'assistant :\n{answer}\n\n"
    )
    choices = "\n".join(f"- {n}: {TOOL_MAP[n]['function']['description']}" for n in FILLABLE_ACTIONS)
    pick_prompt = context + (
        f"Possible actions:\n{choices}\n\nWhich of these actions does the answer say it prepared? "
        f"Answer \"{_NONE}\" if it prepared none of them."
        if en else
        f"Actions possibles :\n{choices}\n\nLesquelles de ces actions la réponse dit-elle avoir préparées ? "
        f"Répondez « {_NONE} » si elle n'en a préparé aucune."
    )
    pick_schema = {
        "type": "object", "required": ["actions"],
        "properties": {"actions": {"type": "array", "items": {"type": "string", "enum": [*FILLABLE_ACTIONS, _NONE]}}},
    }
    today = date.today().isoformat()
    refs = (
        f"Today: {today}.\nExisting accounts: {', '.join(accounts)}.\nExisting categories: {', '.join(categories)}.\n"
        f"Existing envelopes: {', '.join(envelopes)}.\n"
        if en else
        f"Date du jour : {today}.\nComptes existants : {', '.join(accounts)}.\nCatégories existantes : {', '.join(categories)}.\n"
        f"Enveloppes existantes : {', '.join(envelopes)}.\n"
    )

    found: List[Tuple[str, Dict[str, Any]]] = []
    async with httpx.AsyncClient(timeout=httpx.Timeout(300.0, connect=15.0)) as client:
        picked = (await _ask_json(client, cfg, pick_prompt, pick_schema)).get("actions") or []
        for name in dict.fromkeys(n for n in picked if n in FILLABLE_ACTIONS):
            fill_prompt = context + refs + (
                f"Fill in the action \"{name}\" announced in the answer, with exactly its values."
                if en else
                f"Remplissez l'action « {name} » annoncée dans la réponse, avec exactement ses valeurs."
            )
            params = await _ask_json(client, cfg, fill_prompt, _params_schema(name, accounts, categories, envelopes))
            try:
                complete = _is_complete(name, params)
            except (TypeError, ValueError):
                complete = False
            reason = mismatch(name, params, answer, envelopes) if complete else ""
            if complete and not reason:
                found.append((name, params))
            elif reason:
                logger.info(f"[Chat] Action annoncée {name} écartée : {reason}")
            else:
                logger.info(f"[Chat] Action annoncée {name} : valeurs incomplètes en JSON, pas de carte")
    return found
