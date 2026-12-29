"""
tests/test_csv_multi_account_import.py
--------------------------------------
Tests automatisés validant la Phase B :
1. Extraction multi-onglets XLSX avec conservation des sections de comptes
2. Mémorisation persistante du mapping fichier <-> compte dans GlobalConfig
3. Auto-assignation des comptes via mapping persistant
4. Ré-évaluation dynamique du rapprochement lors du changement de compte
"""
import io
import json
import pytest
import pandas as pd
from datetime import date
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from fastapi.testclient import TestClient

from app.database import Base, get_db
from app.models import Account, Transaction, GlobalConfig
from app.main import app
from app.routers.csv_manager import parse_file_to_raw_data, save_file_account_mapping
from app.routers.csv_parser import extract_all_sections_parsed
from app.services.bank_sync_service import re_evaluate_preview_data
from app.schemas.api_schemas import FileAccountMappingRequest


@pytest.fixture
def test_db():
    """Base SQLite en mémoire isolée."""
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture
def client(test_db):
    """Client FastAPI avec injection de la session test_db."""
    def override_get_db():
        try:
            yield test_db
        finally:
            pass

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


def create_mock_excel_bytes() -> bytes:
    """Génère un classeur XLSX en mémoire avec 2 onglets contenant des opérations."""
    buf = io.BytesIO()
    with pd.ExcelWriter(buf, engine='openpyxl') as writer:
        df_courant = pd.DataFrame([
            ["Date", "Libellé", "Montant"],
            ["01/03/2026", "Supermarché Bio", "-45,50"],
            ["02/03/2026", "Virement Salaire", "2500,00"],
        ])
        df_courant.to_excel(writer, sheet_name="Compte Courant", index=False, header=False)

        df_livret = pd.DataFrame([
            ["Date", "Libellé", "Montant"],
            ["05/03/2026", "Intérêts Trimestriels", "35,20"],
        ])
        df_livret.to_excel(writer, sheet_name="Livret A", index=False, header=False)

    return buf.getvalue()


def test_multi_sheet_xlsx_parsing():
    """Vérifie que parse_file_to_raw_data lit toutes les feuilles d'un classeur Excel."""
    excel_content = create_mock_excel_bytes()
    raw_data = parse_file_to_raw_data("releve_bancaire.xlsx", excel_content)

    assert len(raw_data) > 0
    # Vérifier que les en-têtes de section ont été injectés pour chaque feuille
    section_headers = [row[0] for row in raw_data if row and str(row[0]).startswith("Compte :")]
    assert "Compte : Compte Courant" in section_headers
    assert "Compte : Livret A" in section_headers


def test_extract_all_sections_parsed_multi_account(test_db):
    """Vérifie que extract_all_sections_parsed extrait les comptes et leurs opérations respectives."""
    # Créer les 2 comptes correspondants en base
    acc_courant = Account(name="Compte Courant", type="checking", initial_balance=1000.0)
    acc_livret = Account(name="Livret A", type="savings", initial_balance=5000.0)
    test_db.add_all([acc_courant, acc_livret])
    test_db.commit()
    test_db.refresh(acc_courant)
    test_db.refresh(acc_livret)

    excel_content = create_mock_excel_bytes()
    raw_data = parse_file_to_raw_data("releve.xlsx", excel_content)

    accounts_out = extract_all_sections_parsed(raw_data, db=test_db)
    assert len(accounts_out) == 2

    # Vérifier le Compte Courant
    courant_data = next((a for a in accounts_out if a.get("account_id") == acc_courant.id), None)
    assert courant_data is not None
    assert len(courant_data["transactions"]) == 2
    descriptions_courant = [t["description"] for t in courant_data["transactions"]]
    assert any("Bio" in d or "Supermarché" in d for d in descriptions_courant)
    assert any("Salaire" in d for d in descriptions_courant)

    # Vérifier le Livret A
    livret_data = next((a for a in accounts_out if a.get("account_id") == acc_livret.id), None)
    assert livret_data is not None
    assert len(livret_data["transactions"]) == 1
    assert any("Intérêts" in d or "Trimestriels" in d for d in [livret_data["transactions"][0]["description"]])


