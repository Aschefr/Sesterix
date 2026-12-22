from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session
import httpx
import json
import codecs
from datetime import date

from app.database import get_db
from app.models import GlobalConfig, Category, Transaction, Account
from app.utils.uploads import check_workbook, read_upload
from app.services.chat.ollama_client import normalize_num_ctx, post_chat_async
from app.services.csv_parser import check_import_alerts, extract_account_block

router = APIRouter(prefix="/api/ai", tags=["ai"])

SYSTEM_PROMPTS = {
    "sys_prompt_categorizer": (
        "You are an expert expense classifier. You will be given a list of available categories and a transaction description. "
        "Your task is to select the most appropriate category from the list.\n"
        "Return ONLY a JSON object with the key \"category\" containing the exact name of the selected category. "
        "If no category fits well, return \"category\": null.\n"
        "DO NOT return any text or explanation before or after the JSON."
    ),
    "sys_prompt_categorizer_batch": (
        "You are an expert banking assistant. You must categorize a list of transactions based on the provided category list.\n"
        "Return ONLY a JSON object where the transaction descriptions are the keys and the selected category names are the values. "
        "If no category fits a transaction, use null as the value.\n"
        "DO NOT return any text or explanation before or after the JSON."
    ),
    "sys_prompt_csv_extractor": (
        "You are an expert data parser. You will receive raw text extracted from a bank statement (CSV or copied/pasted table).\n"
        "IGNORE all metadata, headers, summary balance lines, or useless text.\n"
        "Extract ONLY the actual transactions and return them in a strict JSON format. Under no circumstances should you invent data. "
        "If no transactions are found, return [].\n"
        "The JSON must be a list of objects with the exact keys:\n"
        "- \"date\": string in YYYY-MM-DD format\n"
        "- \"description\": clean transaction description string\n"
        "- \"amount\": float number representing the transaction amount (negative for expenses, positive for income)\n"
        "DO NOT return any text or explanation before or after the JSON."
    )
}

def load_sys_prompt(key: str) -> str:
    return SYSTEM_PROMPTS.get(key, '')

async def call_ollama(db: Session, prompt: str, sys_prompt: str, format_json: bool = True):
    url_conf = db.query(GlobalConfig).filter(GlobalConfig.key == "ollama_url").first()
    model_conf = db.query(GlobalConfig).filter(GlobalConfig.key == "ollama_model").first()
    ctx_conf = db.query(GlobalConfig).filter(GlobalConfig.key == "ollama_context").first()
    
    if not url_conf or not url_conf.value or not model_conf or not model_conf.value:
        raise HTTPException(status_code=400, detail="Ollama non configuré.")
    # Une adresse et un modèle peuvent rester enregistrés une fois l'IA désactivée : l'interrupteur décide
    from app.services.chat.ollama_client import get_ollama_config
    if not get_ollama_config(db)["enabled"]:
        raise HTTPException(status_code=400, detail="IA désactivée.")
        
    url = url_conf.value.rstrip("/")
    model = model_conf.value
    
    # Même num_ctx que le chat, même si non configuré : sinon Ollama recharge le modèle
    options = {"temperature": 0.1, "num_ctx": normalize_num_ctx(ctx_conf.value if ctx_conf else None)}  # low temp for strict parsing

    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": prompt}
        ],
        "stream": False,
        # Sans raisonnement : il consommerait le budget de réponse avant le JSON attendu
        "think": False,
        "options": options
    }
    if format_json:
        payload["format"] = "json"

    async with httpx.AsyncClient() as client:
        resp = await post_chat_async(client, f"{url}/api/chat", payload, timeout=300.0)
        if resp.status_code != 200:
            raise HTTPException(status_code=500, detail=f"Erreur Ollama: HTTP {resp.status_code}")
        
        return resp.json().get("message", {}).get("content", "")


