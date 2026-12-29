from fastapi import APIRouter, Depends, HTTPException, Query, Header
from sqlalchemy.orm import Session
from sqlalchemy import or_, and_
from typing import List, Optional, Tuple
from datetime import date, datetime, timedelta

from app.database import get_db
from app.models import Transaction, Account, Category, RecurrenceTemplate
from app.schemas.api_schemas import BulkUpdateRequest, TransactionCreate, TransactionUpdate, TransactionOut
from app.services.history_service import record_action, snapshot_entity, grouped_action
from app.services.recurrence_links import follow_amount
import logging
from app.services import stats_cache
from app.services.smart_label.operation_names import USER_CONFIDENCE, mark_corrected

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/transactions", tags=["transactions"])

@router.get("/", response_model=List[TransactionOut])
def get_transactions(
    skip: int = 0,
    limit: int = 1000,
    search: Optional[str] = Query(None),
    account_id: Optional[int] = Query(None),
    unreconciled_only: bool = Query(False),
    overview_window: bool = Query(False),
    timeline_window: bool = Query(False),
    has_recurrence: Optional[bool] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    order: str = Query("desc"),
    db: Session = Depends(get_db)
):
    query = db.query(Transaction).filter(
        Transaction.counted_cross_profile()
    )
    if account_id is not None:
        query = query.filter(
            or_(
                Transaction.from_account_id == account_id,
                Transaction.to_account_id == account_id
            )
        )
    if timeline_window:
        # Fenêtre optimisée pour le dashboard échéancier :
        # Inclut toutes les opérations non rapprochées (passées, courantes et futures)
        # + toutes les opérations pointées des 120 derniers jours (cycle en cours + cycle précédent + marge)
        d_min = (date.today() - timedelta(days=120)).strftime("%Y-%m-%d")
        query = query.filter(
            or_(
                Transaction.reconciliation_date == None,
                Transaction.date_operation >= d_min
            )
        )
    elif overview_window:
        # Fenêtre optimisée pour la vue d'ensemble :
        # Inclut toutes les opérations non rapprochées (passées, courantes et futures)
        # + toutes les opérations pointées des 60 derniers jours (cycle en cours & précédent)
        d_min = (date.today() - timedelta(days=60)).strftime("%Y-%m-%d")
        query = query.filter(
            or_(
                Transaction.reconciliation_date == None,
                Transaction.date_operation >= d_min
            )
        )
    elif unreconciled_only:
        query = query.filter(Transaction.reconciliation_date == None)

    if has_recurrence is not None:
        if has_recurrence:
            query = query.filter(Transaction.recurrence_id != None)
        else:
            query = query.filter(Transaction.recurrence_id == None)

    if date_from:
        query = query.filter(Transaction.date_operation >= date_from)
    if date_to:
        query = query.filter(Transaction.date_operation <= date_to)
    if search:
        import unicodedata
        from sqlalchemy import func
        def _strip_accents(s):
            return "".join(c for c in unicodedata.normalize('NFD', str(s)) if unicodedata.category(c) != 'Mn').lower().strip()

        search_str = search.strip()
        clean_search = _strip_accents(search_str)
        search_pattern = f"%{clean_search}%"
        # Support searching description, category, or amount if search is numeric
        try:
            val = float(search_str.replace(',', '.'))
            amount_filter = and_(Transaction.amount >= val - 0.05, Transaction.amount <= val + 0.05)
            query = query.filter(
                or_(
                    func.unaccent(Transaction.description).like(search_pattern),
                    func.unaccent(Transaction.category).like(search_pattern),
                    amount_filter
                )
            )
        except ValueError:
            query = query.filter(
                or_(
                    func.unaccent(Transaction.description).like(search_pattern),
                    func.unaccent(Transaction.category).like(search_pattern)
                )
            )
    if order and order.lower() == "asc":
        return query.order_by(Transaction.date_operation.asc(), Transaction.id.asc()).offset(skip).limit(limit).all()
    return query.order_by(Transaction.date_operation.desc(), Transaction.id.desc()).offset(skip).limit(limit).all()