def test_persistent_file_account_mapping(test_db):
    """Vérifie la sauvegarde du mapping fichier <-> compte et son utilisation automatique."""
    acc_pro = Account(name="Compte Professionnel", type="checking", initial_balance=200.0)
    test_db.add(acc_pro)
    test_db.commit()
    test_db.refresh(acc_pro)

    # Enregistrer un mapping arbitraire
    req = FileAccountMappingRequest(section_title="Onglet Export Bank 2026", account_id=acc_pro.id)
    res = save_file_account_mapping(req, db=test_db)
    assert res["ok"] is True

    # Vérifier le stockage dans GlobalConfig
    conf = test_db.query(GlobalConfig).filter(GlobalConfig.key == "file_account_mapping").first()
    assert conf is not None
    mapping_dict = json.loads(conf.value)
    assert mapping_dict.get("onglet export bank 2026") == acc_pro.id

    # Simuler des raw_data avec cet intitulé de section
    raw_data = [
        ["Compte : Onglet Export Bank 2026"],
        ["Date", "Libellé", "Montant"],
        ["10/03/2026", "Prestation Conseil", "800,00"]
    ]

    accounts_out = extract_all_sections_parsed(raw_data, db=test_db)
    assert len(accounts_out) == 1
    assert accounts_out[0]["account_id"] == acc_pro.id
    assert len(accounts_out[0]["transactions"]) == 1


def test_re_evaluate_preview_on_account_change(test_db):
    """Vérifie que changer d'account_id ré-évalue en direct le rapprochement des opérations."""
    acc1 = Account(name="Compte 1", type="checking", initial_balance=500.0)
    acc2 = Account(name="Compte 2", type="checking", initial_balance=1500.0)
    test_db.add_all([acc1, acc2])
    test_db.commit()
    test_db.refresh(acc1)
    test_db.refresh(acc2)

    # Créer une opération existante dans Compte 1
    tx_db = Transaction(
        from_account_id=acc1.id,
        date_operation=date(2026, 3, 1),
        amount=45.50,
        type="expense_var",
        description="Courses Bio Match",
        reconciliation_date=None
    )
    test_db.add(tx_db)
    test_db.commit()
    test_db.refresh(tx_db)

    # Preview initialement assigné au Compte 2 (pas de rapprochement attendu)
    preview_data = {
        "_source": "csv_import",
        "accounts": [
            {
                "account_id": acc2.id,
                "account_name": "Compte 2",
                "transactions": [
                    {
                        "csv_id": "test_tx_1",
                        "date_operation": "2026-03-01",
                        "amount": 45.50,
                        "raw_amount": -45.50,
                        "description": "Courses Bio Match",
                        "is_reconciled": False,
                        "matched_db_id": None
                    }
                ]
            }
        ]
    }

    evaluated_acc2 = re_evaluate_preview_data(test_db, preview_data)
    tx_evaluated_2 = evaluated_acc2["accounts"][0]["transactions"][0]
    assert tx_evaluated_2["is_reconciled"] is False

    # Changement d'assignation vers Compte 1
    preview_data["accounts"][0]["account_id"] = acc1.id
    preview_data["accounts"][0]["account_name"] = "Compte 1"

    evaluated_acc1 = re_evaluate_preview_data(test_db, preview_data)
    tx_evaluated_1 = evaluated_acc1["accounts"][0]["transactions"][0]
    assert tx_evaluated_1["is_reconciled"] is True
    assert tx_evaluated_1["matched_db_id"] == tx_db.id


def test_api_save_account_mapping_endpoint(client, test_db):
    """Teste l'endpoint POST /api/csv/save_account_mapping via TestClient."""
    acc = Account(name="Compte Test API", type="checking", initial_balance=0.0)
    test_db.add(acc)
    test_db.commit()
    test_db.refresh(acc)

    payload = {
        "section_title": "Extrait Compte N°48593",
        "account_id": acc.id
    }
    resp = client.post("/api/csv/save_account_mapping", json=payload)
    assert resp.status_code == 200
    data = resp.json()
    assert data["ok"] is True
    assert "extrait compte n°48593" in data["mapped"]


