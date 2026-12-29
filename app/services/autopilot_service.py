"""
app/services/autopilot_service.py — Service d'orchestration unifié du mode Auto-Pilote.
Traite les flux d'ingestion bancaires (Woob et fichiers CSV/Excel/TSV),
applique l'auto-rapprochement haute certitude (score >= 85),
gère l'anti-collision sur montants homonymes, enregistre les décisions dans AutopilotDecisionLog,
et maintient la cohérence Undo/Redo via history_service.
"""
import json
import logging
import re
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from sqlalchemy.orm import Session

from app.models import (
    ActionHistory,
    GlobalConfig,
    Transaction,
    AutopilotDecisionLog,
    Account,
    Budget,
    BudgetCategory,
    RecurrenceTemplate,
    BankConnection,
    Category,
)
from app.services.history_service import grouped_action, record_action, snapshot_entity
from app.services import stats_cache
from app.services import reconciliation_tolerances as tol
from app.services.smart_label.operation_names import AUTOMATIC_MAX
from app.services.bank_sync_scheduler import (
    save_pending_sync_data,
    save_last_statement_snapshot,
    clear_pending_sync_for_connection,
    CSV_IMPORT_CONN_ID,
    _resolve_profile_id
)

logger = logging.getLogger(__name__)


def _utc_iso(dt: Optional[datetime]) -> Optional[str]:
    """Date enregistrée en UTC (sans fuseau dans SQLite) : ISO avec fuseau, pour que le navigateur la convertisse."""
    if dt is None:
        return None
    return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).isoformat()


def is_autopilot_enabled(db: Session) -> bool:
    """Vérifie si le mode Auto-Pilote est actif dans global_config."""
    try:
        cfg = db.query(GlobalConfig).filter(GlobalConfig.key == "auto_pilot_enabled").first()
        if not cfg or not cfg.value:
            return False
        return cfg.value.strip().lower() in ("true", "1", "yes", "on")
    except Exception as e:
        logger.warning(f"[AutoPilot] Erreur de lecture du statut auto_pilot_enabled: {e}")
        return False


AUTOPILOT_MANAGED_KEYS = (
    "enable_budget_creation_suggestions",
    "enable_budget_recalibration_suggestions",
    "auto_create_budget_envelopes",
    "auto_apply_budget_suggestions",
    "auto_promote_recurrences",
    "auto_link_deviant_recurrences",
    "auto_propagate_recurrence_hikes",
    "auto_skip_unreconciled_recurrences",
    "auto_close_unreconciled_recurrences",
    # Étape 5.5 : Automatismes Opérations & Catégories
    "auto_reconcile_transactions",
    "auto_commit_incoming_transactions",
    "auto_close_empty_import_sas",
    "auto_create_missing_categories",
    "auto_assign_chameleon_fallback",
    "bank_auto_sync_enabled",
    "auto_reconcile_threshold",
)

AUTOPILOT_BALANCED_KEYS = (
    "auto_reconcile_transactions",
    "auto_commit_incoming_transactions",
    "auto_assign_chameleon_fallback",
    "auto_close_empty_import_sas",
    "auto_create_missing_categories",
    "enable_budget_creation_suggestions",
    "enable_budget_recalibration_suggestions",
)

AUTOPILOT_FULL_KEYS = (
    "auto_reconcile_transactions",
    "auto_commit_incoming_transactions",
    "auto_assign_chameleon_fallback",
    "auto_close_empty_import_sas",
    "auto_create_missing_categories",
    "enable_budget_creation_suggestions",
    "enable_budget_recalibration_suggestions",
    "bank_auto_sync_enabled",
    "auto_promote_recurrences",
    "auto_link_deviant_recurrences",
    "auto_propagate_recurrence_hikes",
    "auto_skip_unreconciled_recurrences",
    "auto_close_unreconciled_recurrences",
    "auto_create_budget_envelopes",
    "auto_apply_budget_suggestions",
)


def get_auto_reconcile_threshold(db: Session) -> float:
    """Retourne le seuil de certitude pour l'auto-rapprochement et l'auto-commit (70.0 - 99.0, défaut 85.0)."""
    cfg = db.query(GlobalConfig).filter(GlobalConfig.key == "auto_reconcile_threshold").first()
    if cfg and cfg.value:
        try:
            val = float(cfg.value)
            return max(70.0, min(99.0, val))
        except (ValueError, TypeError):
            pass
    return 85.0


def set_auto_reconcile_threshold(db: Session, threshold: float, apply_to_existing: bool = False) -> tuple[float, int]:
    """Met à jour le seuil de tolérance (borné entre 70.0 et 99.0) et applique optionnellement aux opérations existantes."""
    val = round(max(70.0, min(99.0, float(threshold))), 1)
    cfg = db.query(GlobalConfig).filter(GlobalConfig.key == "auto_reconcile_threshold").first()
    if not cfg:
        db.add(GlobalConfig(key="auto_reconcile_threshold", value=str(val)))
    else:
        cfg.value = str(val)

    applied_count = 0
    if apply_to_existing:
        from app.models import Transaction
        txs = db.query(Transaction).filter(
            Transaction.confidence_score.isnot(None),
            Transaction.reconciliation_date.is_(None)
        ).all()
        for t in txs:
            score = t.confidence_score or 0.0
            # Les opérations validées manuellement (score >= 100%) ne doivent jamais être rétroactivement réouvertes
            if score >= 100.0:
                continue
            old_needs_review = t.needs_review
            new_needs_review = (score < val)
            if old_needs_review != new_needs_review:
                t.needs_review = new_needs_review
                applied_count += 1

    db.commit()
    return val, applied_count


def _get_cfg_bool(db: Session, key: str, default: bool = False) -> bool:
    """Helper pour lire un booléen depuis GlobalConfig."""
    try:
        cfg = db.query(GlobalConfig).filter(GlobalConfig.key == key).first()
        if not cfg or not cfg.value:
            return default
        return cfg.value.strip().lower() in ("true", "1", "yes", "on")
    except Exception:
        return default


def _ensure_promotion_start_date(db: Session) -> None:
    """Promotion des récurrences allumée sans date d'effet : on la pose 45 jours en arrière, comme l'écran des
    récurrences. Le premier relevé d'un profil neuf compte, un vieil historique ne crée rien d'un coup."""
    db.flush()
    on = db.query(GlobalConfig).filter(GlobalConfig.key == "auto_promote_recurrences").first()
    if not (on and (on.value or "").strip().lower() in ("true", "1", "yes", "on")):
        return
    since = db.query(GlobalConfig).filter(GlobalConfig.key == "auto_promote_recurrences_since").first()
    if since and (since.value or "").strip():
        return
    value = (date.today() - timedelta(days=45)).isoformat()
    if since:
        since.value = value
    else:
        db.add(GlobalConfig(key="auto_promote_recurrences_since", value=value))


def set_autopilot_preset(db: Session, preset: str) -> Dict[str, Any]:
    """Applique un profil d'autonomie ('balanced', 'full' ou 'custom')."""
    if preset not in ("balanced", "full", "custom"):
        raise ValueError(f"Profil d'autonomie inconnu : {preset}")
    
    if preset in ("balanced", "full"):
        target_keys = set(AUTOPILOT_FULL_KEYS if preset == "full" else AUTOPILOT_BALANCED_KEYS)
        for sub_key in AUTOPILOT_MANAGED_KEYS:
            if sub_key == "auto_reconcile_threshold":
                continue
            is_target_on = sub_key in target_keys
            val_str = "true" if is_target_on else "false"
            sc = db.query(GlobalConfig).filter(GlobalConfig.key == sub_key).first()
            if not sc:
                db.add(GlobalConfig(key=sub_key, value=val_str))
            else:
                sc.value = val_str
        _ensure_promotion_start_date(db)

    cfg_preset = db.query(GlobalConfig).filter(GlobalConfig.key == "autopilot_preset").first()
    if not cfg_preset:
        db.add(GlobalConfig(key="autopilot_preset", value=preset))
    else:
        cfg_preset.value = preset
        
    db.commit()
    logger.info(f"[AutoPilot] Profil d'autonomie appliqué : {preset}")
    return {"preset": preset}


def set_autopilot_enabled(db: Session, enabled: bool, preset: Optional[str] = None) -> None:
    """Active ou désactive le mode Auto-Pilote dans global_config.
    Préserve strictement les 14 réglages fins personnalisés lors des bascules marche/veille.
    """
    val_str = "true" if enabled else "false"
    cfg = db.query(GlobalConfig).filter(GlobalConfig.key == "auto_pilot_enabled").first()
    was_enabled = bool(cfg and cfg.value and cfg.value.strip().lower() in ("true", "1", "yes", "on"))

    if not cfg:
        cfg = GlobalConfig(key="auto_pilot_enabled", value=val_str)
        db.add(cfg)
    else:
        cfg.value = val_str

    if enabled and not was_enabled:
        # Si un profil prédéfini est explicitement spécifié lors de l'activation
        if preset and preset in ("balanced", "full"):
            target_keys = set(AUTOPILOT_FULL_KEYS if preset == "full" else AUTOPILOT_BALANCED_KEYS)
            for sub_key in AUTOPILOT_MANAGED_KEYS:
                if sub_key == "auto_reconcile_threshold":
                    continue
                is_target_on = sub_key in target_keys
                v_str = "true" if is_target_on else "false"
                sc = db.query(GlobalConfig).filter(GlobalConfig.key == sub_key).first()
                if not sc:
                    db.add(GlobalConfig(key=sub_key, value=v_str))
                else:
                    sc.value = v_str
            _ensure_promotion_start_date(db)
            cfg_p = db.query(GlobalConfig).filter(GlobalConfig.key == "autopilot_preset").first()
            if not cfg_p:
                db.add(GlobalConfig(key="autopilot_preset", value=preset))
            else:
                cfg_p.value = preset

    db.commit()
    logger.info(f"[AutoPilot] Mode Auto-Pilote configuré à : {val_str}")


def refresh_preset(db: Session) -> str:
    """Recalcule le mode affiché (Équilibré, Autonomie totale ou Personnalisé) d'après les cases, d'où qu'elles aient
    été changées (Centre de contrôle ou fenêtres du Journal, des Récurrences, des Enveloppes, des Catégories)."""
    active_keys = {k for k in AUTOPILOT_MANAGED_KEYS if k != "auto_reconcile_threshold" and _get_cfg_bool(db, k, False)}
    if active_keys == set(AUTOPILOT_FULL_KEYS):
        detected = "full"
    elif active_keys == set(AUTOPILOT_BALANCED_KEYS):
        detected = "balanced"
    else:
        detected = "custom"
    cfg_p = db.query(GlobalConfig).filter(GlobalConfig.key == "autopilot_preset").first()
    if not cfg_p:
        db.add(GlobalConfig(key="autopilot_preset", value=detected))
    else:
        cfg_p.value = detected
    return detected


def set_autopilot_subtoggle(db: Session, key: str, enabled: bool) -> bool:
    """Active ou désactive une brique élémentaire d'autonomie dans GlobalConfig."""
    if key not in AUTOPILOT_MANAGED_KEYS and key != "bank_auto_sync_enabled":
        raise ValueError(f"Clé d'automatisme inconnue : {key}")

    val_str = "true" if enabled else "false"
    cfg = db.query(GlobalConfig).filter(GlobalConfig.key == key).first()
    if not cfg:
        cfg = GlobalConfig(key=key, value=val_str)
        db.add(cfg)
    else:
        cfg.value = val_str
    if key == "auto_promote_recurrences":
        db.flush()
        _ensure_promotion_start_date(db)

    db.flush()
    detected_preset = refresh_preset(db)

    # Si un snapshot des préférences existe, le maintenir à jour
    snap_cfg = db.query(GlobalConfig).filter(GlobalConfig.key == "autopilot_subtoggles_pre_activation_snapshot").first()
    if snap_cfg and snap_cfg.value:
        try:
            snap = json.loads(snap_cfg.value)
            snap[key] = val_str
            snap_cfg.value = json.dumps(snap)
        except Exception:
            pass

    db.commit()
    logger.info(f"[AutoPilot] Brique élémentaire '{key}' mise à jour : {val_str} (preset={detected_preset})")
    return enabled