@router.get("/descriptions")
def get_unique_descriptions(db: Session = Depends(get_db)):
    # Group by description, get the most recent transaction for each
    from sqlalchemy import func
    
    # We can fetch all distinct descriptions by getting the latest transaction for each
    subquery = db.query(
        Transaction.description,
        func.max(Transaction.date_operation).label('max_date')
    ).group_by(Transaction.description).subquery()
    
    latest_txs = db.query(Transaction).join(
        subquery,
        (Transaction.description == subquery.c.description) & 
        (Transaction.date_operation == subquery.c.max_date)
    ).all()
    
    # In case there are multiple txs on the same max_date for a description, we just take the first one we process
    result = {}
    for tx in latest_txs:
        if tx.description and tx.description not in result:
            result[tx.description] = {
                "category": tx.category,
                "from_account_id": tx.from_account_id,
                "to_account_id": tx.to_account_id
            }
            
    # Sort alphabetically by key
    return {k: result[k] for k in sorted(result.keys())}

@router.get("/autopilot/history")
def get_transactions_autopilot_history(limit: int = 5, db: Session = Depends(get_db)):
    """Retourne les dernières actions automatiques appliquées aux transactions (rapprochements et nouvelles écritures)."""
    from app.services.autopilot_service import get_operations_automations_history
    try:
        return get_operations_automations_history(db, limit=limit)
    except Exception as e:
        logger.error(f"[Transactions AutoPilot] Erreur récupération historique: {e}")
        return []

@router.post("/", response_model=TransactionOut)
@grouped_action
def create_transaction(tx: TransactionCreate, db: Session = Depends(get_db)):
    db_tx = Transaction(**tx.model_dump())
    if not db_tx.date_saisie:
        db_tx.date_saisie = date.today()
    # Ensure bidirectional transactions are always typed as transfer
    if db_tx.from_account_id and db_tx.to_account_id:
        db_tx.type = "transfer"
    # Auto-set audit timestamp if created_by is present (org mode)
    if db_tx.created_by:
        db_tx.created_at = datetime.now().strftime("%Y-%m-%d %H:%M")
    db.add(db_tx)
    if db_tx.recurrence_id and db_tx.reconciliation_date:
        template = db.query(RecurrenceTemplate).filter(RecurrenceTemplate.id == db_tx.recurrence_id).first()
        if template:
            old_amount = template.amount
            template.amount = db_tx.amount
            # Les prévisions de la série encore à l'ancien prix suivent
            follow_amount(db, template, old_amount)
    db.flush()
    action_id = record_action(db, "transaction", db_tx.id, "CREATE", None, snapshot_entity(db_tx), user_name=db_tx.created_by)
    db.commit()
    stats_cache.invalidate()
    db.refresh(db_tx)
    db_tx.action_id = action_id
    return db_tx

@router.get("/{tx_id}", response_model=TransactionOut)
def get_transaction(tx_id: int, db: Session = Depends(get_db)):
    db_tx = db.query(Transaction).filter(Transaction.id == tx_id).first()
    if not db_tx:
        raise HTTPException(status_code=404, detail="Transaction not found")
    return db_tx

def _is_field_changed(old_val, new_val) -> bool:
    if old_val is None and new_val is None:
        return False
    if (old_val is None and new_val is not None) or (old_val is not None and new_val is None):
        if old_val in (None, "") and new_val in (None, ""):
            return False
        return True
    if isinstance(new_val, (date, datetime)) and isinstance(old_val, str):
        return new_val.isoformat() != old_val
    if isinstance(old_val, (date, datetime)) and isinstance(new_val, str):
        return old_val.isoformat() != new_val
    if isinstance(old_val, (int, float)) and isinstance(new_val, (int, float)):
        return abs(float(old_val) - float(new_val)) > 1e-4
    return old_val != new_val