def test_balance_rows_ignored_from_transactions(test_db):
    """Vérifie que les lignes d'arrêté ou de solde ('Solde au 06/09/2026') sont exclues des opérations et enregistrées en solde."""
    acc = Account(name="Compte Courant", type="checking", initial_balance=100.0)
    test_db.add(acc)
    test_db.commit()

    raw_data = [
        ["Date", "Description", "Montant"],
        ["01/09/2026", "Achat Carrefour", "-35,00"],
        ["06/09/2026", "Solde au 06/09/2026", "5718,76"],
        ["06/09/2026", "Virement Salaire", "2500,00"],
    ]

    accounts = extract_all_sections_parsed(raw_data, test_db)
    assert len(accounts) == 1
    txs = accounts[0]["transactions"]

    # Seules les 2 vraies opérations doivent être présentes (pas la ligne de solde)
    assert len(txs) == 2
    descs = [t["description"] for t in txs]
    assert "Achat Carrefour" in descs
    assert "Virement Salaire" in descs
    assert not any("solde au" in d.lower() for d in descs)

    # Le solde de compte doit avoir été capturé
    assert accounts[0]["bank_balance"] == 5718.76



def test_the_same_line_in_the_files_of_two_accounts_is_two_operations(test_db):
    """L'empreinte d'une ligne porte son compte ; celle des versions précédentes reste reconnue."""
    import hashlib
    test_db.add_all([Account(id=1, name="Compte Courant", type="checking"), Account(id=2, name="Livret", type="savings")])
    former = "csv_" + hashlib.sha256(b"2026-09-01_35.00_virement recu").hexdigest()[:12] + "_0"
    test_db.add(Transaction(description="Reçu", amount=35.0, type="income", to_account_id=1, csv_id=former,
                            date_operation=date(2026, 9, 1), reconciliation_date=date(2026, 9, 2)))
    test_db.commit()
    rows = [["Date", "Description", "Montant"], ["01/09/2026", "VIREMENT RECU", "35,00"], ["02/09/2026", "CB PAIN", "-3,00"]]
    known, new = (extract_all_sections_parsed(rows, test_db, explicit_account_id=a)[0]["transactions"][0] for a in (1, 2))
    assert known["csv_id"] == former and known["already_reconciled"]
    assert new["csv_id"] != former and not new["is_reconciled"]


def test_a_former_line_is_recognised_after_its_operation_changed_account(test_db):
    """Importée par une version précédente puis déplacée par l'utilisateur : réimporter le fichier ne la double pas."""
    import hashlib
    from app.services.history_service import record_action, snapshot_entity
    test_db.add_all([Account(id=1, name="Compte Courant", type="checking"), Account(id=2, name="Joint", type="checking")])
    former = "csv_" + hashlib.sha256(b"2026-09-01_40.00_cheque cadeau").hexdigest()[:12] + "_0"
    moved = Transaction(description="Cadeau", amount=40.0, type="expense", from_account_id=1, csv_id=former,
                        date_operation=date(2026, 9, 1), reconciliation_date=date(2026, 9, 2))
    test_db.add(moved)
    test_db.flush()
    record_action(test_db, "transaction", moved.id, "CREATE", None, snapshot_entity(moved))
    moved.from_account_id = 2
    test_db.commit()
    rows = [["Date", "Description", "Montant"], ["01/09/2026", "CHEQUE CADEAU", "-40,00"]]
    again = extract_all_sections_parsed(rows, test_db, explicit_account_id=1)[0]["transactions"][0]
    assert again["csv_id"] == former and again["already_reconciled"]


# ── Revue d'un fichier, Auto-Pilote éteint : ce que la revue montre est ce qui est enregistré ──

def _csv_file(*lines) -> bytes:
    """Fichier de banque : (jours avant aujourd'hui, libellé, montant signé)."""
    from datetime import timedelta
    rows = [f"{(date.today() - timedelta(days=ago)).strftime('%d/%m/%Y')};{label};{amount:.2f}".replace(".", ",")
            for ago, label, amount in lines]
    return "\n".join(["Date;Libelle;Montant"] + rows).encode("utf-8")