def process_incoming_batch(
    db: Session,
    conn_id: int,
    preview_data: Dict[str, Any],
    profile_id: Optional[str] = None,
    restore_point: bool = True
) -> Dict[str, Any]:
    """
    Point d'entrée d'orchestration unifié pour les flux d'ingestion (Woob & fichiers).
    - Si l'Auto-Pilote est désactivé : délégation intégrale au Sas existant (zéro régression).
    - Si l'Auto-Pilote est actif :
        * Auto-rapprochement haute certitude (score >= 85 sans collision et non venant).
        * Inscription dans AutopilotDecisionLog (pour traçabilité et rollback sémantique).
        * Appel de record_action pour cohérence avec le système global Undo/Redo.
        * Sauvegarde des opérations résiduelles (arbitrage suggéré, collision, etc.) dans le Sas.
        * Invalidation du cache de statistiques.
    """
    pid = _resolve_profile_id(profile_id)

    # L'Auto-Pilote est l'interrupteur général : en veille, aucun automatisme ; actif, seulement ceux cochés
    from app.services.automation_switch import automation_active
    cfg_auto_reconcile = automation_active(db, "auto_reconcile_transactions")
    cfg_auto_commit = automation_active(db, "auto_commit_incoming_transactions")
    cfg_auto_close_sas = automation_active(db, "auto_close_empty_import_sas")
    cfg_auto_create_cats = automation_active(db, "auto_create_missing_categories")
    cfg_chameleon_fallback = automation_active(db, "auto_assign_chameleon_fallback")

    # 1. Ni rapprochement ni enregistrement automatique : tout attend dans le sas
    if not (cfg_auto_reconcile or cfg_auto_commit):
        save_pending_sync_data(db, conn_id, preview_data, profile_id=pid)
        import copy
        delegated_snap = copy.deepcopy(preview_data)
        for acc in delegated_snap.get("accounts", []):
            for tx in acc.get("transactions", []):
                if tx.get("is_reconciled") and tx.get("already_reconciled"):
                    tx["audit_status"] = "already_reconciled"
                elif tx.get("is_reconciled"):
                    tx["audit_status"] = "pending_review"
                else:
                    tx["audit_status"] = "pending_review"
        total_txs = sum(len(a.get("transactions", [])) for a in delegated_snap.get("accounts", []))
        save_last_statement_snapshot(db, conn_id, {
            "batch_id": None,
            "conn_id": conn_id,
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "total_count": total_txs,
            "auto_reconciled_count": 0,
            "auto_committed_count": 0,
            "pending_count": total_txs,
            "accounts": delegated_snap.get("accounts", [])
        }, profile_id=pid)
        return {
            "batch_id": None,
            "status": "delegated_to_sas",
            "auto_reconciled": 0,
            "auto_committed": 0,
            "pending": total_txs,
            "total": total_txs,
            "categories_created": 0,
            "auto_close_sas": False
        }

    batch_id = str(uuid.uuid4())
    logger.info(f"[AutoPilot] Début du cycle d'ingestion autonome (lot {batch_id}, connexion={conn_id}, profil={pid})")
    if restore_point:
        # Copie de la base avant que le lot n'y touche, avec ses lignes : on pourra revenir ici et rejouer le lot
        from app.services.restore_points import create_point_for_batch
        create_point_for_batch(db, pid, batch_id, conn_id, preview_data)
    threshold = get_auto_reconcile_threshold(db)

    # Comptes dont c'est le premier relevé : leur solde de départ sera recalé sur la banque une fois le lot écrit
    from app.services.bank_sync.opening_balance import accounts_without_bank_history, align_opening_balances, first_statement_accounts, settle_old_twins
    first_statement_ids = accounts_without_bank_history(
        db, (acc.get("account_id") for acc in preview_data.get("accounts", []))
    ) | first_statement_accounts(db, preview_data.get("accounts", []))

    # Une correspondance trop faible ne retient pas sa ligne en attente : le cycle la traite comme une ligne nouvelle
    if cfg_auto_reconcile and cfg_auto_commit:
        from app.services.bank_sync.transfer_pairing import release_weak_matches
        release_weak_matches(db, preview_data.get("accounts", []))

    # 2. Enrichissement Smart Labels si non déjà appliqué
    try:
        unresolved_labels = []
        tx_types_map = {}
        amounts_map = {}
        for acc in preview_data.get("accounts", []):
            for tx in acc.get("transactions", []):
                if not tx.get("is_reconciled") and not tx.get("smart_suggested"):
                    raw = tx.get("raw_description") or tx.get("description") or ""
                    if raw:
                        unresolved_labels.append(raw)
                        raw_amt = float(tx.get("raw_amount") if tx.get("raw_amount") is not None else (tx.get("amount") or 0.0))
                        tx_types_map[raw] = "expense_var" if raw_amt < 0 else "income"
                        amounts_map[raw] = abs(raw_amt)

        use_ai = False
        try:
            from app.services.chat.ollama_client import get_ollama_config
            cfg = get_ollama_config(db)
            # Relevé en arrière-plan : l'IA passe ensuite, dans sa propre tâche (voir label_refine)
            use_ai = bool(cfg and cfg.get("enabled")) and not preview_data.get("ai_deferred")
        except Exception:
            pass

        if unresolved_labels:
            from app.services.smart_label_service import resolve_smart_labels_batch
            resolutions = resolve_smart_labels_batch(
                db,
                unresolved_labels,
                use_ai_fallback=use_ai,
                tx_types=tx_types_map,
                amounts=amounts_map,
                auto_fallback_category=True
            )
            for acc in preview_data.get("accounts", []):
                for tx in acc.get("transactions", []):
                    if not tx.get("is_reconciled") and not tx.get("smart_suggested"):
                        raw = tx.get("raw_description") or tx.get("description") or ""
                        if raw in resolutions:
                            res = resolutions[raw]
                            if res.get("description"):
                                tx["description"] = res["description"]
                            if res.get("category"):
                                tx["category"] = res["category"]
                            tx["smart_suggested"] = True
                            tx["smart_source"] = res.get("source")
                            tx["smart_is_manual"] = res.get("is_manual", False)
                            tx["smart_is_provisional"] = res.get("is_provisional", False)
                            tx["smart_is_multi_category"] = res.get("is_multi_category", res.get("smart_is_multi_category", False))
                            tx["smart_is_fallback"] = res.get("is_fallback", res.get("smart_is_fallback", False))
                            tx["smart_is_new_category"] = res.get("is_new_category", res.get("smart_is_new_category", False))
                            tx["smart_confidence"] = res.get("confidence", 0.0)

        # Paiements PayPal & co : nommés d'après les paiements déjà nommés au même montant, vers le même jour du mois
        from app.services.smart_label.gateway import name_gateway_lines
        name_gateway_lines(db, preview_data.get("accounts", []))

        # Filet de sécurité supplémentaire : s'assurer qu'aucune opération non rapprochée ne reste sans catégorie
        from app.services.smart_label_service import resolve_fallback_category
        for acc in preview_data.get("accounts", []):
            for tx in acc.get("transactions", []):
                if not tx.get("is_reconciled") and not tx.get("category"):
                    if tx.get("smart_is_manual") and tx.get("smart_is_multi_category"):
                        continue
                    raw_amt = float(tx.get("raw_amount") if tx.get("raw_amount") is not None else (tx.get("amount") or 0.0))
                    t_type = "expense_var" if raw_amt < 0 else "income"
                    tx["category"] = resolve_fallback_category(db, t_type)
                    tx["smart_is_fallback"] = True
                    tx["smart_suggested"] = True
                    # Default fallback categories have low confidence (0.20), never artificially boosted to threshold
                    tx["smart_confidence"] = float(tx.get("smart_confidence") or 0.20)
    except Exception as sl_err:
        logger.warning(f"[AutoPilot] Avertissement lors de la résolution smart labels du lot: {sl_err}")

    # Prévisions déjà attribuées à une ligne de ce relevé : elles ne sont plus disponibles pour une autre ligne
    batch_matched_ids = {
        tx["matched_db_id"]
        for acc in preview_data.get("accounts", [])
        for tx in acc.get("transactions", [])
        if tx.get("matched_db_id")
    }

    # 2.B Évaluation du rapprochement pour les transactions non encore annotées
    try:
        from app.services.reconciliation_engine import match_statement_lines
        from app.services.bank_sync.pending_store import announced_lines
        from app.services.bank_sync.match_refusals import load_refusals
        refusals = load_refusals(db)
        for acc in preview_data.get("accounts", []):
            acc_id = acc.get("account_id")
            to_match = [tx for tx in acc.get("transactions", [])
                        if not tx.get("is_reconciled") and tx.get("matched_db_id") is None]
            # Virements que les autres lignes de ce compte ont déjà retrouvés : ils ne sont plus à prendre
            held_here = {tx["matched_db_id"] for tx in acc.get("transactions", []) if tx.get("matched_db_id")}
            for coming_flag in (False, True):
                group = [tx for tx in to_match if bool(tx.get("is_coming", False)) == coming_flag]
                lines = []
                for tx in group:
                    raw_amt = float(tx.get("raw_amount") if tx.get("raw_amount") is not None else (tx.get("amount") or 0.0))
                    op_d_str = tx.get("date_operation") or tx.get("date")
                    op_d = date.today()
                    if op_d_str:
                        s = str(op_d_str).strip()[:10]
                        for fmt in ("%Y-%m-%d", "%d/%m/%Y", "%Y/%m/%d", "%d-%m-%Y"):
                            try:
                                op_d = datetime.strptime(s, fmt).date()
                                break
                            except ValueError:
                                pass
                    lbl = tx.get("raw_description") or tx.get("description") or ""
                    lines.append({"date_operation": op_d.isoformat(), "raw_amount": raw_amt, "raw_description": lbl,
                                  "description": lbl, "csv_id": tx.get("csv_id")})
                recs = match_statement_lines(db, lines, acc_id, set(batch_matched_ids), is_coming=coming_flag,
                                             excluded_by_csv=refusals, require_account=False,
                                             taken_transfers=held_here,
                                             announced_csv=announced_lines(acc.get("transactions", [])))
                for tx, line, rec_info in zip(group, lines, recs):
                    raw_amt = line["raw_amount"]
                    op_d = date.fromisoformat(line["date_operation"])
                    lbl = line["raw_description"]
                    if rec_info and rec_info.get("id"):
                        is_already = bool(rec_info.get("already_reconciled", False))
                        score = float(rec_info.get("match_score", 0) or 0)
                        collision = bool(rec_info.get("collision_detected", False))
                        logger.info(
                            f"[AutoPilot] Évaluation rapprochement pour '{lbl}' ({raw_amt:.2f}€, {op_d}) : "
                            f"match_id={rec_info['id']}, score={score:.1f}, seuil={threshold}, "
                            f"already_reconciled={is_already}, collision={collision}"
                        )

                        # « Déjà pointée » : le moteur a déjà écarté l'opération d'un autre mois (fenêtre unique, voir
                        # reconciliation_tolerances). Une correspondance retenue (60 et plus, sans collision) est liée
                        # comme au premier passage : le seuil de l'Auto-Pilote décide ensuite « sûre » ou « à vérifier »
                        if is_already:
                            tx["is_reconciled"] = True
                            tx["already_reconciled"] = True
                            tx["matched_db_id"] = rec_info["id"]
                            tx["match_score"] = score
                            tx["collision_detected"] = collision
                            tx["match_rule"] = rec_info.get("match_rule")
                            tx["score_detail"] = rec_info.get("score_detail")
                        elif score >= 60 and not collision:
                            batch_matched_ids.add(rec_info["id"])
                            tx["is_reconciled"] = True
                            tx["already_reconciled"] = False
                            tx["matched_db_id"] = rec_info["id"]
                            tx["match_score"] = score
                            tx["collision_detected"] = collision
                            tx["match_rule"] = rec_info.get("match_rule")
                            tx["score_detail"] = rec_info.get("score_detail")
                            tx["is_amount_deviant"] = rec_info.get("is_amount_deviant", False)
                            tx["original_forecast_amount"] = rec_info.get("original_forecast_amount")
                            tx["is_mirror_transfer"] = rec_info.get("is_mirror_transfer", False)
                            tx["is_orphan_transfer_link"] = rec_info.get("is_orphan_transfer_link", False)
                            tx["orphan_account_id"] = rec_info.get("orphan_account_id")
                        else:
                            # Collision ou correspondance faible : pas de liaison, mais le candidat oriente la ligne vers
                            # la revue avec un score modéré
                            tx["is_reconciled"] = False
                            tx["suggested_forecast_id"] = rec_info["id"]
                            tx["suggested_match_score"] = score
                            tx["is_amount_deviant"] = rec_info.get("is_amount_deviant", False)
                            tx["original_forecast_amount"] = rec_info.get("original_forecast_amount")
    except Exception as rec_eval_err:
        logger.debug(f"[AutoPilot] Évaluation réconciliation non appliquée: {rec_eval_err}")

    # 2.A' Les deux côtés d'un virement interne sont dans ce relevé : une correspondance faible ne doit pas retenir
    # l'un d'eux en attente, sinon il n'est jamais réuni à l'autre (réunion en 2.B, sur les opérations créées)
    batch_mirror_lines: set = set()  # lignes dont l'autre côté du virement est dans ce relevé
    try:
        from app.services.bank_sync.transfer_pairing import release_weak_matches_for_batch_mirrors
        release_weak_matches_for_batch_mirrors(db, preview_data.get("accounts", []), batch_mirror_lines)
    except Exception as release_err:
        logger.warning(f"[AutoPilot] Virements internes du relevé non préparés : {release_err}")

    # 3. Indexer les csv_id existants en base et les catégories valides
    from app.models import Category
    existing_reconciled_csv_ids = Transaction.carried_lines(db, Transaction.reconciliation_date.isnot(None))
    existing_unreconciled_csv_ids = Transaction.carried_lines(db, Transaction.reconciliation_date.is_(None))
    existing_csv_ids = existing_reconciled_csv_ids | existing_unreconciled_csv_ids
    valid_categories = {c.name for c in db.query(Category.name).all() if c.name}

    auto_reconciled_count = 0
    auto_committed_count = 0
    needs_review_count = 0
    categories_created_count = 0
    pending_count = 0
    total_count = 0
    seen_suspected_dup_ids = set(batch_matched_ids)
    batch_created: list = []  # (opération, décision) créées dans ce lot : virements internes réunis à la fin

    residual_accounts = []
    import copy
    statement_snapshot_accounts = copy.deepcopy(preview_data.get("accounts", []))

    try:
        for acc_idx, acc in enumerate(preview_data.get("accounts", [])):
            acc_id = acc.get("account_id")
            account_txs = acc.get("transactions", []) or []
            snap_acc = statement_snapshot_accounts[acc_idx]
            residual_txs = []

            # Garde-fou d'intégrité de l'empreinte historique
            is_suspicious_statement = bool(acc.get("is_suspicious_statement", False))
            fingerprint = acc.get("suspicious_fingerprint")
            if not fingerprint and acc_id:
                from app.services.bank_sync.sync_service import evaluate_historical_fingerprint
                fingerprint = evaluate_historical_fingerprint(
                    db,
                    acc_id,
                    account_txs,
                    cutoff_date=date.today() - timedelta(days=30)
                )
                is_suspicious_statement = bool(fingerprint.get("is_suspicious", False))
                acc["is_suspicious_statement"] = is_suspicious_statement
                acc["suspicious_fingerprint"] = fingerprint

            if is_suspicious_statement:
                logger.warning(
                    f"[AutoPilot] [GARDE-FOU EMPREINTE] Lot {batch_id} : Le compte #{acc_id} ({acc.get('account_name')}) "
                    f"a déclenché le garde-fou d'intégrité ({fingerprint.get('warning_message') if fingerprint else 'relevé suspect'}). "
                    f"Toutes les écritures et rapprochements automatiques sont INTERDITS pour ce compte."
                )

            for tx_idx, tx in enumerate(account_txs):
                snap_tx = snap_acc["transactions"][tx_idx]
                total_count += 1

                if is_suspicious_statement:
                    snap_tx["audit_status"] = "suspicious_mismatch"
                    snap_tx["audit_action"] = "BLOCKED_BY_GUARD"
                    snap_tx["decision_reason"] = "fingerprint_guard_triggered"
                    snap_tx["guard_warning"] = (fingerprint.get("warning_message") if fingerprint else "Relevé suspect bloqué par le garde-fou")
                    tx["needs_review"] = True
                    tx["_blocked_by_guard"] = True
                    needs_review_count += 1
                    pending_count += 1
                    residual_txs.append(tx)
                    continue

                is_rec = bool(tx.get("is_reconciled", False))
                already_rec = bool(tx.get("already_reconciled", False))
                matched_id = tx.get("matched_db_id")
                match_score = float(tx.get("match_score", 0) or 0)
                collision_detected = bool(tx.get("collision_detected", False))
                is_coming = bool(tx.get("is_coming", False))
                csv_id = tx.get("csv_id")

                # Critère 0 : Opération bancaire déjà enregistrée et pointée en base
                if (is_rec and already_rec) or (csv_id and csv_id in existing_reconciled_csv_ids):
                    snap_tx["audit_status"] = "already_reconciled"
                    snap_tx["audit_action"] = "ALREADY_RECONCILED"
                    target_id = matched_id
                    if not target_id and csv_id:
                        db_t0 = db.query(Transaction).filter(Transaction.carries_line(csv_id)).first()
                        if db_t0:
                            target_id = db_t0.id
                            snap_tx["matched_db_id"] = target_id
                            if db_t0.category:
                                snap_tx["category"] = snap_tx.get("category") or db_t0.category
                                snap_tx["audit_category"] = db_t0.category
                            if db_t0.description:
                                snap_tx["db_description"] = snap_tx.get("db_description") or db_t0.description
                    elif target_id:
                        db_t0 = db.query(Transaction).filter(Transaction.id == target_id).first()
                        if db_t0:
                            if db_t0.category:
                                snap_tx["category"] = snap_tx.get("category") or db_t0.category
                                snap_tx["audit_category"] = db_t0.category
                            if db_t0.description:
                                snap_tx["db_description"] = snap_tx.get("db_description") or db_t0.description
                            is_transfer = db_t0.from_account_id is not None and db_t0.to_account_id is not None
                            if csv_id and (is_transfer or not db_t0.csv_id or not db_t0.csv_id.startswith("woob_")):
                                # Une autre opération peut porter cette ligne (déplacée à la main) : c'est elle la bonne
                                holder = db.query(Transaction).filter(Transaction.carries_line(csv_id)).first()
                                if holder is None:
                                    # Pas encore pointé (la ligne de l'autre compte attend une vérification) : retenir
                                    # celle-ci empêcherait l'autre de le retrouver. Le relevé suivant la reconnaîtra
                                    if not is_transfer or db_t0.settled:
                                        db_t0.hold_line(csv_id)
                                        db.flush()
                                elif holder.id != db_t0.id:
                                    snap_tx["matched_db_id"] = holder.id
                    continue
                if csv_id and csv_id in existing_unreconciled_csv_ids and not is_coming:
                    # Ligne débitée déjà portée par une opération non pointée (liaison déplacée ou défaite à la main) :
                    # c'est cette opération que la banque confirme, on la pointe au lieu d'en chercher une autre
                    holder = db.query(Transaction).filter(Transaction.carries_line(csv_id)).first()
                    if holder is not None:
                        before_h = snapshot_entity(holder)
                        holder.seen_by_bank()
                        holder.reconciliation_date = date.today()
                        record_action(db, "transaction", holder.id, "UPDATE", before_h, snapshot_entity(holder),
                                      user_name="Automatisme (Rapprochement)")
                        snap_tx["audit_status"] = "already_reconciled"
                        snap_tx["audit_action"] = "ALREADY_RECONCILED"
                        snap_tx["matched_db_id"] = holder.id
                        existing_reconciled_csv_ids.add(csv_id)
                        auto_reconciled_count += 1
                        continue
                if csv_id and csv_id in existing_unreconciled_csv_ids and is_coming:
                    # Déjà liée/créée en base lors d'une synchronisation précédente, maintien dans le Sas pour badge "À venir"
                    snap_tx["audit_status"] = "coming"
                    snap_tx["audit_action"] = "COMING_UNRECONCILED"
                    residual_txs.append(tx)
                    pending_count += 1
                    continue

                # Critère 1 : Auto-rapprochement (Haute certitude directe ou Rapprochement avec revue post-action)
                is_eligible_reconciliation = (
                    cfg_auto_reconcile
                    and is_rec
                    and not already_rec
                    and matched_id is not None
                    and match_score >= 60.0
                    and not collision_detected
                )

                if is_rec and not is_eligible_reconciliation:
                    lbl = tx.get("raw_description") or tx.get("description") or "?"
                    reasons = []
                    if not cfg_auto_reconcile: reasons.append("auto_reconcile désactivé")
                    if already_rec: reasons.append("already_reconciled")
                    if matched_id is None: reasons.append("pas de matched_db_id")
                    if match_score < 60.0: reasons.append(f"score={match_score:.1f} < 60")
                    if collision_detected: reasons.append("collision détectée")
                    logger.info(f"[AutoPilot] ⏭ Non éligible auto-rapprochement pour '{lbl}' : {', '.join(reasons)}")

                if is_eligible_reconciliation:
                    existing = db.query(Transaction).filter(Transaction.id == matched_id).first()
                    is_orphan_link = bool(tx.get("is_orphan_transfer_link", False))
                    is_mirror_transfer = bool(tx.get("is_mirror_transfer", False))

                    if (existing and existing.settled and not is_orphan_link and not is_mirror_transfer
                            and not is_coming and existing.from_account_id and existing.to_account_id):
                        # L'autre compte vient de compléter et de pointer ce virement dans ce même relevé
                        existing.hold_line(csv_id)
                        snap_tx["audit_status"] = "already_reconciled"
                        snap_tx["audit_action"] = "ALREADY_RECONCILED"
                        if csv_id:
                            existing_reconciled_csv_ids.add(csv_id)
                        continue

                    if existing and (not existing.settled or is_orphan_link or is_mirror_transfer):
                        before_snap = snapshot_entity(existing)
                        is_confident = (match_score >= threshold)
                        rec_needs_review = not is_confident
                        if rec_needs_review:
                            needs_review_count += 1
                            existing.needs_review = True
                            existing.confidence_score = match_score

                        raw_val = float(tx.get("raw_amount") if tx.get("raw_amount") is not None else (tx.get("amount") or 0.0))

                        if is_orphan_link:
                            # Auto-linking de virement interne asynchrone entre deux comptes locaux
                            if raw_val < 0:
                                existing.from_account_id = acc_id
                            else:
                                existing.to_account_id = acc_id
                            existing.type = "transfer"
                            # Côté déjà classé en revenu ou en dépense (« Banque ») : un virement prend une catégorie de virement
                            linked_cat = db.query(Category).filter(Category.name == existing.category).first() if existing.category else None
                            if linked_cat is None or linked_cat.type != "transfer":
                                from app.services.smart_label_service import ensure_category_exists
                                ensure_category_exists(db, "Virement interne", "transfer")
                                existing.category = "Virement interne"
                            creator_user = "Automatisme (Liaison Virement)" if is_confident else "Automatisme (Virement à vérifier)"
                            dec_action = "AUTO_LINKED_TRANSFER" if is_confident else "AUTO_LINKED_TRANSFER_PENDING_REVIEW"
                        elif is_mirror_transfer:
                            creator_user = "Automatisme (Virement Miroir)"
                            dec_action = "AUTO_RECONCILED_MIRROR_TRANSFER"
                        else:
                            creator_user = "Automatisme (Liaison à venir)" if is_coming else ("Automatisme (Rapprochement)" if is_confident else "Automatisme (Rapprochement à vérifier)")
                            if is_coming:
                                dec_action = "LINKED_COMING" if is_confident else "LINKED_COMING_PENDING_REVIEW"
                            elif tx.get("is_amount_deviant"):
                                dec_action = "AUTO_RECONCILED_DEVIANT" if is_confident else "AUTO_RECONCILED_DEVIANT_PENDING_REVIEW"
                            else:
                                dec_action = "AUTO_COMMIT" if is_confident else "AUTO_COMMIT_PENDING_REVIEW"

                        # Appliquer le pointage uniquement si l'opération est confirmée (débitée)
                        # Pour une opération à venir (is_coming), la transaction reste prévisionnelle (reconciliation_date=None)
                        # mais est liée au csv_id bancaire pour être pointée dès réception du débit officiel.
                        existing.seen_by_bank(not is_coming)
                        if not is_coming:
                            existing.reconciliation_date = date.today()

                        # Montant changé : une annonce à vérifier ne réécrit pas encore la prévision. Le débit sera
                        # évalué à son tour au lieu de retrouver ce montant au centime près et de se croire sûr
                        if tx.get("is_amount_deviant") and not is_orphan_link and (is_confident or not is_coming):
                            existing.amount = abs(raw_val)
                            orig_amt = tx.get("original_forecast_amount")
                            if not existing.comment and orig_amt is not None:
                                existing.comment = f"Auto-ajusté : {orig_amt:.2f} € → {existing.amount:.2f} €"

                        if tx.get("csv_id"):
                            if is_orphan_link or is_mirror_transfer:
                                existing.hold_line(tx["csv_id"])
                            else:
                                existing.csv_id = tx["csv_id"]
                            existing_unreconciled_csv_ids.add(tx["csv_id"])
                            existing_csv_ids.add(tx["csv_id"])
                        if tx.get("category") and not existing.category:
                            existing.category = tx["category"]
                        if not is_orphan_link:
                            if tx.get("raw_description") or tx.get("description"):
                                existing.raw_description = tx.get("raw_description") or tx.get("description")
                            if not existing.description and tx.get("description"):
                                existing.description = tx["description"]

                        # Historisation Undo/Redo
                        record_action(
                            db,
                            "transaction",
                            existing.id,
                            "UPDATE",
                            before_snap,
                            snapshot_entity(existing),
                            user_name=creator_user
                        )

                        # Journalisation de la décision Auto-Pilote
                        snap_payload = {
                            "bank_tx": {
                                **{k: v for k, v in tx.items()
                                if not k.startswith("_") and not isinstance(v, (datetime, date))},
                                "account_id": acc_id,  # absent des lignes d'un fichier
                            },
                            "matched_db_id": existing.id,
                            "forecast_description": existing.description,
                            "is_amount_deviant": tx.get("is_amount_deviant", False),
                            "is_orphan_transfer_link": is_orphan_link,
                            "is_mirror_transfer": is_mirror_transfer,
                            "is_coming": is_coming,
                            "needs_review": rec_needs_review,
                            "original_amount": tx.get("original_forecast_amount"),
                            "actual_amount": existing.amount,
                            # Pourquoi : la règle qui a trouvé la correspondance et le détail de son score
                            "match_rule": tx.get("match_rule"),
                            "score_detail": tx.get("score_detail"),
                            "before": before_snap,
                            "after": snapshot_entity(existing)
                        }

                        decision = AutopilotDecisionLog(
                            batch_id=batch_id,
                            decision_type="transfer_link" if is_orphan_link else "reconciliation",
                            action=dec_action,
                            entity_type="transaction",
                            entity_id=existing.id,
                            conn_id=conn_id if conn_id != CSV_IMPORT_CONN_ID else None,
                            account_id=existing.to_account_id or existing.from_account_id or acc_id,
                            raw_snapshot=json.dumps(snap_payload, default=str),
                            confidence_score=match_score,
                            is_undone=False
                        )
                        db.add(decision)
                        snap_tx["audit_status"] = "auto_reconciled"
                        snap_tx["audit_action"] = dec_action
                        snap_tx["audit_matched_id"] = existing.id
                        snap_tx["audit_matched_desc"] = existing.description
                        snap_tx["audit_score"] = match_score
                        snap_tx["audit_needs_review"] = rec_needs_review
                        snap_tx["audit_creator"] = creator_user
                        snap_tx["audit_category"] = existing.category
                        if existing.category:
                            snap_tx["category"] = snap_tx.get("category") or existing.category
                        if existing.description:
                            snap_tx["db_description"] = snap_tx.get("db_description") or existing.description
                        auto_reconciled_count += 1
                        if is_coming:
                            snap_tx["audit_is_coming"] = True
                            residual_txs.append(tx)
                            pending_count += 1
                        continue
                    else:
                        # Transaction cible introuvable ou déjà réconciliée -> maintien dans le Sas
                        snap_tx["audit_status"] = "pending_review"
                        snap_tx["audit_action"] = "TARGET_UNAVAILABLE"
                        residual_txs.append(tx)
                        pending_count += 1
                        continue

                # Critère 2 : Auto-commit des nouvelles dépenses et recettes courantes
                csv_id = tx.get("csv_id")
                is_duplicate = bool(csv_id and csv_id in existing_csv_ids)
                category = tx.get("category")
                is_multi_cat = bool(tx.get("smart_is_multi_category", False))
                is_provisional = bool(tx.get("smart_is_provisional", False))
                is_ignored = tx.get("smart_source") == "ignored" or tx.get("is_ignored", False)
                is_fallback = bool(tx.get("smart_is_fallback", False))
                is_new_cat = bool(tx.get("smart_is_new_category", False)) or (bool(category) and category not in valid_categories)
                confidence = float(tx.get("smart_confidence") or tx.get("confidence") or 0.0)

                has_valid_category = bool(category and (category in valid_categories or is_fallback or is_new_cat))

                # Déterminer la raison de la décision pour le Decision Feed
                decision_reason = "rule"
                if tx.get("smart_gateway_ref"):
                    # Paiement PayPal & co nommé d'après un paiement déjà nommé (montant, jour du mois)
                    decision_reason = "gateway_match"
                elif is_fallback and tx.get("smart_is_gateway"):
                    decision_reason = "gateway_unknown"
                elif is_fallback:
                    decision_reason = "chameleon_default" if is_multi_cat else "fallback_catchall"
                elif tx.get("smart_source") == "keyword":
                    decision_reason = "keyword_category"
                elif is_new_cat:
                    decision_reason = "chameleon_ai" if is_multi_cat else "ai_new_category"
                elif tx.get("smart_source") == "ai":
                    decision_reason = "chameleon_ai" if is_multi_cat else "ai_existing"
                elif tx.get("smart_source") == "history":
                    decision_reason = "history"
                elif is_provisional:
                    decision_reason = "provisional_auto_commit"
                elif is_multi_cat:
                    decision_reason = "chameleon_default"

                chameleon_blocked = is_multi_cat and not cfg_chameleon_fallback and not tx.get("smart_is_manual")

                raw_amt = float(tx.get("raw_amount") if tx.get("raw_amount") is not None else (tx.get("amount") or 0.0))
                amt = abs(float(tx.get("amount", 0.0) or raw_amt))
                t_type = "expense_var" if raw_amt < 0 else "income"
                from_acc = acc_id if raw_amt < 0 else None
                to_acc = acc_id if raw_amt >= 0 else None

                op_date_str = tx.get("date_operation") or tx.get("date")
                op_date = date.today()
                if op_date_str:
                    s = str(op_date_str).strip()[:10]
                    for fmt in ("%Y-%m-%d", "%d/%m/%Y", "%Y/%m/%d", "%d-%m-%Y"):
                        try:
                            op_date = datetime.strptime(s, fmt).date()
                            break
                        except ValueError:
                            pass

                # Garde-fou Anti-Doublon Prévisionnel :
                # Si aucune réconciliation n'a pu être validée (matched_id is None)
                # mais qu'une opération non pointée de même montant existe sur le même compte
                # dans une fenêtre temporelle cohérente (-30j / +7j), il s'agit très probablement
                # d'une écriture prévisionnelle dont le libellé bancaire diffère.
                # Pour protéger le cockpit et le budget contre des doublons silencieux,
                # on interdit l'auto-commit automatique et on maintient l'opération dans le Sas.
                suspected_dup = None
                # Les deux côtés d'un virement interne sont dans ce relevé : il est formé, une prévision du même montant
                # reste prévue
                if not is_rec and matched_id is None and bool(acc_id) and amt > 0 and tx.get("csv_id") not in batch_mirror_lines:
                    from sqlalchemy import or_, and_
                    from app.services.reconciliation_engine import bank_line_variants, label_paid_elsewhere
                    # Une autre ligne de la banque (deux achats Amazon le même jour) n'est pas une prévision : seule
                    # une opération sans ligne bancaire, ou portant celle-ci, peut faire doublon
                    own_lines = list(bank_line_variants(tx.get("csv_id")))
                    not_other_bank_line = or_(Transaction.csv_id.is_(None), ~Transaction.csv_id.like("woob_%"),
                                              Transaction.csv_id.in_(own_lines))
                    # 1. Candidat identifié lors de l'étape de rapprochement suggéré (ex: _find_deviant_recurrence non auto-committable)
                    sugg_id = tx.get("suggested_forecast_id")
                    if sugg_id:
                        suspected_dup = db.query(Transaction).filter(
                            Transaction.id == sugg_id,
                            Transaction.not_refused_cross_profile(),
                            Transaction.reconciliation_date == None
                        ).first()

                    # 2. Recherche par montant exact (-30j / +7j)
                    if not suspected_dup:
                        d_start = op_date - timedelta(days=tol.POSSIBLE_DUPLICATE_DAYS_BEFORE)
                        d_end = op_date + timedelta(days=tol.POSSIBLE_DUPLICATE_DAYS_AFTER)
                        dup_q = db.query(Transaction).filter(
                            Transaction.not_refused_cross_profile(),
                            Transaction.reconciliation_date == None,
                            Transaction.amount >= amt - tol.SAME_AMOUNT_EPSILON,
                            Transaction.amount <= amt + tol.SAME_AMOUNT_EPSILON,
                            Transaction.date_operation >= d_start,
                            Transaction.date_operation <= d_end
                        )
                        if t_type == "income":
                            dup_q = dup_q.filter(
                                or_(
                                    Transaction.to_account_id == acc_id,
                                    and_(Transaction.type == "income", Transaction.from_account_id == acc_id)
                                )
                            )
                        else:
                            dup_q = dup_q.filter(
                                or_(
                                    and_(Transaction.from_account_id == acc_id, Transaction.type != "income"),
                                    and_(Transaction.to_account_id == None, Transaction.from_account_id == acc_id)
                                )
                            )
                        if seen_suspected_dup_ids:
                            dup_q = dup_q.filter(Transaction.id.notin_(seen_suspected_dup_ids))
                        dup_lbl = tx.get("raw_description") or tx.get("description") or ""
                        suspected_dup = next((c for c in dup_q.filter(not_other_bank_line).all()
                                              if not label_paid_elsewhere(db, c, dup_lbl)), None)

                    # 3. Recherche par affinité marchande récurrente fluctuante (-7j / +7j)
                    if not suspected_dup:
                        d_start_rec = op_date - timedelta(days=tol.POSSIBLE_DUPLICATE_DEVIANT_DAYS)
                        d_end_rec = op_date + timedelta(days=tol.POSSIBLE_DUPLICATE_DEVIANT_DAYS)
                        fluct_q = db.query(Transaction).filter(
                            Transaction.not_refused_cross_profile(),
                            Transaction.reconciliation_date == None,
                            Transaction.date_operation >= d_start_rec,
                            Transaction.date_operation <= d_end_rec
                        )
                        if t_type == "income":
                            fluct_q = fluct_q.filter(
                                or_(
                                    Transaction.to_account_id == acc_id,
                                    and_(Transaction.type == "income", Transaction.from_account_id == acc_id)
                                )
                            )
                        else:
                            fluct_q = fluct_q.filter(
                                or_(
                                    and_(Transaction.from_account_id == acc_id, Transaction.type != "income"),
                                    and_(Transaction.to_account_id == None, Transaction.from_account_id == acc_id)
                                )
                            )
                        if seen_suspected_dup_ids:
                            fluct_q = fluct_q.filter(Transaction.id.notin_(seen_suspected_dup_ids))

                        cand_fluct = fluct_q.filter(not_other_bank_line).all()
                        raw_bank_lbl = tx.get("raw_description") or tx.get("description") or ""
                        for cand in cand_fluct:
                            # Même marchand mais montant sans rapport (un achat de 81,70 € face à un abonnement de 9,95 €) :
                            # ce n'est pas la même opération
                            cand_amt = abs(float(cand.amount or 0.0))
                            factor = tol.POSSIBLE_DUPLICATE_AMOUNT_FACTOR
                            if not (cand_amt > 0 and cand_amt / factor <= amt <= cand_amt * factor):
                                continue
                            has_rec = (cand.recurrence_id is not None)
                            txt_sc = 0
                            try:
                                from app.services.reconciliation_engine import compute_text_score
                                txt_sc = compute_text_score(cand.description, raw_bank_lbl, candidate_cat=cand.category, db=db)
                            except Exception:
                                pass
                            if (txt_sc >= tol.POSSIBLE_DUPLICATE_MIN_TEXT_SCORE
                                    or (has_rec and txt_sc >= tol.POSSIBLE_DUPLICATE_RECURRENCE_MIN_TEXT_SCORE)):
                                suspected_dup = cand
                                break

                    if suspected_dup:
                        seen_suspected_dup_ids.add(suspected_dup.id)
                        logger.warning(
                            f"[AutoPilot] ⚠️ Doublon/Collision prévisionnelle potentielle pour '{tx.get('raw_description') or tx.get('description')}' "
                            f"({amt:.2f}€ sur compte #{acc_id}) : correspond à la prévision non pointée #{suspected_dup.id} "
                            f"'{suspected_dup.description}' ({suspected_dup.amount:.2f}€ du {suspected_dup.date_operation}). Enregistrement en attente de vérification (Review Queue)."
                        )

                # Éligibilité Full-Auto : Toute nouvelle opération bancaire (confirmée ou à venir non rapprochée)
                is_eligible_new_entry = (
                    cfg_auto_commit
                    and not is_rec
                    and matched_id is None
                    and bool(acc_id)
                    and not is_duplicate
                )

                # Sans IA ni mots-clés : salaire reconnu d'après la paie déclarée, dépense fixe d'après sa catégorie
                if is_eligible_new_entry:
                    from app.services.bank_sync.declared_pay import expense_type_for, salary_category_for
                    if t_type == "income" and (is_fallback or not category):
                        salary_cat = salary_category_for(db, amt, op_date)
                        if salary_cat:
                            category, is_fallback = salary_cat, False
                            is_new_cat = salary_cat not in valid_categories
                            has_valid_category = True
                            confidence = max(confidence, 0.9)
                            decision_reason = "declared_salary"
                    elif t_type == "expense_var" and not is_fallback:
                        t_type = expense_type_for(db, category, tx.get("raw_description") or tx.get("description"))

                if is_eligible_new_entry:
                    # Évaluation du niveau de confiance / besoin de revue utilisateur
                    # Une catégorie de repli/par défaut (fallback) ou une suspicion de doublon prévisionnel
                    # n'est JAMAIS considérée fiable sans revue utilisateur
                    is_reliable = (
                        not chameleon_blocked
                        and not is_ignored
                        and not is_fallback
                        and has_valid_category
                        and confidence >= (threshold / 100.0)
                        and (suspected_dup is None)
                    )
                    needs_review = not is_reliable
                    if needs_review:
                        needs_review_count += 1

                    # S'assurer de la présence et de la cohérence de type de la catégorie en base SQLite
                    from app.services.smart_label_service import ensure_category_exists, resolve_fallback_category
                    if not category or not has_valid_category:
                        category = resolve_fallback_category(db, t_type)
                        is_fallback = True

                    if category:
                        existing_cat = db.query(Category).filter(Category.name == category.strip()).first()
                        # Garde-fou strict : une recette ne peut recevoir une catégorie de dépense, et inversement
                        if existing_cat and not is_fallback:
                            if t_type == "income" and existing_cat.type != "income":
                                logger.warning(f"[AutoPilot] Incohérence type catégorie '{category}' ({existing_cat.type}) pour recette. Repli automatique sur filet de sécurité.")
                                category = resolve_fallback_category(db, "income")
                                is_fallback = True
                                existing_cat = db.query(Category).filter(Category.name == category.strip()).first()
                            elif t_type != "income" and existing_cat.type == "income":
                                logger.warning(f"[AutoPilot] Incohérence type catégorie '{category}' (income) pour dépense. Repli automatique sur filet de sécurité.")
                                category = resolve_fallback_category(db, "expense_var")
                                is_fallback = True
                                existing_cat = db.query(Category).filter(Category.name == category.strip()).first()

                        if is_new_cat and not cfg_auto_create_cats:
                            # Repli forcé sur le filet de sécurité existant sans créer de catégorie
                            category = resolve_fallback_category(db, t_type)
                        else:
                            cat_obj = ensure_category_exists(db, category, t_type)
                            if not existing_cat and cat_obj:
                                categories_created_count += 1
                            valid_categories.add(category)

                    raw_lbl = tx.get("raw_description") or tx.get("raw_label") or tx.get("description")
                    conf_score = round(confidence * 100, 1) if confidence <= 1.0 else confidence
                    if suspected_dup is not None:
                        # Si suspicion de doublon ou collision prévisionnelle fluctuante,
                        # abaisser le score de confiance sous le seuil pour refléter le besoin de revue
                        conf_score = min(conf_score, float(tx.get("suggested_match_score") or 65.0))

                    # Pointage : aujourd'hui si opération confirmée sans suspicion de doublon prévisionnel,
                    # None si opération à venir ou suspicion de doublon prévisionnel (attente d'arbitrage)
                    recon_date_val = None if (is_coming or suspected_dup is not None) else date.today()
                    creator_label = (
                        ("Automatisme (À venir)" if is_reliable else "Automatisme (À venir / À vérifier)")
                        if is_coming
                        else ("Automatisme (Écriture)" if is_reliable else "Automatisme (À vérifier)")
                    )

                    new_tx = Transaction(
                        csv_id=csv_id,
                        date_saisie=date.today(),
                        date_operation=op_date,
                        description=tx.get("description") or "Opération bancaire",
                        raw_description=raw_lbl,
                        amount=amt,
                        type=t_type,
                        category=category,
                        reconciliation_date=recon_date_val,
                        from_account_id=from_acc,
                        to_account_id=to_acc,
                        attachments=tx.get("attachments"),
                        check_slip_number=tx.get("check_slip_number"),
                        created_by=creator_label,
                        needs_review=needs_review,
                        confidence_score=min(conf_score, AUTOMATIC_MAX)
                    )
                    db.add(new_tx)
                    db.flush()
                    if csv_id:
                        existing_unreconciled_csv_ids.add(csv_id)
                        existing_csv_ids.add(csv_id)

                    # Historisation Undo/Redo
                    record_action(
                        db,
                        "transaction",
                        new_tx.id,
                        "CREATE",
                        None,
                        snapshot_entity(new_tx),
                        user_name="Automatisme (Rapprochement)" if not is_coming else "Automatisme (À venir)"
                    )

                    # Journalisation de la décision Auto-Pilote
                    snap_payload = {
                        "bank_tx": {
                            **{k: v for k, v in tx.items()
                            if not k.startswith("_") and not isinstance(v, (datetime, date))},
                            "account_id": acc_id,  # absent des lignes d'un fichier
                        },
                        "created_tx_id": new_tx.id,
                        "decision_reason": "suspected_duplicate" if suspected_dup else decision_reason,
                        "needs_review": needs_review,
                        "is_coming": is_coming,
                        "suspected_duplicate_forecast_id": suspected_dup.id if suspected_dup else None,
                        "suspected_duplicate_forecast_description": suspected_dup.description if suspected_dup else None,
                        "confidence_score": conf_score,
                        "before": None,
                        "after": snapshot_entity(new_tx)
                    }

                    if is_coming:
                        dec_act = "AUTO_COMMIT_COMING" if is_reliable else "AUTO_COMMIT_COMING_PENDING_REVIEW"
                    elif suspected_dup is not None:
                        dec_act = "AUTO_COMMIT_SUSPECTED_DUPLICATE_PENDING_REVIEW"
                    else:
                        dec_act = "AUTO_COMMIT" if is_reliable else "AUTO_COMMIT_PENDING_REVIEW"

                    decision = AutopilotDecisionLog(
                        batch_id=batch_id,
                        decision_type="new_entry",
                        action=dec_act,
                        entity_type="transaction",
                        entity_id=new_tx.id,
                        conn_id=conn_id if conn_id != CSV_IMPORT_CONN_ID else None,
                        account_id=acc_id,
                        raw_snapshot=json.dumps(snap_payload, default=str),
                        confidence_score=conf_score,
                        is_undone=False
                    )
                    db.add(decision)
                    if not is_coming and suspected_dup is None:
                        batch_created.append((new_tx, decision))
                    snap_tx["audit_status"] = "auto_committed"
                    snap_tx["audit_action"] = dec_act
                    snap_tx["audit_created_id"] = new_tx.id
                    snap_tx["audit_category"] = category
                    snap_tx["audit_confidence"] = conf_score
                    snap_tx["audit_needs_review"] = needs_review
                    if suspected_dup:
                        snap_tx["audit_suspected_dup_id"] = suspected_dup.id
                        snap_tx["audit_suspected_dup_desc"] = suspected_dup.description
                    snap_tx["description"] = new_tx.description
                    snap_tx["category"] = category
                    auto_committed_count += 1

                    if is_coming:
                        # Nouvelle opération à venir créée : maintien dans le Sas pour badge "À venir"
                        snap_tx["audit_is_coming"] = True
                        tx_coming_copy = dict(tx)
                        tx_coming_copy["matched_db_id"] = new_tx.id
                        tx_coming_copy["is_reconciled"] = True
                        tx_coming_copy["already_reconciled"] = False
                        residual_txs.append(tx_coming_copy)
                        pending_count += 1
                    continue

                # Critère 3 : Opération en zone d'arbitrage ou à venir -> maintien dans le Sas
                snap_tx["audit_status"] = "pending_review"
                if suspected_dup:
                    snap_tx["audit_action"] = "SUSPECTED_DUPLICATE"
                    snap_tx["audit_suspected_dup_id"] = suspected_dup.id
                    snap_tx["audit_suspected_dup_desc"] = suspected_dup.description
                    needs_review_count += 1
                else:
                    snap_tx["audit_action"] = "ARBITRAGE_NEEDED"
                if tx.get("is_dismissed"):
                    snap_tx["audit_status"] = "dismissed"
                elif tx.get("is_auto_dismissed"):
                    snap_tx["audit_status"] = "auto_dismissed"
                elif is_coming:
                    snap_tx["audit_is_coming"] = True
                residual_txs.append(tx)
                pending_count += 1

            residual_acc = dict(acc)
            residual_acc["transactions"] = residual_txs
            residual_accounts.append(residual_acc)

        # 2.B Virements internes dont les deux côtés sont dans ce relevé
        try:
            from app.services.bank_sync.transfer_pairing import pair_internal_transfers
            paired_transfers, review_drop = pair_internal_transfers(db, batch_created)
            if paired_transfers:
                auto_committed_count -= paired_transfers
                auto_reconciled_count += paired_transfers
                needs_review_count = max(0, needs_review_count - review_drop)
        except Exception as pair_err:
            logger.warning(f"[AutoPilot] Réunion des virements internes du relevé non faite : {pair_err}")
        from app.services.bank_sync.transfer_pairing import join_lone_halves
        join_lone_halves(db, preview_data.get("accounts", []))

        # 2.C Premier relevé d'un compte : solde de départ recalé pour que le solde pointé égale la banque
        try:
            align_opening_balances(db, preview_data.get("accounts", []), first_statement_ids)
            settle_old_twins(db, preview_data.get("accounts", []), first_statement_ids)
        except Exception as ob_err:
            logger.warning(f"[AutoPilot] Solde de départ non recalé : {ob_err}")

        # 2.D Compte principal choisi au démarrage et resté vide : le compte relié à la banque prend sa place
        try:
            from app.services.finance_engine import adopt_main_account
            adopt_main_account(db, [a["account_id"] for a in preview_data.get("accounts", []) if a.get("account_id")])
        except Exception as main_err:
            logger.warning(f"[AutoPilot] Compte principal non revu : {main_err}")

        # 3. Mise à jour du Sas pour les opérations résiduelles
        if pending_count > 0:
            residual_preview = dict(preview_data)
            residual_preview["accounts"] = residual_accounts
            save_pending_sync_data(db, conn_id, residual_preview, profile_id=pid)
        else:
            # 100% des opérations traitées avec succès, libération du sas
            clear_pending_sync_for_connection(db, conn_id, profile_id=pid, accounts=preview_data.get("accounts") or [])

        # 3.B Sauvegarde du relevé intégral pour consultation ("Sas de consultation")
        statement_snapshot = {
            "batch_id": batch_id,
            "conn_id": conn_id,
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "total_count": total_count,
            "auto_reconciled_count": auto_reconciled_count,
            "auto_committed_count": auto_committed_count,
            "pending_count": pending_count,
            "accounts": statement_snapshot_accounts
        }
        save_last_statement_snapshot(db, conn_id, statement_snapshot, profile_id=pid)

        db.commit()
        stats_cache.invalidate(pid)

        # 4. Étape 4 & 4.5 Auto-Pilote : Détection périodique des récurrences, promotions & cycle de vie
        promoted_recurrences = 0
        try:
            from app.services.recurrence_detector import process_recurrence_promotions, process_auto_skipping
            from app.services.first_month_recurrences import propose_first_month_recurrences
            for acc in preview_data.get("accounts", []):
                acc_id = acc.get("account_id")
                if acc_id:
                    res_promo = process_recurrence_promotions(db, acc_id, profile_id=pid, batch_id=batch_id)
                    promoted_recurrences += res_promo.get("promoted_templates", 0)
                    promoted_recurrences += propose_first_month_recurrences(db, acc_id, batch_id=batch_id, profile_id=pid)
                    db.commit()
                    process_auto_skipping(db, acc_id, bank_balance=acc.get("bank_balance"), profile_id=pid, batch_id=batch_id)
        except Exception as promo_err:
            logger.warning(f"[AutoPilot] Avertissement lors de la détection/promotion des récurrences: {promo_err}")

        # 4.6 Une dépense fixe est récurrente : celles de ce lot restées seules repassent en variable, à vérifier
        try:
            demoted = demote_lone_fixed_entries(db, batch_id)
            needs_review_count += demoted
            db.commit()
        except Exception as demote_err:
            db.rollback()
            logger.warning(f"[AutoPilot] Avertissement lors du contrôle des dépenses fixes sans récurrence: {demote_err}")

        # 5. Étape 5 Auto-Pilote : Détection et suggestions/création d'enveloppes budgétaires
        try:
            from app.services.budget_service import suggest_new_envelopes
            suggest_new_envelopes(db, profile_id_or_force=pid, force=True)
        except Exception as budget_err:
            logger.warning(f"[AutoPilot] Avertissement lors de la suggestion budgets: {budget_err}")

        logger.info(
            f"[AutoPilot] Lot {batch_id} validé avec succès : "
            f"{auto_reconciled_count} auto-rapprochées, {auto_committed_count} créées, {pending_count} en attente, {promoted_recurrences} récurrences promues (total {total_count})."
        )

        return {
            "batch_id": batch_id,
            "status": "completed",
            "auto_reconciled": auto_reconciled_count,
            "auto_committed": auto_committed_count,
            "needs_review": needs_review_count,
            "pending": pending_count,
            "total": total_count,
            "categories_created": categories_created_count,
            "promoted_recurrences": promoted_recurrences,
            "auto_close_sas": bool(cfg_auto_close_sas and pending_count == 0)
        }

    except Exception as e:
        db.rollback()
        logger.error(f"[AutoPilot] Échec critique lors du traitement du lot {batch_id}: {e}", exc_info=True)
        try:
            save_pending_sync_data(db, conn_id, preview_data, profile_id=pid)
            save_last_statement_snapshot(db, conn_id, {
                "batch_id": batch_id,
                "conn_id": conn_id,
                "updated_at": datetime.now(timezone.utc).isoformat(),
                "error": str(e),
                "accounts": preview_data.get("accounts", [])
            }, profile_id=pid)
        except Exception:
            pass
        raise e


