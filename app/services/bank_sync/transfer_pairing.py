"""Virements internes dont les deux côtés arrivent dans le même relevé.

La liaison habituelle (reconciliation_engine, « virement orphelin ») cherche l'autre côté parmi les opérations déjà en
base : elle marche quand les deux côtés arrivent dans deux relevés successifs. Dans un même relevé, aucun n'existe
encore au moment de la recherche, et un virement compte courant → Livret A devenait une dépense et un revenu. Ce
passage, une fois les nouvelles opérations du lot créées, réunit chaque paire en un seul virement, avec les mêmes
critères : même montant, sens opposés, deux comptes différents, 15 jours d'écart au plus. Les comptes de prêt sont
laissés de côté : une échéance reste une dépense.
"""
import json
import logging
import re
import unicodedata
from datetime import date, timedelta
from typing import List, Optional, Tuple

from sqlalchemy.orm import Session

from app.models import Account, ActionHistory, AutopilotDecisionLog, Transaction, bank_line_account, bank_line_accounts
from app.services.history_service import action_group, record_action, snapshot_entity
from app.services import reconciliation_tolerances as tol
from app.services.reconciliation_engine import _days_from_transfer, _journal_bank_lines, is_purchase_label

logger = logging.getLogger(__name__)

TRANSFER_CATEGORY = "Virement interne"
MAX_DAYS_APART = tol.TRANSFER_DAYS
REVIEW_DAYS_APART = tol.TRANSFER_REVIEW_DAYS  # au-delà, la paire est gardée mais à vérifier
_LOAN_WORDS = ("prêt", "pret", "emprunt", "loan", "crédit", "credit")
# Nom que l'utilisateur donne à ses virements de ce libellé : on le garde. Un nom venu de l'historique, non : l'historique ne
# propose que des dépenses et des revenus, jamais un virement (« iCloud Camille » pour « WEB MARTIN CAMILLE »).
_KEPT_NAME_SOURCES = ("rule",)


def _is_loan(account: Account) -> bool:
    return bool(account.type and any(w in account.type.lower() for w in _LOAN_WORDS))


def pair_internal_transfers(db: Session, created: List[Tuple[Transaction, AutopilotDecisionLog]]) -> Tuple[int, int]:
    """Réunit les deux côtés d'un virement interne créés dans le même lot.
    Renvoie (virements formés, opérations à vérifier en moins)."""
    if len(created) < 2:
        return 0, 0
    accounts = db.query(Account).all()
    loan_ids = {a.id for a in accounts if _is_loan(a)}
    names = {a.id: a.name for a in accounts if a.name}
    outs = [(t, d) for t, d in created
            if t.type != "income" and t.from_account_id and not t.to_account_id and t.from_account_id not in loan_ids
            and not is_purchase_label(t.raw_description)]
    ins = [(t, d) for t, d in created
           if t.type == "income" and t.to_account_id and not t.from_account_id and t.to_account_id not in loan_ids]
    if not outs or not ins:
        return 0, 0

    from app.services.smart_label_service import ensure_category_exists

    used = set()
    paired = 0
    review_drop = 0
    for out_tx, out_dec in sorted(outs, key=lambda p: p[0].date_operation):
        candidates = [
            (in_tx, in_dec) for in_tx, in_dec in ins
            if in_tx.id not in used
            and in_tx.to_account_id != out_tx.from_account_id
            and abs(float(in_tx.amount or 0) - float(out_tx.amount or 0)) < tol.SAME_AMOUNT_EPSILON
            and abs((in_tx.date_operation - out_tx.date_operation).days) <= MAX_DAYS_APART
        ]
        if not candidates:
            continue
        in_tx, in_dec = min(candidates, key=lambda p: abs((p[0].date_operation - out_tx.date_operation).days))
        used.add(in_tx.id)
        days_apart = abs((in_tx.date_operation - out_tx.date_operation).days)

        before = snapshot_entity(out_tx)
        review_before = int(bool(out_tx.needs_review)) + int(bool(in_tx.needs_review))
        out_tx.to_account_id = in_tx.to_account_id
        out_tx.type = "transfer"
        ensure_category_exists(db, TRANSFER_CATEGORY, "transfer")
        out_tx.category = TRANSFER_CATEGORY
        out_tx.needs_review = days_apart > REVIEW_DAYS_APART
        # « WEB M. NOM » ne dit rien : on nomme le virement par ses deux comptes, sauf nom appris de l'utilisateur
        bank_tx = json.loads(out_dec.raw_snapshot or "{}").get("bank_tx") or {}
        learned = bank_tx.get("smart_source") in _KEPT_NAME_SOURCES
        if not learned and out_tx.from_account_id in names and in_tx.to_account_id in names:
            out_tx.description = f"{names[out_tx.from_account_id]} → {names[in_tx.to_account_id]}"
        out_tx.created_by = "Automatisme (Liaison Virement)"
        if out_tx.csv_id and not out_tx.csv_id.startswith("woob_") and not out_tx.mirror_csv_id:
            # Deux lignes d'un même fichier : la seconde se range à côté de la première. La mettre à sa place ferait
            # porter la même ligne par les deux opérations le temps de la réunion, ce que la base refuse (import en erreur)
            out_tx.mirror_csv_id = in_tx.csv_id
        else:
            out_tx.hold_line(in_tx.csv_id)
        db.flush()
        with action_group():  # les deux entrées se défont ensemble : sinon la ligne rendue compte en plus du virement
            record_action(db, "transaction", out_tx.id, "UPDATE", before, snapshot_entity(out_tx), user_name="Automatisme (Liaison Virement)")
            record_action(db, "transaction", in_tx.id, "DELETE", snapshot_entity(in_tx), None, user_name="Automatisme (Liaison Virement)")

        action = "AUTO_LINKED_TRANSFER" if not out_tx.needs_review else "AUTO_LINKED_TRANSFER_PENDING_REVIEW"
        for dec, other_id in ((out_dec, in_tx.id), (in_dec, out_tx.id)):
            snap = json.loads(dec.raw_snapshot or "{}")
            snap.update({"decision_reason": "internal_transfer_same_statement", "paired_with": other_id,
                         "after": snapshot_entity(out_tx)})
            dec.action = action
            dec.entity_id = out_tx.id
            dec.raw_snapshot = json.dumps(snap, default=str)
        db.delete(in_tx)
        db.flush()
        paired += 1
        review_drop += review_before - int(bool(out_tx.needs_review))
        logger.info(f"[AutoPilot] Virement interne réuni dans le relevé : {out_tx.amount:.2f} € "
                    f"compte #{out_tx.from_account_id} → #{out_tx.to_account_id} ({days_apart} j d'écart)")
    return paired, review_drop