def _review_file(client, content: bytes, account_id: int) -> dict:
    """Le fichier tel que la fenêtre de revue le montre : lu, puis réévalué à l'ouverture (frontend/banking/review.ts)."""
    read = client.post("/api/csv/import_to_pending", files={"file": ("releve.csv", content, "text/csv")},
                       data={"account_id": str(account_id)})
    assert read.status_code == 200, read.text
    shown = client.post("/api/bank-sync/re-evaluate-preview", json={**read.json(), "rejected_matches": [], "force_matches": []})
    assert shown.status_code == 200, shown.text
    return shown.json()


def _validate_review(client, shown: dict) -> dict:
    """« Valider et Sauvegarder » : les lignes cochées, avec les seuls champs que la revue envoie (commitSync)."""
    sent = [{"account_id": acc["account_id"], "date_operation": tx["date_operation"], "description": tx["description"],
             "raw_description": tx.get("raw_description") or tx["description"], "amount": tx["raw_amount"],
             "raw_amount": tx["raw_amount"], "category": tx.get("category"), "csv_id": tx["csv_id"],
             "is_reconciled": tx["is_reconciled"], "already_reconciled": tx["already_reconciled"],
             "matched_db_id": tx["matched_db_id"], "is_coming": False, "attachments": None, "check_slip_number": None}
            for acc in shown["accounts"] for tx in acc["transactions"] if not tx.get("_excluded")]
    saved = client.post("/api/bank-sync/connections/-1/commit", json={"transactions": sent, "user_name": None, "lang": "fr"})
    assert saved.status_code == 200, saved.text
    return saved.json()


def _shown_as(shown: dict) -> list:
    return sorted((tx["raw_description"], "known" if tx["already_reconciled"] else "transfer_link" if tx.get("is_orphan_transfer_link")
                   else "match" if tx["is_reconciled"] else "new") for acc in shown["accounts"] for tx in acc["transactions"])


@pytest.fixture
def two_accounts(test_db):
    from app.services.bank_sync import pending_store
    pending_store._PENDING_SYNC_DATA.clear()
    test_db.add_all([Account(id=1, name="Compte courant", type="checking", initial_balance=1500.0),
                     Account(id=2, name="Livret A", type="savings", initial_balance=5000.0),
                     GlobalConfig(key="enable_ai", value="false")])
    test_db.commit()
    yield test_db
    pending_store._PENDING_SYNC_DATA.clear()


CURRENT_FILE = [(20, "CB BOULANGERIE DU PORT", -6.40), (18, "VIR VERS LIVRET A", -200.0), (9, "VIR DEPUIS LIVRET A", 300.0)]
SAVINGS_FILE = [(18, "VIR DE COMPTE COURANT", 200.0), (9, "VIR VERS COMPTE COURANT", -300.0)]


def _balances(db) -> dict:
    from app.services.finance_engine import calculate_balances
    db.expire_all()
    return {acc: round(amount, 2) for acc, amount in calculate_balances(db).items()}


def test_the_other_side_of_a_transfer_validated_in_the_review_counts_on_its_account(client, two_accounts):
    """Le second fichier apporte l'autre côté de virements déjà importés : la revue annonce des liaisons de virement,
    et les valider les fait. La revue ne renvoie pas `is_orphan_transfer_link` : sans lui, les lignes étaient pointées
    comme des prévisions (« 2 rapprochées ») sans jamais compter sur le livret, et revenaient à chaque import."""
    db = two_accounts
    assert _validate_review(client, _review_file(client, _csv_file(*CURRENT_FILE), 1))["imported"] == 3
    assert _balances(db) == {1: 1593.6, 2: 5000.0}

    shown = _review_file(client, _csv_file(*SAVINGS_FILE), 2)
    assert [kind for _label, kind in _shown_as(shown)] == ["transfer_link", "transfer_link"]
    assert _validate_review(client, shown)["reconciled"] == 2

    assert _balances(db) == {1: 1593.6, 2: 4900.0}
    transfers = sorted((tx.amount, tx.from_account_id, tx.to_account_id) for tx in db.query(Transaction).filter(Transaction.type == "transfer"))
    assert transfers == [(200.0, 1, 2), (300.0, 2, 1)]

    # Réimporter les deux fichiers : tout est connu, rien n'est doublé
    for content, account_id in ((_csv_file(*SAVINGS_FILE), 2), (_csv_file(*CURRENT_FILE), 1), (_csv_file(*SAVINGS_FILE), 2)):
        again = _review_file(client, content, account_id)
        assert {kind for _label, kind in _shown_as(again)} == {"known"}
        _validate_review(client, again)
    assert db.query(Transaction).count() == 3 and _balances(db) == {1: 1593.6, 2: 4900.0}