# Décision « à vérifier » et ce qu'elle devient quand l'utilisateur valide l'opération dans la revue
_VALIDATED_ACTION = {
    "AUTO_COMMIT_PENDING_REVIEW": "AUTO_COMMIT",
    "AUTO_COMMIT_COMING_PENDING_REVIEW": "AUTO_COMMIT_COMING",
    "AUTO_COMMIT_SUSPECTED_DUPLICATE_PENDING_REVIEW": "AUTO_COMMIT",
    "AUTO_RECONCILED_DEVIANT_PENDING_REVIEW": "AUTO_RECONCILED_DEVIANT",
    "LINKED_COMING_PENDING_REVIEW": "LINKED_COMING",
}

_LONE_FIXED_REVIEW_ACTION = {
    "AUTO_COMMIT": "AUTO_COMMIT_PENDING_REVIEW",
    "AUTO_COMMIT_COMING": "AUTO_COMMIT_COMING_PENDING_REVIEW",
}


def _regular_charges(db: Session):
    """Reconnaît une charge fixe qui revient : contrat (prêt, assurance, télécoms, énergie…) ou impôt, hors carte et
    épargne, payé au même marchand ou du même montant dans la même catégorie au cours d'un autre mois."""
    from app.services.first_month_recurrences import _is_card_payment, _is_savings_payment, is_monthly_family
    from app.services.recurrence_detector import _merchant_key
    from app.services.smart_label.categories import _clean_token_str

    def keys(tx):
        return ((tx.from_account_id, _merchant_key(tx.description)),
                (tx.from_account_id, tx.category, round(float(tx.amount or 0), 2)))

    def candidate(tx):
        label = tx.raw_description or tx.description
        return ((is_monthly_family(tx.category) or "impot" in _clean_token_str(tx.category or ""))
                and not _is_card_payment(label) and not _is_savings_payment(label))

    months: Dict[tuple, set] = {}
    for tx in db.query(Transaction).filter(Transaction.type == "expense_fixed", Transaction.to_account_id.is_(None),
                                           Transaction.reconciliation_date.isnot(None)):
        for key in keys(tx):
            months.setdefault(key, set()).add((tx.date_operation.year, tx.date_operation.month))
    return lambda tx: candidate(tx) and any(len(months.get(key, ())) >= 2 for key in keys(tx))