LONE_HALF_USER = "Automatisme (Liaison Virement)"


def _separated_before(db: Session, transfer: Transaction, half: Transaction) -> bool:
    """L'utilisateur a déjà défait cette réunion : elle n'est pas refaite. Un cycle entier annulé ne dit rien d'elle."""
    if db.query(ActionHistory.id).filter(
            ActionHistory.entity_type == "transaction", ActionHistory.entity_id == half.id,
            ActionHistory.action_type.in_(("DELETE", "UPDATE")),
            ActionHistory.user_name == LONE_HALF_USER, ActionHistory.is_undone.is_(True)).first():
        return True
    undone = [d for (d,) in db.query(AutopilotDecisionLog.id).filter(
        AutopilotDecisionLog.entity_type == "transaction", AutopilotDecisionLog.entity_id == transfer.id,
        AutopilotDecisionLog.decision_type == "transfer_link", AutopilotDecisionLog.is_undone.is_(True),
        AutopilotDecisionLog.raw_snapshot.contains(half.csv_id, autoescape=True))]
    return bool(undone) and db.query(ActionHistory.id).filter(
        ActionHistory.entity_type == "autopilot_decision", ActionHistory.entity_id.in_(undone),
        ActionHistory.user_name == "Rollback Auto-Pilote", ActionHistory.is_undone.isnot(True)).first() is not None


def _known_by_the_user(db: Session, tx: Transaction) -> bool:
    """Opération saisie, renommée, classée ou validée par l'utilisateur (et non seulement lue à la banque)."""
    return any(not name or not re.match(r"Automatisme|Rollback", name) and not re.search(r"Relevé|statement", name)
               for (name,) in db.query(ActionHistory.user_name).filter(
                   ActionHistory.entity_type == "transaction", ActionHistory.entity_id == tx.id, ActionHistory.is_undone.isnot(True)))


def _names(label: str, account: Account) -> bool:
    words = {w for w in re.findall(r"\w+", (account.name or "").lower()) if len(w) >= 4 and w != "compte"}
    return bool(words & set(re.findall(r"\w+", (label or "").lower())))


def _flat_words(text: str) -> set:
    flat = unicodedata.normalize("NFKD", (text or "").lower()).encode("ascii", "ignore").decode()
    return {w for w in re.findall(r"[a-z0-9]+", flat) if len(w) >= 4}


def _own_words(tx: Transaction, *accounts: Account) -> set:
    """Ce que le nom de l'opération dit en propre. Les mots d'un virement et les noms des comptes ne disent rien : tout
    virement entre ces comptes les porte (« Virement Joint » n'a rien à soi, « Virement cadeau Paul » si)."""
    return _flat_words(tx.description) - {w for a in accounts for w in _flat_words(a.name)} - _SAID_BY_ANY_TRANSFER


def _recognises_its_line(tx: Transaction, label: str, *accounts: Account) -> bool:
    """Le nom donné par l'utilisateur se retrouve dans le libellé de la banque : cette ligne est bien la sienne."""
    return bool(_own_words(tx, *accounts) & _flat_words(label))


