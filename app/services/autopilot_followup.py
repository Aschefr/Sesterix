"""
Ce que devient la ligne de la banque d'une décision Auto-Pilote annulée.

- Annuler une liaison (rapprochement d'une ligne avec une prévision) libérait la ligne sans la montrer nulle part :
  elle ne revenait qu'au relevé suivant. Elle part maintenant dans « Opérations à vérifier », sur la même page que le
  journal, où elle se nomme et se catégorise.
- Le journal montre, sous une décision annulée, ce qui a suivi : l'annulation et ce qu'elle a remis en place, puis ce
  qu'est devenue la ligne (en revue, ou enregistrée sous tel libellé). La ligne se suit par son identifiant de la
  banque, retrouvé dans l'historique des actions.
"""
import json
import logging
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

from app.models import ActionHistory, AutopilotDecisionLog, Transaction
from app.services.history_service import record_action, snapshot_entity

logger = logging.getLogger(__name__)

REVIEW_ACTOR = "Rollback Auto-Pilote (Renvoi en revue)"


def _bank_line(snap: Dict[str, Any]) -> Dict[str, Any]:
    return snap.get("bank_tx") or {}


def bank_line_to_review(db: Session, decision: AutopilotDecisionLog, snap: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Crée l'opération à vérifier de la ligne libérée par l'annulation d'une liaison. Rien si la ligne n'est pas
    connue ou qu'une opération la porte déjà (relevé passé entre-temps)."""
    from app.services.smart_label_service import resolve_fallback_category
    line = _bank_line(snap)
    csv_id = line.get("csv_id")
    if not csv_id or line.get("amount") in (None, ""):
        return None
    if db.query(Transaction.id).filter(Transaction.carries_line(csv_id)).first():
        return None
    # Une autre décision encore active réclame la même ligne (liaison déplacée) : elle reste la sienne
    needle = json.dumps({"csv_id": csv_id})[1:-1]
    if db.query(AutopilotDecisionLog.id).filter(
            AutopilotDecisionLog.id != decision.id, AutopilotDecisionLog.is_undone == False,  # noqa: E712
            AutopilotDecisionLog.raw_snapshot.like(f"%{needle}%")).first():
        return None
    raw_amount = line.get("raw_amount")
    income = raw_amount is not None and float(raw_amount) > 0
    t_type = "income" if income else "expense_var"
    # Décision d'avant : ligne sans compte. Son signe dit de quel côté du virement elle vient
    after = snap.get("after") or {}
    acc_id = line.get("account_id") or after.get("to_account_id" if income else "from_account_id") or decision.account_id
    try:
        op_date = date.fromisoformat(str(line.get("date_operation"))[:10])
    except ValueError:
        return None
    is_coming = bool(line.get("is_coming") or snap.get("is_coming"))
    tx = Transaction(
        csv_id=csv_id, date_saisie=date.today(), date_operation=op_date,
        description=line.get("description") or line.get("raw_description") or "Opération bancaire",
        raw_description=line.get("raw_description") or line.get("description"),
        amount=abs(float(line["amount"])), type=t_type, category=resolve_fallback_category(db, t_type),
        # Comme à l'arrivée du relevé : une opération à venir n'est pas pointée
        reconciliation_date=None if is_coming else date.today(),
        from_account_id=None if income else acc_id, to_account_id=acc_id if income else None,
        created_by=REVIEW_ACTOR, needs_review=True, confidence_score=None,
    )
    db.add(tx)
    db.flush()
    record_action(db, "transaction", tx.id, "CREATE", None, snapshot_entity(tx), user_name=REVIEW_ACTOR)
    return {"tx_id": tx.id, "description": tx.description, "amount": tx.amount, "date": op_date.isoformat(),
            "is_coming": is_coming, "income": income}


def undone_forecast_ids_by_line(db: Session, csv_ids: List[str]) -> Dict[str, set]:
    """Prévisions dont l'utilisateur a défait la liaison avec chaque ligne : on ne les lui repropose pas."""
    out: Dict[str, set] = {}
    wanted = {c for c in csv_ids if c}
    if not wanted:
        return out
    for d in db.query(AutopilotDecisionLog).filter(AutopilotDecisionLog.decision_type == "reconciliation",
                                                   AutopilotDecisionLog.is_undone == True).all():  # noqa: E712
        try:
            snap = json.loads(d.raw_snapshot or "{}")
        except ValueError:
            continue
        csv = _bank_line(snap).get("csv_id")
        if csv in wanted:
            out.setdefault(csv, set()).add(snap.get("matched_db_id") or d.entity_id)
    return out


def _actions_on_line(db: Session, csv_id: str, since: datetime, exclude_id: Optional[int]) -> List[ActionHistory]:
    needle = json.dumps({"csv_id": csv_id})[1:-1]  # « "csv_id": "…" », tel qu'il est écrit dans les instantanés
    q = db.query(ActionHistory).filter(
        ActionHistory.entity_type == "transaction", ActionHistory.timestamp >= since,
        ActionHistory.is_undone == False,  # noqa: E712
        ActionHistory.new_state.like(f"%{needle}%"),
    )
    if exclude_id:
        q = q.filter(ActionHistory.entity_id != exclude_id)
    return q.order_by(ActionHistory.id).all()


def _iso(dt) -> Optional[str]:
    if dt is None:
        return None
    return dt.isoformat() if isinstance(dt, (datetime, date)) else str(dt)


def decision_history(db: Session, d: AutopilotDecisionLog, snap: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Ce qui a suivi une décision annulée : l'annulation, puis ce qu'est devenue la ligne de la banque."""
    if not d.is_undone or not d.undone_at:
        return []
    undone_at = d.undone_at if isinstance(d.undone_at, datetime) else datetime.fromisoformat(str(d.undone_at))
    events: List[Dict[str, Any]] = []
    undone = {"kind": "undone", "at": _iso(undone_at)}
    if d.decision_type == "reconciliation":
        forecast = db.query(Transaction).filter(Transaction.id == d.entity_id).first() if d.entity_id else None
        undone["forecast"] = ({"description": forecast.description, "date": _iso(forecast.date_operation)}
                              if forecast and forecast.reconciliation_date is None else None)
    events.append(undone)
    csv_id = _bank_line(snap).get("csv_id")
    if not csv_id:
        return events
    # Actions de l'annulation et d'après (une minute de marge : elles sont écrites dans la même seconde), sur une
    # opération autre que la prévision défaite
    actions = _actions_on_line(db, csv_id, undone_at.replace(tzinfo=None) - timedelta(minutes=1), d.entity_id)
    if not actions:
        return events
    first, last = actions[0], actions[-1]
    tx = db.query(Transaction).filter(Transaction.id == last.entity_id).first()
    if tx is None:
        events.append({"kind": "line_removed", "at": _iso(last.timestamp)})
        return events
    events.append({
        "kind": "line_in_review" if tx.needs_review else "line_saved",
        "at": _iso(last.timestamp), "tx_id": tx.id, "description": tx.description, "category": tx.category,
        "via": "review" if first.user_name == REVIEW_ACTOR else ("statement" if (first.user_name or "").startswith("Relevé") else "other"),
    })
    return events