def demote_lone_fixed_entries(db: Session, batch_id: str) -> int:
    """Une catégorie fixe est réservée aux dépenses récurrentes. Une opération inscrite par ce lot en dépense fixe
    (« Abonnements » trouvé par mot-clé pour un achat Apple), restée sans récurrence après la promotion, s'ouvrait en
    édition sur la liste des catégories variables, sans sa catégorie. Elle repasse en dépense variable, dans la
    catégorie de repli, à vérifier. Une charge mensuelle annoncée « à venir » garde sa catégorie : la promotion
    « 1er mois » lui créera sa récurrence une fois débitée. Renvoie le nombre d'opérations qui passent à vérifier."""
    from app.services.first_month_recurrences import may_become_first_month
    from app.services.smart_label_service import resolve_fallback_category

    demoted = 0
    decisions = db.query(AutopilotDecisionLog).filter(
        AutopilotDecisionLog.batch_id == batch_id,
        AutopilotDecisionLog.decision_type == "new_entry",
        AutopilotDecisionLog.entity_type == "transaction",
        AutopilotDecisionLog.is_undone == False,
    ).all()
    regular = _regular_charges(db)
    for decision in decisions:
        tx = db.query(Transaction).filter(Transaction.id == decision.entity_id).first()
        if not tx or tx.type != "expense_fixed" or tx.recurrence_id is not None:
            continue
        if regular(tx):
            continue  # assurance, box, prêt… payés d'autres mois aussi : bien rangés, même sans récurrence
        if tx.reconciliation_date is None and may_become_first_month(db, tx):
            continue
        snap = json.loads(decision.raw_snapshot or "{}")
        if snap.get("suspected_duplicate_forecast_id"):
            continue  # à rattacher à sa prévision depuis la revue : elle y retrouve sa récurrence
        was_reliable = not tx.needs_review
        before = snapshot_entity(tx)
        fixed_category = tx.category
        is_coming = "COMING" in (decision.action or "")
        tx.type = "expense_var"
        tx.category = resolve_fallback_category(db, "expense_var")
        tx.needs_review = True
        tx.confidence_score = min(float(tx.confidence_score or 50.0), 50.0)
        tx.created_by = "Automatisme (À venir / À vérifier)" if is_coming else "Automatisme (À vérifier)"
        record_action(db, "transaction", tx.id, "UPDATE", before, snapshot_entity(tx), user_name=tx.created_by)

        snap.update({"decision_reason": "fixed_category_without_recurrence", "fixed_category": fixed_category,
                     "needs_review": True, "confidence_score": tx.confidence_score, "after": snapshot_entity(tx)})
        decision.raw_snapshot = json.dumps(snap, default=str)
        decision.action = _LONE_FIXED_REVIEW_ACTION.get(decision.action, decision.action)
        decision.confidence_score = tx.confidence_score
        demoted += was_reliable
    db.flush()
    if demoted:
        logger.info(f"[AutoPilot] {demoted} dépense(s) fixe(s) sans récurrence repassée(s) en variable, à vérifier (lot {batch_id})")
    return demoted


def _last_data_change(db: Session, background_changed_at: Optional[str]) -> Optional[str]:
    """Moment de la dernière écriture qui peut faire bouger un montant affiché : une action de
    l'historique (saisie, relevé bancaire, rapprochement de l'auto-pilote…) ou l'analyse de fond des
    enveloppes. La pastille « dernier chiffre vu » date ainsi le changement, et non le moment où
    l'utilisateur l'a vu. Le plus grand id suffit : l'historique ne fait que s'allonger."""
    moments = []
    last_action = db.query(ActionHistory.timestamp).order_by(ActionHistory.id.desc()).first()
    if last_action and last_action[0]:
        at = last_action[0]
        moments.append(at if at.tzinfo else at.replace(tzinfo=timezone.utc))
    if background_changed_at:
        try:
            at = datetime.fromisoformat(background_changed_at)
            moments.append(at if at.tzinfo else at.replace(tzinfo=timezone.utc))
        except ValueError:
            pass
    return max(moments).isoformat() if moments else None


def get_autopilot_status(db: Session, profile_id: Optional[str] = None) -> Dict[str, Any]:
    """Retourne l'état complet du mode Auto-Pilote, de ses sous-options, du seuil, et des timings d'exécution."""
    from app.services.bank_sync_scheduler import is_background_sync_running
    from app.services.bank_sync.auto_sync import get_auto_sync_cooldown_status
    from app.services.credential_vault import VaultSessionManager
    from datetime import timedelta

    pid = _resolve_profile_id(profile_id)
    enabled = is_autopilot_enabled(db)
    threshold = get_auto_reconcile_threshold(db)

    subtoggles = {}
    for k in AUTOPILOT_MANAGED_KEYS:
        if k == "auto_reconcile_threshold":
            continue
        cfg = db.query(GlobalConfig).filter(GlobalConfig.key == k).first()
        subtoggles[k] = bool(cfg and cfg.value and cfg.value.strip().lower() in ("true", "1", "yes", "on"))

    cfg_last_run = db.query(GlobalConfig).filter(GlobalConfig.key == "last_budget_autopilot_run_at").first()
    last_run_str = cfg_last_run.value if cfg_last_run else None

    cfg_last_visit = db.query(GlobalConfig).filter(GlobalConfig.key == "autopilot_last_visit_at").first()
    last_visit_str = cfg_last_visit.value if cfg_last_visit else None

    unseen_query = db.query(AutopilotDecisionLog)
    if last_visit_str:
        try:
            visit_dt = datetime.fromisoformat(last_visit_str)
            unseen_query = unseen_query.filter(AutopilotDecisionLog.created_at > visit_dt)
        except Exception:
            pass
    unseen_count = unseen_query.filter(AutopilotDecisionLog.is_undone == False).count()

    seen_ids_cfg = db.query(GlobalConfig).filter(GlobalConfig.key == "autopilot_seen_review_tx_ids").first()
    seen_ids = set()
    if seen_ids_cfg and seen_ids_cfg.value:
        try:
            seen_ids = set(json.loads(seen_ids_cfg.value))
        except Exception:
            pass

    current_review_txs = db.query(Transaction.id).filter(Transaction.needs_review == True).all()
    current_review_ids = {t[0] for t in current_review_txs}
    unseen_review_ids = current_review_ids - seen_ids
    unseen_review_count = len(unseen_review_ids)
    review_queue_count = len(current_review_ids)

    is_syncing = is_background_sync_running(profile_id=pid)

    # 1. Dernière exécution automatique constatée (décision loguée, synchro ou budget)
    latest_decision = db.query(AutopilotDecisionLog).filter(
        AutopilotDecisionLog.is_undone == False
    ).order_by(AutopilotDecisionLog.created_at.desc()).first()

    bank_sync_timestamps = []
    cfg_last_sync_att = db.query(GlobalConfig).filter(GlobalConfig.key == "last_auto_sync_attempt").first()
    if cfg_last_sync_att and cfg_last_sync_att.value:
        try:
            dt_sync = datetime.fromisoformat(cfg_last_sync_att.value)
            if dt_sync.tzinfo is None:
                dt_sync = dt_sync.replace(tzinfo=timezone.utc)
            bank_sync_timestamps.append(dt_sync)
        except Exception:
            pass

    for conn in db.query(BankConnection).all():
        if conn.last_sync_at:
            dt_conn = conn.last_sync_at
            if dt_conn.tzinfo is None:
                dt_conn = dt_conn.replace(tzinfo=timezone.utc)
            bank_sync_timestamps.append(dt_conn)

    last_bank_sync_str = max(bank_sync_timestamps).isoformat() if bank_sync_timestamps else None
    labels_refined = db.query(GlobalConfig).filter(GlobalConfig.key == "bank_labels_refined_at").first()
    background_changed = db.query(GlobalConfig).filter(GlobalConfig.key == "background_changed_at").first()
    data_changed_at = _last_data_change(db, background_changed.value if background_changed else None)

    exec_timestamps = list(bank_sync_timestamps)
    if latest_decision and latest_decision.created_at:
        dt_dec = latest_decision.created_at
        if dt_dec.tzinfo is None:
            dt_dec = dt_dec.replace(tzinfo=timezone.utc)
        exec_timestamps.append(dt_dec)

    if last_run_str:
        try:
            dt_bud = datetime.fromisoformat(last_run_str)
            if dt_bud.tzinfo is None:
                dt_bud = dt_bud.replace(tzinfo=timezone.utc)
            exec_timestamps.append(dt_bud)
        except Exception:
            pass

    last_execution_str = max(exec_timestamps).isoformat() if exec_timestamps else (last_run_str or None)

    # 2. Prochaine exécution automatique planifiée (relevé bancaire programmé ou tâche périodique)
    cfg_auto_sync = db.query(GlobalConfig).filter(GlobalConfig.key == "bank_auto_sync_enabled").first()
    auto_sync_enabled_val = bool(cfg_auto_sync and cfg_auto_sync.value and cfg_auto_sync.value.strip().lower() in ("true", "1", "yes", "on"))

    vault_unlocked = bool(VaultSessionManager.get_password(profile_id=pid))

    next_execution_at = None
    next_execution_type = "on_demand"
    next_execution_countdown_seconds = None

    if auto_sync_enabled_val:
        cooldown = get_auto_sync_cooldown_status(db, pid)
        cfg_interval = db.query(GlobalConfig).filter(GlobalConfig.key == "bank_auto_sync_interval_hours").first()
        try:
            interval_hours = int(cfg_interval.value) if cfg_interval and cfg_interval.value else 24
        except Exception:
            interval_hours = 24

        active_conns = db.query(BankConnection).filter(BankConnection.is_active == True).all()
        valid_conns = [c for c in active_conns if c.account_mapping and c.account_mapping.strip() not in ("", "{}", "null")]

        if valid_conns:
            now_utc = datetime.now(timezone.utc)
            target_times = []
            for c in valid_conns:
                if not c.last_sync_at:
                    t = now_utc
                else:
                    ls = c.last_sync_at
                    if ls.tzinfo is None:
                        ls = ls.replace(tzinfo=timezone.utc)
                    t = ls + timedelta(hours=interval_hours)

                if cooldown.get("cooldown_active") and cooldown.get("remaining_seconds", 0) > 0:
                    t = max(t, now_utc + timedelta(seconds=cooldown["remaining_seconds"]))
                target_times.append(t)

            if target_times:
                earliest_target = min(target_times)
                rem_sec = max(0, int((earliest_target - now_utc).total_seconds()))
                next_execution_at = earliest_target.isoformat()
                next_execution_countdown_seconds = rem_sec
                next_execution_type = "bank_sync"

    active_sub_keys = set(k for k, v in subtoggles.items() if v)
    if active_sub_keys == set(AUTOPILOT_FULL_KEYS):
        detected_preset = "full"
    elif active_sub_keys == set(AUTOPILOT_BALANCED_KEYS):
        detected_preset = "balanced"
    else:
        detected_preset = "custom"

    return {
        "is_enabled": enabled,
        "threshold": threshold,
        "preset": detected_preset,
        "managed_subtoggles": subtoggles,
        "last_run_at": last_run_str,
        "last_visit_at": last_visit_str,
        "unseen_decisions_count": unseen_count,
        "review_queue_count": review_queue_count,
        "unseen_review_count": unseen_review_count,
        "is_syncing": is_syncing,
        "last_bank_sync_at": last_bank_sync_str,
        "labels_refined_at": labels_refined.value if labels_refined else None,
        "background_changed_at": background_changed.value if background_changed else None,
        "data_changed_at": data_changed_at,
        "last_execution_at": last_execution_str,
        "next_execution_at": next_execution_at,
        "next_execution_type": next_execution_type,
        "next_execution_countdown_seconds": next_execution_countdown_seconds,
        "bank_auto_sync_enabled": auto_sync_enabled_val,
        "vault_unlocked": vault_unlocked,
    }


def get_autopilot_kpis(db: Session, profile_id: Optional[str] = None) -> Dict[str, Any]:
    """Calcule les indicateurs clés de performance (KPIs) de l'Auto-Pilote."""
    total_decisions = db.query(AutopilotDecisionLog).count()
    undone_decisions = db.query(AutopilotDecisionLog).filter(AutopilotDecisionLog.is_undone == True).count()

    active_decisions = db.query(AutopilotDecisionLog).filter(AutopilotDecisionLog.is_undone == False)

    auto_reconciled = active_decisions.filter(AutopilotDecisionLog.decision_type == "reconciliation").count()
    auto_committed = active_decisions.filter(AutopilotDecisionLog.decision_type == "new_entry").count()
    promoted_recurrences = active_decisions.filter(AutopilotDecisionLog.decision_type.in_(["recurrence_promotion", "recurrence_hike"])).count()
    budget_mutations = active_decisions.filter(AutopilotDecisionLog.decision_type.in_(["budget_suggestion", "budget_creation_suggestion"])).count()

    accuracy_rate = 100.0
    if total_decisions > 0:
        accuracy_rate = round(((total_decisions - undone_decisions) / total_decisions) * 100, 1)

    # Estimation réaliste du temps épargné (en heures)
    # Rapprochement: 1.5 min, Écriture: 1.0 min, Récurrence: 3.0 min, Budget: 2.5 min
    minutes_saved = (
        auto_reconciled * 1.5 +
        auto_committed * 1.0 +
        promoted_recurrences * 3.0 +
        budget_mutations * 2.5
    )
    hours_saved = round(minutes_saved / 60.0, 1)

    return {
        "total_decisions": total_decisions,
        "auto_reconciled": auto_reconciled,
        "auto_committed": auto_committed,
        "promoted_recurrences": promoted_recurrences,
        "budget_mutations": budget_mutations,
        "undone_decisions": undone_decisions,
        "accuracy_rate": accuracy_rate,
        "hours_saved_estimate": hours_saved
    }


def get_autopilot_decisions_feed(
    db: Session,
    limit: int = 50,
    offset: int = 0,
    decision_type: Optional[str] = None,
    action: Optional[str] = None,
    batch_id: Optional[str] = None,
    show_undone: bool = True,
    deduplicate_entities: bool = False
) -> Dict[str, Any]:
    """Retourne le flux des décisions prises par l'Auto-Pilote avec pagination et filtres."""
    from app.services.autopilot_followup import decision_history
    query = db.query(AutopilotDecisionLog)
    if decision_type:
        query = query.filter(AutopilotDecisionLog.decision_type == decision_type)
    if action:
        if action == "LINKED_COMING":
            query = query.filter(AutopilotDecisionLog.action.in_(["LINKED_COMING", "LINKED_COMING_PENDING_REVIEW"]))
        elif action == "AUTO_COMMIT":
            query = query.filter(AutopilotDecisionLog.action.in_(["AUTO_COMMIT", "AUTO_RECONCILED_DEVIANT"]))
        else:
            query = query.filter(AutopilotDecisionLog.action == action)
    if batch_id:
        query = query.filter(AutopilotDecisionLog.batch_id == batch_id)
    if not show_undone:
        query = query.filter(AutopilotDecisionLog.is_undone == False)

    total = query.count()

    if deduplicate_entities:
        # Récupération ordonnée et déduplication par entité (conserve l'état le plus récent)
        candidate_decisions = query.order_by(AutopilotDecisionLog.created_at.desc()).limit(max(limit * 4, 150)).all()
        seen_entities = set()
        deduped = []
        for d in candidate_decisions:
            if d.entity_id is not None and d.entity_type:
                key = (d.entity_type, d.entity_id)
                if key in seen_entities:
                    continue
                seen_entities.add(key)
            deduped.append(d)
            if len(deduped) >= offset + limit:
                break
        decisions = deduped[offset:offset + limit]
    else:
        decisions = query.order_by(AutopilotDecisionLog.created_at.desc()).offset(offset).limit(limit).all()

    accounts = db.query(Account).all()
    acc_map = {acc.id: acc.name for acc in accounts}
    acc_colors = {acc.id: acc.color for acc in accounts}

    tx_ids = [d.entity_id for d in decisions if d.entity_type == "transaction" and d.entity_id]
    tx_map = {}
    if tx_ids:
        tx_records = db.query(Transaction).filter(Transaction.id.in_(tx_ids)).all()
        tx_map = {t.id: t for t in tx_records}

    items = []
    for d in decisions:
        snap = {}
        if d.raw_snapshot:
            try:
                snap = json.loads(d.raw_snapshot)
            except Exception:
                pass

        live_tx = tx_map.get(d.entity_id) if (d.entity_type == "transaction" and d.entity_id) else None

        manual_link = snap.get("manual_linked_forecast") or {}
        is_manual_link = bool(manual_link or d.action == "LINKED_MANUAL")
        src_snap = manual_link.get("source_snapshot") or {}

        bank_tx = snap.get("bank_tx") or {}
        raw_amt = bank_tx.get("raw_amount")
        if raw_amt is None:
            if is_manual_link and (src_snap.get("amount") is not None or bank_tx.get("amount") is not None):
                base_amt = src_snap.get("amount") if src_snap.get("amount") is not None else bank_tx.get("amount")
                s_type = src_snap.get("type") or bank_tx.get("type") or "expense_var"
                raw_amt = -abs(float(base_amt)) if str(s_type).startswith("expense") else abs(float(base_amt))
            else:
                raw_amt = (
                    (live_tx.amount if live_tx else None)
                    or bank_tx.get("amount")
                    or snap.get("actual_amount")
                    or snap.get("suggested_amount")
                    or snap.get("new_amount")
                    or snap.get("additional_amount")
                    or snap.get("amount_delta")
                    or snap.get("amount")
                    or 0.0
                )
                # Montant repris de l'opération (stocké sans signe) : une dépense s'affiche en négatif
                if live_tx is not None and live_tx.amount is not None and float(raw_amt) == float(live_tx.amount)                         and str(live_tx.type or "").startswith("expense"):
                    raw_amt = -abs(float(raw_amt))
        if d.decision_type in ("recurrence_promotion", "recurrence_attach"):
            raw_amt = -abs(float(raw_amt))  # une récurrence est une charge fixe, pas une recette

        if is_manual_link:
            lbl = src_snap.get("description") or bank_tx.get("description") or snap.get("description") or (live_tx.description if live_tx else "Opération liée")
            raw_lbl = src_snap.get("raw_description") or bank_tx.get("raw_description") or (live_tx.raw_description if live_tx else None) or snap.get("raw_pattern")
        else:
            lbl = (
                (live_tx.description if live_tx else None)
                or snap.get("forecast_description")
                or (snap.get("after") or {}).get("description")
                or bank_tx.get("description")
                or snap.get("merchant")
                or snap.get("template_description")
                or snap.get("description")
                or snap.get("budget_name")
                or snap.get("target_budget_name")
                or snap.get("name")
                or "Décision Auto-Pilote"
            )
            raw_lbl = bank_tx.get("raw_description") or bank_tx.get("raw_label") or (live_tx.raw_description if live_tx else None) or snap.get("raw_pattern")
        
        # Détection d'un arbitrage ou d'une correction manuelle utilisateur
        user_override = None
        saved_override = snap.get("user_override")

        # Résolution enrichie de la catégorie
        if is_manual_link:
            cat = (
                (saved_override.get("current_category") if saved_override else None)
                or (saved_override.get("new_category") if saved_override else None)
                or src_snap.get("category")
                or (live_tx.category if live_tx else None)
                or bank_tx.get("category")
                or snap.get("category")
                or "—"
            )
        else:
            cat = (
                (live_tx.category if live_tx else None)
                or (snap.get("after") or {}).get("category")
                or bank_tx.get("category")
                or snap.get("category")
                or snap.get("new_category")
                or (", ".join(snap.get("categories")[:3]) if isinstance(snap.get("categories"), list) and snap.get("categories") else None)
                or "—"
            )

        if is_manual_link:
            reason = "linked_forecast"
            if "linked_to_forecast_description" not in snap:
                snap["linked_to_forecast_description"] = manual_link.get("target_description") or (live_tx.description if live_tx else None)
            if "linked_to_forecast_id" not in snap:
                snap["linked_to_forecast_id"] = manual_link.get("target_forecast_id")
        else:
            reason = (
                snap.get("decision_reason")
                or ("linked_forecast" if (live_tx and live_tx.raw_description and d.decision_type == "reconciliation") else None)
                or ("deviant_reconciled" if d.action == "AUTO_RECONCILED_DEVIANT" else None)
                or ("unreconciled_overdue" if (d.action == "AUTO_SKIPPED_UNRECONCILED" or d.decision_type == "recurrence_skip") else None)
                or ("recurrence_closed_3_skips" if (d.action == "AUTO_CLOSED_SKIPPED" or d.decision_type == "recurrence_close") else None)
                or ("budget_recurrence_sync" if d.decision_type == "budget_recurrence_sync" else None)
                or ("budget_enrichment" if d.decision_type == "budget_enrichment_suggestion" else None)
                or ("internal_transfer" if d.decision_type == "transfer_link" else None)
                or ("bank_coming" if (d.action in ("AUTO_COMMIT_COMING", "AUTO_COMMIT_COMING_PENDING_REVIEW") or (live_tx and live_tx.csv_id and str(live_tx.csv_id).startswith("woob_coming_"))) else None)
                or snap.get("capped_reason")
            )

        after_snap = snap.get("after") or {}
        is_reconciliation = (
            (d.decision_type in ["reconciliation", "reconcile"] and not is_manual_link)
            or (d.action and (d.action.startswith("LINKED_") and d.action != "LINKED_MANUAL" or "RECONCILED" in d.action))
        )

        initial_cat = (
            (saved_override.get("original_category") if saved_override else None)
            or after_snap.get("category")
            or snap.get("category")
            or (snap.get("bank_tx", {}).get("category") if not is_reconciliation else None)
        )
        initial_desc = (
            (saved_override.get("original_description") if saved_override else None)
            or after_snap.get("description")
            or (snap.get("forecast_description") if is_reconciliation else None)
            or snap.get("description")
            or (snap.get("bank_tx", {}).get("description") if not is_reconciliation else None)
        )
        initial_amt = (
            (saved_override.get("original_amount") if saved_override else None)
            or after_snap.get("amount")
            or snap.get("actual_amount")
            or snap.get("amount")
            or (snap.get("bank_tx", {}).get("amount") if not is_reconciliation else None)
        )
        initial_reason = (saved_override.get("original_reason") if saved_override else None) or snap.get("decision_reason") or reason

        current_cat = live_tx.category if live_tx else None
        current_desc = live_tx.description if live_tx else None
        current_amt = live_tx.amount if live_tx else None

        cat_changed = bool(saved_override and saved_override.get("category_changed")) or bool(
            not is_reconciliation and live_tx and current_cat and initial_cat and current_cat.strip() != initial_cat.strip()
        )
        desc_changed = bool(saved_override and saved_override.get("description_changed")) or bool(
            not is_reconciliation and live_tx and current_desc and initial_desc and current_desc.strip() != initial_desc.strip()
        )
        amt_changed = bool(saved_override and saved_override.get("amount_changed")) or bool(
            not is_reconciliation and live_tx and current_amt is not None and initial_amt is not None and abs(float(current_amt) - abs(float(initial_amt))) > 0.005
        )

        # Montant corrigé par l'utilisateur : afficher celui de l'opération (le montant brut de la banque restait
        # affiché), avec le signe du montant d'origine ; le montant d'avant correction prend le même signe
        if amt_changed and not is_manual_link and live_tx is not None and live_tx.amount is not None:
            negative = float(raw_amt) < 0 or (float(raw_amt) == 0 and str(live_tx.type or "").startswith("expense"))
            sign = -1.0 if negative else 1.0
            raw_amt = sign * abs(float(live_tx.amount))
            if initial_amt is not None:
                initial_amt = sign * abs(float(initial_amt))

        if is_manual_link:
            orig_c = (saved_override.get("original_category") if saved_override else None) or src_snap.get("category") or cat
            curr_c = (saved_override.get("current_category") if saved_override else None) or (saved_override.get("new_category") if saved_override else None) or cat
            c_changed = bool(saved_override and saved_override.get("category_changed")) or bool(orig_c and curr_c and orig_c.strip() != curr_c.strip())
            user_override = {
                "is_overridden": True,
                "original_category": orig_c,
                "current_category": curr_c,
                "category_changed": c_changed,
                "original_description": (saved_override.get("original_description") if saved_override else None) or src_snap.get("description") or lbl,
                "current_description": (saved_override.get("current_description") if saved_override else None) or lbl,
                "description_changed": bool(saved_override and saved_override.get("description_changed")),
                "original_amount": (saved_override.get("original_amount") if saved_override else None) or src_snap.get("amount") or abs(float(raw_amt)),
                "current_amount": (saved_override.get("current_amount") if saved_override else None) or abs(float(raw_amt)),
                "amount_changed": bool(saved_override and saved_override.get("amount_changed")),
                "original_reason": (saved_override.get("original_reason") if saved_override else None) or snap.get("decision_reason") or "ai_existing",
                "linked_to_forecast": manual_link.get("target_description") or (live_tx.description if live_tx else None),
                "overridden_at": (saved_override.get("overridden_at") if saved_override else None) or manual_link.get("linked_at")
            }
            snap["user_override"] = user_override
        elif saved_override or cat_changed or desc_changed or amt_changed:
            user_override = {
                "is_overridden": True,
                "original_category": initial_cat,
                "current_category": current_cat or cat,
                "category_changed": cat_changed,
                "original_description": initial_desc,
                "current_description": current_desc or lbl,
                "description_changed": desc_changed,
                "original_amount": initial_amt,
                "current_amount": current_amt or raw_amt,
                "amount_changed": amt_changed,
                "original_reason": initial_reason,
                "overridden_at": saved_override.get("overridden_at") if saved_override else None
            }
            snap["user_override"] = user_override

        # Score de confiance restitué : conserver le score natif calculé par le moteur IA
        display_score = d.confidence_score
        if is_manual_link and manual_link.get("original_confidence_score") is not None and (display_score is None or display_score >= 99.9):
            display_score = manual_link.get("original_confidence_score")

        items.append({
            "id": d.id,
            "batch_id": d.batch_id,
            "decision_type": d.decision_type,
            "action": d.action,
            "entity_type": d.entity_type,
            "entity_id": d.entity_id,
            "conn_id": d.conn_id,
            "account_id": d.account_id,
            "account_name": acc_map.get(d.account_id),
            "account_color": acc_colors.get(d.account_id),
            "label": lbl,
            "raw_label": raw_lbl,
            "amount": float(raw_amt),
            "category": cat,
            "confidence_score": display_score,
            "reason": reason,
            "is_undone": d.is_undone,
            "undone_at": d.undone_at,
            "created_at": d.created_at,
            "details": snap,
            "user_override": user_override,
            "history": decision_history(db, d, snap) if d.is_undone else [],
        })

    return {
        "items": items,
        "total": total,
        "offset": offset,
        "limit": limit
    }