def _pointed_knowing_both_lines(db: Session, transfer: Transaction, line: str) -> bool:
    """Ce virement a été pointé par une version qui retient ses deux lignes : s'il n'en porte qu'une, l'autre n'a pas été lue.
    Avant, la seconde n'était jamais retenue, et rien ne dit qu'elle manque."""
    pointed = db.query(ActionHistory.new_state).filter(
        ActionHistory.entity_type == "transaction", ActionHistory.entity_id == transfer.id,
        ActionHistory.new_state.contains(line, autoescape=True)).order_by(ActionHistory.id).first()
    return bool(pointed) and "mirror_csv_id" in (json.loads(pointed[0] or "null") or {})


def _typed_by_hand(db: Session, tx: Transaction) -> bool:
    created = db.query(ActionHistory.new_state).filter(
        ActionHistory.entity_type == "transaction", ActionHistory.entity_id == tx.id,
        ActionHistory.action_type == "CREATE").order_by(ActionHistory.id).first()
    return bool(created) and not (json.loads(created[0] or "null") or {}).get("csv_id")


def _give_its_line(db: Session, transfer: Transaction, half: Transaction) -> None:
    """Une opération prévue avait pris la ligne du virement (même montant) : elle la rend et attend la sienne."""
    from app.services.autopilot_service import planned_forecast_state
    before, was, line = snapshot_entity(transfer), snapshot_entity(half), half.csv_id
    planned = planned_forecast_state(db, half) or {}
    half.csv_id = half.reconciliation_date = half.raw_description = half.confidence_score = None
    half.needs_review = False
    half.amount = planned.get("amount") or half.amount
    db.flush()
    transfer.hold_line(line)
    transfer.needs_review = True
    with action_group():
        record_action(db, "transaction", transfer.id, "UPDATE", before, snapshot_entity(transfer), user_name=LONE_HALF_USER)
        record_action(db, "transaction", half.id, "UPDATE", was, snapshot_entity(half), user_name=LONE_HALF_USER)
    _follow_the_line(db, half.id, transfer, before, line)
    db.flush()


def _follow_the_line(db: Session, left: int, transfer: Transaction, before: dict, line: str) -> None:
    """Les décisions prises sur cette ligne suivent la ligne : les annuler la sépare de nouveau du virement."""
    for dec in db.query(AutopilotDecisionLog).filter(
            AutopilotDecisionLog.entity_type == "transaction", AutopilotDecisionLog.entity_id == left,
            AutopilotDecisionLog.is_undone.isnot(True)):
        snap = json.loads(dec.raw_snapshot or "{}")
        if (snap.get("bank_tx") or {}).get("csv_id") not in (None, line, line.replace("woob_", "woob_coming_", 1)):
            continue
        snap.update({"decision_reason": "transfer_other_half", "paired_with": left, "before": before, "after": snapshot_entity(transfer)})
        dec.decision_type, dec.action = "transfer_link", "AUTO_LINKED_TRANSFER_PENDING_REVIEW"
        dec.entity_id, dec.raw_snapshot = transfer.id, json.dumps(snap, default=str)


def _keep_one_side(db: Session, tx: Transaction, line: str, account_id: int) -> None:
    """Ce virement ne garde que cette ligne et son compte : il redevient l'opération que la banque a lue, à vérifier."""
    was = {}
    for (raw,) in db.query(ActionHistory.previous_state).filter(
            ActionHistory.entity_type == "transaction", ActionHistory.previous_state.contains(line, autoescape=True)).order_by(ActionHistory.id.desc()):
        state = json.loads(raw or "null") or {}
        if state.get("csv_id") == line and not (state.get("from_account_id") and state.get("to_account_id")):
            was = state
            break
    tx.csv_id, tx.mirror_csv_id = line, None
    if tx.from_account_id == account_id:
        tx.to_account_id, tx.type = None, "expense"
    else:
        tx.from_account_id, tx.type = None, "income"
    tx.description = was.get("description") or tx.description
    tx.raw_description = was.get("raw_description") or tx.raw_description
    tx.category = was.get("category")
    tx.needs_review = True


