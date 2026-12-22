"""Lignes déjà lues dont la banque change ensuite le libellé ou la date.

L'empreinte d'une ligne vient de son compte, sa date, son montant et son libellé : une ligne modifiée après coup passait
pour une nouvelle opération et comptait deux fois. Dans un relevé complet, une ligne inconnue de même montant, à
quelques jours d'une ligne connue que la banque ne renvoie plus, est cette même ligne : l'opération reçoit la nouvelle
empreinte. Deux vraies opérations restent distinctes, puisque la banque renvoie leurs deux lignes.
"""
import json
import logging
from datetime import date, timedelta
from typing import Any, Dict, List

from sqlalchemy.orm import Session

from app.models import AutopilotDecisionLog, Transaction
from app.services import reconciliation_tolerances as tol

logger = logging.getLogger(__name__)


def follow_renamed_lines(db: Session, lines: List[Dict[str, Any]], account_id: int, csv_prefix: str,
                         cutoff_date: date) -> int:
    """`lines` : toutes les lignes confirmées que la banque vient de renvoyer pour ce compte depuis `cutoff_date`.
    `csv_prefix` : début commun de leurs empreintes (« woob_cragr_00011122233_ »). Renvoie le nombre de lignes suivies."""
    if not lines:
        return 0
    received = {line["csv_id"] for line in lines}
    amounts = {round(abs(float(line["raw_amount"])), 2) for line in lines}
    # La date de l'opération peut être celle de sa prévision, un mois avant la ligne de la banque
    oldest = cutoff_date - timedelta(days=tol.EXACT_FORECAST_DAYS_BEFORE)
    transactions = {
        t.id: t for t in db.query(Transaction).filter(
            Transaction.reconciliation_date.isnot(None),
            Transaction.date_operation >= oldest,
            (Transaction.from_account_id == account_id) | (Transaction.to_account_id == account_id),
        ) if round(float(t.amount or 0), 2) in amounts
    }
    if not transactions:
        return 0
    # Un virement ne garde dans csv_id que la ligne d'un de ses comptes : le journal connaît les deux
    journal = []
    for log in db.query(AutopilotDecisionLog).filter(
        AutopilotDecisionLog.entity_type == "transaction",
        AutopilotDecisionLog.entity_id.in_(list(transactions)),
        AutopilotDecisionLog.is_undone == False,
    ):
        try:
            snap = json.loads(log.raw_snapshot or "{}")
            line = snap.get("bank_tx") or {}
            if str(line.get("csv_id") or "").startswith(csv_prefix):
                journal.append((log, snap, line["csv_id"], round(float(line["raw_amount"]), 2),
                                date.fromisoformat(str(line["date_operation"])[:10])))
        except (AttributeError, KeyError, TypeError, ValueError):
            continue

    # Empreinte connue -> (opération, montant signé, date de la ligne)
    known = {csv: (transactions[log.entity_id], amount, day) for log, _snap, csv, amount, day in journal}
    for t in transactions.values():
        for held in (t.csv_id, t.mirror_csv_id):
            if held and str(held).startswith(csv_prefix) and held not in known:
                sign = 1 if t.to_account_id == account_id or t.type == "income" else -1
                known[held] = (t, sign * round(float(t.amount), 2), t.date_operation)

    gone = {csv: v for csv, v in known.items() if csv not in received and v[2] >= cutoff_date}
    pairs = sorted(
        (abs((line["tx_date_obj"] - day).days), old, line["csv_id"], line["tx_date_obj"].isoformat())
        for line in lines if line["csv_id"] not in known
        for old, (_t, amount, day) in gone.items()
        if abs(float(line["raw_amount"]) - amount) < tol.SAME_AMOUNT_EPSILON
        and abs((line["tx_date_obj"] - day).days) <= tol.RENAMED_LINE_DAYS
    )
    renamed: Dict[str, str] = {}
    for _gap, old, new, new_day in pairs:
        if old in renamed or new in renamed.values():
            continue
        renamed[old] = new
        transaction = gone[old][0]
        if transaction.csv_id == old:
            transaction.csv_id = new
        elif transaction.mirror_csv_id == old:
            transaction.mirror_csv_id = new
        for log, snap, csv, _amount, _day in journal:
            if csv == old:
                snap["bank_tx"].update({"csv_id": new, "date_operation": new_day, "renamed_from": old})
                log.raw_snapshot = json.dumps(snap, default=str)
        logger.info(f"[BankSync] Ligne modifiée par la banque : l'opération #{transaction.id} la suit")
    if renamed:
        db.commit()
    return len(renamed)