# Écritures acceptées que « Annuler » renvoie en revue, et l'action « à vérifier » qu'elles prennent alors.
# Une écriture déjà en revue (doublon suspecté compris) est toujours supprimée par « Annuler ».
_REVIEWABLE_NEW_ENTRY = {
    "AUTO_COMMIT": "AUTO_COMMIT_PENDING_REVIEW",
    "AUTO_COMMIT_COMING": "AUTO_COMMIT_COMING_PENDING_REVIEW",
}

# Champs de la décision qu'une liaison manuelle réécrit pour sa prévision cible ; gardés pour être remis au déliement.
_LINK_REPLACED_KEYS = ("before", "after", "actual_amount", "original_amount", "is_amount_deviant", "decision_reason",
                       "user_override")


# Ce que la liaison de deux comptes change sur l'opération déjà enregistrée
_LINKED_TRANSFER_FIELDS = ("from_account_id", "to_account_id", "type", "category", "reconciliation_date", "csv_id",
                           "mirror_csv_id", "needs_review", "confidence_score")


def _csv_id_free_for(db: Session, csv_id: Optional[str], tx_id: int) -> Optional[str]:
    """csv_id à remettre sur l'opération, sauf si une autre opération le porte (contrainte d'unicité)."""
    if not csv_id:
        return None
    holder = db.query(Transaction.id).filter(Transaction.carries_line(csv_id), Transaction.id != tx_id).first()
    return None if holder else csv_id


def _restore_bank_line(db: Session, tx: Transaction, csv_id: Optional[str]) -> None:
    """Remet sa ligne de la banque à une opération restaurée. Si une autre opération la porte désormais, une prévision
    reprend son état prévu (montant, commentaire, sans libellé de la banque) au lieu de garder le montant de cette ligne."""
    free = _csv_id_free_for(db, csv_id, tx.id)
    tx.csv_id = free
    if csv_id and not free and str(csv_id).startswith("woob_") and tx.recurrence_id:
        planned = planned_forecast_state(db, tx) or {}
        if planned:
            tx.amount = planned["amount"]
            tx.comment = planned.get("comment")
        tx.csv_id = _csv_id_free_for(db, planned.get("csv_id"), tx.id)
        tx.raw_description = None
        tx.reconciliation_date = None


def _only_a_bank_line(db: Session, tx: Transaction) -> bool:
    """Opération née d'une ligne de la banque, sans récurrence : sans sa ligne, elle ne représente plus rien."""
    if tx.recurrence_id:
        return False
    created = db.query(ActionHistory.new_state).filter(
        ActionHistory.entity_type == "transaction", ActionHistory.entity_id == tx.id,
        ActionHistory.action_type == "CREATE").order_by(ActionHistory.id).first()
    line = (json.loads(created[0] or "null") or {}).get("csv_id") if created else None
    return str(line or "").startswith(("woob_", "csv_"))


def _undo_recurrence_promotion(db: Session, tpl: RecurrenceTemplate, snap: Dict[str, Any], user_name: str) -> None:
    """Défait une récurrence créée par l'Auto-Pilote : ses prévisions générées partent avec elle, les opérations
    de la banque qu'elle avait reprises restent, sans lien ni marque de répétition. Tout passe par l'historique :
    Annuler dans l'en-tête remet la récurrence, qui régénère ses prévisions."""
    # Enregistrée en premier, donc défaite en dernier : les opérations sont déjà reliées quand la récurrence revient
    record_action(db, "recurrence_template", tpl.id, "DELETE", snapshot_entity(tpl), None, user_name=user_name)
    linked = set(snap.get("linked_transactions") or [])
    for tx in db.query(Transaction).filter(Transaction.recurrence_id == tpl.id).all():
        if tx.reconciliation_date is None and tx.csv_id is None and tx.id not in linked:
            db.delete(tx)
            continue
        before = snapshot_entity(tx)
        tx.recurrence_id = None
        tx.is_monthly = tx.is_yearly = tx.is_bimonthly = False
        record_action(db, "transaction", tx.id, "UPDATE", before, snapshot_entity(tx), user_name=user_name)
    db.flush()
    db.delete(tpl)


def _unreconcile_from_decision(db: Session, tx: Transaction, snap: Dict[str, Any], user_name: str) -> None:
    """Défait un rapprochement de l'Auto-Pilote : l'opération retrouve l'état d'avant la décision et libère la ligne de
    la banque. Si l'instantané « avant » est celui d'une autre opération (liaison déplacée puis défaite par une version
    précédente), elle retrouve son état prévu, sans toucher à son libellé ni à sa catégorie."""
    before_s = snapshot_entity(tx)
    orig_snap = snap.get("before") or {}
    if orig_snap.get("id") not in (None, tx.id):
        planned = planned_forecast_state(db, tx) or {}
        orig_snap = {"reconciliation_date": None, "raw_description": None, "needs_review": False,
                     "confidence_score": None, "csv_id": planned.get("csv_id")}
        if planned:
            orig_snap.update(amount=planned["amount"], comment=planned.get("comment"))
    tx.reconciliation_date = orig_snap.get("reconciliation_date")
    if isinstance(tx.reconciliation_date, str):
        tx.reconciliation_date = date.fromisoformat(tx.reconciliation_date[:10])
    tx.is_skipped = bool(orig_snap.get("is_skipped"))  # redevient sautée si elle l'était : pas de pointage sans débit
    if "amount" in orig_snap:
        tx.amount = orig_snap["amount"]
    # Libellé, catégorie, commentaire : remis seulement si la décision les avait changés et que personne n'y a touché
    # depuis (un renommage fait en revue après la décision est gardé)
    after = snap.get("after") or {}
    after_is_this = after.get("id") in (None, tx.id)
    for field in ("category", "description", "comment"):
        if field not in orig_snap:
            continue
        if after_is_this and field in after and getattr(tx, field) != after.get(field):
            continue
        setattr(tx, field, orig_snap[field])
    tx.raw_description = orig_snap.get("raw_description")
    tx.csv_id = _csv_id_free_for(db, orig_snap.get("csv_id"), tx.id)
    tx.mirror_csv_id = _csv_id_free_for(db, orig_snap.get("mirror_csv_id"), tx.id)
    tx.needs_review = bool(orig_snap.get("needs_review", False))
    tx.confidence_score = orig_snap.get("confidence_score")
    record_action(db, "transaction", tx.id, "UPDATE", before_s, snapshot_entity(tx), user_name=user_name)


@grouped_action
def rollback_autopilot_decision(db: Session, decision_id: int, profile_id: Optional[str] = None) -> Dict[str, Any]:
    """Annule sémantiquement une décision spécifique enregistrée dans AutopilotDecisionLog."""
    pid = _resolve_profile_id(profile_id)
    decision = db.query(AutopilotDecisionLog).filter(AutopilotDecisionLog.id == decision_id).first()
    if not decision:
        raise ValueError(f"Décision #{decision_id} introuvable.")
    if decision.is_undone:
        return {"success": True, "message": "Décision déjà annulée."}

    snap = {}
    if decision.raw_snapshot:
        try:
            snap = json.loads(decision.raw_snapshot)
        except Exception:
            pass

    if snap.get("manual_linked_forecast") or decision.action == "LINKED_MANUAL":
        return unlink_forecast_decision(db, decision_id, profile_id=pid)
    decision_before = snapshot_entity(decision)
    sent_line = None

    # 1. Traitement par type de décision
    if decision.decision_type == "new_entry":
        tx = db.query(Transaction).filter(Transaction.id == decision.entity_id).first() if decision.entity_id else None
        if tx and not tx.needs_review and decision.action in _REVIEWABLE_NEW_ENTRY:
            # Opération bancaire acceptée par l'Auto-Pilote : annuler la renvoie dans « Opérations à vérifier »,
            # où elle se corrige. La supprimer ne servait à rien : le relevé suivant la recréait à l'identique.
            before_s = snapshot_entity(tx)
            tx.needs_review = True
            decision.action = _REVIEWABLE_NEW_ENTRY[decision.action]
            record_action(db, "transaction", tx.id, "UPDATE", before_s, snapshot_entity(tx),
                          user_name="Rollback Auto-Pilote (Renvoi en revue)")
            record_action(db, "autopilot_decision", decision.id, "UPDATE", decision_before, snapshot_entity(decision),
                          user_name="Rollback Auto-Pilote (Renvoi en revue)")
            db.commit()
            stats_cache.invalidate(pid)
            return {"success": True, "decision_id": decision_id, "sent_to_review": True,
                    "message": "Opération renvoyée dans les opérations à vérifier."}
        if decision.entity_id:
            if tx:
                before_s = snapshot_entity(tx)
                db.delete(tx)
                record_action(
                    db,
                    "transaction",
                    decision.entity_id,
                    "DELETE",
                    before_s,
                    None,
                    user_name="Rollback Auto-Pilote (Suppression Écriture)"
                )
    elif decision.decision_type == "reconciliation":
        if decision.entity_id:
            tx = db.query(Transaction).filter(Transaction.id == decision.entity_id).first()
            if tx:
                _unreconcile_from_decision(db, tx, snap, "Rollback Auto-Pilote (Dépointage)")
                db.flush()
        # La ligne de la banque libérée part dans « Opérations à vérifier » au lieu d'attendre le relevé suivant
        from app.services.autopilot_followup import bank_line_to_review
        sent_line = bank_line_to_review(db, decision, snap)
    elif decision.decision_type == "recurrence_attach":
        # L'opération rangée dans une récurrence en ressort, avec son type d'avant ; la détection ne l'y remet plus
        tx = db.query(Transaction).filter(Transaction.id == decision.entity_id).first() if decision.entity_id else None
        if tx and tx.recurrence_id == snap.get("template_id"):
            from app.services.recurrence_links import DETACH_ROLLBACK_USER
            prev = snap.get("previous") or {}
            before_s = snapshot_entity(tx)
            tx.recurrence_id = prev.get("recurrence_id")
            if prev.get("type"):
                tx.type = prev["type"]
            db.flush()
            if tx.recurrence_id is None:
                record_action(db, "transaction", tx.id, "UPDATE", before_s, snapshot_entity(tx), user_name=DETACH_ROLLBACK_USER)
            else:
                record_action(db, "transaction", tx.id, "UPDATE", before_s, snapshot_entity(tx), user_name="Rollback Auto-Pilote (Récurrence)")
    elif decision.decision_type in ("recurrence_promotion", "recurrence_hike"):
        if decision.entity_id:
            tpl = db.query(RecurrenceTemplate).filter(RecurrenceTemplate.id == decision.entity_id).first()
            if tpl:
                if decision.decision_type == "recurrence_promotion":
                    _undo_recurrence_promotion(db, tpl, snap, "Rollback Auto-Pilote (Récurrence)")
                elif decision.decision_type == "recurrence_hike":
                    old_amt = snap.get("old_amount")
                    if old_amt is not None:
                        tpl.amount = float(old_amt)
                        from app.services.recurrence_detector import propagate_recurrence_update
                        propagate_recurrence_update(db, tpl.id)
    elif decision.decision_type in ("budget_suggestion", "budget_creation_suggestion"):
        if decision.entity_id:
            b = db.query(Budget).filter(Budget.id == decision.entity_id).first()
            if b:
                if decision.decision_type == "budget_creation_suggestion":
                    db.delete(b)
                else:
                    cur_amt = snap.get("current_amount")
                    if cur_amt is not None:
                        b.monthly_amount = float(cur_amt)
    elif decision.decision_type == "recurrence_skip" or decision.action == "AUTO_SKIPPED_UNRECONCILED":
        if decision.entity_id:
            tx = db.query(Transaction).filter(Transaction.id == decision.entity_id).first()
            if tx:
                before_s = snapshot_entity(tx)
                tx.is_skipped = False
                if tx.comment == "Auto-sauté (échéance non prélevée)":
                    tx.comment = None
                record_action(
                    db,
                    "transaction",
                    tx.id,
                    "UPDATE",
                    before_s,
                    snapshot_entity(tx),
                    user_name="Rollback Auto-Pilote (Rétablissement échéance)"
                )
    elif decision.decision_type == "recurrence_close" or decision.action == "AUTO_CLOSED_SKIPPED":
        if decision.entity_id:
            tpl = db.query(RecurrenceTemplate).filter(RecurrenceTemplate.id == decision.entity_id).first()
            if tpl:
                before_s = snapshot_entity(tpl)
                tpl.is_closed = False
                record_action(
                    db,
                    "recurrence_template",
                    tpl.id,
                    "UPDATE",
                    before_s,
                    snapshot_entity(tpl),
                    user_name="Rollback Auto-Pilote (Réouverture abonnement)"
                )
    elif decision.decision_type == "budget_recurrence_sync":
        if decision.entity_id:
            b = db.query(Budget).filter(Budget.id == decision.entity_id).first()
            if b:
                old_amt = snap.get("old_amount")
                if old_amt is not None:
                    before_s = snapshot_entity(b)
                    b.monthly_amount = float(old_amt)
                    record_action(
                        db,
                        "budget",
                        b.id,
                        "UPDATE",
                        before_s,
                        snapshot_entity(b),
                        user_name="Rollback Auto-Pilote (Rétablissement montant budget)"
                    )
    elif decision.decision_type == "budget_enrichment_suggestion":
        if decision.entity_id:
            b = db.query(Budget).filter(Budget.id == decision.entity_id).first()
            if b:
                from app.models import BudgetCategory
                new_cat = snap.get("new_category")
                cur_amt = snap.get("current_amount")
                before_s = snapshot_entity(b)
                if new_cat:
                    db.query(BudgetCategory).filter(
                        BudgetCategory.budget_id == b.id,
                        BudgetCategory.category_name == new_cat
                    ).delete()
                if cur_amt is not None:
                    b.monthly_amount = float(cur_amt)
                record_action(
                    db,
                    "budget",
                    b.id,
                    "UPDATE",
                    before_s,
                    snapshot_entity(b),
                    user_name="Rollback Auto-Pilote (Annulation enrichissement budget)"
                )
    elif decision.decision_type == "transfer_link":
        if decision.entity_id:
            tx = db.query(Transaction).filter(Transaction.id == decision.entity_id).first()
            if tx:
                before_s = snapshot_entity(tx)
                orig_snap = snap.get("before") or {}
                from app.services.history_service import restore_state
                # Les deux comptes se séparent : l'opération redevient celle d'avant, la ligne reliée est à revoir
                restore_state(tx, {k: orig_snap[k] for k in _LINKED_TRANSFER_FIELDS if k in orig_snap}, db)
                tx.csv_id = _csv_id_free_for(db, tx.csv_id, tx.id)
                db.flush()
                record_action(
                    db,
                    "transaction",
                    tx.id,
                    "UPDATE",
                    before_s,
                    snapshot_entity(tx),
                    user_name="Rollback Auto-Pilote (Déliement virement)"
                )
                db.flush()
                from app.services.autopilot_followup import bank_line_to_review
                sent_line = bank_line_to_review(db, decision, snap)

    decision.is_undone = True
    decision.undone_at = datetime.now(timezone.utc)
    record_action(db, "autopilot_decision", decision.id, "UPDATE", decision_before, snapshot_entity(decision),
                  user_name="Rollback Auto-Pilote")
    db.commit()
    stats_cache.invalidate(pid)
    if sent_line:
        return {"success": True, "decision_id": decision_id, "line_to_review": sent_line,
                "message": "Décision annulée : la ligne de la banque attend dans les opérations à vérifier."}
    return {"success": True, "decision_id": decision_id, "message": "Décision annulée avec succès."}