def test_a_transfer_side_stamped_without_its_transfer_is_made_at_the_next_import(client, two_accounts):
    """Base passée par l'ancien défaut : l'opération du compte courant porte l'empreinte de la ligne du livret, sans
    être devenue un virement. Réimporter le fichier du livret fait enfin le virement."""
    db = two_accounts
    _validate_review(client, _review_file(client, _csv_file(*CURRENT_FILE), 1))
    shown = _review_file(client, _csv_file(*SAVINGS_FILE[:1]), 2)
    line = shown["accounts"][0]["transactions"][0]
    db.get(Transaction, line["matched_db_id"]).csv_id = line["csv_id"]
    db.commit()

    again = _review_file(client, _csv_file(*SAVINGS_FILE[:1]), 2)
    assert _shown_as(again) == [("VIR DE COMPTE COURANT", "transfer_link")]
    assert _validate_review(client, again)["reconciled"] == 1
    assert _balances(db) == {1: 1593.6, 2: 5200.0}


def _read_online(db, ago: int, label: str, amount: float, ref: str) -> Transaction:
    from datetime import timedelta
    day = date.today() - timedelta(days=ago)
    tx = Transaction(description=label.title(), raw_description=label, amount=abs(amount), date_operation=day,
                     reconciliation_date=day, csv_id=f"woob_0001_{ref}", type="income" if amount > 0 else "expense_var",
                     **({"to_account_id": 1} if amount > 0 else {"from_account_id": 1}))
    db.add(tx)
    db.commit()
    return tx


def test_file_lines_already_read_online_stay_known_when_the_review_opens(client, two_accounts):
    """Le fichier redonne des lignes déjà lues par le relevé en ligne (`woob_…`) : connues à la lecture du fichier, elles
    le restent à l'ouverture de la revue et dans le sas. L'empreinte du fichier, donnée au moteur pour une ligne pas
    encore enregistrée, les cachait : toutes « à ajouter », donc doublées une fois validées."""
    from app.services.bank_sync.pending_store import get_all_pending_sync
    db = two_accounts
    _read_online(db, 8, "VIR LOYER RESIDENCE", -500.0, "a")
    _read_online(db, 6, "CB CAFE DES ARTS", -3.0, "b")
    # Deux cafés identiques le même jour dans le fichier, un seul lu en ligne : un connu, un nouveau
    content = _csv_file((8, "VIR LOYER RESIDENCE", -500.0), (6, "CB CAFE DES ARTS", -3.0), (6, "CB CAFE DES ARTS", -3.0))
    read = client.post("/api/csv/import_to_pending", files={"file": ("releve.csv", content, "text/csv")}, data={"account_id": "1"}).json()
    expected = [("CB CAFE DES ARTS", "known"), ("CB CAFE DES ARTS", "new"), ("VIR LOYER RESIDENCE", "known")]
    assert _shown_as(read) == expected

    assert _shown_as(get_all_pending_sync(db)) == expected
    shown = client.post("/api/bank-sync/re-evaluate-preview", json={**read, "rejected_matches": [], "force_matches": []}).json()
    assert _shown_as(shown) == expected

    assert _validate_review(client, shown)["imported"] == 1
    assert db.query(Transaction).count() == 3 and _balances(db)[1] == 1500.0 - 500.0 - 3.0 - 3.0


