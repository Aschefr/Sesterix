"""
OmniBank-Local — API Router pour le Smart Label Engine (Correspondance & Auto-Apprentissage).
Expose les endpoints de résolution en lot, d'apprentissage et de gestion des règles.
"""

import logging
from typing import Any, Dict, List, Optional
from pydantic import BaseModel
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import BankLabelMapping, Transaction
from app.services.history_service import record_action, snapshot_entity
from app.services.smart_label.gateway import gateway_of_label
from app.services.smart_label.normalization import is_multi_category_merchant, normalize_raw_label
from app.services.smart_label_service import (
    normalize_raw_label,
    resolve_smart_label,
    resolve_smart_labels_batch,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/smart-labels", tags=["smart-labels"])


class ResolveBatchRequest(BaseModel):
    labels: List[str]
    use_ai_fallback: Optional[bool] = False
    auto_fallback_category: Optional[bool] = False
    tx_types: Optional[Dict[str, str]] = None


class MappingCreateRequest(BaseModel):
    raw_pattern: str
    clean_description: Optional[str] = None
    category: Optional[str] = None
    is_ignored: Optional[bool] = False
    is_manual: Optional[bool] = True
    is_multi_category: Optional[bool] = False


class MappingOut(BaseModel):
    id: int
    raw_pattern: str
    clean_description: Optional[str] = None
    category: Optional[str] = None
    is_ignored: bool = False
    is_manual: bool = False
    is_multi_category: bool = False
    match_count: int
    last_used_at: Optional[str] = None
    created_at: Optional[str] = None

    model_config = {"from_attributes": True}


class SimulateRequest(BaseModel):
    raw_label: str
    use_ai_fallback: Optional[bool] = True
    auto_fallback_category: Optional[bool] = False
    tx_type: Optional[str] = None
    amount: Optional[float] = None


@router.post("/resolve-batch")
def resolve_batch(req: ResolveBatchRequest, db: Session = Depends(get_db)):
    """Résout un lot de libellés bancaires bruts via les 4 niveaux (règles, fuzzy historique, IA, fourre-tout)."""
    results = resolve_smart_labels_batch(
        db,
        req.labels,
        use_ai_fallback=bool(req.use_ai_fallback),
        tx_types=req.tx_types,
        auto_fallback_category=bool(req.auto_fallback_category)
    )
    return {"results": results}


@router.post("/simulate")
def simulate_smart_label(req: SimulateRequest, db: Session = Depends(get_db)):
    """
    Simule la résolution complète d'un libellé brut bancaire via le pipeline Smart Label
    (Règles déterministes -> Historique -> Correspondance directe catégories -> Fallback IA avec habitudes et garde-fous).
    Permet à l'utilisateur de tester en direct ou de déclencher à la demande une classification unitaire.
    """
    raw_label = (req.raw_label or "").strip()
    if not raw_label:
        raise HTTPException(status_code=400, detail="Le libellé brut ne peut pas être vide")

    tx_type = req.tx_type
    if not tx_type and req.amount is not None:
        tx_type = "income" if req.amount > 0 else "expense_var"

    res = resolve_smart_label(
        db,
        raw_label,
        use_ai_fallback=bool(req.use_ai_fallback),
        auto_fallback_category=bool(req.auto_fallback_category),
        tx_type=tx_type
    )

    source = res.get("source", "none")
    category = res.get("category")
    description = res.get("description", raw_label)
    is_multi = bool(res.get("is_multi_category", False))
    is_man = bool(res.get("is_manual", False))
    confidence = float(res.get("confidence", 0.0))

    # Diagnostic pédagogique pour l'utilisateur
    if source == "rule" and res.get("operation_ids"):
        explanation = "Nom repris d'une opération du même libellé."
    elif source == "rule":
        explanation = "Nom gardé d'une ancienne règle : aucune opération ne porte encore ce libellé."
    elif source == "multi_category":
        explanation = "Enseigne multi-catégories détectée : libellé propre extrait, catégorie laissée libre."
    elif source == "history":
        explanation = "Nom et catégorie repris des opérations les plus proches."
    elif source in ("category_match", "category_keyword"):
        explanation = f"Correspondance directe identifiée avec votre catégorie active '{category}'."
    elif source == "ai":
        explanation = "Nommé et classé par inférence de votre modèle d'IA locale selon vos habitudes."
    elif source == "ambiguous":
        explanation = "Historique dispersé entre plusieurs catégories sans consensus net (arbitrage requis)."
    elif source == "ignored":
        explanation = "Ce motif bancaire est marqué comme exclu/ignoré de la catégorisation."
    elif source == "keyword":
        explanation = "Catégorie déduite d'un mot-clé du libellé (sans ambiguïté, ou faute d'IA), créée si elle manquait."
    elif source == "fallback":
        explanation = "Catégorie assignée par le filet de sécurité déterministe (Dépenses diverses / Revenus divers)."
    else:
        explanation = "Aucune correspondance mathématique trouvée dans les règles ou l'historique."

    # Opérations dont vient le nom : ce sont elles qu'il faut renommer pour changer la suite
    ids = res.get("operation_ids") or []
    operations = db.query(Transaction).filter(Transaction.id.in_(ids)).order_by(
        Transaction.date_operation.desc(), Transaction.id.desc()).all() if ids else []

    return {
        "raw_label": raw_label,
        "description": description,
        "category": category,
        "source": source,
        "confidence": confidence,
        "is_manual": is_man,
        "is_multi_category": is_multi,
        "explanation": explanation,
        "mapping_id": res.get("mapping_id"),
        "operations": [{"id": t.id, "date": (t.date_operation or t.date_saisie).isoformat(), "description": t.description,
                        "category": t.category, "amount": t.amount} for t in operations],
        "smart_is_new_category": bool(res.get("smart_is_new_category", False)),
        "smart_is_fallback": bool(res.get("smart_is_fallback", False)),
        # Libellé d'un intermédiaire de paiement (PayPal…) : nommé d'après les paiements déjà nommés, sans règle
        "is_gateway": bool(res.get("smart_is_gateway", False)),
        # Enseigne qui vend de tout (Amazon, Carrefour…) : une règle nommerait tous ses achats pareil
        "is_generalist_merchant": is_multi_category_merchant(normalize_raw_label(raw_label)),
    }


@router.get("/mappings")
def list_mappings(db: Session = Depends(get_db)):
    """Liste l'ensemble des règles de correspondances ordonnées par fréquence d'utilisation."""
    mappings = db.query(BankLabelMapping).order_by(
        BankLabelMapping.match_count.desc(),
        BankLabelMapping.last_used_at.desc()
    ).all()

    return [
        {
            "id": m.id,
            "raw_pattern": m.raw_pattern,
            "clean_description": m.clean_description,
            "category": m.category,
            "is_ignored": bool(m.is_ignored),
            "is_manual": bool(m.is_manual),
            "is_multi_category": bool(m.is_multi_category),
            # Règle de nommage sur un libellé PayPal & co : plus appliquée (une exclusion, elle, l'est toujours)
            "is_gateway_inactive": bool(not m.is_ignored and gateway_of_label(m.raw_pattern)),
            "match_count": m.match_count or 1,
            "last_used_at": m.last_used_at.isoformat() if m.last_used_at else None,
            "created_at": m.created_at.isoformat() if m.created_at else None,
        }
        for m in mappings
    ]


@router.post("/mappings")
def create_or_update_mapping(req: MappingCreateRequest, db: Session = Depends(get_db)):
    """Crée ou met à jour manuellement une règle de correspondance, de multi-catégorie ou d'exclusion."""
    pattern = normalize_raw_label(req.raw_pattern)
    if not pattern:
        raise HTTPException(status_code=400, detail="Le motif bancaire ne peut pas être vide")

    is_multi = bool(req.is_multi_category)
    is_ign = bool(req.is_ignored)

    clean_desc = req.clean_description.strip() if req.clean_description else None
    if not is_ign and not clean_desc:
        clean_desc = pattern.title()

    category = None if is_multi else (req.category.strip() if req.category else None)

    existing = db.query(BankLabelMapping).filter(BankLabelMapping.raw_pattern == pattern).first()
    if existing:
        prev_state = snapshot_entity(existing, db)
        existing.is_ignored = is_ign
        existing.is_manual = True
        existing.is_multi_category = is_multi
        existing.clean_description = clean_desc
        existing.category = category
        db.commit()
        db.refresh(existing)
        new_state = snapshot_entity(existing, db)
        record_action(db, "bank_label_mapping", existing.id, "UPDATE", prev_state, new_state)
        db.commit()
        return {"ok": True, "action": "updated", "id": existing.id}
    else:
        mapping = BankLabelMapping(
            raw_pattern=pattern,
            clean_description=clean_desc if not is_ign else None,
            category=category if not is_ign else None,
            is_ignored=is_ign,
            is_manual=True,
            is_multi_category=is_multi,
            match_count=1
        )
        db.add(mapping)
        db.commit()
        db.refresh(mapping)
        new_state = snapshot_entity(mapping, db)
        record_action(db, "bank_label_mapping", mapping.id, "CREATE", None, new_state)
        db.commit()
        return {"ok": True, "action": "created", "id": mapping.id}


@router.delete("/mappings/{mapping_id}")
def delete_mapping(mapping_id: int, db: Session = Depends(get_db)):
    """Supprime une règle de correspondance de la base de connaissances."""
    mapping = db.query(BankLabelMapping).filter(BankLabelMapping.id == mapping_id).first()
    if not mapping:
        raise HTTPException(status_code=404, detail="Règle non trouvée")

    prev_state = snapshot_entity(mapping, db)
    record_action(db, "bank_label_mapping", mapping.id, "DELETE", prev_state, None)
    db.delete(mapping)
    db.commit()
    return {"ok": True}