@grouped_action
def rollback_autopilot_cycle(db: Session, batch_id: str, profile_id: Optional[str] = None) -> Dict[str, Any]:
    """
    Rollback sémantique complet d'un lot d'ingestion.
    Annule toutes les décisions du lot et reconstitue le lot complet dans le Sas d'attente
    pour que l'utilisateur puisse arbitrer manuellement chaque opération.
    """
    pid = _resolve_profile_id(profile_id)
    decisions = (
        db.query(AutopilotDecisionLog)
        .filter(AutopilotDecisionLog.batch_id == batch_id, AutopilotDecisionLog.is_undone == False)
        .all()
    )
    if not decisions:
        return {
            "success": True,
            "batch_id": batch_id,
            "undone_count": 0,
            "reconstituted_in_sas": False,
            "message": "Aucune décision active à annuler pour ce cycle."
        }

    undone_count = 0
    grouped_txs = {}
    main_conn_id = None

    # Liaisons faites à la main depuis le lot : les défaire d'abord, de la plus récente à la plus ancienne (une liaison
    # plus ancienne remettrait sinon un état que la suivante a changé). Chaque décision retrouve son opération d'origine.
    def _manual_link(dec):
        try:
            return (json.loads(dec.raw_snapshot) if dec.raw_snapshot else {}).get("manual_linked_forecast")
        except Exception:
            return None
    for d in sorted((d for d in decisions if _manual_link(d)), key=lambda d: _manual_link(d).get("linked_at") or "",
                    reverse=True):
        unlink_forecast_decision(db, d.id, profile_id=pid)
        db.refresh(d)

    for d in decisions:
        snap = {}
        if d.raw_snapshot:
            try:
                snap = json.loads(d.raw_snapshot)
            except Exception:
                pass
        decision_before = snapshot_entity(d)

        bank_tx = snap.get("bank_tx")
        acc_id = (bank_tx or {}).get("account_id") or d.account_id  # le compte de la ligne, pas celui du virement
        if d.conn_id is not None and main_conn_id is None:
            main_conn_id = d.conn_id
        # Opération créée par le lot puis supprimée à la main (doublon écarté) : sa ligne ne revient pas dans le Sas
        deleted_by_hand = bool(d.decision_type == "new_entry" and d.entity_id
                               and db.query(Transaction.id).filter(Transaction.id == d.entity_id).first() is None)

        if bank_tx and acc_id and not deleted_by_hand:
            if acc_id not in grouped_txs:
                grouped_txs[acc_id] = []
            grouped_txs[acc_id].append(bank_tx)

        # 1. Annulation sémantique individuelle
        if d.decision_type == "new_entry" and d.entity_id:
            tx = db.query(Transaction).filter(Transaction.id == d.entity_id).first()
            if tx:
                before_s = snapshot_entity(tx)
                db.delete(tx)
                record_action(
                    db, "transaction", d.entity_id, "DELETE", before_s, None,
                    user_name="Rollback Cycle Auto-Pilote"
                )
        elif d.decision_type == "reconciliation" and d.entity_id:
            tx = db.query(Transaction).filter(Transaction.id == d.entity_id).first()
            if tx:
                _unreconcile_from_decision(db, tx, snap, "Rollback Cycle Auto-Pilote (Dépointage)")
        elif d.decision_type == "recurrence_promotion" and d.entity_id:
            tpl = db.query(RecurrenceTemplate).filter(RecurrenceTemplate.id == d.entity_id).first()
            if tpl:
                _undo_recurrence_promotion(db, tpl, snap, "Rollback Cycle Auto-Pilote (Récurrence)")

        d.is_undone = True
        d.undone_at = datetime.now(timezone.utc)
        record_action(db, "autopilot_decision", d.id, "UPDATE", decision_before, snapshot_entity(d),
                      user_name="Rollback Cycle Auto-Pilote")
        undone_count += 1

    # Reconstitution du lot dans le Sas si des données de transactions bancaires ont été retrouvées
    reconstituted = False
    if grouped_txs:
        target_conn = main_conn_id if main_conn_id is not None else CSV_IMPORT_CONN_ID
        preview_data = {
            "batch_id": batch_id,
            "source": "rollback_reconstitution",
            "accounts": [
                {"account_id": aid, "transactions": txs_list}
                for aid, txs_list in grouped_txs.items()
            ]
        }
        save_pending_sync_data(db, target_conn, preview_data, profile_id=pid)
        reconstituted = True

    db.commit()
    stats_cache.invalidate(pid)

    return {
        "success": True,
        "batch_id": batch_id,
        "undone_count": undone_count,
        "reconstituted_in_sas": reconstituted,
        "message": f"Cycle {batch_id} annulé ({undone_count} décisions rétablies, Sas reconstitué: {'oui' if reconstituted else 'non'})."
    }


@grouped_action
def override_autopilot_decision(
    db: Session,
    decision_id: int,
    new_category: Optional[str] = None,
    new_description: Optional[str] = None,
    new_amount: Optional[float] = None,
    new_from_account_id: Optional[int] = None,
    new_to_account_id: Optional[int] = None,
    new_date_operation: Optional[date] = None,
    new_reconciliation_date: Optional[date] = None,
    profile_id: Optional[str] = None
) -> Dict[str, Any]:
    """Modifie une décision prise par l'Auto-Pilote ; les prochaines opérations du même libellé en tiennent compte."""
    pid = _resolve_profile_id(profile_id)
    decision = db.query(AutopilotDecisionLog).filter(AutopilotDecisionLog.id == decision_id).first()
    if not decision:
        raise ValueError(f"Décision #{decision_id} introuvable.")

    if decision.entity_type == "transaction" and decision.entity_id:
        tx = db.query(Transaction).filter(Transaction.id == decision.entity_id).first()
        if not tx:
            raise ValueError(f"Transaction #{decision.entity_id} introuvable.")

        before_snap = snapshot_entity(tx)
        if new_category:
            from app.services.smart_label_service import ensure_category_exists
            ensure_category_exists(db, new_category, tx.type or "expense_var")
            tx.category = new_category.strip()
        if new_description:
            tx.description = new_description.strip()
        if new_amount is not None:
            tx.amount = abs(float(new_amount))
        if new_from_account_id is not None:
            tx.from_account_id = new_from_account_id if new_from_account_id > 0 else None
        if new_to_account_id is not None:
            tx.to_account_id = new_to_account_id if new_to_account_id > 0 else None
        if new_date_operation is not None:
            tx.date_operation = new_date_operation
        if new_reconciliation_date is not None:
            tx.reconciliation_date = new_reconciliation_date
        tx.confidence_score = 100.0  # Correction humaine = certitude 100%

        # Déduire le type selon les comptes si nécessaire
        if tx.from_account_id and tx.to_account_id:
            tx.type = "transfer"
        elif tx.to_account_id and not tx.from_account_id:
            tx.type = "income"
        elif tx.from_account_id and not tx.to_account_id:
            if tx.type not in ("expense_var", "expense_fixed"):
                tx.type = "expense_var"

        after_snap = snapshot_entity(tx)
        record_action(
            db,
            "transaction",
            tx.id,
            "UPDATE",
            before_snap,
            after_snap,
            user_name="Correction Utilisateur (Feed Auto-Pilote)"
        )

        # Enregistrer l'état de correction dans le snapshot de la décision
        snap = {}
        if decision.raw_snapshot:
            try:
                snap = json.loads(decision.raw_snapshot)
            except Exception:
                pass

        orig_category = before_snap.get("category")
        orig_description = before_snap.get("description")
        orig_amount = before_snap.get("amount")

        snap["user_override"] = {
            "is_overridden": True,
            "original_category": orig_category,
            "new_category": tx.category,
            "category_changed": bool(orig_category != tx.category),
            "original_description": orig_description,
            "new_description": tx.description,
            "description_changed": bool(orig_description != tx.description),
            "original_amount": orig_amount,
            "new_amount": tx.amount,
            "amount_changed": bool(orig_amount is not None and abs(float(orig_amount) - float(tx.amount)) > 0.001),
            "original_from_account_id": before_snap.get("from_account_id"),
            "new_from_account_id": tx.from_account_id,
            "original_to_account_id": before_snap.get("to_account_id"),
            "new_to_account_id": tx.to_account_id,
            "original_date_operation": str(before_snap.get("date_operation")),
            "new_date_operation": str(tx.date_operation),
            "original_reconciliation_date": str(before_snap.get("reconciliation_date")),
            "new_reconciliation_date": str(tx.reconciliation_date) if tx.reconciliation_date else None,
            "original_reason": snap.get("decision_reason"),
            "overridden_at": datetime.now(timezone.utc).isoformat()
        }
        decision.raw_snapshot = json.dumps(snap, default=str)

        propagated = 0
        if tx.raw_description and (new_category or new_description):
            try:
                from app.services.review_propagation import propagate_correction
                propagated = propagate_correction(db, tx)
            except Exception as prop_err:
                logger.warning(f"[AutoPilot] Suggestions à vérifier non ajustées : {prop_err}")

        db.commit()
        stats_cache.invalidate(pid)
        return {
            "success": True,
            "decision_id": decision_id,
            "propagated": propagated,
            "message": "Écriture mise à jour."
        }

    return {"success": False, "message": "Type d'entité non modifiable."}


@grouped_action
def link_decision_to_forecast(
    db: Session,
    decision_id: int,
    target_forecast_id: int,
    adjust_amount: bool = True,
    description: Optional[str] = None,
    category: Optional[str] = None,
    amount: Optional[float] = None,
    profile_id: Optional[str] = None
) -> Dict[str, Any]:
    """
    Fusionne une décision Auto-Pilote (création d'écriture ou détection erronée)
    avec une transaction prévisionnelle existante en base.
    Transfère les métadonnées bancaires, ajuste le montant/rapprochement, supprime l'écriture doublon,
    met à jour le journal d'audit et mémorise la règle de classification.
    """
    pid = _resolve_profile_id(profile_id)
    decision = db.query(AutopilotDecisionLog).filter(AutopilotDecisionLog.id == decision_id).first()
    if not decision:
        raise ValueError(f"Décision #{decision_id} introuvable.")
    if decision.entity_type != "transaction" or not decision.entity_id:
        raise ValueError(f"La décision #{decision_id} n'est pas liée à une transaction valide.")

    tx_source = db.query(Transaction).filter(Transaction.id == decision.entity_id).first()
    if not tx_source:
        raise ValueError(f"Transaction source #{decision.entity_id} introuvable.")

    tx_target = db.query(Transaction).filter(Transaction.id == target_forecast_id).first()
    if not tx_target:
        raise ValueError(f"Transaction prévisionnelle cible #{target_forecast_id} introuvable.")
    _refuse_other_side(db, tx_source, tx_target)

    # Si adjust_amount est désactivé et qu'aucun montant personnalisé n'est fourni, conserver le montant cible
    chosen_amount = amount
    if chosen_amount is None:
        chosen_amount = tx_source.amount if adjust_amount else tx_target.amount

    res = link_review_transaction(
        db=db,
        tx_id=tx_source.id,
        target_forecast_id=target_forecast_id,
        description=description,
        category=category,
        amount=chosen_amount,
        adjust_amount=adjust_amount,
        profile_id=pid
    )

    return res


@grouped_action
def unlink_forecast_decision(db: Session, decision_id: int, profile_id: Optional[str] = None) -> Dict[str, Any]:
    """
    Annule la liaison manuelle d'une décision Auto-Pilote avec une prévision :
    - Restaure la transaction prévisionnelle cible à son état initial (dépointée, montant/catégorie d'origine).
    - Rétablit la transaction source d'origine si elle a été supprimée.
    - Restaure la décision AutopilotDecisionLog à son état initial (score d'origine, type d'origine, entity_id d'origine).
    - Met à jour l'historique des actions (ActionHistory).
    """
    from app.models import Transaction, AutopilotDecisionLog, ActionHistory
    from app.services.history_service import restore_state, record_action, snapshot_entity

    pid = _resolve_profile_id(profile_id)
    decision = db.query(AutopilotDecisionLog).filter(AutopilotDecisionLog.id == decision_id).first()
    if not decision:
        raise ValueError(f"Décision #{decision_id} introuvable.")

    snap = {}
    if decision.raw_snapshot:
        try:
            snap = json.loads(decision.raw_snapshot)
        except Exception:
            pass

    manual_link = snap.get("manual_linked_forecast")
    if not manual_link:
        # Basculer sur rollback standard si non lié manuellement
        return rollback_autopilot_decision(db, decision_id, profile_id=pid)

    target_forecast_id = manual_link.get("target_forecast_id")
    original_source_id = manual_link.get("original_source_id")
    forecast_before = manual_link.get("forecast_before") or {}
    source_snapshot = manual_link.get("source_snapshot") or {}
    orig_type = manual_link.get("original_decision_type", "new_entry")
    orig_action = manual_link.get("original_action", "AUTO_COMMIT")
    orig_score = manual_link.get("original_confidence_score", 85.0)

    decision_before = snapshot_entity(decision)

    # 1. Libérer les lignes de la banque des deux opérations avant de les remettre (unicité du csv_id, échange compris)
    tx_target = db.query(Transaction).filter(Transaction.id == target_forecast_id).first() if target_forecast_id else None
    tx_source_live = db.query(Transaction).filter(Transaction.id == original_source_id).first() if original_source_id else None
    target_before_live = snapshot_entity(tx_target) if tx_target else None
    source_before_live = snapshot_entity(tx_source_live) if tx_source_live else None
    for live in (tx_target, tx_source_live):
        if live is not None:
            live.csv_id = None
    db.flush()

    # 2. Rétablir la transaction source
    if original_source_id:
        tx_source = db.query(Transaction).filter(Transaction.id == original_source_id).first()
        if not tx_source and source_snapshot:
            tx_source = Transaction()
            restore_state(tx_source, source_snapshot, db)
            tx_source.id = original_source_id
            _restore_bank_line(db, tx_source, tx_source.csv_id)
            db.add(tx_source)
            db.flush()
            record_action(
                db,
                "transaction",
                tx_source.id,
                "CREATE",
                None,
                snapshot_entity(tx_source),
                user_name="Auto-Pilote (Rétablissement écriture)"
            )
        elif tx_source and source_snapshot:
            before_s = source_before_live
            restore_state(tx_source, source_snapshot, db)
            _restore_bank_line(db, tx_source, tx_source.csv_id)
            db.flush()
            record_action(
                db,
                "transaction",
                tx_source.id,
                "UPDATE",
                before_s,
                snapshot_entity(tx_source),
                user_name="Auto-Pilote (Rétablissement écriture)"
            )

    # 3. Restaurer la prévision cible à son état avant rapprochement
    if tx_target and forecast_before:
        before_current = target_before_live
        restore_state(tx_target, forecast_before, db)
        _restore_bank_line(db, tx_target, tx_target.csv_id)
        record_action(
            db,
            "transaction",
            tx_target.id,
            "UPDATE",
            before_current,
            snapshot_entity(tx_target),
            user_name="Auto-Pilote (Déliement prévision)"
        )
        if forecast_before.get("csv_id") and not tx_target.csv_id and _only_a_bank_line(db, tx_target):
            # Elle n'était que cette ligne de la banque, qu'une autre opération porte désormais : elle compterait deux fois
            record_action(db, "transaction", tx_target.id, "DELETE", snapshot_entity(tx_target), None,
                          user_name="Auto-Pilote (Déliement prévision)")
            db.delete(tx_target)

    # 4. Restaurer la décision AutopilotDecisionLog (sur l'opération qui porte sa ligne, si une autre l'a reprise)
    decision.entity_id = original_source_id
    line_csv = (snap.get("bank_tx") or {}).get("csv_id") or (source_snapshot or {}).get("csv_id")
    if line_csv:
        holder = db.query(Transaction).filter(Transaction.carries_line(line_csv)).first()
        if holder is not None and holder.id != original_source_id:
            decision.entity_id = holder.id
    decision.decision_type = orig_type
    decision.action = orig_action
    decision.confidence_score = orig_score
    snap.pop("manual_linked_forecast", None)
    snap.pop("linked_to_forecast_id", None)
    snap.pop("linked_to_forecast_description", None)
    snap.pop("forecast_description", None)
    # L'instantané « avant/après » de la prévision cible ne vaut plus pour la décision rendue à sa source
    for key, value in (manual_link.get("replaced") or {}).items():
        if value is None:
            snap.pop(key, None)
        else:
            snap[key] = value
    decision.raw_snapshot = json.dumps(snap, default=str)
    record_action(db, "autopilot_decision", decision.id, "UPDATE", decision_before, snapshot_entity(decision),
                  user_name="Auto-Pilote (Déliement prévision)")
    # Décisions de la ligne échangée : elles reviennent avec elle sur la prévision cible
    for other in db.query(AutopilotDecisionLog).filter(
            AutopilotDecisionLog.id.in_(manual_link.get("displaced_decision_ids") or [])).all():
        other_before = snapshot_entity(other)
        other.entity_id = target_forecast_id
        record_action(db, "autopilot_decision", other.id, "UPDATE", other_before, snapshot_entity(other),
                      user_name="Auto-Pilote (Déliement prévision)")

    # 5. Marquer les ActionHistory antérieures de liaison/fusion comme annulées
    act_history = db.query(ActionHistory).filter(
        ActionHistory.entity_type == "transaction",
        ActionHistory.entity_id.in_([target_forecast_id, original_source_id]),
        ActionHistory.user_name.in_(["Auto-Pilote (Liaison prévision)", "Auto-Pilote (Fusion prévision)"]),
        ActionHistory.is_undone == False
    ).all()
    # Liaisons d'avant les groupes d'actions seulement : une liaison groupée reste dans la pile de l'en-tête, Annuler
    # défait d'abord ce déliement puis la liaison, dans l'ordre.
    from app.services.history_service import group_of
    for act in act_history:
        if not group_of(act):
            act.is_undone = True

    db.commit()
    stats_cache.invalidate(pid)

    return {
        "success": True,
        "message": "Opération déliée avec succès et écriture d'origine rétablie."
    }


def unpoint_autopilot_decision(db: Session, decision_id: int, profile_id: Optional[str] = None) -> Dict[str, Any]:
    """Dépointe spécifiquement une transaction auto-rapprochée et restaure son état d'origine."""
    return rollback_autopilot_decision(db, decision_id, profile_id=profile_id)


def mark_autopilot_visited(db: Session) -> str:
    """Met à jour l'horodatage de dernière consultation du Centre de Contrôle Auto-Pilote et acquitte les revues en attente."""
    now_iso = datetime.utcnow().isoformat()
    cfg = db.query(GlobalConfig).filter(GlobalConfig.key == "autopilot_last_visit_at").first()
    if not cfg:
        db.add(GlobalConfig(key="autopilot_last_visit_at", value=now_iso))
    else:
        cfg.value = now_iso

    # Mémoriser les transactions actuellement en attente de revue comme "vues"
    current_review_txs = db.query(Transaction.id).filter(Transaction.needs_review == True).all()
    current_review_ids = [t[0] for t in current_review_txs]
    seen_cfg = db.query(GlobalConfig).filter(GlobalConfig.key == "autopilot_seen_review_tx_ids").first()
    if not seen_cfg:
        db.add(GlobalConfig(key="autopilot_seen_review_tx_ids", value=json.dumps(current_review_ids)))
    else:
        seen_cfg.value = json.dumps(current_review_ids)

    db.commit()
    return now_iso


def get_operations_automations_history(db: Session, limit: int = 5) -> List[Dict[str, Any]]:
    """Retourne l'historique des actions automatiques appliquées aux transactions (rapprochements et nouvelles écritures)."""
    decisions = (
        db.query(AutopilotDecisionLog)
        .filter(
            AutopilotDecisionLog.decision_type.in_(["reconciliation", "new_entry"]),
            AutopilotDecisionLog.action.in_(["AUTO_COMMIT", "AUTO_RECONCILED_DEVIANT"]),
            AutopilotDecisionLog.is_undone == False,
        )
        .order_by(AutopilotDecisionLog.created_at.desc())
        .limit(limit)
        .all()
    )
    results = []
    for d in decisions:
        snap = {}
        if d.raw_snapshot:
            try:
                snap = json.loads(d.raw_snapshot)
            except Exception:
                pass
        bank_tx = snap.get("bank_tx") or {}
        raw_amt = bank_tx.get("raw_amount")
        if raw_amt is None:
            raw_amt = bank_tx.get("amount") or 0.0
        results.append({
            "id": d.id,
            "decision_type": d.decision_type,
            "action": d.action,
            "label": bank_tx.get("description") or bank_tx.get("raw_description") or snap.get("after", {}).get("description") or "Opération bancaire",
            "amount": float(raw_amt),
            "category": bank_tx.get("category") or snap.get("after", {}).get("category") or "—",
            "confidence_score": d.confidence_score,
            "reason": snap.get("decision_reason") or ("deviant_reconciled" if d.action == "AUTO_RECONCILED_DEVIANT" else "high_confidence"),
            "created_at": _utc_iso(d.created_at),
        })
    return results


# Alias pour conformité avec les spécifications de la roadmap
process_incoming_transactions_batch = process_incoming_batch


