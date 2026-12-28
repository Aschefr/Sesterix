"""
app/routers/autopilot.py — API Router pour le Centre de Contrôle Auto-Pilote.
Fournit les routes pour la consultation d'état, les KPIs, le Decision Feed,
les opérations d'annulation/rollback sémantique et le réglage du seuil de tolérance.
"""

import logging
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.database import get_db
from app.profile_manager import get_active_profile
from app.schemas.api_schemas import (
    AutopilotStatusOut,
    AutopilotToggleRequest,
    AutopilotPresetRequest,
    AutopilotSubtoggleRequest,
    AutopilotThresholdIn,
    AutopilotThresholdOut,
    AutopilotKPIOut,
    AutopilotDecisionFeedOut,
    AutopilotOverrideRequest,
    AutopilotDecisionLinkRequest,
    AutopilotRollbackCycleOut,
    AutopilotReviewItem,
    AutopilotReviewUpdateRequest,
    AutopilotReviewLinkRequest,
    AutopilotReviewManyRequest,
    AutopilotThresholdPreviewOut,
)
from app.services.autopilot_service import (
    get_autopilot_status,
    set_autopilot_enabled,
    set_autopilot_preset,
    set_autopilot_subtoggle,
    get_auto_reconcile_threshold,
    set_auto_reconcile_threshold,
    get_autopilot_kpis,
    get_autopilot_decisions_feed,
    rollback_autopilot_decision,
    rollback_autopilot_cycle,
    override_autopilot_decision,
    link_decision_to_forecast,
    unlink_forecast_decision,
    unpoint_autopilot_decision,
    mark_autopilot_visited,
    get_review_queue,
    validate_review_transaction,
    update_review_transaction,
    link_review_transaction,
    get_transaction_autopilot_decision,
    preview_threshold_impact,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/autopilot", tags=["autopilot"])


@router.get("/status", response_model=AutopilotStatusOut)
def get_status(db: Session = Depends(get_db)):
    """Retourne l'état complet du mode Auto-Pilote, les sous-options actives et le seuil de tolérance."""
    active_pid = get_active_profile().get("id", "default")
    return get_autopilot_status(db, profile_id=active_pid)


@router.post("/toggle", response_model=AutopilotStatusOut)
def toggle_autopilot(payload: AutopilotToggleRequest, db: Session = Depends(get_db)):
    """Active ou désactive le mode maître Auto-Pilote."""
    active_pid = get_active_profile().get("id", "default")
    set_autopilot_enabled(db, payload.enabled, preset=payload.preset)
    return get_autopilot_status(db, profile_id=active_pid)


@router.post("/preset", response_model=AutopilotStatusOut)
def change_preset(payload: AutopilotPresetRequest, db: Session = Depends(get_db)):
    """Applique un profil d'autonomie ('balanced' ou 'full')."""
    active_pid = get_active_profile().get("id", "default")
    try:
        set_autopilot_preset(db, preset=payload.preset)
        return get_autopilot_status(db, profile_id=active_pid)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"[AutoPilot] Erreur application profil {payload.preset}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Erreur application profil d'autonomie.")


@router.post("/subtoggle", response_model=AutopilotStatusOut)
def toggle_subtoggle(payload: AutopilotSubtoggleRequest, db: Session = Depends(get_db)):
    """Active ou désactive une brique élémentaire d'autonomie."""
    active_pid = get_active_profile().get("id", "default")
    try:
        set_autopilot_subtoggle(db, key=payload.key, enabled=payload.enabled)
        return get_autopilot_status(db, profile_id=active_pid)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"[AutoPilot] Erreur mise à jour brique {payload.key}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Erreur mise à jour brique d'autonomie.")


@router.get("/threshold", response_model=AutopilotThresholdOut)
def get_threshold(db: Session = Depends(get_db)):
    """Retourne le seuil de tolérance (score de confiance) configuré."""
    val = get_auto_reconcile_threshold(db)
    return {"threshold": val}


@router.put("/threshold", response_model=AutopilotThresholdOut)
def update_threshold(payload: AutopilotThresholdIn, db: Session = Depends(get_db)):
    """Met à jour le seuil de tolérance (score de confiance, 70.0 - 99.0)."""
    if payload.threshold < 70.0 or payload.threshold > 99.0:
        raise HTTPException(
            status_code=400,
            detail="Le seuil de tolérance doit être compris entre 70% et 99%."
        )
    val, applied_count = set_auto_reconcile_threshold(db, payload.threshold, apply_to_existing=payload.apply_to_existing)
    return {"threshold": val, "applied_count": applied_count}