@router.post("/categorize")
async def categorize_transaction(data: dict, db: Session = Depends(get_db)):
    description = data.get("description", "")
    if not description:
        return {"category": None}

    # 1. Vérification prioritaire via le Smart Label Engine (règles, historique, sémantique directe)
    try:
        from app.services.smart_label_service import resolve_smart_label
        smart_res = resolve_smart_label(db, description, use_ai_fallback=False)
        if smart_res and smart_res.get("category"):
            return {"category": smart_res["category"], "source": smart_res.get("source")}
    except Exception:
        pass

    cats = db.query(Category).all()
    cat_names = [c.name for c in cats if c.name]

    from app.services.chat.ollama_client import call_ollama_batch_async
    try:
        res_map = await call_ollama_batch_async([description], cat_names, db=db)
        return {"category": res_map.get(description)}
    except Exception as e:
        return {"category": None, "error": str(e)}


@router.post("/categorize_batch")
async def categorize_batch(data: dict, db: Session = Depends(get_db)):
    descriptions = data.get("descriptions", [])
    if not descriptions:
        return {"categories": {}}

    resolved_map = {}
    unresolved_descs = []

    # 1. Résolution groupée prioritaire via le Smart Label Engine
    try:
        from app.services.smart_label_service import resolve_smart_labels_batch
        smart_results = resolve_smart_labels_batch(db, descriptions, use_ai_fallback=False)
        for d in descriptions:
            if d in smart_results and smart_results[d].get("category"):
                resolved_map[d] = smart_results[d]["category"]
            else:
                unresolved_descs.append(d)
    except Exception:
        unresolved_descs = descriptions

    if not unresolved_descs:
        return {"categories": resolved_map}

    cats = db.query(Category).all()
    cat_names = [c.name for c in cats if c.name]

    from app.services.chat.ollama_client import call_ollama_batch_async
    try:
        categories_map = await call_ollama_batch_async(unresolved_descs, cat_names, db=db)
        resolved_map.update(categories_map)
        return {"categories": resolved_map}
    except Exception as e:
        return {"categories": resolved_map, "error": str(e)}