def find_candidate_forecasts_for_tx(db: Session, tx: Transaction, limit: int = 3,
                                    exclude_ids: Optional[set] = None) -> List[Dict[str, Any]]:
    """Cherche les transactions prévisionnelles non pointées candidates au rapprochement (sauf `exclude_ids` : les
    prévisions dont l'utilisateur a défait la liaison avec cette ligne)."""
    from datetime import timedelta
    from sqlalchemy import or_
    acc_id = tx.from_account_id or tx.to_account_id
    if not acc_id or not tx.date_operation:
        return []

    start_d = tx.date_operation - timedelta(days=tol.REVIEW_DAYS_BEFORE)
    end_d = tx.date_operation + timedelta(days=tol.REVIEW_DAYS_AFTER)

    is_exp = (tx.type != "income")

    query = db.query(Transaction).filter(
        Transaction.id != tx.id,
        Transaction.not_refused_cross_profile(),
        ~Transaction.id.in_(list(exclude_ids or [])),
        Transaction.needs_review == False,
        Transaction.reconciliation_date == None,
        or_(Transaction.is_skipped == False, Transaction.is_skipped == None),
        Transaction.date_operation >= start_d,
        Transaction.date_operation <= end_d,
    )
    if is_exp:
        query = query.filter(Transaction.from_account_id == acc_id)
    else:
        query = query.filter(Transaction.to_account_id == acc_id)

    candidates = query.all()
    results = []
    amt = float(tx.amount or 0.0)
    raw_desc = (tx.raw_description or tx.description or "").lower().strip()
    clean_desc = (tx.description or "").lower().strip()

    # Prévision d'une récurrence déjà vue à la banque : on connaît son libellé bancaire. Un libellé sans aucun mot en
    # commun (« DR SERGEANT » face à « Offre Essentiel ») ne la prend pas sur le seul montant.
    from app.services.smart_label.normalization import normalize_raw_label
    tx_bank_words = set(normalize_raw_label(tx.raw_description or tx.description or "").split())
    # Un nom de ville (« Morvance ») revient chez tous les commerçants du village et dans « Maison Morvance » :
    # il ne rapproche rien
    from app.services.smart_label.places import is_place_token, place_words
    from app.services.reconciliation_engine import (bank_line_variants, generic_merchant_only, known_bank_label_score,
                                                    label_paid_elsewhere, tied_to_other_bank_line)
    from app.services.smart_label.gateway import gateway_of_label
    tx_gateway = gateway_of_label(tx.raw_description or tx.description)
    paid_cache: Dict[str, list] = {}
    places = place_words(db)
    known_labels_cache: Dict[int, List[str]] = {}
    own_csv_ids = bank_line_variants(tx.csv_id)
    bank_words_by_tpl: Dict[int, set] = {}

    def _bank_label_mismatch(cand: Transaction) -> bool:
        if not cand.recurrence_id or not tx_bank_words:
            return False
        if cand.recurrence_id not in bank_words_by_tpl:
            labels = db.query(Transaction.raw_description).filter(
                Transaction.recurrence_id == cand.recurrence_id,
                Transaction.csv_id.isnot(None),
                Transaction.raw_description.isnot(None),
            ).all()
            bank_words_by_tpl[cand.recurrence_id] = {w for (lbl,) in labels for w in normalize_raw_label(lbl).split()}
        known = bank_words_by_tpl[cand.recurrence_id]
        return bool(known) and not (known & tx_bank_words)

    for c in candidates:
        c_amt = float(c.amount or 0.0)
        amt_diff = abs(c_amt - amt)
        date_diff = abs((c.date_operation - tx.date_operation).days)
        c_desc = (c.description or "").lower().strip()

        # Critères de pertinence stricte pour éliminer les faux positifs (ex: Péage 38.90€ vs Assurance 47.94€) :
        # 1. Écart de montant quasi-nul au centime près (ex: opaque PayPal 0.99€ vs iCloud 0.99€, ou 2.73€ vs 2.74€)
        # 2. OU affinité textuelle avérée (sous-chaîne, tokens marchands distinctifs, alias) avec tolérance de montant
        max_amt = max(amt, c_amt)
        rel_diff = (amt_diff / max_amt) if max_amt > 0 else 0.0

        # Montant au centime près (autorise les libellés bancaires opaques comme passerelles PayPal/Stripe)
        has_exact_amount = ((amt_diff <= tol.REVIEW_EXACT_AMOUNT_EPSILON)
                            or (c.recurrence_id is not None and amt_diff <= tol.REVIEW_RECURRENCE_EXACT_AMOUNT_EPSILON))

        # Affinité textuelle (sous-chaîne significative, tokens partagés hors passerelles, ou score sémantique)
        _gateway_noise = {
            'paypal', 'stripe', 'sumup', 'lydia', 'klarna', 'carte', 'cb', 'prlv',
            'prelevement', 'virement', 'vir', 'facture', 'paiement', 'achat', 'retrait'
        }
        cand_tokens = {tok for tok in re.findall(r'\b\w{3,}\b', c_desc)
                       if tok not in _gateway_noise and not is_place_token(tok, places)}
        tx_tokens = {tok for tok in re.findall(r'\b\w{3,}\b', f"{raw_desc} {clean_desc}")
                     if tok not in _gateway_noise and not is_place_token(tok, places)}
        has_token_overlap = bool(cand_tokens and tx_tokens and (cand_tokens & tx_tokens))

        has_substr_match = bool(
            c_desc and len(c_desc) >= 3 and (
                c_desc in raw_desc or c_desc in clean_desc or
                raw_desc in c_desc or clean_desc in c_desc
            )
        )

        has_semantic_match = False
        try:
            from app.services.reconciliation_engine import compute_text_score
            text_sc = compute_text_score(c.description, tx.raw_description or tx.description, candidate_cat=c.category, db=db)
            has_semantic_match = (text_sc >= tol.REVIEW_MIN_TEXT_SCORE)
        except Exception:
            pass

        has_text_affinity = has_substr_match or has_token_overlap or has_semantic_match
        # Déjà débitée sous ce libellé bancaire : la meilleure preuve que c'est le même créancier. Un mot partagé avec
        # le nom de la prévision (« Nord » de la banque dans « Cotisation Compte Banque du Nord-Est ») l'est bien moins.
        has_known_bank_label = known_bank_label_score(db, c.recurrence_id, tx.raw_description or tx.description,
                                                      known_labels_cache) >= 20

        is_valid_candidate = False
        if c.csv_id and str(c.csv_id).startswith("woob_") and c.csv_id not in own_csv_ids:
            # Prévision déjà rattachée à une autre ligne de la banque (débit annoncé) : la proposer la lui retirerait
            continue
        if not has_exact_amount and tied_to_other_bank_line(c, tx.raw_description or tx.description, own_csv_ids, db=db):
            # Prévision déjà rattachée à une autre ligne de la banque, au libellé sans rapport
            continue
        if not has_exact_amount and tx_gateway and rel_diff > tol.REVIEW_MAX_GAP_RATIO:
            # Libellé de passerelle (PayPal) : il a payé tout et n'importe quoi, seul un montant proche désigne la
            # prévision (un paiement de 118,40 € n'est pas l'abonnement à 2,99 € payé par PayPal)
            continue
        # Seul le nom d'une enseigne qui vend de tout est partagé (« Amazon » dans « Livres Amazon ») : il ne désigne
        # pas la prévision, quel que soit le montant. Même garde-fou que le moteur ; un libellé qui a déjà payé cette
        # récurrence reste proposé (libellé connu, testé avant)
        generic_only = generic_merchant_only(c.description, tx.raw_description or tx.description)
        if has_exact_amount and (has_text_affinity or not _bank_label_mismatch(c)) and (
                has_text_affinity or not label_paid_elsewhere(db, c, tx.raw_description or tx.description, paid_cache)):
            # Même montant à quelques centimes près sur le même compte dans la fenêtre temporelle
            is_valid_candidate = True
        elif has_known_bank_label:
            is_valid_candidate = True
        elif has_text_affinity and (rel_diff <= tol.REVIEW_MAX_GAP_RATIO
                                    or (amt_diff <= tol.REVIEW_MAX_GAP_EUROS and not generic_only)):
            # Même marchand/motif identifié avec montant variable ou ajusté. Une enseigne généraliste seule ne vaut
            # que pour un montant proche en proportion : 15,99 € d'achat Amazon n'est pas « Audible » à 9,95 €
            is_valid_candidate = True
        elif has_text_affinity and not generic_only and (c.recurrence_id is not None or has_semantic_match):
            # Récurrence active ou marchand avec alias sémantique avéré (ex: Orange <-> Sosh avec hors-forfait, facture variable)
            is_valid_candidate = True

        if not is_valid_candidate:
            continue

        results.append({
            "id": c.id,
            "description": c.description,
            "amount": c_amt,
            "category": c.category,
            "date_operation": c.date_operation.isoformat() if c.date_operation else None,
            "recurrence_id": c.recurrence_id,
            "amt_diff": amt_diff,
            "rel_diff": rel_diff,
            "date_diff": date_diff,
            "priority": (
                0 if has_exact_amount
                else 1 if has_known_bank_label
                else 2 if (has_text_affinity and (c.recurrence_id is not None or has_semantic_match))
                else 3
            )
        })

    # Écart en proportion : 15 € d'écart sur 8 € ne vaut pas mieux que 7 € d'écart sur 16 €
    results.sort(key=lambda x: (x.get("priority", 3), x["rel_diff"], x["date_diff"]))
    # Une seule échéance par récurrence (la mieux placée) : celles de deux mois voisins prenaient deux des trois places
    seen_recurrences: set = set()
    unique_results = []
    for r in results:
        if r["recurrence_id"] is not None:
            if r["recurrence_id"] in seen_recurrences:
                continue
            seen_recurrences.add(r["recurrence_id"])
        unique_results.append(r)
    return unique_results[:limit]


def _snapshot_has(raw_snapshot: Optional[str], key: str) -> bool:
    try:
        return bool(json.loads(raw_snapshot or "{}").get(key))
    except (ValueError, AttributeError):
        return False


def _reconciled_amounts(raw_snapshot: Optional[str]) -> tuple:
    """(montant bancaire, montant prévu) d'un rapprochement, d'après sa décision. (None, None) si la décision ne le dit pas."""
    try:
        snap = json.loads(raw_snapshot or "{}")
        raw_amount = snap["bank_tx"]["raw_amount"]
        forecast = snap.get("original_amount")
        if forecast is None:
            forecast = snap["before"]["amount"]
        return abs(float(raw_amount)), abs(float(forecast))
    except (ValueError, KeyError, TypeError):
        return None, None


def get_review_queue(db: Session, profile_id: Optional[str] = None) -> List[Dict[str, Any]]:
    """Retourne la liste des transactions nécessitant une revue manuelle (needs_review == True)."""
    from app.models import Transaction, Account, AutopilotDecisionLog
    accounts = {a.id: a for a in db.query(Account).all()}

    txs = (
        db.query(Transaction)
        .filter(Transaction.needs_review == True)
        .order_by(Transaction.date_operation.desc(), Transaction.id.desc())
        .all()
    )

    # Identifier les transactions de revue qui sont DÉJÀ issues d'un rapprochement / liaison
    # (ex: LINKED_COMING_PENDING_REVIEW, AUTO_COMMIT_PENDING_REVIEW) pour ne pas leur suggérer
    # d'autres prévisions sans rapport (ex: Free Fibre alors que la dépense est déjà On Point Sample).
    recon_entity_ids = set()
    if txs:
        tx_ids = [t.id for t in txs]
        recon_decs = db.query(AutopilotDecisionLog.entity_id).filter(
            AutopilotDecisionLog.entity_id.in_(tx_ids),
            AutopilotDecisionLog.decision_type == "reconciliation",
            AutopilotDecisionLog.is_undone == False
        ).all()
        recon_entity_ids = {r[0] for r in recon_decs}

    # Montants du rapprochement : ceux de la ligne bancaire et de la prévision, qui peuvent différer
    amounts_by_tx = {}
    # Liaison à une prévision qu'on peut défaire depuis la liste (« Délier ») : id de la décision, liaison manuelle ou non
    unlink_by_tx = {}
    if recon_entity_ids:
        recon_logs = db.query(AutopilotDecisionLog).filter(
            AutopilotDecisionLog.entity_id.in_(recon_entity_ids),
            AutopilotDecisionLog.decision_type == "reconciliation",
            AutopilotDecisionLog.is_undone == False
        ).order_by(AutopilotDecisionLog.id).all()
        for log in recon_logs:
            amounts_by_tx[log.entity_id] = _reconciled_amounts(log.raw_snapshot)
            manual = log.action == "LINKED_MANUAL" or _snapshot_has(log.raw_snapshot, "manual_linked_forecast")
            if manual or log.action in ("LINKED_COMING", "LINKED_COMING_PENDING_REVIEW"):
                unlink_by_tx[log.entity_id] = (log.id, manual)
            else:
                unlink_by_tx.pop(log.entity_id, None)

    ai_pending = set()
    if txs:
        try:
            from app.database import profile_id_for_session
            from app.services.bank_sync.label_refine import ai_pending_tx_ids
            ai_pending = ai_pending_tx_ids(db, profile_id or profile_id_for_session(db) or "default")
        except Exception as e:
            logger.debug(f"[AutoPilot] Opérations en cours d'analyse IA non lues : {e}")

    from app.services.autopilot_followup import undone_forecast_ids_by_line
    refused = undone_forecast_ids_by_line(db, [t.csv_id for t in txs])

    from app.services.similar_operations import key_of
    from app.services.smart_label.places import place_words
    places = place_words(db)

    results = []
    for t in txs:
        acc_id = t.from_account_id or t.to_account_id
        acc = accounts.get(acc_id)
        bank_amount, forecast_amount = amounts_by_tx.get(t.id, (None, None))
        # Ne chercher des prévisions candidates QUE si la transaction n'est pas déjà liée à une prévision existante
        candidates = []
        if t.id not in recon_entity_ids:
            candidates = find_candidate_forecasts_for_tx(db, t, limit=3, exclude_ids=refused.get(t.csv_id))
        results.append({
            "id": t.id,
            "date_operation": t.date_operation,
            "raw_description": t.raw_description or t.description,
            "description": t.description,
            "amount": t.amount,
            "bank_amount": bank_amount,
            "forecast_amount": forecast_amount,
            "unlink_decision_id": unlink_by_tx.get(t.id, (None, False))[0],
            "unlink_manual": unlink_by_tx.get(t.id, (None, False))[1],
            "type": t.type,
            "category": t.category,
            "account_id": acc_id,
            "account_name": acc.name if acc else None,
            "account_color": acc.color if acc else None,
            "confidence_score": t.confidence_score,
            "created_at": t.created_at.isoformat() if t.created_at else None,
            "candidate_forecasts": candidates,
            "ai_pending": t.id in ai_pending,
            # Une opération à relier à une prévision garde sa propre ligne
            "similar_key": None if candidates or t.id in unlink_by_tx or t.reconciliation_date is None
            else key_of(t, places),
        })
    return results


def planned_forecast_state(db: Session, tx: Transaction) -> Optional[Dict[str, Any]]:
    """Montant (et commentaire) d'une prévision avant que la première ligne de la banque ne lui donne le sien, d'après
    l'historique des actions ; à défaut, le montant de sa récurrence. None si rien ne permet de le savoir."""
    from app.models import ActionHistory, RecurrenceTemplate
    rows = db.query(ActionHistory).filter(
        ActionHistory.entity_type == "transaction", ActionHistory.entity_id == tx.id
    ).order_by(ActionHistory.id.asc()).all()
    for h in rows:
        try:
            prev = json.loads(h.previous_state or "null") or {}
            new = json.loads(h.new_state or "null") or {}
        except (ValueError, TypeError):
            continue
        if (str(new.get("csv_id") or "").startswith("woob_") and not str(prev.get("csv_id") or "").startswith("woob_")
                and prev.get("amount")):
            return {"amount": float(prev["amount"]), "comment": prev.get("comment"), "csv_id": prev.get("csv_id")}
    tpl = db.query(RecurrenceTemplate).filter(RecurrenceTemplate.id == tx.recurrence_id).first() if tx.recurrence_id else None
    if tpl and tpl.amount:
        return {"amount": abs(float(tpl.amount)), "comment": None, "csv_id": None}
    return None


def _is_credit(tx: Transaction) -> bool:
    return tx.type == "income" or tx.from_account_id is None


def _same_side(tx: Transaction):
    """Filtre : opérations qui touchent le compte de `tx` dans le même sens (débit avec débit, crédit avec crédit)."""
    from sqlalchemy import and_, or_
    if _is_credit(tx):
        account = tx.to_account_id or tx.from_account_id
        return or_(Transaction.to_account_id == account, and_(Transaction.type == "income", Transaction.from_account_id == account))
    return and_(Transaction.from_account_id == tx.from_account_id, Transaction.type != "income")


def _refuse_other_side(db: Session, tx: Transaction, target: Transaction) -> None:
    """Une ligne de la banque reliée à une opération d'un autre compte ou de l'autre sens y déplacerait son argent."""
    if (tx.from_account_id or tx.to_account_id) and not db.query(Transaction.id).filter(
            Transaction.id == target.id, _same_side(tx)).first():
        raise ValueError("Ces deux opérations ne concernent pas le même compte dans le même sens : elles ne peuvent pas être liées.")


def list_link_candidates(db: Session, tx_id: int, search: Optional[str] = None, limit: int = 100) -> List[Dict[str, Any]]:
    """Opérations non pointées auxquelles lier une ligne de la banque, les plus proches en date d'abord.
    Une prévision qui porte déjà une ligne de la banque affiche le montant de cette ligne : on donne aussi son montant
    prévu, pour qu'elle reste reconnaissable. Les prévisions sautées ne sont pas proposées."""
    import unicodedata
    from sqlalchemy import and_, func, or_
    from app.services.bank_sync.pending_store import announcement_gone
    tx = db.query(Transaction).filter(Transaction.id == tx_id).first()
    if not tx:
        raise ValueError(f"Opération #{tx_id} introuvable.")
    acc_id = tx.from_account_id or tx.to_account_id
    query = db.query(Transaction).filter(
        Transaction.id != tx.id,
        Transaction.reconciliation_date == None,
        or_(Transaction.is_skipped == False, Transaction.is_skipped == None),
        Transaction.counted_cross_profile(),
    )
    if acc_id:
        query = query.filter(_same_side(tx))
    if search and search.strip():
        text = "".join(c for c in unicodedata.normalize("NFD", search.strip()) if unicodedata.category(c) != "Mn").lower()
        pattern = f"%{text}%"
        conditions = [func.unaccent(Transaction.description).like(pattern), func.unaccent(Transaction.category).like(pattern)]
        try:
            value = float(search.strip().replace(",", "."))
            conditions.append(and_(Transaction.amount >= value - 0.05, Transaction.amount <= value + 0.05))
        except ValueError:
            pass
        query = query.filter(or_(*conditions))
    candidates = query.all()
    ref = tx.date_operation or date.today()
    candidates.sort(key=lambda c: (abs(((c.date_operation or ref) - ref).days), c.date_operation or ref, c.id))
    out = []
    for c in candidates[:limit]:
        holds_bank_line = bool(c.csv_id and str(c.csv_id).startswith("woob_")) and not (
            tx.reconciliation_date and announcement_gone(db, c))
        planned = planned_forecast_state(db, c) if (holds_bank_line and c.recurrence_id) else None
        out.append({
            "id": c.id,
            "description": c.description,
            "amount": c.amount,
            "planned_amount": planned["amount"] if planned else None,
            "holds_bank_line": holds_bank_line,
            "category": c.category,
            "date_operation": c.date_operation.isoformat() if c.date_operation else None,
            "recurrence_id": c.recurrence_id,
        })
    return out