@router.get("/threshold-preview", response_model=AutopilotThresholdPreviewOut)
def get_threshold_preview(
    threshold: float = Query(..., ge=70.0, le=99.0),
    db: Session = Depends(get_db)
):
    """Simule l'impact d'un seuil de tolérance sur les opérations ayant un score de confiance."""
    return preview_threshold_impact(db, threshold)


@router.get("/review-queue", response_model=List[AutopilotReviewItem])
def get_autopilot_review_queue(db: Session = Depends(get_db)):
    """Retourne les transactions enregistrées en attente de revue manuelle (needs_review == True)."""
    active_pid = get_active_profile().get("id", "default")
    return get_review_queue(db, profile_id=active_pid)


@router.post("/review/{tx_id}/validate")
def validate_review(
    tx_id: int,
    force_keep_current: bool = Query(True),
    db: Session = Depends(get_db)
):
    """Acquitte et valide une opération de la file de revue."""
    active_pid = get_active_profile().get("id", "default")
    try:
        return validate_review_transaction(
            db,
            tx_id=tx_id,
            force_keep_current=force_keep_current,
            profile_id=active_pid
        )
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error(f"[AutoPilot] Erreur validation revue tx {tx_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Erreur lors de la validation de la revue.")


@router.post("/review/{tx_id}/update")
def update_review(
    tx_id: int,
    payload: AutopilotReviewUpdateRequest,
    db: Session = Depends(get_db)
):
    """Corrige la description ou catégorie d'une opération en attente de revue et l'acquitte (ou la lie)."""
    active_pid = get_active_profile().get("id", "default")
    try:
        return update_review_transaction(
            db,
            tx_id=tx_id,
            description=payload.description,
            category=payload.category,
            amount=payload.amount,
            target_forecast_id=payload.target_forecast_id,
            profile_id=active_pid
        )
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error(f"[AutoPilot] Erreur modification revue tx {tx_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Erreur lors de la modification de l'opération.")


@router.post("/review/validate-many")
def validate_many_reviews(payload: AutopilotReviewManyRequest, db: Session = Depends(get_db)):
    """Valide plusieurs opérations telles quelles ; l'historique les annule ensemble."""
    from app.services.similar_operations import validate_many
    try:
        return validate_many(db, payload.ids, profile_id=get_active_profile().get("id", "default"))
    except Exception as e:
        logger.error(f"[AutoPilot] Erreur validation de {len(payload.ids)} opérations : {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Erreur lors de la validation de la revue.")


@router.get("/similar/{tx_id}")
def get_similar_operations(tx_id: int, db: Session = Depends(get_db)):
    """Opérations semblables à celle qui vient d'être corrigée, que personne n'a validées."""
    from app.services.similar_operations import similar_operations
    try:
        return similar_operations(db, tx_id)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/similar/{tx_id}/apply")
def apply_to_similar_operations(tx_id: int, payload: AutopilotReviewManyRequest, db: Session = Depends(get_db)):
    """Donne le nom et la catégorie de l'opération corrigée à celles que l'utilisateur a choisies."""
    from app.services.similar_operations import apply_to_similar
    try:
        return apply_to_similar(db, tx_id, payload.ids)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error(f"[AutoPilot] Erreur correction des opérations semblables à {tx_id} : {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Erreur lors de la modification de l'opération.")


@router.get("/link-candidates/{tx_id}")
def get_link_candidates(tx_id: int, search: Optional[str] = Query(None), db: Session = Depends(get_db)):
    """Opérations non pointées auxquelles lier cette ligne de la banque, les plus proches en date d'abord."""
    from app.services.autopilot_service import list_link_candidates
    try:
        return list_link_candidates(db, tx_id, search=search)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/review/{tx_id}/link")
def link_review(
    tx_id: int,
    payload: AutopilotReviewLinkRequest,
    db: Session = Depends(get_db)
):
    """Fusionne et lie une opération de revue avec une prévision existante."""
    active_pid = get_active_profile().get("id", "default")
    try:
        return link_review_transaction(
            db,
            tx_id=tx_id,
            target_forecast_id=payload.target_forecast_id,
            description=payload.description,
            category=payload.category,
            amount=payload.amount,
            adjust_amount=payload.adjust_amount,
            profile_id=active_pid
        )
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error(f"[AutoPilot] Erreur liaison revue tx {tx_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Erreur lors de la liaison de l'opération.")


@router.get("/transaction-decision/{tx_id}")
def get_transaction_decision(tx_id: int, db: Session = Depends(get_db)):
    """Vérifie si une transaction donnée est associée à une décision Auto-Pilote."""
    return get_transaction_autopilot_decision(db, tx_id=tx_id)



@router.get("/kpis", response_model=AutopilotKPIOut)
def get_kpis(db: Session = Depends(get_db)):
    """Retourne les métriques clés de performance et de gain de temps."""
    active_pid = get_active_profile().get("id", "default")
    return get_autopilot_kpis(db, profile_id=active_pid)