def _start_new_series(db: Session, db_tx: Transaction, origin: dict) -> Tuple[Optional[RecurrenceTemplate], Optional[Transaction]]:
    """Détache l'opération de sa récurrence et en fait le point de départ d'une nouvelle série : même fréquence et
    même durée limitée que l'ancienne, libellé, montant, catégorie et comptes de l'opération. L'ancienne série et
    ses occurrences, futures comprises, ne sont pas touchées ; à la place de l'opération détachée, elle garde une
    occurrence ignorée (`origin` = l'opération avant modification), sans quoi la génération la recréerait."""
    old_tpl = db.query(RecurrenceTemplate).filter(RecurrenceTemplate.id == db_tx.recurrence_id).first() if db_tx.recurrence_id else None
    if not old_tpl:
        return None, None
    marker = Transaction(
        date_saisie=date.today(),
        date_operation=date.fromisoformat(origin["date_operation"]) if origin.get("date_operation") else db_tx.date_operation,
        description=origin.get("description"),
        amount=origin.get("amount"),
        type=origin.get("type"),
        category=origin.get("category"),
        is_monthly=origin.get("is_monthly"),
        is_yearly=origin.get("is_yearly"),
        from_account_id=origin.get("from_account_id"),
        to_account_id=origin.get("to_account_id"),
        recurrence_id=old_tpl.id,
        is_skipped=True,
        reconciliation_date=date.today(),
    )
    db.add(marker)
    op_date = db_tx.date_operation
    new_tpl = RecurrenceTemplate(
        description=db_tx.description,
        amount=db_tx.amount,
        type=db_tx.type,
        category=db_tx.category,
        frequency=old_tpl.frequency,
        day_of_month=op_date.day if op_date else old_tpl.day_of_month,
        month_of_year=op_date.month if (op_date and old_tpl.frequency == "Yearly") else old_tpl.month_of_year,
        max_occurrences=old_tpl.max_occurrences,
        excluded_months=old_tpl.excluded_months,
        is_closed=False,
        from_account_id=db_tx.from_account_id,
        to_account_id=db_tx.to_account_id,
    )
    db.add(new_tpl)
    db.flush()
    db_tx.recurrence_id = new_tpl.id
    logger.info(
        f"[Transactions] Opération #{db_tx.id} détachée de la série #{old_tpl.id} : nouvelle série #{new_tpl.id}, "
        f"occurrence ignorée #{marker.id} laissée dans l'ancienne"
    )
    return new_tpl, marker


def _generate_new_series(db: Session, tpl_id: int) -> None:
    """Génère les occurrences à venir de la nouvelle série, comme à la création d'une récurrence."""
    from app.routers.recurrences import generate_recurrences
    generate_recurrences(template_id=tpl_id, db=db)


@router.post("/{tx_id}/new-series", response_model=TransactionOut)
def start_new_series(tx_id: int, db: Session = Depends(get_db)):
    """Crée une nouvelle série à partir d'une opération déjà enregistrée (opérations suivies par l'Auto-Pilote)."""
    db_tx = db.query(Transaction).filter(Transaction.id == tx_id).first()
    if not db_tx:
        raise HTTPException(status_code=404, detail="Transaction not found")
    old_snapshot = snapshot_entity(db_tx)
    new_tpl, marker = _start_new_series(db, db_tx, old_snapshot)
    if not new_tpl:
        raise HTTPException(status_code=400, detail="Transaction is not part of a recurrence")
    db.flush()
    new_snapshot = snapshot_entity(db_tx)
    new_snapshot["_new_series_template"] = snapshot_entity(new_tpl)
    new_snapshot["_new_series_marker"] = snapshot_entity(marker)
    action_id = record_action(db, "transaction", db_tx.id, "UPDATE", old_snapshot, new_snapshot, user_name=db_tx.modified_by)
    db.commit()
    _generate_new_series(db, new_tpl.id)
    stats_cache.invalidate()
    db.refresh(db_tx)
    db_tx.action_id = action_id
    return db_tx