@grouped_action
def link_review_transaction(
    db: Session,
    tx_id: int,
    target_forecast_id: int,
    description: Optional[str] = None,
    category: Optional[str] = None,
    amount: Optional[float] = None,
    adjust_amount: bool = True,
    profile_id: Optional[str] = None
) -> Dict[str, Any]:
    """
    Fusionne et lie une transaction de revue avec une prévision comptable existante.
    Transfère les métadonnées bancaires sur la prévision, supprime la transaction de revue redondante,
    et mémorise la règle de correspondance.
    """
    from app.models import Transaction, AutopilotDecisionLog, bank_line_account
    from app.services.history_service import record_action, snapshot_entity
    from app.services.smart_label_service import ensure_category_exists

    pid = _resolve_profile_id(profile_id)

    tx_review = db.query(Transaction).filter(Transaction.id == tx_id).first()
    if not tx_review:
        raise ValueError(f"Transaction de revue #{tx_id} introuvable.")

    tx_forecast = db.query(Transaction).filter(Transaction.id == target_forecast_id).first()
    if not tx_forecast:
        raise ValueError(f"Transaction prévisionnelle #{target_forecast_id} introuvable.")
    _refuse_other_side(db, tx_review, tx_forecast)

    before_snap_forecast = snapshot_entity(tx_forecast)
    before_snap_review = snapshot_entity(tx_review)

    bank_csv_id = tx_review.csv_id
    if tx_review.mirror_csv_id and (tx_forecast.from_account_id is None or tx_forecast.to_account_id is None):
        # Virement relié à une prévision d'un seul compte : elle prend la ligne de ce compte, l'autre est rendue
        own = tx_forecast.from_account_id or tx_forecast.to_account_id
        bank_csv_id = next((line for line in (tx_review.csv_id, tx_review.mirror_csv_id)
                            if bank_line_account(db, line) == own), bank_csv_id)
    bank_raw_lbl = tx_review.raw_description or tx_review.description
    if amount is not None and amount > 0:
        final_amount = amount
    elif not adjust_amount:
        final_amount = tx_forecast.amount
    else:
        final_amount = tx_review.amount
    final_desc = description.strip() if (description and description.strip()) else tx_forecast.description
    final_cat = category.strip() if (category and category.strip()) else tx_forecast.category

    # La prévision cible porte déjà une autre ligne de la banque : cette ligne passe sur l'opération de départ
    # (échange). Sinon elle ne serait plus portée par personne jusqu'au relevé suivant, qui la rattacherait au hasard.
    displaced = None
    displaced_dlogs = []
    from app.services.bank_sync.pending_store import announcement_gone
    if tx_forecast.csv_id != bank_csv_id and tx_review.reconciliation_date and announcement_gone(db, tx_forecast, pid):
        # Empreinte de carte que la banque n'annonce plus : le débit réel la remplace, il n'y a plus rien à échanger
        tx_forecast.csv_id = None
    elif tx_forecast.csv_id and str(tx_forecast.csv_id).startswith(("woob_", "csv_")) and tx_forecast.csv_id != bank_csv_id \
            and tx_forecast.id != tx_review.id:
        displaced = {
            "csv_id": tx_forecast.csv_id, "amount": tx_forecast.amount, "raw_description": tx_forecast.raw_description,
            "reconciliation_date": tx_forecast.reconciliation_date,
        }
        if tx_review.from_account_id is not None and tx_review.to_account_id is not None \
                and None in (tx_forecast.from_account_id, tx_forecast.to_account_id):
            # Un virement entre deux comptes qui reçoit la ligne d'une opération d'un seul compte la suit sur ce compte :
            # resté virement, il compterait cette ligne une seconde fois sur l'autre compte, où la banque n'a rien
            displaced["side"] = (tx_forecast.from_account_id, tx_forecast.to_account_id, tx_forecast.type, tx_forecast.category)
        displaced_dlogs = db.query(AutopilotDecisionLog).filter(
            AutopilotDecisionLog.entity_type == "transaction",
            AutopilotDecisionLog.entity_id == tx_forecast.id,
            AutopilotDecisionLog.is_undone == False,
        ).all()
        tx_forecast.csv_id = None
    forecast_planned = planned_forecast_state(db, tx_forecast) if (displaced and tx_forecast.recurrence_id) else None

    # Libérer le csv_id sur la transaction de revue avant de l'assigner à la prévision
    tx_review.csv_id = None
    db.flush()

    if final_desc:
        tx_forecast.description = final_desc
    if final_cat:
        ensure_category_exists(db, final_cat, tx_forecast.type)
        tx_forecast.category = final_cat
    orig_amt = forecast_planned["amount"] if forecast_planned else tx_forecast.amount
    if final_amount is not None and final_amount > 0:
        tx_forecast.amount = final_amount
        if orig_amt is not None and abs(orig_amt - final_amount) > 0.005:
            tx_forecast.comment = f"Auto-ajusté : {orig_amt:.2f} € → {final_amount:.2f} €"
        elif forecast_planned:
            tx_forecast.comment = forecast_planned.get("comment")

    tx_forecast.raw_description = bank_raw_lbl
    if bank_csv_id:
        tx_forecast.csv_id = bank_csv_id
    # Virement entre deux comptes : sa seconde ligne suit la première
    whole = tx_forecast.from_account_id is not None and tx_forecast.to_account_id is not None
    tx_forecast.mirror_csv_id, tx_review.mirror_csv_id = (tx_review.mirror_csv_id if whole else None), None
    tx_forecast.needs_review = False
    tx_forecast.confidence_score = 100.0  # Validation / liaison humaine = 100%

    is_coming = bool(bank_csv_id and str(bank_csv_id).startswith("woob_coming_"))
    tx_forecast.seen_by_bank(not is_coming)
    if not is_coming:
        tx_forecast.reconciliation_date = tx_review.reconciliation_date or tx_forecast.date_operation or date.today()
    elif displaced:
        tx_forecast.reconciliation_date = None

    if tx_review.recurrence_id is not None:
        # Il s'agit d'une prévision récurrente légitime qui avait été associée à tort
        # ou présentée en revue : on ne la supprime pas, on réinitialise ses métadonnées bancaires
        tx_review.raw_description = None
        # Elle redevient une prévision : son montant prévu, pas celui de la ligne de la banque qu'elle portait
        planned = planned_forecast_state(db, tx_review)
        if planned:
            tx_review.amount = planned["amount"]
            tx_review.comment = planned.get("comment")
        orig_csv = (planned or {}).get("csv_id")
        if not orig_csv:
            orig_csv = before_snap_review.get("csv_id") if before_snap_review else None
        if orig_csv and orig_csv != bank_csv_id and not str(orig_csv).startswith("woob_"):
            tx_review.csv_id = _csv_id_free_for(db, orig_csv, tx_review.id)
        else:
            tx_review.csv_id = None
        tx_review.reconciliation_date = None
        tx_review.needs_review = False
        tx_review.confidence_score = None
        if displaced:
            # Elle prend la ligne que portait la prévision cible
            tx_review.csv_id = displaced["csv_id"]
            tx_review.raw_description = displaced["raw_description"]
            tx_review.reconciliation_date = displaced["reconciliation_date"]
            if displaced.get("side"):
                tx_review.from_account_id, tx_review.to_account_id, tx_review.type, tx_review.category = displaced["side"]
            planned_amt = tx_review.amount
            tx_review.amount = displaced["amount"]
            if planned_amt is not None and abs(planned_amt - displaced["amount"]) > 0.005:
                tx_review.comment = f"Auto-ajusté : {planned_amt:.2f} € → {displaced['amount']:.2f} €"
        record_action(
            db,
            "transaction",
            tx_review.id,
            "UPDATE",
            before_snap_review,
            snapshot_entity(tx_review),
            user_name="Auto-Pilote (Échange de ligne)" if displaced else "Auto-Pilote (Déliement prévision récurrente)"
        )
    elif displaced:
        # L'opération à vérifier devient la ligne déplacée, à vérifier à son tour
        if (tx_review.raw_description or "") != (displaced["raw_description"] or ""):
            tx_review.description = displaced["raw_description"] or tx_review.description
        tx_review.csv_id = displaced["csv_id"]
        tx_review.raw_description = displaced["raw_description"]
        tx_review.amount = displaced["amount"]
        tx_review.reconciliation_date = displaced["reconciliation_date"]
        if displaced.get("side"):
            tx_review.from_account_id, tx_review.to_account_id, tx_review.type, tx_review.category = displaced["side"]
        tx_review.needs_review = True
        record_action(db, "transaction", tx_review.id, "UPDATE", before_snap_review, snapshot_entity(tx_review),
                      user_name="Auto-Pilote (Échange de ligne)")
    else:
        # Supprimer la transaction temporaire de revue (import bancaire orphelin)
        db.delete(tx_review)
        record_action(
            db,
            "transaction",
            tx_review.id,
            "DELETE",
            before_snap_review,
            None,
            user_name="Auto-Pilote (Fusion prévision)"
        )

    record_action(
        db,
        "transaction",
        tx_forecast.id,
        "UPDATE",
        before_snap_forecast,
        snapshot_entity(tx_forecast),
        user_name="Auto-Pilote (Liaison prévision)"
    )

    dlogs = db.query(AutopilotDecisionLog).filter(
        AutopilotDecisionLog.entity_type == "transaction",
        AutopilotDecisionLog.entity_id == tx_review.id,
        AutopilotDecisionLog.is_undone == False
    ).order_by(AutopilotDecisionLog.id.desc()).all()
    if not dlogs:
        dlogs = db.query(AutopilotDecisionLog).filter(
            AutopilotDecisionLog.entity_type == "transaction",
            AutopilotDecisionLog.entity_id == tx_review.id
        ).order_by(AutopilotDecisionLog.id.desc()).limit(1).all()

    for dlog in dlogs:
        dlog_before = snapshot_entity(dlog)
        orig_score = dlog.confidence_score
        orig_type = dlog.decision_type
        orig_action = dlog.action

        dlog.entity_id = tx_forecast.id
        dlog.decision_type = "reconciliation"
        dlog.action = "LINKED_COMING" if tx_forecast.reconciliation_date is None else "LINKED_MANUAL"
        dlog.confidence_score = orig_score  # Conserver le score natif calculé par le moteur IA !

        existing_snap = {}
        if dlog.raw_snapshot:
            try:
                existing_snap = json.loads(dlog.raw_snapshot)
            except Exception:
                pass

        existing_snap["manual_linked_forecast"] = {
            # Ce que la liaison remplace dans la décision, remis tel quel si elle est défaite
            "replaced": {k: existing_snap.get(k) for k in _LINK_REPLACED_KEYS},
            "original_source_id": tx_review.id,
            "original_decision_type": orig_type,
            "original_action": orig_action,
            "original_confidence_score": orig_score,
            "target_forecast_id": tx_forecast.id,
            "target_description": tx_forecast.description,
            "source_snapshot": before_snap_review,
            "forecast_before": before_snap_forecast,
            "forecast_after": snapshot_entity(tx_forecast),
            "adjust_amount": adjust_amount,
            "displaced_decision_ids": [x.id for x in displaced_dlogs],
            "linked_at": datetime.now(timezone.utc).isoformat()
        }
        existing_snap["linked_to_forecast_id"] = tx_forecast.id
        existing_snap["linked_to_forecast_description"] = tx_forecast.description
        existing_snap["forecast_description"] = tx_forecast.description
        existing_snap["decision_reason"] = "linked_forecast"
        existing_snap["before"] = before_snap_forecast
        existing_snap["after"] = snapshot_entity(tx_forecast)
        existing_snap["actual_amount"] = final_amount
        existing_snap["original_amount"] = orig_amt
        existing_snap["is_amount_deviant"] = abs((orig_amt or 0) - (final_amount or 0)) > 0.005

        # Conserver et enrichir l'historique d'override utilisateur
        uo = existing_snap.get("user_override") or {}
        uo["is_overridden"] = True
        uo["linked_to_forecast"] = tx_forecast.description
        uo["original_category"] = uo.get("original_category") or before_snap_review.get("category")
        uo["current_category"] = tx_forecast.category
        uo["category_changed"] = bool(uo.get("original_category") and tx_forecast.category and uo["original_category"].strip() != tx_forecast.category.strip())
        uo["original_description"] = uo.get("original_description") or before_snap_review.get("description")
        uo["current_description"] = tx_forecast.description
        uo["description_changed"] = bool(uo.get("original_description") and tx_forecast.description and uo["original_description"].strip() != tx_forecast.description.strip())
        uo["original_amount"] = uo.get("original_amount") or before_snap_review.get("amount")
        uo["current_amount"] = tx_forecast.amount
        uo["amount_changed"] = bool(uo.get("original_amount") is not None and abs(float(uo["original_amount"]) - float(tx_forecast.amount)) > 0.005)
        uo["overridden_at"] = datetime.now(timezone.utc).isoformat()
        existing_snap["user_override"] = uo

        dlog.raw_snapshot = json.dumps(existing_snap, default=str)
        record_action(db, "autopilot_decision", dlog.id, "UPDATE", dlog_before, snapshot_entity(dlog),
                      user_name="Auto-Pilote (Liaison prévision)")

    # Les décisions de la ligne déplacée suivent cette ligne sur l'opération de départ
    for dlog in displaced_dlogs:
        dlog_before = snapshot_entity(dlog)
        dlog.entity_id = tx_review.id
        record_action(db, "autopilot_decision", dlog.id, "UPDATE", dlog_before, snapshot_entity(dlog),
                      user_name="Auto-Pilote (Échange de ligne)")

    db.commit()
    stats_cache.invalidate(pid)

    return {
        "success": True,
        "id": tx_forecast.id,
        "merged_into_id": tx_forecast.id,
        "message": f"Opération liée avec succès à la prévision '{tx_forecast.description}'."
    }


@grouped_action
def validate_review_transaction(
    db: Session,
    tx_id: int,
    force_keep_current: bool = True,
    profile_id: Optional[str] = None
) -> Dict[str, Any]:
    """Acquitte une transaction en attente de revue (needs_review = False)."""
    from app.models import Transaction, AutopilotDecisionLog
    from app.services.history_service import record_action, snapshot_entity

    tx = db.query(Transaction).filter(Transaction.id == tx_id).first()
    if not tx:
        raise ValueError(f"Transaction #{tx_id} introuvable.")

    # Si l'utilisateur n'impose pas explicitement de conserver l'opération telle quelle,
    # vérifier si une prévision récurrente évidente existe sur la même date/montant pour la lier.
    if not force_keep_current:
        cands = find_candidate_forecasts_for_tx(db, tx, limit=1)
        if (cands and cands[0]["recurrence_id"] is not None
                and cands[0]["amt_diff"] <= tol.REVIEW_EXACT_AMOUNT_EPSILON):
            return link_review_transaction(
                db,
                tx_id=tx_id,
                target_forecast_id=cands[0]["id"],
                description=cands[0]["description"],
                category=cands[0]["category"],
                profile_id=profile_id
            )

    before_snap = snapshot_entity(tx)
    # Prélèvement annoncé relié à une prévision d'un autre montant : l'Auto-Pilote gardait le montant prévu en
    # attendant le débit. Valider, c'est accepter l'annonce : le montant de la banque s'applique tout de suite.
    if tx.csv_id and str(tx.csv_id).startswith("woob_coming_"):
        link_log = db.query(AutopilotDecisionLog).filter(
            AutopilotDecisionLog.entity_id == tx.id,
            AutopilotDecisionLog.decision_type == "reconciliation",
            AutopilotDecisionLog.is_undone == False
        ).order_by(AutopilotDecisionLog.id.desc()).first()
        bank_amount, _ = _reconciled_amounts(link_log.raw_snapshot) if link_log else (None, None)
        if bank_amount is not None and abs(bank_amount - abs(tx.amount or 0.0)) >= 0.005:
            planned = abs(tx.amount or 0.0)
            tx.amount = round(bank_amount, 2)
            if not tx.comment:
                tx.comment = f"Auto-ajusté : {planned:.2f} € → {tx.amount:.2f} €"
    tx.needs_review = False
    tx.confidence_score = 100.0  # Validation humaine = certitude 100%
    if tx.reconciliation_date is None and not (tx.csv_id and str(tx.csv_id).startswith("woob_coming_")):
        tx.reconciliation_date = tx.date_operation or date.today()
    db.flush()
    after_snap = snapshot_entity(tx)

    # Mettre à jour la décision Auto-Pilote associée si présente
    dlogs = db.query(AutopilotDecisionLog).filter(
        AutopilotDecisionLog.entity_type == "transaction",
        AutopilotDecisionLog.entity_id == tx.id,
        AutopilotDecisionLog.is_undone == False,
        AutopilotDecisionLog.action.in_(list(_VALIDATED_ACTION))
    ).order_by(AutopilotDecisionLog.id.desc()).all()
    for dlog in dlogs:
        dlog.action = _VALIDATED_ACTION[dlog.action]
        dlog.confidence_score = 100.0

    record_action(
        db,
        "transaction",
        tx.id,
        "UPDATE",
        before_snap,
        after_snap,
        user_name="Auto-Pilote (Revue validée)"
    )
    db.commit()
    return {"success": True, "id": tx.id}


def mark_decisions_corrected(db: Session, tx: Transaction, before_snap: Dict[str, Any]) -> None:
    """Le journal de l'Auto-Pilote retient que l'utilisateur a corrigé `tx`, et ce qu'elle était avant."""
    dlogs = db.query(AutopilotDecisionLog).filter(
        AutopilotDecisionLog.entity_type == "transaction",
        AutopilotDecisionLog.entity_id == tx.id,
        AutopilotDecisionLog.is_undone == False,
        AutopilotDecisionLog.action.in_(list(_VALIDATED_ACTION))
    ).order_by(AutopilotDecisionLog.id.desc()).all()
    for dlog in dlogs:
        dlog.action = _VALIDATED_ACTION[dlog.action]
        dlog.confidence_score = 100.0
        dlog_snap = {}
        if dlog.raw_snapshot:
            try:
                dlog_snap = json.loads(dlog.raw_snapshot)
            except Exception:
                pass
        orig_cat = before_snap.get("category")
        orig_desc = before_snap.get("description")
        orig_amt = before_snap.get("amount")
        dlog_snap["user_override"] = {
            "is_overridden": True,
            "original_category": orig_cat,
            "new_category": tx.category,
            "category_changed": bool(orig_cat != tx.category),
            "original_description": orig_desc,
            "new_description": tx.description,
            "description_changed": bool(orig_desc != tx.description),
            "original_amount": orig_amt,
            "new_amount": tx.amount,
            "amount_changed": bool(orig_amt is not None and abs(float(orig_amt) - float(tx.amount)) > 0.001),
            "original_reason": dlog_snap.get("decision_reason"),
            "overridden_at": datetime.utcnow().isoformat()
        }
        dlog.raw_snapshot = json.dumps(dlog_snap)


@grouped_action
def update_review_transaction(
    db: Session,
    tx_id: int,
    description: Optional[str] = None,
    category: Optional[str] = None,
    amount: Optional[float] = None,
    target_forecast_id: Optional[int] = None,
    profile_id: Optional[str] = None
) -> Dict[str, Any]:
    """Corrige une transaction en attente de revue et lève le drapeau needs_review."""
    if target_forecast_id:
        return link_review_transaction(
            db,
            tx_id=tx_id,
            target_forecast_id=target_forecast_id,
            description=description,
            category=category,
            amount=amount,
            profile_id=profile_id
        )

    from app.models import Transaction
    from app.services.history_service import record_action, snapshot_entity
    from app.services.smart_label_service import ensure_category_exists

    tx = db.query(Transaction).filter(Transaction.id == tx_id).first()
    if not tx:
        raise ValueError(f"Transaction #{tx_id} introuvable.")

    # Détection automatique de fusion si le nouveau nom correspond à une prévision orpheline
    if description and description.strip():
        cands = find_candidate_forecasts_for_tx(db, tx, limit=1)
        if cands and cands[0]["description"].strip().lower() == description.strip().lower():
            return link_review_transaction(
                db,
                tx_id=tx_id,
                target_forecast_id=cands[0]["id"],
                description=description,
                category=category,
                amount=amount,
                profile_id=profile_id
            )

    before_snap = snapshot_entity(tx)

    if description is not None and description.strip():
        tx.description = description.strip()
    if amount is not None and amount > 0:
        tx.amount = amount
    if category is not None and category.strip():
        cleaned_cat = category.strip()
        ensure_category_exists(db, cleaned_cat, tx.type)
        tx.category = cleaned_cat

    tx.needs_review = False
    tx.confidence_score = 100.0  # Validation / correction humaine = certitude 100%
    if tx.reconciliation_date is None and not (tx.csv_id and str(tx.csv_id).startswith("woob_coming_")):
        tx.reconciliation_date = tx.date_operation or date.today()
    db.flush()
    after_snap = snapshot_entity(tx)

    mark_decisions_corrected(db, tx, before_snap)

    record_action(
        db,
        "transaction",
        tx.id,
        "UPDATE",
        before_snap,
        after_snap,
        user_name="Auto-Pilote (Revue modifiée)"
    )
    propagated = 0
    if tx.raw_description:
        try:
            from app.services.review_propagation import propagate_correction
            propagated = propagate_correction(db, tx)
        except Exception as prop_err:
            logger.warning(f"[AutoPilot] Suggestions à vérifier non ajustées : {prop_err}")
    db.commit()
    return {"success": True, "id": tx.id, "propagated": propagated}


def preview_threshold_impact(db: Session, simulated_threshold: float) -> Dict[str, Any]:
    """Simule l'impact d'un changement de seuil sur les transactions ayant un score de confiance."""
    from app.models import Transaction
    current_threshold = get_auto_reconcile_threshold(db)

    txs = db.query(Transaction).filter(
        Transaction.confidence_score.isnot(None),
        Transaction.reconciliation_date.is_(None)
    ).all()

    becoming_reliable = []
    becoming_review = []

    for t in txs:
        score = t.confidence_score or 0.0
        # Les opérations validées manuellement (score >= 100%) ne basculent jamais en revue
        if score >= 100.0:
            continue
        if t.needs_review and score >= simulated_threshold:
            becoming_reliable.append({
                "id": t.id,
                "description": t.description,
                "category": t.category,
                "amount": t.amount,
                "confidence_score": score
            })
        elif not t.needs_review and score < simulated_threshold:
            becoming_review.append({
                "id": t.id,
                "description": t.description,
                "category": t.category,
                "amount": t.amount,
                "confidence_score": score
            })

    return {
        "current_threshold": current_threshold,
        "simulated_threshold": simulated_threshold,
        "becoming_reliable_count": len(becoming_reliable),
        "becoming_review_count": len(becoming_review),
        "becoming_reliable_samples": becoming_reliable[:5],
        "becoming_review_samples": becoming_review[:5]
    }


def get_transaction_autopilot_decision(db: Session, tx_id: int) -> Dict[str, Any]:
    """
    Vérifie si une transaction est issue ou liée à une décision Auto-Pilote.
    Recherche en priorité une décision active (non annulée), ou les métadonnées de l'opération.
    """
    from app.models import Transaction, AutopilotDecisionLog
    import json

    dlog = (
        db.query(AutopilotDecisionLog)
        .filter(
            AutopilotDecisionLog.entity_type == "transaction",
            AutopilotDecisionLog.entity_id == tx_id,
            AutopilotDecisionLog.is_undone == False,
        )
        .order_by(AutopilotDecisionLog.id.desc())
        .first()
    )
    if not dlog:
        dlog = (
            db.query(AutopilotDecisionLog)
            .filter(
                AutopilotDecisionLog.entity_type == "transaction",
                AutopilotDecisionLog.entity_id == tx_id,
            )
            .order_by(AutopilotDecisionLog.id.desc())
            .first()
        )

    tx = db.query(Transaction).filter(Transaction.id == tx_id).first()
    if not tx:
        return {"has_decision": False}

    is_ap_tx = bool(
        dlog
        or tx.needs_review
        or (tx.confidence_score is not None and tx.confidence_score > 0)
        or (tx.csv_id and str(tx.csv_id).startswith("woob_"))
    )

    if not is_ap_tx:
        return {"has_decision": False}

    snap = {}
    if dlog and dlog.raw_snapshot:
        try:
            snap = json.loads(dlog.raw_snapshot)
        except Exception:
            pass

    return {
        "has_decision": True,
        "decision_id": dlog.id if dlog else None,
        "batch_id": dlog.batch_id if dlog else None,
        "decision_type": dlog.decision_type if dlog else ("reconciliation" if tx.reconciliation_date else "new_entry"),
        "action": dlog.action if dlog else ("AUTO_COMMIT" if not tx.needs_review else "AUTO_COMMIT_PENDING_REVIEW"),
        "confidence_score": (dlog.confidence_score if dlog else None) or tx.confidence_score,
        "inferred_type": snap.get("inferred_type") or snap.get("type") or tx.type,
        "inferred_category": snap.get("category") or tx.category,
        "raw_description": snap.get("raw_description") or snap.get("bank_tx", {}).get("raw_description") or tx.raw_description,
        "is_review": bool(tx.needs_review)
    }