def _take_from_a_pair(db: Session, transfer: Transaction, missing: int, held: int, moved_on: date, owners: dict, read: set) -> bool:
    """Une rentrée étrangère du même montant a été réunie avec la vraie autre ligne de ce virement : il reste seul, et
    l'autre virement compte le débit une seconde fois. La ligne revient au virement, la rentrée redevient une rentrée."""
    pairs = [p for p in db.query(Transaction).filter(
        Transaction.id != transfer.id, Transaction.reconciliation_date.isnot(None), Transaction.is_skipped.isnot(True),
        Transaction.from_account_id == transfer.from_account_id, Transaction.to_account_id == transfer.to_account_id,
        Transaction.recurrence_id.is_(None), Transaction.cross_profile_link_id.is_(None),
        Transaction.csv_id.like("woob_%"), Transaction.mirror_csv_id.like("woob_%"),
        Transaction.date_operation.between(moved_on - timedelta(days=MAX_DAYS_APART), moved_on + timedelta(days=MAX_DAYS_APART)),
        Transaction.amount.between(transfer.amount - tol.SAME_AMOUNT_EPSILON, transfer.amount + tol.SAME_AMOUNT_EPSILON))
        if not _known_by_the_user(db, p)]
    for pair in sorted(pairs, key=lambda p: (abs((p.date_operation - moved_on).days), p.id)):
        lines = {bank_line_account(db, line, owners): line for line in (pair.csv_id, pair.mirror_csv_id)}
        if set(lines) != {missing, held} or lines[missing] not in read:
            continue
        before, was = snapshot_entity(transfer), snapshot_entity(pair)
        _keep_one_side(db, pair, lines[held], held)
        db.flush()
        transfer.hold_line(lines[missing])
        transfer.needs_review = True
        with action_group():
            record_action(db, "transaction", transfer.id, "UPDATE", before, snapshot_entity(transfer), user_name=LONE_HALF_USER)
            record_action(db, "transaction", pair.id, "UPDATE", was, snapshot_entity(pair), user_name=LONE_HALF_USER)
        _follow_the_line(db, pair.id, transfer, before, lines[missing])
        for dec in db.query(AutopilotDecisionLog).filter(
                AutopilotDecisionLog.entity_type == "transaction", AutopilotDecisionLog.entity_id == pair.id,
                AutopilotDecisionLog.is_undone.isnot(True)):
            snap = json.loads(dec.raw_snapshot or "{}")
            snap.update({"decision_reason": "new_entry", "paired_with": None, "before": None, "after": snapshot_entity(pair)})
            dec.decision_type, dec.action = "new_entry", "AUTO_COMMIT_PENDING_REVIEW"
            dec.raw_snapshot = json.dumps(snap, default=str)
        db.flush()
        logger.info(f"[BankSync] Virement #{transfer.id} : sa seconde ligne était réunie à une autre opération (#{pair.id}), elle lui revient")
        return True
    return False


def join_lone_halves(db: Session, read_accounts: List[dict]) -> int:
    """Réunion ci-dessous, tout ou rien : un échec ne laisse rien à moitié fait et n'empêche pas le relevé de s'enregistrer."""
    db.flush()
    try:
        with db.begin_nested():
            return _join_lone_halves(db, read_accounts)
    except Exception as error:
        logger.warning(f"[BankSync] Réunion des deux côtés d'un virement non faite : {error}", exc_info=True)
        return 0


