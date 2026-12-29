"""
OmniBank-Local — Moteur d'importation et de ré-évaluation dynamique du Sas de synchronisation.
Calcule le rapprochement en direct par rapport à la base SQLite, gère les exclusions,
les forçages et l'enrichissement par règles/Smart Label.
"""

import logging
from datetime import date, timedelta
from typing import Any, Dict

from sqlalchemy.orm import Session

from app.services.chat.ollama_client import get_ollama_config
from app.services.finance_engine import calculate_balances
from app.services.bank_sync.match_refusals import load_refusals, merge_refusals
from app.services.reconciliation_engine import match_statement_lines, matched_line_category
from app.services.smart_label_service import resolve_smart_labels_batch

logger = logging.getLogger(__name__)


def re_evaluate_preview_data(db: Session, preview_data: Dict[str, Any], use_ai_fallback: bool = False) -> Dict[str, Any]:
    """
    Re-calcule dynamiquement en direct le statut de rapprochement (is_reconciled, already_reconciled,
    matched_db_id, solde pointé local, etc.) d'un aperçu bancaire par rapport à l'état actuel de la base SQLite.
    Permet à toute opération supprimée ou ajoutée en local de basculer instantanément dans l'aperçu mis en cache.
    Prend en compte les listes 'rejected_matches' et 'force_matches' pour préserver les décisions manuelles de l'utilisateur.
    """
    if not preview_data or "accounts" not in preview_data:
        return preview_data

    from app.services.bank_sync_scheduler import get_dismissed_transactions

    dismissed_tx_map = get_dismissed_transactions(db)

    # Extraction des overrides utilisateur : refus envoyés par le sas, plus ceux déjà gardés côté serveur
    rejected_by_csv = merge_refusals(load_refusals(db), preview_data.get("rejected_matches"))

    force_by_csv = {}
    for fm in (preview_data.get("force_matches") or []):
        csv = fm.get("csv_id")
        db_id = fm.get("db_id")
        if csv and db_id:
            try:
                force_by_csv[csv] = int(db_id)
            except (ValueError, TypeError):
                pass

    balances_reconciled = calculate_balances(db, only_reconciled=True)
    matched_ids_global = set()

    for acc in preview_data.get("accounts", []):
        local_acc_id = acc.get("account_id")
        if local_acc_id:
            acc["local_reconciled_balance"] = round(balances_reconciled.get(local_acc_id, 0.0), 2)

        bank_bal = acc.get("bank_balance")
        local_bal = acc.get("local_reconciled_balance")
        # Au premier relevé, les soldes sont forcément conformes (le compte vient de recevoir le solde de la banque) : son
        # historique n'est pas déjà compté pour autant, et la fenêtre du relevé le propose en entier, comme le Sas
        is_balance_conformed = False
        if not acc.get("first_statement") and bank_bal is not None and local_bal is not None:
            is_balance_conformed = abs(bank_bal - local_bal) < 0.005

        txs = acc.get("transactions", [])
        confirmed_txs = [tx for tx in txs if not tx.get("is_coming", False)]
        coming_txs = [tx for tx in txs if tx.get("is_coming", False)]

        from app.services.bank_sync.pending_store import announced_lines

        def _evaluate_tx_list(tx_list, is_coming_flag):
            result_list = []
            rec_results = match_statement_lines(db, tx_list, local_acc_id, matched_ids_global, is_coming=is_coming_flag,
                                                excluded_by_csv=rejected_by_csv, forced_by_csv=force_by_csv,
                                                announced_csv=announced_lines(txs))

            for i, tx in enumerate(tx_list):
                tx_copy = dict(tx)
                tx_copy["is_coming"] = is_coming_flag
                tx_date_str = tx.get("date_operation")
                csv_id = tx.get("csv_id")

                is_dismissed = bool(csv_id and csv_id in dismissed_tx_map)
                tx_copy["is_dismissed"] = is_dismissed
                if tx.get("is_auto_dismissed"):
                    tx_copy.pop("_excluded", None)  # écartée d'office au calcul précédent : celui-ci en redécide
                tx_copy["is_auto_dismissed"] = False

                rec_info = rec_results[i]

                if rec_info:
                    tx_copy["is_reconciled"] = True
                    tx_copy["already_reconciled"] = rec_info.get("already_reconciled", False)
                    tx_copy["is_mirror_transfer"] = rec_info.get("is_mirror_transfer", False)
                    tx_copy["is_orphan_transfer_link"] = rec_info.get("is_orphan_transfer_link", False)
                    tx_copy["orphan_account_id"] = rec_info.get("orphan_account_id")
                    tx_copy["orphan_account_name"] = rec_info.get("orphan_account_name")
                    tx_copy["matched_db_id"] = rec_info.get("id")
                    tx_copy["db_description"] = rec_info.get("description")
                    tx_copy["match_score"] = rec_info.get("match_score", 0)
                    tx_copy["collision_detected"] = bool(rec_info.get("collision_detected"))
                    tx_copy["is_amount_deviant"] = bool(rec_info.get("is_amount_deviant"))
                    tx_copy["original_forecast_amount"] = rec_info.get("original_forecast_amount")
                    tx_copy["match_rule"] = rec_info.get("match_rule")
                    tx_copy["score_detail"] = rec_info.get("score_detail")
                    tx_copy["category"] = matched_line_category(tx, rec_info)
                    if rec_info.get("category"):
                        tx_copy["db_category"] = rec_info.get("category")
                    if rec_info.get("type"):
                        tx_copy["type"] = rec_info.get("type")
                        tx_copy["db_type"] = rec_info.get("type")
                else:
                    # La catégorie et le type venaient de l'ancienne correspondance (« Box Internet » -> « Box ») : ils
                    # partent avec elle, pour que la ligne soit classée comme une nouvelle opération
                    if tx_copy.get("db_category") and tx_copy.get("category") == tx_copy.get("db_category"):
                        tx_copy["category"] = None
                    if tx_copy.get("db_type") and tx_copy.get("type") == tx_copy.get("db_type"):
                        tx_copy.pop("type", None)
                    tx_copy["db_category"] = None
                    tx_copy["db_type"] = None
                    tx_copy["collision_detected"] = False
                    tx_copy["is_amount_deviant"] = False
                    tx_copy["original_forecast_amount"] = None
                    tx_copy["match_rule"] = None
                    tx_copy["score_detail"] = None
                    tx_copy["is_reconciled"] = False
                    tx_copy["already_reconciled"] = False
                    tx_copy["is_mirror_transfer"] = False
                    tx_copy["is_orphan_transfer_link"] = False
                    tx_copy["orphan_account_id"] = None
                    tx_copy["orphan_account_name"] = None
                    tx_copy["matched_db_id"] = None
                    tx_copy["db_description"] = None
                    tx_copy["match_score"] = 0

                # Auto-exclusion intelligente si solde conforme et ancienne opération non reconnue
                if not tx_copy.get("is_reconciled") and not is_coming_flag and not is_dismissed:
                    if is_balance_conformed and tx_date_str:
                        try:
                            tx_dt = date.fromisoformat(str(tx_date_str)[:10])
                            if tx_dt < date.today() - timedelta(days=15):
                                tx_copy["is_auto_dismissed"] = True
                                tx_copy["_excluded"] = True
                        except Exception:
                            pass

                if is_dismissed:
                    tx_copy["_excluded"] = True

                result_list.append(tx_copy)
            return result_list

        # Passe 1: Transactions confirmées (historique) en priorité
        re_evaluated_confirmed = _evaluate_tx_list(confirmed_txs, is_coming_flag=False)
        # Passe 2: Transactions à venir (en attente en ligne) ensuite
        re_evaluated_coming = _evaluate_tx_list(coming_txs, is_coming_flag=True)

        all_re_evaluated = re_evaluated_confirmed + re_evaluated_coming
        # Tri chronologique décroissant (plus récentes en premier)
        all_re_evaluated.sort(key=lambda x: str(x.get("date_operation") or ""), reverse=True)
        acc["transactions"] = all_re_evaluated

    # Résolution des libellés intelligents pour toutes les opérations qui ne sont plus rapprochées
    raw_labels = []
    tx_types_map = {}
    amounts_map = {}
    for acc in preview_data.get("accounts", []):
        for tx in acc.get("transactions", []):
            if not tx.get("is_reconciled"):
                raw_desc = tx.get("raw_description") or tx.get("description") or ""
                if raw_desc:
                    raw_labels.append(raw_desc)
                    raw_amt = float(tx.get("raw_amount") if tx.get("raw_amount") is not None else (tx.get("amount") or 0.0))
                    tx_types_map[raw_desc] = "expense_var" if raw_amt < 0 else "income"
                    amounts_map[raw_desc] = abs(raw_amt)

    if raw_labels:
        try:
            cfg = get_ollama_config(db)
            ai_active = bool(use_ai_fallback and cfg and cfg.get("enabled"))

            smart_resolutions = resolve_smart_labels_batch(
                db,
                raw_labels,
                use_ai_fallback=ai_active,
                tx_types=tx_types_map,
                amounts=amounts_map,
                auto_fallback_category=True
            )
            for acc in preview_data.get("accounts", []):
                for tx in acc.get("transactions", []):
                    if not tx.get("is_reconciled"):
                        raw_desc = tx.get("raw_description") or tx.get("description") or ""
                        tx["raw_description"] = raw_desc
                        if raw_desc in smart_resolutions:
                            res = smart_resolutions[raw_desc]
                            if res.get("source") in ("rule", "history", "multi_category", "ai", "fallback"):
                                # Si l'opération a déjà été enrichie par l'IA ou règle manuelle, ne JAMAIS la rétrograder en fallback
                                if tx.get("smart_source") in ("ai", "rule", "history") or tx.get("smart_is_manual"):
                                    continue
                                if res.get("source") == "fallback":
                                    if tx.get("category"):
                                        continue
                                    if tx.get("smart_source") and tx.get("smart_source") != "none":
                                        continue
                                if not tx.get("description") or tx.get("description") == raw_desc:
                                    tx["description"] = res["description"]
                                if not tx.get("category") and res.get("category"):
                                    tx["category"] = res["category"]
                                if not tx.get("smart_source") or tx.get("smart_source") == "none":
                                    tx["smart_suggested"] = True
                                    tx["smart_source"] = res.get("source")
                                    tx["smart_is_manual"] = res.get("is_manual", False)
                                    tx["smart_is_provisional"] = res.get("is_provisional", False)
                                    tx["smart_is_multi_category"] = res.get("is_multi_category", False)
                                    tx["smart_is_fallback"] = res.get("smart_is_fallback", False)
                                    tx["smart_is_new_category"] = res.get("smart_is_new_category", False)
                                    tx["smart_confidence"] = res.get("confidence", 0.0)
            from app.services.smart_label.gateway import name_gateway_lines
            name_gateway_lines(db, preview_data.get("accounts", []))
        except Exception as e:
            logger.debug(f"[BankSync] Smart labels batch resolution error: {e}")

    return preview_data