@router.put("/{tx_id}", response_model=TransactionOut)
def update_transaction(tx_id: int, tx_update: TransactionUpdate, propagate: bool = False, new_series: bool = False, db: Session = Depends(get_db)):
    db_tx = db.query(Transaction).filter(Transaction.id == tx_id).first()
    if not db_tx:
        raise HTTPException(status_code=404, detail="Transaction not found")

    action_id, new_series_tpl = _apply_update(db, db_tx, tx_update.model_dump(exclude_unset=True), propagate, new_series)
    db.commit()
    if new_series_tpl:
        _generate_new_series(db, new_series_tpl.id)
    stats_cache.invalidate()
    db.refresh(db_tx)
    db_tx.action_id = action_id
    return db_tx


EXPENSE_TYPES = ("expense_fixed", "expense_var")


@router.post("/bulk-update")
@grouped_action
def bulk_update_transactions(payload: BulkUpdateRequest, db: Session = Depends(get_db)):
    """Donne la même catégorie ou le même nom aux opérations choisies, en une seule action annulable.

    Une catégorie de dépense ne va qu'aux dépenses (qui en prennent la nature, fixe ou variable), une catégorie de
    recette qu'aux recettes ; les virements entre comptes gardent la leur. Le reste est compté dans « skipped »."""
    from app.services.autopilot_service import mark_decisions_corrected
    # Nom de catégorie vide : « Sans catégorie »
    category = Category(name=None, type="neutral") if payload.category == "" else None
    if payload.category:
        category = db.query(Category).filter(Category.name == payload.category).first()
        if not category:
            raise HTTPException(status_code=404, detail="Category not found")
    name = (payload.description or "").strip()
    if not category and not name:
        raise HTTPException(status_code=400, detail="Nothing to change")
    ids = list(dict.fromkeys(payload.ids))
    rows = [tx for i in range(0, len(ids), 500)
            for tx in db.query(Transaction).filter(Transaction.id.in_(ids[i:i + 500])).all()]
    accepted = [tx for tx in rows if not category or _category_suits(tx, category)]
    changed = sum(1 for tx in accepted if (category and (tx.category or None) != category.name) or (name and tx.description != name))
    action_id = None
    # De la plus ancienne à la plus récente : la suite d'une récurrence est déjà à jour quand vient son tour
    for tx in sorted(accepted, key=lambda t: (t.date_operation, t.id)):
        data = {}
        if category and (tx.category or None) != category.name:
            data["category"] = category.name
        if category and tx.type != category.type and category.type in EXPENSE_TYPES + ("income",):
            data["type"] = category.type
        if name and tx.description != name:
            data["description"] = name
        # Rangée à la main : l'Auto-Pilote n'a plus à la faire vérifier (sauf prévision ou récurrence, examinées à part)
        reviewed = bool(category and category.name and tx.needs_review and tx.reconciliation_date and tx.recurrence_id is None)
        if not data and not reviewed:
            continue
        before = snapshot_entity(tx)
        if reviewed:
            data.update(needs_review=False, confidence_score=USER_CONFIDENCE)
        if payload.modified_by:
            data["modified_by"] = payload.modified_by
        action_id, _ = _apply_update(db, tx, data, propagate=payload.propagate)
        if reviewed:
            mark_decisions_corrected(db, tx, before)
    db.commit()
    stats_cache.invalidate()
    return {"updated": changed, "skipped": len(ids) - len(accepted), "action_id": action_id}


def _category_suits(tx: Transaction, category: Category) -> bool:
    if tx.type == "transfer" or (tx.from_account_id and tx.to_account_id):
        return False
    if category.type in EXPENSE_TYPES:
        return tx.type in EXPENSE_TYPES
    return category.type != "income" or tx.type == "income"