def _join_lone_halves(db: Session, read_accounts: List[dict]) -> int:
    """Un virement pointé par la ligne d'un seul compte débite (ou crédite) aussi l'autre compte. Si la ligne de cet autre
    compte est déjà comptée à part (« PRLV BANQUE EN LIGNE » pris pour un achat, rentrée arrivée avant la saisie du
    virement), le même argent compte deux fois. Le virement reprend alors cette ligne, et l'opération à part disparaît :
    chaque ligne de la banque compte une fois, même si la réunion se trompait de libellé (d'où « à vérifier »).
    Quand ce relevé apporte la ligne du virement ou celle de l'opération (`new_lines`), la réunion est toujours juste : si la
    vraie seconde ligne arrive plus tard, elle comptera à part. Sinon elle a pu être lue autrefois et oubliée : ce relevé doit
    remonter jusqu'au virement (`read_since`), il l'aurait redonnée. Une opération que l'utilisateur a saisie ou modifiée n'est
    reprise que quelques jours après, quand cette ligne ne peut plus venir. Renvoie le nombre d'opérations réunies."""
    owners = bank_line_accounts(db)
    read_since = {acc["account_id"]: date.fromisoformat(str(acc["read_since"])[:10]) for acc in read_accounts
                  if acc.get("account_id") in owners.values() and acc.get("read_since")}
    if not read_since:
        return 0
    labels = {tx["csv_id"]: tx.get("raw_description") for acc in read_accounts for tx in acc.get("transactions") or [] if tx.get("csv_id")}
    line_days = {tx["csv_id"]: date.fromisoformat(str(tx["date_operation"])[:10]) for acc in read_accounts
                 for tx in acc.get("transactions") or [] if tx.get("csv_id") and tx.get("date_operation")}
    just_read = {line for acc in read_accounts for line in acc.get("new_lines") or []}
    accounts = {a.id: a for a in db.query(Account).all()}
    loan_ids = {a.id for a in accounts.values() if _is_loan(a)}
    posted = (Transaction.reconciliation_date.isnot(None), Transaction.is_skipped.isnot(True),
              Transaction.cross_profile_link_id.is_(None), Transaction.csv_id.like("woob_%"))
    posted_line = lambda line: bool(line) and not line.startswith("woob_coming_")
    transfers = db.query(Transaction).filter(
        *posted, Transaction.date_operation >= min(read_since.values()) - timedelta(days=MAX_DAYS_APART),
        Transaction.from_account_id.isnot(None), Transaction.to_account_id.isnot(None)).order_by(Transaction.date_operation, Transaction.id).all()
    label_of = lambda h: labels.get(h.csv_id) or h.raw_description
    joined = 0
    for transfer in transfers:
        # Une seule ligne passée : l'autre côté n'est pas connu, ou une annonce que la banque a remplacée par une autre ligne
        lines = [line for line in (transfer.csv_id, transfer.mirror_csv_id) if posted_line(line)]
        announced = [line for line in (transfer.csv_id, transfer.mirror_csv_id) if line and line not in lines]
        if len(lines) != 1 or any(line in labels for line in announced):
            continue
        own_line = lines[0]
        held = bank_line_account(db, own_line, owners)
        if held == transfer.from_account_id:
            side, other, missing = "to_account_id", "from_account_id", transfer.to_account_id
        elif held == transfer.to_account_id:
            side, other, missing = "from_account_id", "to_account_id", transfer.from_account_id
        else:
            continue
        if missing in loan_ids or held in loan_ids or (announced and missing not in read_since):
            continue
        journal = [(own_line, line_days[own_line])] if own_line in line_days else \
            [(line, day) for line, day in _journal_bank_lines(db, transfer.id) if line == own_line and day]
        moved_on = journal[0][1] if journal else transfer.date_operation  # jour où la banque a passé ce virement
        read_far_enough = own_line in just_read or (missing in read_since and read_since[missing] <= moved_on)
        # Un compte qui bouge peu : sa plus ancienne ligne lue peut être celle du virement, passée un ou deux jours après
        # l'autre. Elle est dans ce relevé, et ce virement n'a pas pu en oublier une autre : il aurait retenu les deux
        knows_both = _pointed_knowing_both_lines(db, transfer, own_line)
        names_transfer = lambda h: not is_purchase_label(label_of(h)) and _names(label_of(h), accounts[held])
        # Une autre dépense prévue (saisie, ou échéance d'une récurrence) qui a pris la ligne du virement
        another_purchase = lambda h: bool(names_transfer(h) and (h.recurrence_id or _typed_by_hand(db, h))
                                          and _own_words(h, accounts[held], accounts[missing]))
        settled_long_ago = (date.today() - moved_on).days > MAX_DAYS_APART
        # Preuve, dans ce relevé, que l'autre côté n'existe pas : l'autre compte y est, et aucune de ses lignes du même
        # montant n'est libre (un ancien virement peut avoir perdu la trace de sa seconde ligne)
        amount = transfer.amount if side == "to_account_id" else -transfer.amount
        same_amount = {tx["csv_id"] for acc in read_accounts if acc.get("account_id") == missing for tx in acc.get("transactions") or []
                       if tx.get("csv_id") and not tx.get("is_coming") and abs(float(tx.get("raw_amount") or 0) - amount) < tol.SAME_AMOUNT_EPSILON}
        proven = (read_far_enough and missing in read_since and knows_both
                  and same_amount <= Transaction.carried_lines(db, Transaction.carries_line(*same_amount)))
        halves = [h for h in db.query(Transaction).filter(
            *posted, ~Transaction.csv_id.like("woob_coming_%"), Transaction.mirror_csv_id.is_(None),
            getattr(Transaction, side) == missing, getattr(Transaction, other).is_(None),
            Transaction.date_operation >= min(moved_on, transfer.date_operation) - timedelta(days=MAX_DAYS_APART),
            Transaction.amount.between(transfer.amount - tol.SAME_AMOUNT_EPSILON, transfer.amount + tol.SAME_AMOUNT_EPSILON))
            if _days_from_transfer(transfer, journal, line_days.get(h.csv_id, h.date_operation)) <= MAX_DAYS_APART
            and bank_line_account(db, h.csv_id, owners) == missing and not (h.attachments and transfer.attachments)
            and (read_far_enough or h.csv_id in just_read or (knows_both and h.csv_id in labels))]
        # Une opération lue à la banque et que l'utilisateur n'a pas touchée passe d'abord. La sienne (saisie, classée, ou
        # échéance d'une récurrence) n'est reprise tout de suite que si elle porte la ligne d'un virement sans s'y
        # reconnaître : « Kiné » pointé par « VIR SEPA JOINT KINE » n'est pas le virement vers le compte Joint
        mistaken = lambda h: names_transfer(h) and not _recognises_its_line(h, label_of(h), accounts[held], accounts[missing])
        takeable = lambda h: another_purchase(h) and mistaken(h) if h.recurrence_id is not None else settled_long_ago or mistaken(h)
        theirs = [h for h in halves if h.recurrence_id is not None or _known_by_the_user(db, h)]
        halves = [h for h in halves if h not in theirs] or [h for h in theirs if takeable(h)]
        separated = [h for h in halves if _separated_before(db, transfer, h)]
        halves = [h for h in halves if h not in separated]
        if separated and not halves and proven and any(h.csv_id in same_amount for h in separated):
            # L'utilisateur a séparé les deux : ce virement n'a pas d'autre côté, seule sa ligne compte
            before = snapshot_entity(transfer)
            _keep_one_side(db, transfer, own_line, held)
            record_action(db, "transaction", transfer.id, "UPDATE", before, snapshot_entity(transfer), user_name=LONE_HALF_USER)
            db.flush()
            continue
        if not halves and proven:
            # Même virement saisi deux fois, chacun pointé par la ligne d'un seul compte : l'un prend les deux lignes, l'autre
            # attend les siennes
            twin = next((t for t in transfers if t.id != transfer.id and t.settled and not t.mirror_csv_id and posted_line(t.csv_id)
                         and (t.from_account_id, t.to_account_id) == (transfer.from_account_id, transfer.to_account_id)
                         and abs(t.amount - transfer.amount) < tol.SAME_AMOUNT_EPSILON
                         and t.csv_id in same_amount
                         and _days_from_transfer(transfer, journal, line_days.get(t.csv_id, t.date_operation)) <= MAX_DAYS_APART), None)
            if twin:
                _give_its_line(db, transfer, twin)
                joined += 1
                continue
        if not halves:
            if proven and (date.today() - moved_on).days > tol.LATE_LINE_DAYS and not announced:
                joined += _take_from_a_pair(db, transfer, missing, held, moved_on, owners, same_amount)
            continue
        half = min(halves, key=lambda h: (is_purchase_label(h.raw_description), abs((h.date_operation - transfer.date_operation).days), h.id))
        if another_purchase(half):
            _give_its_line(db, transfer, half)
            joined += 1
            continue
        before, removed, line = snapshot_entity(transfer), snapshot_entity(half), half.csv_id
        half.csv_id = None  # une ligne de la banque n'est portée que par une seule opération
        db.flush()
        transfer.hold_line(line)
        transfer.needs_review = True
        transfer.attachments = transfer.attachments or half.attachments
        transfer.comment = " · ".join(dict.fromkeys(c for c in (transfer.comment, half.comment) if c)) or None
        with action_group():
            record_action(db, "transaction", transfer.id, "UPDATE", before, snapshot_entity(transfer), user_name=LONE_HALF_USER)
            record_action(db, "transaction", half.id, "DELETE", removed, None, user_name=LONE_HALF_USER)
        _follow_the_line(db, half.id, transfer, before, line)
        db.delete(half)
        db.flush()
        joined += 1
        logger.info(f"[BankSync] Opération #{removed['id']} reprise par le virement #{transfer.id}, dont c'est l'autre côté")
    return joined