def test_a_file_that_stops_before_the_online_period_keeps_its_own_purchases(client, two_accounts):
    """Le fichier complète l'historique d'avant le relevé en ligne. Son achat du même montant qu'un autre, lu en ligne
    quelques jours plus tard, est un autre achat : le prendre pour « déjà connu » le ferait manquer au solde. Dans les
    jours que le fichier couvre, une opération lue en ligne reste reconnue, même à un jour d'écart."""
    db = two_accounts
    _read_online(db, 5, "CB BOULANGERIE SOLEIL", -10.0, "a")
    _read_online(db, 3, "CB PHARMACIE DU PARC", -15.0, "b")
    older = _csv_file((20, "PRLV EAU", -31.0), (8, "CB FLEURISTE", -15.0), (6, "CB PRESSE", -10.0))
    read = client.post("/api/csv/import_to_pending", files={"file": ("avant.csv", older, "text/csv")}, data={"account_id": "1"}).json()
    assert _shown_as(read) == [("CB FLEURISTE", "new"), ("CB PRESSE", "new"), ("PRLV EAU", "new")]
    shown = client.post("/api/bank-sync/re-evaluate-preview", json={**read, "rejected_matches": [], "force_matches": []}).json()
    assert _shown_as(shown) == _shown_as(read)
    assert _validate_review(client, shown)["imported"] == 3
    assert _balances(db)[1] == 1500.0 - 10.0 - 15.0 - 31.0 - 15.0 - 10.0

    # Un fichier qui couvre les jours du relevé en ligne : la boulangerie, datée d'un jour plus tôt, est la même
    whole = _csv_file((7, "CB LIBRAIRIE", -8.0), (6, "CB BOULANGERIE SOLEIL", -10.0), (2, "CB MARCHE", -4.0))
    read = client.post("/api/csv/import_to_pending", files={"file": ("tout.csv", whole, "text/csv")}, data={"account_id": "1"}).json()
    assert ("CB BOULANGERIE SOLEIL", "known") in _shown_as(read)


def test_a_match_refused_in_the_review_stays_refused_for_a_new_file_line(client, two_accounts):
    """La ligne nouvelle d'un fichier garde son empreinte pour les décisions prises à la main dans la revue."""
    from datetime import timedelta
    db = two_accounts
    planned = Transaction(description="Assurance habitation", amount=40.0, type="expense_var", from_account_id=1,
                          date_operation=date.today() - timedelta(days=5))
    db.add(planned)
    db.commit()
    read = client.post("/api/csv/import_to_pending", files={"file": ("releve.csv", _csv_file((5, "PRLV ASSURANCE HABITATION", -40.0)), "text/csv")},
                       data={"account_id": "1"}).json()
    line = read["accounts"][0]["transactions"][0]
    assert line["matched_db_id"] == planned.id
    refused = client.post("/api/bank-sync/re-evaluate-preview", json={
        **read, "rejected_matches": [{"csv_id": line["csv_id"], "db_id": planned.id}], "force_matches": []}).json()
    assert _shown_as(refused) == [("PRLV ASSURANCE HABITATION", "new")]


def test_one_file_with_both_accounts_and_auto_pilot_forms_its_transfers(client, two_accounts):
    """Auto-Pilote actif, un seul fichier avec les deux comptes : les deux côtés de chaque virement sont réunis sans
    erreur (les deux opérations portaient un instant la même ligne, et l'import échouait), et relire le fichier ne
    change rien."""
    from datetime import timedelta
    from app.services.autopilot_service import set_autopilot_enabled
    db = two_accounts
    set_autopilot_enabled(db, True, preset="full")
    day = lambda ago: (date.today() - timedelta(days=ago)).strftime("%d/%m/%Y")
    rows = lambda lines: [f"{day(ago)};{label};{amount:.2f}".replace(".", ",") for ago, label, amount in lines]
    content = "\n".join(["Compte : Compte courant", "Date;Libelle;Montant", *rows(CURRENT_FILE),
                         "Compte : Livret A", "Date;Libelle;Montant", *rows(SAVINGS_FILE)]).encode("utf-8")

    for _ in range(2):
        read = client.post("/api/csv/import_to_pending", files={"file": ("comptes.csv", content, "text/csv")})
        assert read.status_code == 200, read.text
        transfers = db.query(Transaction).filter(Transaction.type == "transfer").all()
        assert sorted((t.from_account_id, t.to_account_id, t.amount) for t in transfers) == [(1, 2, 200.0), (2, 1, 300.0)]
        assert all(t.csv_id and t.mirror_csv_id for t in transfers)
        assert db.query(Transaction).count() == 3
        assert _balances(db) == {1: 1500.0 - 6.40 - 200.0 + 300.0, 2: 5000.0 + 200.0 - 300.0}
        db.expire_all()