def _apply_update(db: Session, db_tx: Transaction, update_data: dict, propagate: bool = False, new_series: bool = False) -> tuple:
    """Applique une modification et l'inscrit dans l'historique, sans la valider en base : (action, nouvelle série)."""
    old_snapshot = snapshot_entity(db_tx)
    # Auto-set audit timestamp if modified_by is present (org mode)
    if "modified_by" in update_data and update_data["modified_by"]:
        update_data["modified_at"] = datetime.now().strftime("%Y-%m-%d %H:%M")
        
    # Special handling for is_skipped in update (non-destructive: amount is preserved)
    if "is_skipped" in update_data:
        was_skipped = db_tx.is_skipped
        new_skipped = update_data["is_skipped"]
        if new_skipped and not was_skipped:
            db_tx.is_skipped = True
            if not db_tx.reconciliation_date:
                db_tx.reconciliation_date = date.today()
        elif not new_skipped and was_skipped:
            db_tx.is_skipped = False
            db_tx.reconciliation_date = None

    # Detect fields actually modified by user
    changed_keys = {k for k, v in update_data.items() if _is_field_changed(old_snapshot.get(k), v)}
    propagatable_keys = changed_keys - {
        'date_operation', 'reconciliation_date', 'id', 'created_at',
        'created_by', 'modified_at', 'modified_by', 'is_skipped', 'needs_review', 'confidence_score'
    }

    for key, value in update_data.items():
        if key != "is_skipped": # Handled specifically above
            setattr(db_tx, key, value)
    if changed_keys & {'description', 'category'}:
        mark_corrected(db_tx)

    # Ensure bidirectional transactions are always typed as transfer
    if db_tx.from_account_id and db_tx.to_account_id:
        db_tx.type = "transfer"

    old_template_snapshot = None
    old_future_snapshots = []
    future_txs = []
    template = None
    new_series_tpl, new_series_marker = _start_new_series(db, db_tx, old_snapshot) if new_series else (None, None)

    if propagate and not new_series and db_tx.recurrence_id and propagatable_keys:
        template = db.query(RecurrenceTemplate).filter(RecurrenceTemplate.id == db_tx.recurrence_id).first()
        if template:
            old_template_snapshot = snapshot_entity(template)

        # Update all future instances belonging to the same recurrence
        # Une échéance déjà rapprochée garde ce que la banque a confirmé (montant, comptes…) :
        # seuls le libellé et la catégorie, qui relèvent du classement, la suivent
        classing_keys = propagatable_keys & {'description', 'category'}
        future_txs = [ftx for ftx in db.query(Transaction).filter(
            Transaction.recurrence_id == db_tx.recurrence_id,
            Transaction.date_operation > db_tx.date_operation
        ).all() if ftx.reconciliation_date is None or classing_keys]
        old_future_snapshots = [snapshot_entity(ftx) for ftx in future_txs]

        for ftx in future_txs:
            for key in (classing_keys if ftx.reconciliation_date else propagatable_keys):
                if hasattr(ftx, key):
                    setattr(ftx, key, update_data[key])
            if ftx.from_account_id and ftx.to_account_id:
                ftx.type = "transfer"
        
        # Update the template itself
        if template:
            for key in propagatable_keys:
                if hasattr(template, key):
                    setattr(template, key, update_data[key])
            if template.from_account_id and template.to_account_id:
                template.type = "transfer"

    db.flush()

    if old_future_snapshots or old_template_snapshot:
        old_snapshot["_propagated_template"] = old_template_snapshot
        old_snapshot["_propagated_txs"] = old_future_snapshots

    new_snapshot = snapshot_entity(db_tx)
    if old_future_snapshots or old_template_snapshot:
        new_template_snapshot = snapshot_entity(template) if template else None
        new_future_snapshots = [snapshot_entity(ftx) for ftx in future_txs]
        new_snapshot["_propagated_template"] = new_template_snapshot
        new_snapshot["_propagated_txs"] = new_future_snapshots
    if new_series_tpl:
        new_snapshot["_new_series_template"] = snapshot_entity(new_series_tpl)
        new_snapshot["_new_series_marker"] = snapshot_entity(new_series_marker)

    action_id = record_action(db, "transaction", db_tx.id, "UPDATE", old_snapshot, new_snapshot, user_name=db_tx.modified_by)
    return action_id, new_series_tpl