def is_other_half_elsewhere(tx: Optional[Transaction], account_id: int, raw_amount: float) -> bool:
    """La ligne (son compte, son montant signé) est-elle l'autre côté de cette opération, posée seule sur un autre
    compte ? Une rentrée ici face à une sortie de là-bas, ou l'inverse : les deux moitiés d'un même virement."""
    if tx is None or tx.cross_profile_link_id is not None:  # son autre côté est déjà dans un autre profil
        return False
    if raw_amount < 0:
        return tx.from_account_id is None and tx.to_account_id not in (None, account_id)
    return tx.to_account_id is None and tx.from_account_id not in (None, account_id)


_SAID_BY_ANY_TRANSFER = {"virement", "versement", "transfert", "transfer", "compte", "sepa", "prlv", "prelevement", "interne",
                         "internal", "vers", "depuis", "pour", "recu", "emis", "from", "permanent"}
_TRANSFER_WORDS = re.compile(r"\b(?:VIR|VIRT|VIREMENT|VRT|TRANSFER|TRF)\b|^\W*WEB\b", re.IGNORECASE)


def _announces_transfer(tx: Transaction, other: Account, skipped: bool = False) -> bool:
    """Le libellé annoncé parle d'un virement, ou nomme l'autre compte. Le montant seul ne suffit pas : une carte
    annoncée sans « CB » serait effacée au profit d'un virement du même montant. Un virement que l'utilisateur a sauté
    n'est repris que si le libellé nomme son autre compte."""
    if other is None:  # compte supprimé depuis
        return False
    label = tx.raw_description or tx.description or ""
    if is_purchase_label(label):
        return False
    return bool((not skipped and _TRANSFER_WORDS.search(label)) or _names(label, other))