@router.get("/decisions", response_model=AutopilotDecisionFeedOut)
def get_decisions(
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    decision_type: Optional[str] = Query(None),
    action: Optional[str] = Query(None),
    batch_id: Optional[str] = Query(None),
    show_undone: bool = Query(True),
    deduplicate_entities: bool = Query(False),
    db: Session = Depends(get_db)
):
    """Retourne le flux paginé et filtré des décisions prises par l'Auto-Pilote."""
    return get_autopilot_decisions_feed(
        db,
        limit=limit,
        offset=offset,
        decision_type=decision_type,
        action=action,
        batch_id=batch_id,
        show_undone=show_undone,
        deduplicate_entities=deduplicate_entities
    )


@router.post("/decisions/{decision_id}/override")
def override_decision(
    decision_id: int,
    payload: AutopilotOverrideRequest,
    db: Session = Depends(get_db)
):
    """Corrige manuellement une décision et renforce l'apprentissage local."""
    active_pid = get_active_profile().get("id", "default")
    try:
        return override_autopilot_decision(
            db,
            decision_id=decision_id,
            new_category=payload.new_category,
            new_description=payload.new_description,
            new_amount=payload.new_amount,
            new_from_account_id=payload.new_from_account_id,
            new_to_account_id=payload.new_to_account_id,
            new_date_operation=payload.new_date_operation,
            new_reconciliation_date=payload.new_reconciliation_date,
            profile_id=active_pid
        )
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error(f"[AutoPilot] Erreur override décision {decision_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Erreur lors de la modification de la décision.")


@router.post("/decisions/{decision_id}/link")
def link_decision(
    decision_id: int,
    payload: AutopilotDecisionLinkRequest,
    db: Session = Depends(get_db)
):
    """Lie/fusionne une décision Auto-Pilote avec une transaction prévisionnelle existante."""
    active_pid = get_active_profile().get("id", "default")
    try:
        return link_decision_to_forecast(
            db,
            decision_id=decision_id,
            target_forecast_id=payload.target_forecast_id,
            adjust_amount=payload.adjust_amount,
            description=payload.description,
            category=payload.category,
            amount=payload.amount,
            profile_id=active_pid
        )
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error(f"[AutoPilot] Erreur liaison décision {decision_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Erreur lors de la liaison de la décision.")


@router.post("/decisions/{decision_id}/unlink-forecast")
def unlink_forecast_endpoint(
    decision_id: int,
    db: Session = Depends(get_db)
):
    """Annule la liaison manuelle avec une prévision et rétablit l'écriture d'origine."""
    active_pid = get_active_profile().get("id", "default")
    try:
        return unlink_forecast_decision(db, decision_id=decision_id, profile_id=active_pid)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error(f"[AutoPilot] Erreur déliement décision {decision_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Erreur lors du déliement de l'opération.")


@router.post("/decisions/{decision_id}/unpoint")
def unpoint_decision(
    decision_id: int,
    db: Session = Depends(get_db)
):
    """Dépointe une transaction auto-rapprochée en restaurant son état initial."""
    active_pid = get_active_profile().get("id", "default")
    try:
        return unpoint_autopilot_decision(db, decision_id=decision_id, profile_id=active_pid)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error(f"[AutoPilot] Erreur dépointage décision {decision_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Erreur lors du dépointage de l'opération.")


@router.post("/decisions/{decision_id}/rollback")
def rollback_single_decision(
    decision_id: int,
    db: Session = Depends(get_db)
):
    """Annule sémantiquement une décision individuelle."""
    active_pid = get_active_profile().get("id", "default")
    try:
        return rollback_autopilot_decision(db, decision_id=decision_id, profile_id=active_pid)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error(f"[AutoPilot] Erreur rollback décision {decision_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Erreur lors de l'annulation de la décision.")


@router.post("/rollback-cycle/{batch_id}", response_model=AutopilotRollbackCycleOut)
def rollback_batch_cycle(
    batch_id: str,
    db: Session = Depends(get_db)
):
    """Annule toutes les décisions d'un lot et reconstitue le lot complet dans le Sas d'attente."""
    active_pid = get_active_profile().get("id", "default")
    try:
        return rollback_autopilot_cycle(db, batch_id=batch_id, profile_id=active_pid)
    except Exception as e:
        logger.error(f"[AutoPilot] Erreur rollback cycle {batch_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Erreur lors de l'annulation du cycle.")


@router.post("/mark-visited")
def mark_visited(db: Session = Depends(get_db)):
    """Enregistre la date de consultation du Centre de Contrôle pour mettre à jour le badge de notification."""
    visited_at = mark_autopilot_visited(db)
    return {"success": True, "visited_at": visited_at}