@router.delete("/{tx_id}")
def delete_transaction(tx_id: int, db: Session = Depends(get_db)):
    db_tx = db.query(Transaction).filter(Transaction.id == tx_id).first()
    if not db_tx:
        raise HTTPException(status_code=404, detail="Transaction not found")
    old_snapshot = snapshot_entity(db_tx)
    user_name = db_tx.modified_by or db_tx.created_by
    db.delete(db_tx)
    action_id = record_action(db, "transaction", tx_id, "DELETE", old_snapshot, None, user_name=user_name)
    db.commit()
    stats_cache.invalidate()
    return {"ok": True, "action_id": action_id}

@router.post("/{tx_id}/toggle_reconciliation")
def toggle_reconciliation(tx_id: int, db: Session = Depends(get_db)):
    db_tx = db.query(Transaction).filter(Transaction.id == tx_id).first()
    if not db_tx:
        raise HTTPException(status_code=404, detail="Transaction not found")
        
    old_snapshot = snapshot_entity(db_tx)
    if db_tx.reconciliation_date:
        db_tx.reconciliation_date = None
    else:
        db_tx.reconciliation_date = date.today()
        
    db.flush()
    action_id = record_action(db, "transaction", db_tx.id, "UPDATE", old_snapshot, snapshot_entity(db_tx), user_name=db_tx.modified_by or db_tx.created_by)
    db.commit()
    stats_cache.invalidate()
    db.refresh(db_tx)
    return {"reconciliation_date": db_tx.reconciliation_date, "action_id": action_id}

@router.post("/{tx_id}/toggle_skip")
def toggle_skip(tx_id: int, db: Session = Depends(get_db)):
    db_tx = db.query(Transaction).filter(Transaction.id == tx_id).first()
    if not db_tx:
        raise HTTPException(status_code=404, detail="Transaction not found")
        
    old_snapshot = snapshot_entity(db_tx)
    if db_tx.is_skipped:
        # Unskip: clear flag and remove auto-reconciliation (amount was never changed)
        db_tx.is_skipped = False
        db_tx.reconciliation_date = None
    else:
        # Skip: flag only, preserve original amount
        db_tx.is_skipped = True
        db_tx.reconciliation_date = date.today()
        
    db.flush()
    action_id = record_action(db, "transaction", db_tx.id, "UPDATE", old_snapshot, snapshot_entity(db_tx), user_name=db_tx.modified_by or db_tx.created_by)
    db.commit()
    stats_cache.invalidate()
    db.refresh(db_tx)
    return {
        "is_skipped": db_tx.is_skipped,
        "amount": db_tx.amount,
        "reconciliation_date": db_tx.reconciliation_date,
        "action_id": action_id
    }

@router.delete("/all/clear", status_code=200)
def clear_all_transactions(
    x_confirm_danger: Optional[str] = Header(None, alias="X-Confirm-Danger"),
    db: Session = Depends(get_db)
):
    """Deletes all user data from the database (Danger Zone) - requires explicit confirmation header."""
    if x_confirm_danger != "clear":
        raise HTTPException(
            status_code=400,
            detail="En-tête de confirmation obligatoire manquant (X-Confirm-Danger: clear)."
        )
    from app.services.data_reset import clear_user_data
    counts = clear_user_data(db)
    stats_cache.invalidate()
    return {"ok": True, "message": "All user data has been deleted", "deleted": counts}