def merge_announced_transfers(db: Session) -> int:
    """La banque a annoncé un débit, puis l'utilisateur a saisi le virement à la main : une seule sortie d'argent, deux
    opérations. L'autre compte confirmait le virement, sa propre ligne confirmait l'annonce, et le débit comptait deux
    fois. Avant de lire un relevé, le virement reprend la ligne annoncée et l'annonce disparaît. Une seule paire
    possible, sinon rien n'est touché. Renvoie le nombre d'annonces reprises."""
    announced = db.query(Transaction).filter(
        Transaction.csv_id.like("woob_coming_%"), Transaction.reconciliation_date.is_(None),
        Transaction.recurrence_id.is_(None), Transaction.cross_profile_link_id.is_(None),
        Transaction.from_account_id.is_(None) != Transaction.to_account_id.is_(None)).all()
    if not announced:
        return 0
    owners = bank_line_accounts(db)
    accounts = {a.id: a for a in db.query(Account).all()}

    def possible(tx):
        side = "from_account_id" if tx.from_account_id else "to_account_id"
        account = getattr(tx, side)
        if bank_line_account(db, tx.csv_id, owners) != account:
            return []
        rows = db.query(Transaction).filter(
            getattr(Transaction, side) == account, Transaction.from_account_id.isnot(None), Transaction.to_account_id.isnot(None),
            Transaction.cross_profile_link_id.is_(None),
            Transaction.amount.between(tx.amount - tol.SAME_AMOUNT_EPSILON, tx.amount + tol.SAME_AMOUNT_EPSILON)).all()
        other = "to_account_id" if tx.from_account_id else "from_account_id"
        # Un virement pointé sans aucune ligne l'a été à la main : on ne sait pas quel débit il représentait
        return [t for t in rows if abs((t.date_operation - tx.date_operation).days) <= REVIEW_DAYS_APART
                and not (t.settled and not t.csv_id)
                and account not in [bank_line_account(db, line, owners) for line in (t.csv_id, t.mirror_csv_id) if line]
                and None not in [bank_line_account(db, line, owners) for line in (t.csv_id, t.mirror_csv_id) if line]
                and not (t.attachments and tx.attachments)  # rien de ce que l'utilisateur a joint ne disparaît
                and _announces_transfer(tx, accounts.get(getattr(t, other)), bool(t.is_skipped))]

    pairs = [(tx, possible(tx)) for tx in announced]
    wanted = [t.id for _, found in pairs for t in found]
    merged = 0
    for tx, found in pairs:
        if len(found) != 1 or wanted.count(found[0].id) != 1:
            continue
        transfer = found[0]
        before, removed, line = snapshot_entity(transfer), snapshot_entity(tx), tx.csv_id
        tx.csv_id = None  # une ligne de la banque n'est portée que par une seule opération
        db.flush()
        transfer.hold_line(line)
        transfer.raw_description = transfer.raw_description or tx.raw_description
        transfer.attachments = transfer.attachments or tx.attachments
        transfer.comment = " · ".join(dict.fromkeys(c for c in (transfer.comment, tx.comment) if c)) or None
        with action_group():
            record_action(db, "transaction", transfer.id, "UPDATE", before, snapshot_entity(transfer), user_name="Automatisme (Liaison Virement)")
            record_action(db, "transaction", tx.id, "DELETE", removed, None, user_name="Automatisme (Liaison Virement)")
        db.delete(tx)
        db.flush()
        merged += 1
        logger.info(f"[BankSync] Débit annoncé #{tx.id} repris par le virement #{transfer.id} saisi à la main")
    if merged:
        db.commit()
    return merged


_WEAK_MATCH_KEYS = {
    "matched_db_id": None, "is_reconciled": False, "already_reconciled": False, "match_score": 0,
    "collision_detected": False, "suggested_forecast_id": None, "suggested_match_score": None,
    "is_orphan_transfer_link": False, "orphan_account_id": None, "orphan_account_name": None,
    "is_mirror_transfer": False, "is_amount_deviant": False, "original_forecast_amount": None,
    "match_rule": None, "score_detail": None,
}


def _keeps_its_match(tx: dict) -> bool:
    """Ligne déjà portée en base, ou correspondance d'au moins 60 (rapprochée ou proposée) : elle prime sur la
    réunion dans le relevé, par exemple un virement prévu « Économie » que la banque confirme."""
    if tx.get("is_reconciled") and tx.get("already_reconciled"):
        return True
    score = max(float(tx.get("match_score") or 0), float(tx.get("suggested_match_score") or 0))
    return (tx.get("matched_db_id") is not None or tx.get("suggested_forecast_id") is not None) and score >= 60.0


