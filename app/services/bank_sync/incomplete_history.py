# app/services/bank_sync/incomplete_history.py
"""Dire quand la banque n'a pas donné tout l'historique d'un compte.

Le relevé continue avec ce qui est arrivé, mais un compte resté vide ou coupé en route ne doit pas passer pour lu.
Une seule notification par connexion : elle n'est refaite que si les comptes touchés changent, et part quand un
relevé suivant est complet.
"""
import json
from datetime import datetime, timezone
from typing import Any, Dict

from sqlalchemy.orm import Session

from app.models import BankConnection, Notification

ACTION = "history_incomplete"


def _names(accounts: list) -> str:
    return ", ".join(f"« {acc.get('account_name')} »" for acc in accounts)


def report_incomplete_history(db: Session, conn: BankConnection, preview: Dict[str, Any]) -> None:
    cut = [acc for acc in preview.get("accounts", []) if acc.get("history_cut")]
    state = sorted([acc["account_id"], acc["history_cut"]] for acc in cut)
    known = db.query(Notification).filter(
        Notification.type == "bank_sync", Notification.is_archived == False,  # noqa: E712
        Notification.link_data.like(f'%"action": "{ACTION}"%'), Notification.link_data.like(f'%"conn_id": {conn.id},%')).all()
    if state and any(json.loads(n.link_data).get("state") == state for n in known):
        return
    for notification in known:
        notification.is_read = notification.is_archived = True
    if not cut:
        return
    empty = [acc for acc in cut if acc["history_cut"] == "empty"]
    partial = [acc for acc in cut if acc["history_cut"] == "partial"]
    parts = []
    if empty:
        parts.append(f"Aucune opération reçue pour {_names(empty)} : elles seront redemandées au prochain relevé.")
    if partial:
        parts.append(f"Historique coupé pour {_names(partial)} : les opérations les plus anciennes peuvent manquer.")
    db.add(Notification(
        type="bank_sync", title=f"⚠️ Relevé incomplet : {conn.label}", content=" ".join(parts),
        link_data=json.dumps({"view": "accounts", "action": ACTION, "conn_id": conn.id, "conn_label": conn.label, "state": state,
                              "empty": [a.get("account_name") for a in empty], "partial": [a.get("account_name") for a in partial]}),
        is_read=False, created_at=datetime.now(timezone.utc)))
