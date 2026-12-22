import logging
from io import StringIO, BytesIO
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Query, Form, Request
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session
from fastapi.responses import StreamingResponse

from app.database import get_db
from app.models import Transaction, Account, Category, RecurrenceTemplate
from app.services import stats_cache
from app.utils.csv_formula import neutralize_formula, restore_formula_text
from app.utils.uploads import check_workbook, read_upload
from app.services.csv_parser import (
    detect_multi_account_sections,
    extract_all_sections_parsed
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/csv", tags=["csv"])

# Bidirectional type translation for CSV compatibility
TYPE_FR_TO_KEY = {
    "Dépenses fixes": "expense_fixed",
    "Dépenses variables": "expense_var",
    "Dépenses": "expense_var",
    "Dépense": "expense_var",
    "Recettes": "income",
    "Transfert": "transfer",
    "Neutre": "neutral",
}
TYPE_KEY_TO_FR = {v: k for k, v in TYPE_FR_TO_KEY.items()}

@router.post("/import")
async def import_csv(file: UploadFile = File(...), db: Session = Depends(get_db)):
    import pandas as pd
    if not file.filename.endswith('.csv'):
        raise HTTPException(status_code=400, detail="Only CSV files are allowed")

    content = await read_upload(file)
    try:
        # Decode considering utf-8 with or without BOM, or latin-1 fallback
        try:
            decoded_content = content.decode('utf-8-sig')
        except UnicodeDecodeError:
            decoded_content = content.decode('latin-1')

        # Read CSV with pandas
        df = pd.read_csv(StringIO(decoded_content), sep=';', dtype=str).map(restore_formula_text)
        
        # Strip all column names
        df.columns = df.columns.str.strip()
        
        required_cols = ['Date de saisie', 'Date opération', 'Description', 'Montant', 'Type', 'Catégorie']
        for col in required_cols:
            if col not in df.columns:
                raise HTTPException(status_code=400, detail=f"Missing required column: {col}")

        # Clean "Montant"
        def clean_amount(val):
            if pd.isna(val) or str(val).strip() == '':
                return 0.0
            val_str = str(val).replace('€', '').replace('\u202f', '').replace(' ', '').replace(',', '.').strip()
            try:
                return float(val_str)
            except ValueError:
                return 0.0
                
        df['Montant'] = df['Montant'].apply(clean_amount)
        
        # Parse Dates
        df['Date de saisie'] = pd.to_datetime(df['Date de saisie'], format='%d/%m/%Y', errors='coerce')
        df['Date opération'] = pd.to_datetime(df['Date opération'], format='%d/%m/%Y', errors='coerce')
        
        if 'Date de rapprochement' in df.columns:
            df['Date de rapprochement'] = pd.to_datetime(df['Date de rapprochement'], format='%d/%m/%Y', errors='coerce')

        from app.models import Category, RecurrenceTemplate
        # Get existing categories
        categories_db = {cat.name: cat for cat in db.query(Category).all()}

        # Get existing accounts
        accounts_db = {acc.name: acc for acc in db.query(Account).all()}
        
        # Get existing templates
        templates_db = {tpl.description: tpl for tpl in db.query(RecurrenceTemplate).all()}
        
        def get_or_create_account(acc_name):
            if pd.isna(acc_name) or str(acc_name).strip() == '':
                return None
            name = str(acc_name).strip()
            if name not in accounts_db:
                new_acc = Account(name=name, type="Auto-créé", initial_balance=0.0)
                db.add(new_acc)
                db.flush()
                db.refresh(new_acc)
                accounts_db[name] = new_acc
            return accounts_db[name].id
        
        imported_count = 0
        skipped_count = 0
        attachments_needed = set()
        
        for idx, row in df.iterrows():
            if pd.isna(row['Date de saisie']) or pd.isna(row['Date opération']):
                continue # Skip invalid rows
                
            csv_id_val = str(row['ID']).strip() if 'ID' in df.columns and not pd.isna(row['ID']) else None
            if csv_id_val == 'nan' or csv_id_val == '':
                csv_id_val = None
                
            if csv_id_val:
                # Check for existing
                existing = db.query(Transaction).filter(Transaction.csv_id == csv_id_val).first()
                if existing:
                    skipped_count += 1
                    continue
            
            from_acc_id = None
            to_acc_id = None
            
            if 'Depuis' in df.columns:
                from_acc_id = get_or_create_account(row['Depuis'])
            if 'Vers' in df.columns:
                to_acc_id = get_or_create_account(row['Vers'])
                
            is_monthly = False
            if 'Répétition mensuelle' in df.columns:
                val = str(row['Répétition mensuelle']).strip().upper()
                is_monthly = val == 'VRAI'
                
            is_yearly = False
            if 'Répétition annuelle' in df.columns:
                val = str(row['Répétition annuelle']).strip().upper()
                is_yearly = val == 'VRAI'
                
            is_bimonthly = False
            if 'Répétition bi-mensuelle' in df.columns:
                val = str(row['Répétition bi-mensuelle']).strip().upper()
                is_bimonthly = val == 'VRAI'
                
            recurrence_day_1 = None
            if 'Jour de récurrence 1' in df.columns and not pd.isna(row['Jour de récurrence 1']):
                try:
                    recurrence_day_1 = int(float(row['Jour de récurrence 1']))
                except ValueError:
                    pass
                    
            recurrence_day_2 = None
            if 'Jour de récurrence 2' in df.columns and not pd.isna(row['Jour de récurrence 2']):
                try:
                    recurrence_day_2 = int(float(row['Jour de récurrence 2']))
                except ValueError:
                    pass
                    
            attachments = None
            if 'Documents joints' in df.columns and not pd.isna(row['Documents joints']):
                val = str(row['Documents joints']).strip()
                if val and val != 'nan':
                    attachments = val
            elif 'Fichier' in df.columns and not pd.isna(row['Fichier']):
                val = str(row['Fichier']).strip()
                if val and val != 'nan':
                    attachments = val
                    
            if attachments:
                attachments_needed.add(attachments)
                    
            check_slip_number = None
            if 'Bordereau de chèque' in df.columns and not pd.isna(row['Bordereau de chèque']):
                val = str(row['Bordereau de chèque']).strip()
                if val and val != 'nan':
                    check_slip_number = val
            elif 'Chèque' in df.columns and not pd.isna(row['Chèque']):
                val = str(row['Chèque']).strip()
                if val and val != 'nan':
                    check_slip_number = val

            recon_date = row['Date de rapprochement'] if 'Date de rapprochement' in df.columns and not pd.isna(row['Date de rapprochement']) else None

            # Optional category handling
            cat_val = str(row['Catégorie']).strip() if not pd.isna(row['Catégorie']) else None
            if cat_val == 'nan' or cat_val == '':
                cat_val = None

            csv_type = str(row['Type']).strip() if 'Type' in df.columns and not pd.isna(row['Type']) else "neutral"
            csv_type = TYPE_FR_TO_KEY.get(csv_type, csv_type)  # Convert FR→key if needed

            # Base type dictated by Accounts (Depuis/Vers)
            tx_type = "neutral"
            if from_acc_id and to_acc_id:
                tx_type = "transfer"
            elif not from_acc_id and to_acc_id:
                tx_type = "income"
            elif from_acc_id and not to_acc_id:
                if is_monthly or is_yearly or is_bimonthly or csv_type == "expense_fixed":
                    tx_type = "expense_fixed"
                else:
                    tx_type = "expense_var"
            else:
                tx_type = csv_type

            # Create Category if missing
            if cat_val and cat_val not in categories_db:
                new_cat = Category(name=cat_val, type=tx_type)
                db.add(new_cat)
                db.flush()
                db.refresh(new_cat)
                categories_db[cat_val] = new_cat
                
            desc_val = str(row['Description']).strip() if not pd.isna(row['Description']) else ""

            # Handle Recurrence Templates
            rec_id = None
            if is_monthly or is_yearly or is_bimonthly:
                if is_monthly: freq = 'Monthly'
                elif is_yearly: freq = 'Yearly'
                else: freq = 'Bi-Monthly'
                
                if desc_val not in templates_db:
                    new_tpl = RecurrenceTemplate(
                        description=desc_val,
                        amount=abs(row['Montant']),
                        type=tx_type,
                        category=cat_val,
                        frequency=freq,
                        day_of_month=row['Date opération'].date().day,
                        from_account_id=from_acc_id,
                        to_account_id=to_acc_id
                    )
                    db.add(new_tpl)
                    db.flush()
                    db.refresh(new_tpl)
                    templates_db[desc_val] = new_tpl
                
                rec_id = templates_db[desc_val].id

            new_tx = Transaction(
                csv_id=csv_id_val,
                date_saisie=row['Date de saisie'].date(),
                date_operation=row['Date opération'].date(),
                description=desc_val,
                amount=abs(row['Montant']), # Always absolute value in this system
                type=tx_type,
                category=cat_val,
                reconciliation_date=recon_date.date() if recon_date else None,
                is_monthly=is_monthly,
                is_yearly=is_yearly,
                is_bimonthly=is_bimonthly,
                recurrence_day_1=recurrence_day_1,
                recurrence_day_2=recurrence_day_2,
                attachments=attachments,
                check_slip_number=check_slip_number,
                from_account_id=from_acc_id,
                to_account_id=to_acc_id,
                recurrence_id=rec_id
            )
            db.add(new_tx)
            imported_count += 1
        db.commit()
        stats_cache.invalidate()
        
        # Auto-generate recurrence instances up to the end of the current year for the newly created templates
        from app.routers.recurrences import generate_recurrences
        try:
            generate_recurrences(db)
        except Exception as e:
            print("Auto-generation of recurrences failed:", str(e))
            
        return {"imported": imported_count, "skipped": skipped_count, "attachments_needed": list(attachments_needed)}
        
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/update_imported_attachments")
def update_imported_attachments(data: dict, db: Session = Depends(get_db)):
    mapping = data.get("mapping", {})
    if not mapping:
        return {"updated": 0}
        
    updated = 0
    txs = db.query(Transaction).filter(Transaction.attachments.in_(mapping.keys())).all()
    for tx in txs:
        if tx.attachments in mapping:
            tx.attachments = mapping[tx.attachments]
            updated += 1
            
    db.commit()
    return {"updated": updated}

@router.get("/export")
def export_csv(db: Session = Depends(get_db), cols: str = Query(None, description="Comma-separated list of columns to export")):
    import pandas as pd
    # Le fichier n'a pas de colonne pour un virement refusé ou en attente : réimporté, il compterait
    txs = db.query(Transaction).filter(Transaction.counted_cross_profile()).order_by(Transaction.date_operation.asc()).all()
    accounts = {acc.id: acc.name for acc in db.query(Account).all()}
    
    data = []
    for tx in txs:
        row = {
            "Date de saisie": (tx.date_saisie or tx.date_operation).strftime("%d/%m/%Y"),
            "Date opération": tx.date_operation.strftime("%d/%m/%Y"),
            "Description": neutralize_formula(tx.description),
            "Montant": f"{tx.amount:.2f}".replace('.', ','),
            "Type": neutralize_formula(TYPE_KEY_TO_FR.get(tx.type, tx.type)),
            "Catégorie": neutralize_formula(tx.category or ""),
            "Date de rapprochement": tx.reconciliation_date.strftime("%d/%m/%Y") if tx.reconciliation_date else "",
            "Répétition mensuelle": "VRAI" if tx.is_monthly else "FAUX",
            "Répétition annuelle": "VRAI" if tx.is_yearly else "FAUX",
            "Répétition bi-mensuelle": "VRAI" if tx.is_bimonthly else "FAUX",
            "Jour de récurrence 1": tx.recurrence_day_1 if tx.recurrence_day_1 else "",
            "Jour de récurrence 2": tx.recurrence_day_2 if tx.recurrence_day_2 else "",
            "Documents joints": neutralize_formula(tx.attachments or ""),
            "Bordereau de chèque": neutralize_formula(tx.check_slip_number or ""),
            "Depuis": neutralize_formula(accounts.get(tx.from_account_id, "")),
            "Vers": neutralize_formula(accounts.get(tx.to_account_id, "")),
            "ID": neutralize_formula(tx.csv_id or tx.id)
        }
        data.append(row)
        
    df = pd.DataFrame(data)
    
    if cols:
        requested_cols = [c.strip() for c in cols.split(",")]
        # Only keep requested columns that actually exist
        valid_cols = [c for c in requested_cols if c in df.columns]
        if valid_cols:
            df = df[valid_cols]
    
    stream = BytesIO()
    df.to_csv(stream, sep=';', index=False, encoding='utf-8-sig')
    
    response = StreamingResponse(iter([stream.getvalue()]), media_type="text/csv; charset=utf-8")
    response.headers["Content-Disposition"] = "attachment; filename=export_sesterix.csv"
    return response

from app.schemas.api_schemas import FileAccountMappingRequest


def parse_file_to_raw_data(filename: str, content: bytes) -> list:
    import pandas as pd
    import csv

    if filename.lower().endswith(('.xlsx', '.xls')):
        check_workbook(content)
        sheets_dict = pd.read_excel(BytesIO(content), sheet_name=None, dtype=str, header=None)
        if not sheets_dict:
            return []
        if len(sheets_dict) == 1:
            sheet_title = list(sheets_dict.keys())[0]
            first_df = list(sheets_dict.values())[0]
            sheet_rows = [[restore_formula_text(str(x)) if pd.notna(x) else '' for x in row] for row in first_df.values.tolist()]
            # Si le nom d'onglet est descriptif (ex: "Compte Courant", "Livret A"), préfixer l'en-tête de section
            if str(sheet_title).strip().lower() not in ('sheet1', 'feuil1', 'feuil 1', 'sheet 1'):
                return [[f"Compte : {sheet_title}"]] + sheet_rows
            return sheet_rows

        # Classeur Excel multi-feuilles : extraire tous les onglets avec en-têtes de section distincts
        all_rows = []
        for sheet_name, df in sheets_dict.items():
            if df.empty or len(df.values) == 0:
                continue
            sheet_rows = [[restore_formula_text(str(x)) if pd.notna(x) else '' for x in row] for row in df.values.tolist()]
            if any(any(str(c).strip() for c in r) for r in sheet_rows):
                all_rows.append([f"Compte : {sheet_name}"])
                all_rows.extend(sheet_rows)
                all_rows.append([])  # Ligne séparatrice
        return all_rows

    try:
        decoded = content.decode('utf-8-sig')
    except Exception:
        decoded = content.decode('latin-1')

    # Detect delimiter
    lines = [line for line in decoded.splitlines() if line.strip()]
    delim = ';'
    if lines:
        semi_count = sum(l.count(';') for l in lines[:10])
        comma_count = sum(l.count(',') for l in lines[:10])
        tab_count = sum(l.count('\t') for l in lines[:10])
        if tab_count > semi_count and tab_count > comma_count:
            delim = '\t'
        elif comma_count > semi_count:
            delim = ','

    reader = csv.reader(StringIO(decoded), delimiter=delim)
    return [[restore_formula_text(str(x).strip()) for x in row] for row in reader]


@router.post("/save_account_mapping")
def save_file_account_mapping(req: FileAccountMappingRequest, db: Session = Depends(get_db)):
    """Enregistre de manière persistante le mapping entre un libellé d'en-tête de fichier et un compte OmniBank."""
    from app.models import GlobalConfig
    import json
    if not req.section_title or not req.section_title.strip() or not req.account_id:
        raise HTTPException(status_code=400, detail="section_title et account_id sont requis.")

    clean_title = req.section_title.strip().lower()
    conf = db.query(GlobalConfig).filter(GlobalConfig.key == "file_account_mapping").first()
    mapping = {}
    if conf and conf.value:
        try:
            mapping = json.loads(conf.value)
        except Exception:
            mapping = {}

    mapping[clean_title] = int(req.account_id)

    if conf:
        conf.value = json.dumps(mapping)
    else:
        db.add(GlobalConfig(key="file_account_mapping", value=json.dumps(mapping)))
    db.commit()
    return {"ok": True, "mapped": {clean_title: req.account_id}}


@router.post("/inspect_file")
async def inspect_file(
    file: UploadFile = File(...),
    account_id: int = Form(None),
    db: Session = Depends(get_db)
):
    content = await read_upload(file)
    raw_data = await run_in_threadpool(parse_file_to_raw_data, file.filename, content)
    
    account_name = ""
    account_type = ""
    if account_id:
        acc = db.query(Account).filter(Account.id == account_id).first()
        if acc:
            account_name = acc.name
            account_type = acc.type or ""
            
    res = detect_multi_account_sections(raw_data, account_name, account_type)
    return res


@router.post("/import_to_pending")
async def import_to_pending(
    file: UploadFile = File(...),
    account_id: int = Form(None),
    section_title: str = Form(None),
    db: Session = Depends(get_db)
):
    from app.services.bank_sync_scheduler import save_pending_sync_data, CSV_IMPORT_CONN_ID

    content = await read_upload(file)
    raw_data = await run_in_threadpool(parse_file_to_raw_data, file.filename, content)

    accounts_out = extract_all_sections_parsed(
        raw_data=raw_data,
        db=db,
        explicit_account_id=account_id
    )

    if not accounts_out or not any(len(a.get("transactions", [])) > 0 for a in accounts_out):
        raise HTTPException(status_code=400, detail="Aucune opération bancaire valide n'a pu être extraite du fichier.")

    # Calculate overall file balance or per-account alerts
    first_balance = next((a.get("bank_balance") for a in accounts_out if a.get("bank_balance") is not None), None)
    merged_alerts = {}
    for a in accounts_out:
        if a.get("alerts"):
            merged_alerts.update(a["alerts"])

    preview_data = {
        "_source": "csv_import",
        "_csvAlerts": merged_alerts,
        "_fileBalance": first_balance,
        "accounts": accounts_out
    }

    # Process through Auto-Pilot / Modular Automations
    from app.services.autopilot_service import process_incoming_batch
    from app.routers.profiles import get_active_profile

    active_profile = get_active_profile()
    active_pid = active_profile.get("id", "default") if active_profile else "default"

    auto_summary = process_incoming_batch(db, CSV_IMPORT_CONN_ID, preview_data, profile_id=active_pid)
    autopilot_active = bool(auto_summary and auto_summary.get("status") == "completed")
    if autopilot_active:
        preview_data["_autopilot_summary"] = auto_summary

    # Créer une notification in-app d'import de fichier
    try:
        from app.models import Notification
        from datetime import datetime, timezone
        import json

        total_txs = sum(len(a.get("transactions", [])) for a in accounts_out)
        auto_reconciled = auto_summary.get("auto_reconciled", 0) if auto_summary else 0
        auto_committed = auto_summary.get("auto_committed", 0) if auto_summary else 0
        matches = 0
        new_txs = 0

        if autopilot_active and auto_summary:
            from app.services.bank_sync_scheduler import _PENDING_SYNC_DATA
            pending_accounts = _PENDING_SYNC_DATA.get(active_pid, {}).get(CSV_IMPORT_CONN_ID, {}).get("accounts", [])
        else:
            pending_accounts = accounts_out

        for a in pending_accounts:
            for tx in a.get("transactions", []):
                if tx.get("is_reconciled") and not tx.get("already_reconciled"):
                    matches += 1
                elif not tx.get("is_reconciled") and not tx.get("_excluded"):
                    new_txs += 1

        details_list = []
        if auto_reconciled == 1:
            details_list.append("🤖 1 opération rapprochée automatiquement")
        elif auto_reconciled > 1:
            details_list.append(f"🤖 {auto_reconciled} opérations rapprochées automatiquement")
        if auto_committed == 1:
            details_list.append("✨ 1 écriture enregistrée automatiquement")
        elif auto_committed > 1:
            details_list.append(f"✨ {auto_committed} écritures enregistrées automatiquement")
        if matches == 1:
            details_list.append("1 opération à rapprocher")
        elif matches > 1:
            details_list.append(f"{matches} opérations à rapprocher")
        if new_txs == 1:
            details_list.append("1 nouvelle opération")
        elif new_txs > 1:
            details_list.append(f"{new_txs} nouvelles opérations")
        if not details_list:
            details_list.append(f"{total_txs} opération(s) traitée(s)")

        fname = file.filename or "relevé.csv"
        notif = Notification(
            type="file_import",
            title="📊 Import Relevé Fichier",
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
        logger.warning(f"[CSVManager] Notification import non créée : {notif_err}")

    return preview_data


@router.post("/save_batch")
async def save_batch(data: dict, request: Request, db: Session = Depends(get_db)):
    import pandas as pd
    from datetime import datetime
    from app.services.history_service import record_action, snapshot_entity
    from app.models import GlobalConfig

    txs = data.get("transactions", [])
    account_id = data.get("account_id")

    from app.services.budget_service import is_org_mode as _org_mode_active
    is_org_mode = _org_mode_active(db)

    user_name = data.get("user_name") or request.headers.get("x-user-name")
    if user_name:
        from urllib.parse import unquote
        user_name = unquote(user_name)
    lang = (data.get("lang") or request.headers.get("accept-language", "")).split(",")[0][:2].lower()

    statement_label = "Manual statement" if lang == "en" else "Relevé de compte manuel"
    if is_org_mode and user_name and user_name.strip():
        creator_name = f"{user_name.strip()} ({statement_label})"
    else:
        creator_name = statement_label
    
    if account_id:
        try:
            account_id = int(account_id)
        except Exception:
            account_id = None
            
    imported = 0
    
    for tx in txs:
        if tx.get('is_reconciled') and tx.get('matched_db_id'):
            existing_tx = db.query(Transaction).filter(Transaction.id == tx['matched_db_id']).first()
            if existing_tx:
                before_snap = snapshot_entity(existing_tx)
                existing_tx.seen_by_bank()
                existing_tx.reconciliation_date = pd.to_datetime(tx['date_operation']).date()
                if account_id:
                    if float(tx['amount']) < 0 and not existing_tx.from_account_id:
                        existing_tx.from_account_id = account_id
                    elif float(tx['amount']) >= 0 and not existing_tx.to_account_id:
                        existing_tx.to_account_id = account_id
                record_action(db, "transaction", existing_tx.id, "UPDATE", before_snap, snapshot_entity(existing_tx), user_name=creator_name)
                imported += 1
                continue

        from_acc = account_id if account_id and float(tx['amount']) < 0 else None
        to_acc = account_id if account_id and float(tx['amount']) >= 0 else None
        
        tx_type = "neutral"
        cat_name = tx.get('category')
        if cat_name:
            cat_obj = db.query(Category).filter(Category.name == cat_name).first()
            if cat_obj and cat_obj.type and cat_obj.type != "neutral":
                tx_type = cat_obj.type
                
        if tx_type == "neutral":
            if from_acc and to_acc:
                tx_type = "transfer"
            elif not from_acc and to_acc:
                tx_type = "income"
            elif from_acc and not to_acc:
                tx_type = "expense_var"

        raw_lbl = tx.get("raw_description") or tx.get("description")
        clean_lbl = tx.get("description")

        new_tx = Transaction(
            date_operation=pd.to_datetime(tx['date_operation']).date(),
            date_saisie=pd.to_datetime(tx['date_operation']).date(),
            description=tx['description'],
            raw_description=raw_lbl,
            amount=abs(float(tx['amount'])),
            type=tx_type,
            category=cat_name,
            reconciliation_date=pd.to_datetime(tx['date_operation']).date(),
            from_account_id=from_acc,
            to_account_id=to_acc,
            attachments=tx.get('attachments'),
            check_slip_number=tx.get('check_slip_number'),
            created_by=creator_name,
            created_at=datetime.now().strftime("%Y-%m-%d %H:%M")
        )
        db.add(new_tx)
        db.flush()
        record_action(db, "transaction", new_tx.id, "CREATE", None, snapshot_entity(new_tx), user_name=creator_name)
        imported += 1
        
    db.commit()
    return {"imported": imported}

from typing import List
from fastapi import Form
import shutil
import uuid
from app.database import get_current_uploads_dir

@router.post("/upload_attachments")
async def upload_attachments(files: List[UploadFile] = File(...), relative_paths: str = Form(...)):
    import json
    import os
    try:
        paths = json.loads(relative_paths)
    except Exception:
        paths = []
        
    uploads_dir = get_current_uploads_dir()
    os.makedirs(uploads_dir, exist_ok=True)
    
    saved_files = {}
    for i, file in enumerate(files):
        filename = file.filename
        rel_path = paths[i] if i < len(paths) else filename
        unique_filename = f"{uuid.uuid4().hex[:8]}_{os.path.basename(filename)}"
        dst_path = os.path.join(uploads_dir, unique_filename)
        
        content = await read_upload(file)
        with open(dst_path, "wb") as buffer:
            buffer.write(content)

        saved_files[rel_path] = f"uploads/{unique_filename}"
        
    return {"saved": saved_files}