def release_weak_matches(db: Session, accounts: list) -> int:
    """Lignes arrivées avec une correspondance trop faible pour être appliquée (score < 60) : le PayPal de 9,99 €
    face à un abonnement de 2,67 € payé par PayPal. Elle les laissait en attente sans rien montrer dans « À vérifier ». On l'oublie avant le cycle, qui les traite comme les autres : la prévision redevient un simple
    candidat et l'opération est créée à vérifier. Deux prévisions à égalité attendent toujours un choix. Une ligne déjà
    portée en base ou ignorée par l'utilisateur ne change pas. Renvoie le nombre de lignes libérées."""
    from app.services.bank_sync.pending_store import get_dismissed_transactions
    unsure = [tx for acc in accounts or [] for tx in acc.get("transactions") or []
              if tx.get("is_reconciled") and not tx.get("already_reconciled") and tx.get("csv_id")
              and float(tx.get("match_score") or 0) < 60.0 and not tx.get("collision_detected")]
    if not unsure:
        return 0
    kept = Transaction.carried_lines(db, Transaction.carries_line(*[tx["csv_id"] for tx in unsure])) | set(get_dismissed_transactions(db))
    released = [tx for tx in unsure if tx["csv_id"] not in kept]
    for tx in released:
        tx.update(_WEAK_MATCH_KEYS)
        tx.update(category=None, db_description=None, db_category=None)  # venaient de la prévision
    return len(released)


def is_unsure_match(tx: dict) -> bool:
    """Correspondance que l'Auto-Pilote n'applique pas seul."""
    return float(tx.get("match_score") or 0) < 60.0 or bool(tx.get("collision_detected"))


def release_weak_matches_for_batch_mirrors(db: Session, accounts: list, mirrors: Optional[set] = None) -> int:
    """Les deux côtés d'un virement interne sont dans ce relevé, mais l'un n'a trouvé en base qu'une correspondance
    faible (score < 60) : le revenu prévu « Aide de Camille » de 150 € dans 9 jours pour la sortie de 150 € du Livret A,
    dont l'entrée sur le compte courant n'est pas encore créée. Cette correspondance le laissait en attente : il n'était
    jamais créé, donc jamais réuni à l'autre côté, qui restait un revenu. On l'oublie pour que les deux côtés soient
    créés puis réunis par pair_internal_transfers. Un vrai rapprochement (score ≥ 60) reste prioritaire.
    Renvoie le nombre de lignes libérées. `mirrors` reçoit les lignes des virements ainsi reconnus : une prévision du
    même montant sur l'un des comptes (un achat prévu de 150 €) ne doit pas non plus retenir son côté « à vérifier »,
    non pointé, sans quoi le virement n'est pas formé et le solde pointé s'écarte de la banque."""
    loan_ids = {a.id for a in db.query(Account).all() if _is_loan(a)}
    lines = []
    for acc in accounts or []:
        acc_id = acc.get("account_id")
        if not acc_id or acc_id in loan_ids:
            continue
        for tx in acc.get("transactions") or []:
            if tx.get("is_coming") or tx.get("raw_amount") is None or not tx.get("date_operation") or _keeps_its_match(tx):
                continue
            try:
                amount = float(tx["raw_amount"])
                op_date = date.fromisoformat(str(tx["date_operation"])[:10])
            except (TypeError, ValueError):
                continue
            if amount:
                lines.append((acc_id, amount, op_date, tx))
    if len(lines) < 2:
        return 0
    csv_ids = [t.get("csv_id") for _, _, _, t in lines if t.get("csv_id")]
    known = Transaction.carried_lines(db, Transaction.carries_line(*csv_ids)) if csv_ids else set()
    lines = [line for line in lines if line[3].get("csv_id") not in known]

    outs = sorted((line for line in lines if line[1] < 0), key=lambda line: line[2])
    ins = [line for line in lines if line[1] > 0]
    used = set()
    released = 0
    for out_acc, out_amt, out_date, out_tx in outs:
        candidates = [line for line in ins if id(line[3]) not in used and line[0] != out_acc
                      and abs(line[1] + out_amt) < tol.SAME_AMOUNT_EPSILON and abs((line[2] - out_date).days) <= MAX_DAYS_APART]
        if not candidates:
            continue
        in_line = min(candidates, key=lambda line: abs((line[2] - out_date).days))
        used.add(id(in_line[3]))
        if mirrors is not None and not is_purchase_label(out_tx.get("raw_description") or out_tx.get("description")):
            mirrors.update(tx["csv_id"] for tx in (out_tx, in_line[3]) if tx.get("csv_id"))
        for tx in (out_tx, in_line[3]):
            if tx.get("matched_db_id") is not None or tx.get("suggested_forecast_id") is not None:
                logger.info(f"[AutoPilot] Correspondance faible écartée pour '{tx.get('raw_description') or tx.get('description')}' "
                            f"(#{tx.get('matched_db_id') or tx.get('suggested_forecast_id')}, score {tx.get('match_score') or tx.get('suggested_match_score')}) : "
                            f"l'autre côté du virement est dans ce relevé")
                tx.update(_WEAK_MATCH_KEYS)
                released += 1
    return released