@router.post("/import_csv")
async def import_csv_ai(
    file: UploadFile = File(...),
    account_id: int = Form(None),
    section_title: str = Form(None),
    db: Session = Depends(get_db)
):
    import logging
    logger = logging.getLogger(__name__)

    content = await read_upload(file)
    import pandas as pd
    from io import BytesIO, StringIO
    
    if file.filename.endswith('.xlsx'):
        await run_in_threadpool(check_workbook, content)
        df = await run_in_threadpool(pd.read_excel, BytesIO(content), dtype=str)
        raw_data = [df.columns.tolist()] + df.values.tolist()
    else:
        try:
            decoded = content.decode('utf-8-sig')
        except Exception:
            decoded = content.decode('latin-1')
        df = pd.read_csv(StringIO(decoded), sep=';', dtype=str)
        if len(df.columns) == 1:
            df = pd.read_csv(StringIO(decoded), sep=',', dtype=str)
        raw_data = [df.columns.tolist()] + df.values.tolist()
        
    # Extract only the block matching selected account (if multi-account export)
    if account_id or section_title:
        acc = db.query(Account).filter(Account.id == account_id).first()
        acc_name = acc.name if acc else ""
        acc_type = (acc.type or "") if acc else ""
        raw_data = extract_account_block(raw_data, acc_name, acc_type, explicit_section_title=section_title)
            
    header_idx = -1
    for i, row in enumerate(raw_data):
        valid_cols = sum(1 for x in row if pd.notna(x) and not str(x).startswith('Unnamed:') and str(x).strip() != '')
        if valid_cols >= 3:
            header_idx = i
            break

    file_balance = None
    for row in raw_data[:max(0, header_idx)]:
        for cell in row:
            cell_str = str(cell).lower()
            if 'solde' in cell_str:
                for val in row:
                    try:
                        val_str = str(val).replace('€', '').replace('\u202f', '').replace('\xa0', '').replace(' ', '').replace(',', '.').strip()
                        if val_str.lower() != 'nan':
                            potential_amt = float(val_str)
                            import math
                            if potential_amt != 0 and not math.isnan(potential_amt):
                                file_balance = potential_amt
                                break
                    except Exception:
                        pass
                if file_balance is not None:
                    break
        if file_balance is not None:
            break

    # Convert raw_data block back to CSV text
    import csv
    output = StringIO()
    writer = csv.writer(output, delimiter=';')
    writer.writerows(raw_data)
    text = output.getvalue()
    text_sample = text[:25000]
    
    sys_prompt = load_sys_prompt('sys_prompt_csv_extractor')
    prompt = f"Texte brut:\n{text_sample}"
    
    try:
        res = await call_ollama(db, prompt, sys_prompt, format_json=True)
        # Guard: Ollama may return an empty response if the input is too large
        if not res or not res.strip():
            raise HTTPException(
                status_code=500,
                detail="L'IA a renvoyé une réponse vide. Le fichier est peut-être trop volumineux pour le contexte configuré. Essayez avec un fichier plus petit ou augmentez le contexte Ollama dans les paramètres."
            )
        # Parse JSON
        try:
            parsed_txs = json.loads(res)
        except json.JSONDecodeError as je:
            logger.error("[AI Import] Réponse Ollama non-JSON (%d caractères)", len(res))
            raise HTTPException(
                status_code=500,
                detail=f"L'IA n'a pas renvoyé un JSON valide. Réessayez ou utilisez l'Analyse Directe."
            )
        if not isinstance(parsed_txs, list):
            # Try to wrap it if it returned a single dict
            if isinstance(parsed_txs, dict) and "transactions" in parsed_txs:
                parsed_txs = parsed_txs["transactions"]
            else:
                parsed_txs = [parsed_txs]
            
        from app.services.reconciliation_engine import match_statement_lines
        from datetime import datetime
        results = []
        lines = []
        for tx in parsed_txs:
            line = {}
            try:
                amt = float(tx.get('amount', 0))
                tx_date_str = tx.get('date')
                tx_date = None
                if tx_date_str:
                    try:
                        tx_date = datetime.strptime(tx_date_str, "%Y-%m-%d").date()
                    except ValueError:
                        tx_date = None
                bank_lbl = tx.get('description', '') or tx.get('raw_description', '')
                line = {"date_operation": tx_date.isoformat() if tx_date else None, "raw_amount": amt,
                        "raw_description": bank_lbl, "description": bank_lbl}
            except Exception:
                pass
            lines.append(line)
        try:
            matches = match_statement_lines(db, lines, None, set(), require_account=False)
        except Exception:
            matches = [None] * len(parsed_txs)
        for tx, matched_info in zip(parsed_txs, matches):
            try:
                tx['is_reconciled'] = bool(matched_info)
                tx['already_reconciled'] = matched_info["already_reconciled"] if matched_info else False
                tx['matched_db_id'] = matched_info["id"] if matched_info else None
                tx['db_description'] = matched_info["description"] if matched_info else None
                tx['match_score'] = matched_info.get("match_score", 0) if matched_info else 0
                tx['match_rule'] = matched_info.get("match_rule") if matched_info else None
                tx['score_detail'] = matched_info.get("score_detail") if matched_info else None
            except Exception:
                tx['is_reconciled'] = False
                tx['already_reconciled'] = False
                tx['matched_db_id'] = None
                tx['db_description'] = None
                tx['match_score'] = 0
            results.append(tx)
            
        alerts = check_import_alerts(db, account_id, results) if account_id else {}

        # Normaliser les champs des transactions pour le sas d'attente et le cockpit
        normalized_txs = []
        for i, tx in enumerate(results):
            raw_amt = float(tx.get('amount', 0))
            raw_desc = tx.get('description', '') or tx.get('raw_description', '')
            c_id = tx.get('csv_id') or f"csv_ai_{account_id or 0}_{i}_{tx.get('date')}_{raw_amt}"
            normalized_txs.append({
                "csv_id": c_id,
                "date_operation": tx.get('date'),
                "description": tx.get('description') or raw_desc,
                "raw_description": raw_desc,
                "db_description": tx.get('db_description'),
                "amount": abs(raw_amt),
                "raw_amount": raw_amt,
                "category": tx.get('category'),
                "is_reconciled": bool(tx.get('is_reconciled')),
                "already_reconciled": bool(tx.get('already_reconciled')),
                "is_mirror_transfer": bool(tx.get('is_mirror_transfer')),
                "is_orphan_transfer_link": bool(tx.get('is_orphan_transfer_link')),
                "orphan_account_id": tx.get('orphan_account_id'),
                "orphan_account_name": tx.get('orphan_account_name'),
                "matched_db_id": tx.get('matched_db_id'),
                "match_score": tx.get('match_score', 0),
                "match_rule": tx.get('match_rule'),
                "score_detail": tx.get('score_detail'),
                "is_coming": False,
                "attachments": tx.get('attachments'),
                "check_slip_number": tx.get('check_slip_number'),
                "smart_suggested": bool(tx.get('smart_suggested', False))
            })

        acc = db.query(Account).filter(Account.id == account_id).first() if account_id else None
        target_acc_name = acc.name if acc else "Compte"

        from app.services.finance_engine import calculate_balances
        balances_reconciled = calculate_balances(db, only_reconciled=True)
        local_rec_bal = round(balances_reconciled.get(account_id, 0.0), 2) if account_id else None

        accounts_out = [{
            "account_id": account_id,
            "account_name": target_acc_name,
            "section_title": section_title or target_acc_name,
            "bank_balance": file_balance,
            "local_reconciled_balance": local_rec_bal,
            "alerts": alerts,
            "transactions": normalized_txs
        }]

        preview_data = {
            "_source": "csv_import",
            "_csvAlerts": alerts,
            "_fileBalance": file_balance,
            "accounts": accounts_out,
            "transactions": normalized_txs,
            "file_balance": file_balance,
            "alerts": alerts
        }

        # Persister dans le sas d'attente
        try:
            from app.services.bank_sync_scheduler import save_pending_sync_data, CSV_IMPORT_CONN_ID
            save_pending_sync_data(db, CSV_IMPORT_CONN_ID, preview_data)
        except Exception as pend_err:
            logger.warning(f"[AI Import] Erreur enregistrement sas d'attente : {pend_err}")

        # Créer une notification in-app d'import de fichier
        try:
            from app.models import Notification
            from datetime import datetime, timezone

            total_txs = len(normalized_txs)
            matches = sum(1 for t in normalized_txs if t.get("is_reconciled") and not t.get("already_reconciled"))
            new_txs = sum(1 for t in normalized_txs if not t.get("is_reconciled") and not t.get("_excluded"))

            details_list = []
            if matches == 1:
                details_list.append("1 opération à rapprocher")
            elif matches > 1:
                details_list.append(f"{matches} opérations à rapprocher")
            if new_txs == 1:
                details_list.append("1 nouvelle opération")
            elif new_txs > 1:
                details_list.append(f"{new_txs} nouvelles opérations")
            if not details_list:
                details_list.append(f"{total_txs} opération(s) lue(s)")

            fname = file.filename or "relevé_ia.csv"
            notif = Notification(
                type="file_import",
                title="🧠 Import Relevé IA",
                content=f"Fichier {fname} : " + ", ".join(details_list) + ".",
                link_data=json.dumps({
                    "view": "accounts",
                    "action": "open_pending",
                    "filename": fname,
                    "matches": matches,
                    "new_txs": new_txs,
                    "total": total_txs
                }),
                is_read=False,
                created_at=datetime.now(timezone.utc)
            )
            db.add(notif)
            db.commit()
        except Exception as notif_err:
            logger.warning(f"[AI Import] Notification import non créée : {notif_err}")

        return preview_data
    except Exception as e:
        logger.error("[AI Import] Échec de l'analyse IA : %s", e, exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))

