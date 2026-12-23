import pytest
from datetime import date
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base, get_db
from app.main import app
from app.models import BankLabelMapping, Transaction
from app.services.smart_label_service import (
    normalize_raw_label,
    resolve_smart_label,
    resolve_smart_labels_batch,
)
from tests.autopilot_helpers import autopilot_on
from tests.operation_helpers import named_operation, old_rule


@pytest.fixture
def db_session():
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
def client(db_session):
    def override_get_db():
        try:
            yield db_session
        finally:
            pass

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


# ── TEST 1 : Normalisation des libellés bancaires ───────────────────
def test_normalize_raw_label():
    assert normalize_raw_label("CB CARREFOUR 74210 2489") == "CARREFOUR"
    assert normalize_raw_label("PRLV SEPA SAS SPB 948201") == "SAS SPB"
    assert normalize_raw_label("FULLI - mobilis") == "FULLI MOBILIS"
    assert normalize_raw_label("VIR SEPA MR DUPONT JEAN 01/02/2024") == "MR DUPONT JEAN"
    assert normalize_raw_label("COTIS MENSUELLE FORMULE TRANQUILLITE") == "FORMULE TRANQUILLITE"
    # Passerelles de paiement (Gateway stripping)
    assert normalize_raw_label("CB PAYPAL *STEAM GAMES 1234") == "STEAM GAMES"
    assert normalize_raw_label("PAYPAL *ALIEXPRESS") == "ALIEXPRESS"
    assert normalize_raw_label("CB SUMUP *BOULANGERIE") == "BOULANGERIE"
    assert normalize_raw_label("PRLV SEPA PAYPAL") == "PAYPAL"
    assert normalize_raw_label("") == ""


# ── TEST 2 : le nom vient des opérations déjà nommées ──────────────
def test_name_comes_from_operations_and_follows_a_rename(db_session):
    first = named_operation(db_session, "PRLV SEPA SAS SPB 948201", "Assurance Téléphone", "Assurances", days=35)
    resolved = resolve_smart_label(db_session, "PRLV SEPA SAS SPB 112233")
    assert (resolved["source"], resolved["description"], resolved["category"], resolved["confidence"]) == (
        "history", "Assurance Téléphone", "Assurances", 1.0)
    assert resolved["operation_ids"] == [first.id]

    first.description, first.category = "Assurance Mobile SPB", "Prévoyance"
    db_session.commit()
    resolved = resolve_smart_label(db_session, "PRLV SEPA SAS SPB 999999")
    assert (resolved["description"], resolved["category"]) == ("Assurance Mobile SPB", "Prévoyance")
    assert db_session.query(BankLabelMapping).count() == 0


# ── TEST 2.1 : Règle d'exclusion manuelle (Piste A - Ignorer) ───────
def test_ignored_rule_resolution_and_protection(db_session):
    # 1. Créer une règle d'exclusion (is_ignored=True)
    old_rule(db_session, "PRLV SEPA PAYPAL", is_ignored=True)

    # 2. Résoudre un libellé Paypal -> doit être "ignored" avec confiance 0.0
    resolved = resolve_smart_label(db_session, "PRLV SEPA PAYPAL EUROPE")
    assert resolved["source"] == "ignored"
    assert resolved["confidence"] == 0.0
    assert resolved["category"] is None

    # 3. Résolution par lot -> doit être "ignored"
    batch_res = resolve_smart_labels_batch(db_session, ["PRLV SEPA PAYPAL", "AUTRE"])
    assert batch_res["PRLV SEPA PAYPAL"]["source"] == "ignored"
    assert batch_res["PRLV SEPA PAYPAL"]["confidence"] == 0.0

    # 4. Une opération nommée ne lève pas l'exclusion
    named_operation(db_session, "PRLV SEPA PAYPAL", "Steam Games", "Jeux Vidéo")
    resolved_after = resolve_smart_label(db_session, "PRLV SEPA PAYPAL")
    assert resolved_after["source"] == "ignored"
    assert resolved_after["confidence"] == 0.0


# ── TEST 3 : Fuzzy Matching sur Historique & Détection d'Ambiguïté (Niveau 2 & Piste C) ──────────────
def test_fuzzy_match_history_and_ambiguity(db_session):
    # 1. Cas non ambigu : historique avec une seule catégorie cohérente
    past_tx = Transaction(
        date_saisie=date.today(),
        date_operation=date.today(),
        description="Fulli - Péages",
        amount=45.60,
        type="expense_var",
        category="Transports",
        reconciliation_date=date.today(),
    )
    db_session.add(past_tx)
    db_session.commit()

    resolved = resolve_smart_label(db_session, "FULLI - mobilis")
    assert resolved["source"] == "history"
    assert resolved["description"] == "Fulli"   # vu une seule fois : le détail n'est pas repris
    assert resolved["category"] == "Transports"
    assert resolved["confidence"] >= 0.75

    # 2. Cas ambigu (Piste C) : historique avec plusieurs catégories contradictoires pour un même terme
    tx_ambig_1 = Transaction(
        date_saisie=date.today(),
        date_operation=date.today(),
        description="Achat Bazar",
        amount=10.0,
        type="expense_var",
        category="Shopping",
        reconciliation_date=date.today(),
    )
    tx_ambig_2 = Transaction(
        date_saisie=date.today(),
        date_operation=date.today(),
        description="Achat Bazar",
        amount=15.0,
        type="expense_var",
        category="Alimentation",
        reconciliation_date=date.today(),
    )
    db_session.add_all([tx_ambig_1, tx_ambig_2])
    db_session.commit()

    resolved_ambig = resolve_smart_label(db_session, "CB ACHAT BAZAR 1234")
    assert resolved_ambig["source"] == "ambiguous"
    assert resolved_ambig["confidence"] == 0.0
    assert resolved_ambig["category"] is None


# ── TEST 4 : Résolution en Lot (Batch) ─────────────────────────────
def test_resolve_batch(db_session):
    old_rule(db_session, "CARREFOUR 1234", "Courses Carrefour", "Alimentation")

    past_tx = Transaction(
        date_saisie=date.today(),
        date_operation=date.today(),
        description="Abonnement Netflix",
        amount=17.99,
        type="expense_fixed",
        category="Abonnements",
        reconciliation_date=date.today(),
    )
    db_session.add(past_tx)
    db_session.commit()

    raw_list = [
        "CB CARREFOUR 75001 9876",
        "PRLV NETFLIX COM PARIS",
        "INCONNU TOTAL 9999"
    ]
    batch_results = resolve_smart_labels_batch(db_session, raw_list)

    assert "CB CARREFOUR 75001 9876" in batch_results
    assert batch_results["CB CARREFOUR 75001 9876"]["source"] == "rule"
    assert batch_results["CB CARREFOUR 75001 9876"]["description"] == "Courses Carrefour"

    assert "PRLV NETFLIX COM PARIS" in batch_results
    assert batch_results["PRLV NETFLIX COM PARIS"]["source"] == "history"
    assert batch_results["PRLV NETFLIX COM PARIS"]["description"] == "Abonnement Netflix"

    assert "INCONNU TOTAL 9999" in batch_results
    assert batch_results["INCONNU TOTAL 9999"]["source"] == "none"


# ── TEST 5 : Endpoints API FastAPI ─────────────────────────────────
def test_api_endpoints(client, db_session):
    # 1. Créer une règle manuellement
    res_create = client.post("/api/smart-labels/mappings", json={
        "raw_pattern": "TOTAL ACCESS",
        "clean_description": "Carburant Total",
        "category": "Véhicule"
    })
    assert res_create.status_code == 200
    data_create = res_create.json()
    assert data_create["ok"] is True
    mapping_id = data_create["id"]

    # 2. Créer une règle d'exclusion manuellement (is_ignored=True)
    res_create_ignored = client.post("/api/smart-labels/mappings", json={
        "raw_pattern": "PAYPAL",
        "is_ignored": True
    })
    assert res_create_ignored.status_code == 200
    assert res_create_ignored.json()["ok"] is True

    # 3. Lister les règles
    res_list = client.get("/api/smart-labels/mappings")
    assert res_list.status_code == 200
    mappings = res_list.json()
    assert len(mappings) >= 2
    assert any(m["clean_description"] == "Carburant Total" and not m["is_ignored"] for m in mappings)
    assert any(m["raw_pattern"] == "PAYPAL" and m["is_ignored"] for m in mappings)

    # 4. Résoudre un batch via API
    res_batch = client.post("/api/smart-labels/resolve-batch", json={
        "labels": ["CB TOTAL ACCESS RELAIS 1234", "PRLV PAYPAL EUROPE"]
    })
    assert res_batch.status_code == 200
    results = res_batch.json()["results"]
    assert "CB TOTAL ACCESS RELAIS 1234" in results
    assert results["CB TOTAL ACCESS RELAIS 1234"]["description"] == "Carburant Total"
    assert results["PRLV PAYPAL EUROPE"]["source"] == "ignored"

    # 5. Supprimer la règle
    res_del = client.delete(f"/api/smart-labels/mappings/{mapping_id}")
    assert res_del.status_code == 200
    assert res_del.json()["ok"] is True

    # 6. Vérifier suppression
    res_list2 = client.get("/api/smart-labels/mappings")
    assert not any(m["id"] == mapping_id for m in res_list2.json())


# ── TEST 8 : ancienne règle, tant qu'aucune opération ne porte le libellé ──
def test_old_rule_serves_until_an_operation_carries_the_label(db_session):
    old_rule(db_session, "CB BOULANGERIE DU PARC 92", "Boulangerie Du Parc", "Alimentation", is_manual=False)
    resolved = resolve_smart_label(db_session, "CB BOULANGERIE DU PARC 92")
    assert (resolved["source"], resolved["is_provisional"], resolved["confidence"]) == ("rule", True, 0.60)

    named_operation(db_session, "CB BOULANGERIE DU PARC 92", "Le fournil", "Boulangerie")
    for resolved in (resolve_smart_label(db_session, "CB BOULANGERIE DU PARC 92"),
                     resolve_smart_labels_batch(db_session, ["CB BOULANGERIE DU PARC 92"])["CB BOULANGERIE DU PARC 92"]):
        assert (resolved["source"], resolved["description"], resolved["category"]) == ("history", "Le fournil", "Boulangerie")


# ── TEST 9 : Marchands Caméléons Natifs (Amazon, Carrefour, Total...) ──
def test_multi_category_merchant_native_resolution(db_session):
    # Aucune règle en base, libellé Amazon brut
    resolved = resolve_smart_label(db_session, "CB AMAZON EU 1234 PARIS")
    assert resolved["source"] == "multi_category"
    assert resolved["is_multi_category"] is True
    assert resolved["description"] == "Amazon Eu Paris"
    assert resolved["category"] is None

    # Batch resolution avec un marchand caméléon : sans IA, un mot-clé lui donne une catégorie de départ à vérifier
    # (Amazon → Shopping) ; sans mot-clé (Total), il garde sa catégorie vide
    batch = resolve_smart_labels_batch(db_session, ["CB AMAZON EU 1234 PARIS", "CB TOTAL ACCESS"])
    assert batch["CB AMAZON EU 1234 PARIS"]["category"] == "Shopping"
    assert batch["CB AMAZON EU 1234 PARIS"]["is_multi_category"] is True
    assert batch["CB AMAZON EU 1234 PARIS"]["confidence"] < 0.85
    assert batch["CB TOTAL ACCESS"]["source"] == "multi_category"
    assert batch["CB TOTAL ACCESS"]["category"] is None


# ── TEST 10 : catégories dispersées ──
def test_scattered_categories_propose_the_last_one_to_review(db_session):
    raw = "CB BAZAR CENTRAL 75"
    named_operation(db_session, raw, "Bazar Central", "Loisirs", days=9)
    named_operation(db_session, raw, "Bazar Central", "Maison", days=4)
    resolved = resolve_smart_label(db_session, raw)
    assert (resolved["description"], resolved["category"], resolved["is_provisional"]) == ("Bazar Central", "Maison", True)


# ── TEST 12 : ActionHistory & Global Undo for BankLabelMapping ───────────────────
def test_smart_label_history_and_undo(client, db_session):
    from app.models import ActionHistory
    from app.services.history_service import undo_action

    # 1. Créer une règle via l'API
    res = client.post("/api/smart-labels/mappings", json={
        "raw_pattern": "MONOPRIX PARIS 11",
        "clean_description": "Monoprix",
        "category": "Alimentation"
    })
    assert res.status_code == 200
    mapping_id = res.json()["id"]

    # Vérifier l'enregistrement dans ActionHistory
    act_create = db_session.query(ActionHistory).filter(
        ActionHistory.entity_type == "bank_label_mapping",
        ActionHistory.entity_id == mapping_id,
        ActionHistory.action_type == "CREATE"
    ).first()
    assert act_create is not None

    # 2. En faire une enseigne à plusieurs catégories
    res_multi = client.post("/api/smart-labels/mappings", json={
        "raw_pattern": "MONOPRIX PARIS 11", "clean_description": "Monoprix", "is_multi_category": True})
    assert res_multi.status_code == 200

    act_update = db_session.query(ActionHistory).filter(
        ActionHistory.entity_type == "bank_label_mapping",
        ActionHistory.entity_id == mapping_id,
        ActionHistory.action_type == "UPDATE"
    ).order_by(ActionHistory.id.desc()).first()
    assert act_update is not None

    rule = db_session.query(BankLabelMapping).filter(BankLabelMapping.id == mapping_id).first()
    assert rule.is_multi_category is True

    # 3. Exécuter l'annulation globale (undo) de cette modification
    ok, err = undo_action(db_session, act_update)
    assert ok is True
    assert err is None
    db_session.commit()

    db_session.refresh(rule)
    assert rule.is_multi_category is False
    assert rule.category == "Alimentation"


# ── TEST 13 (T3.10) : Fallback IA Ollama Groupé par Lot (call_ollama_batch) ─────
def test_call_ollama_batch_success():
    from unittest.mock import patch, MagicMock
    from app.services.chat.ollama_client import call_ollama_batch
    import json

    cfg = {"enabled": True, "url": "http://localhost:11434", "model": "mistral"}
    categories = ["Alimentation", "Logement & Maison", "Sport & Loisirs"]
    descriptions = ["LEROY MERLIN", "DECATHLON", "BOUTIQUE INCONNUE"]

    mock_resp_content = json.dumps({
        "LEROY MERLIN": "Logement & Maison",
        "DECATHLON": "Sport & Loisirs",
        "BOUTIQUE INCONNUE": None
    })
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {"message": {"content": mock_resp_content}}

    with patch("httpx.post", return_value=mock_resp) as mock_post:
        result = call_ollama_batch(descriptions, categories, cfg)
        assert mock_post.called
        assert result["LEROY MERLIN"] == "Logement & Maison"
        assert result["DECATHLON"] == "Sport & Loisirs"
        assert result["BOUTIQUE INCONNUE"] is None


def test_call_ollama_batch_hallucination_discarded():
    from unittest.mock import patch, MagicMock
    from app.services.chat.ollama_client import call_ollama_batch
    import json

    cfg = {"enabled": True, "url": "http://localhost:11434", "model": "mistral"}
    categories = ["Alimentation", "Santé"]
    descriptions = ["MAGASIN BRICOLAGE", "PHARMACIE"]

    # Le LLM hallucine "Bricolage Fantaisiste" qui n'existe pas dans categories
    mock_resp_content = json.dumps({
        "MAGASIN BRICOLAGE": "Bricolage Fantaisiste",
        "PHARMACIE": "Santé"
    })
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {"message": {"content": mock_resp_content}}

    with patch("httpx.post", return_value=mock_resp):
        result = call_ollama_batch(descriptions, categories, cfg)
        # La catégorie hallucinée doit être immédiatement neutralisée à None
        assert result["MAGASIN BRICOLAGE"] is None
        assert result["PHARMACIE"] == "Santé"


def test_call_ollama_batch_offline_and_disabled_safety():
    from unittest.mock import patch
    import httpx
    from app.services.chat.ollama_client import call_ollama_batch

    descriptions = ["LEROY MERLIN"]
    categories = ["Logement & Maison"]

    # 1. IA désactivée -> 0 appel réseau
    with patch("httpx.post") as mock_post:
        res = call_ollama_batch(descriptions, categories, cfg={"enabled": False})
        assert mock_post.called is False
        assert res == {"LEROY MERLIN": None}

    # 2. IA activée mais serveur Ollama inaccessible / Timeout
    cfg = {"enabled": True, "url": "http://localhost:11434", "model": "mistral"}
    with patch("httpx.post", side_effect=httpx.ConnectError("Connection refused")):
        res = call_ollama_batch(descriptions, categories, cfg)
        # Ne doit JAMAIS lever d'exception
        assert res == {"LEROY MERLIN": None}


def test_t3_10_smart_label_batch_with_ai_fallback_integration(db_session):
    """Test officiel du Cahier de Recette T3.10 :
    Libellé brut : CB LEROY MERLIN BRICOLAGE (Marchand inconnu, IA Ollama connectée).
    Résolution avec fallback IA local groupé (call_ollama_batch).
    Prompt JSON strict envoyé à Ollama avec les catégories existantes.
    Catégorie choisie = 'Logement & Maison' en 1 seul batch."""
    from unittest.mock import patch, MagicMock
    from app.models import Category, GlobalConfig
    import json

    # 1. Initialiser les catégories dans la base SQLite
    db_session.add(Category(name="Alimentation", type="expense_var"))
    db_session.add(Category(name="Logement & Maison", type="expense_var"))
    db_session.add(Category(name="Santé", type="expense_var"))
    # Activer l'IA dans GlobalConfig
    db_session.add(GlobalConfig(key="enable_ai", value="true"))
    db_session.add(GlobalConfig(key="ollama_url", value="http://localhost:11434"))
    db_session.add(GlobalConfig(key="ollama_model", value="mistral"))
    db_session.commit()

    raw_label = "CB LEROY MERLIN BRICOLAGE 7501"

    mock_resp_content = json.dumps({
        "Leroy Merlin Bricolage": "Logement & Maison"
    })
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {"message": {"content": mock_resp_content}}

    with patch("httpx.post", return_value=mock_resp):
        # Appel du pipeline avec use_ai_fallback=True
        results = resolve_smart_labels_batch(db_session, [raw_label], use_ai_fallback=True)

        assert raw_label in results
        entry = results[raw_label]
        assert entry["source"] == "ai"
        assert entry["category"] == "Logement & Maison"
        assert entry["confidence"] == 0.85
        assert entry["description"] == "Leroy Merlin Bricolage"

        # Résolution unitaire
        single = resolve_smart_label(db_session, raw_label, use_ai_fallback=True)
        assert single["source"] == "ai"
        assert single["category"] == "Logement & Maison"
        assert single["confidence"] == 0.85


def test_ai_helpers_categorize_batch_endpoint(client, db_session):
    from unittest.mock import patch
    from app.models import Category

    db_session.add(Category(name="Alimentation", type="expense_var"))
    db_session.commit()

    with patch("app.services.chat.ollama_client.call_ollama_batch_async") as mock_async_batch:
        mock_async_batch.return_value = {"BOULANGERIE": "Alimentation"}
        res = client.post("/api/ai/categorize_batch", json={"descriptions": ["BOULANGERIE"]})
        assert res.status_code == 200
        assert res.json() == {"categories": {"BOULANGERIE": "Alimentation"}}


# ── TEST 17 : Garde-Fou Anti-Déchets IA & Ancrage dans les Habitudes ─────────────
def test_validate_ai_suggested_name_guardrail():
    from app.services.smart_label_service import validate_ai_suggested_name

    raw = "CB LEROY MERLIN BRICOLAGE 7501"
    clean = "LEROY MERLIN BRICOLAGE"
    habits = ["Amazon - Matériel divers", "Courses Monoprix", "Essence Total"]

    # 1. Nom propre ancré dans le commerçant réel -> Validé
    assert validate_ai_suggested_name("Leroy Merlin", raw, clean, habits) == "Leroy Merlin"

    # 2. Nom ancré dans les habitudes utilisateur -> Validé
    assert validate_ai_suggested_name("Amazon - Matériel divers", "CB AMZN MKTP 8492", "AMZN MKTP", habits) == "Amazon - Matériel divers"

    # 3. Hallucination totale non ancrée -> Rejetée (None)
    assert validate_ai_suggested_name("SpaceX Starlink Internet", raw, clean, habits) is None

    # 4. Mots parasites / génériques -> Rejetés (None)
    assert validate_ai_suggested_name("Achat", raw, clean, habits) is None
    assert validate_ai_suggested_name("Inconnu", raw, clean, habits) is None
    assert validate_ai_suggested_name("Paiement CB", raw, clean, habits) is None

    # 5. Phrases conversationnelles résiduelles de LLM -> Rejetées (None)
    assert validate_ai_suggested_name("Voici le nom : Leroy Merlin", raw, clean, habits) is None
    assert validate_ai_suggested_name("Je pense que c'est Leroy", raw, clean, habits) is None

    # 6. Caractères de syntaxe / balisage / trop long ou trop court -> Rejetés (None)
    assert validate_ai_suggested_name("{'name': 'Leroy'}", raw, clean, habits) is None
    assert validate_ai_suggested_name("A", raw, clean, habits) is None
    assert validate_ai_suggested_name("X" * 70, raw, clean, habits) is None


# ── TEST 18 : Endpoint API /api/smart-labels/simulate (Règle, Caméléon & IA) ─────
def test_simulate_smart_label_endpoint_with_rule(client, db_session):
    op = named_operation(db_session, "CB MONOPRIX NATION 75", "Monoprix Nation", "Alimentation")

    res = client.post("/api/smart-labels/simulate", json={"raw_label": "CB MONOPRIX NATION 75"})
    assert res.status_code == 200
    data = res.json()
    assert data["source"] == "history"
    assert data["description"] == "Monoprix Nation"
    assert data["category"] == "Alimentation"
    assert data["operations"] == [{"id": op.id, "date": op.date_operation.isoformat(), "description": "Monoprix Nation",
                                   "category": "Alimentation", "amount": 20.0}]


def test_simulate_smart_label_endpoint_chameleon(client, db_session):
    res = client.post("/api/smart-labels/simulate", json={"raw_label": "CB AMAZON EU 1234 PARIS"})
    assert res.status_code == 200
    data = res.json()
    # Sans IA, l'enseigne multi-catégories reçoit une catégorie de départ par mot-clé, à vérifier
    assert data["source"] == "keyword"
    assert data["is_multi_category"] is True
    assert data["category"] == "Shopping"
    assert "mot-clé" in data["explanation"]


def test_simulate_smart_label_endpoint_with_ai(client, db_session):
    from unittest.mock import patch, MagicMock
    from app.models import Category, GlobalConfig
    import json

    db_session.add(Category(name="Logement & Maison", type="expense_var"))
    db_session.add(GlobalConfig(key="enable_ai", value="true"))
    db_session.add(GlobalConfig(key="ollama_url", value="http://localhost:11434"))
    db_session.add(GlobalConfig(key="ollama_model", value="mistral"))
    db_session.commit()

    raw_label = "CB BRICORAMA BASTILLE 75011"

    mock_resp_content = json.dumps({
        "Bricorama Bastille": {
            "name": "Bricorama",
            "category": "Logement & Maison"
        }
    })
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {"message": {"content": mock_resp_content}}

    with patch("httpx.post", return_value=mock_resp):
        res = client.post("/api/smart-labels/simulate", json={
            "raw_label": raw_label,
            "use_ai_fallback": True
        })
        assert res.status_code == 200
        data = res.json()
        assert data["source"] == "ai"
        assert data["description"] == "Bricorama"
        assert data["category"] == "Logement & Maison"
        assert data["confidence"] == 0.85
        assert "modèle d'IA locale" in data["explanation"]


# ── TEST 25 : Jalon 3.8 Auto-Commit des nouvelles écritures courantes non ambiguës ──
def test_autopilot_auto_commit_unambiguous_new_entry(db_session):
    from datetime import date
    from app.models import Account, Category, BankLabelMapping, Transaction, AutopilotDecisionLog, GlobalConfig
    from app.services.autopilot_service import process_incoming_batch

    # 1. Configurer l'Auto-Pilote actif et un compte avec catégorie
    db_session.query(GlobalConfig).filter(GlobalConfig.key == "auto_pilot_enabled").delete()
    db_session.add(GlobalConfig(key="auto_pilot_enabled", value="true"))

    acc = Account(name="Compte Courant Test", type="checking", initial_balance=1000.0)
    db_session.add(acc)
    db_session.add(Category(name="Alimentation", type="expense_var"))
    db_session.commit()
    autopilot_on(db_session)

    # 2. Règle manuelle sanctuarisée
    db_session.add(BankLabelMapping(
        raw_pattern="MONOPRIX NATION",
        clean_description="Monoprix",
        category="Alimentation",
        is_manual=True,
        is_multi_category=False,
        match_count=5
    ))
    db_session.commit()

    # 3. Lot d'ingestion avec une dépense courante directe
    preview = {
        "accounts": [{
            "account_id": acc.id,
            "account_name": acc.name,
            "transactions": [{
                "csv_id": "csv_tx_monoprix_01",
                "date_operation": "2026-09-08",
                "raw_description": "CB MONOPRIX NATION 75012",
                "description": "CB MONOPRIX NATION 75012",
                "raw_amount": -38.50,
                "amount": 38.50,
                "is_reconciled": False,
                "matched_db_id": None,
                "is_coming": False
            }]
        }]
    }

    res = process_incoming_batch(db_session, 1, preview)

    assert res["status"] == "completed"
    assert res["auto_committed"] == 1
    assert res["auto_reconciled"] == 0
    assert res["pending"] == 0
    assert res["total"] == 1

    # Vérifier l'écriture en base
    created_tx = db_session.query(Transaction).filter(Transaction.csv_id == "csv_tx_monoprix_01").first()
    assert created_tx is not None
    assert created_tx.description == "Monoprix"
    assert created_tx.category == "Alimentation"
    assert created_tx.amount == 38.50
    assert created_tx.type == "expense_var"
    assert created_tx.from_account_id == acc.id
    assert created_tx.reconciliation_date == date.today()
    assert "Automatisme" in created_tx.created_by

    # Vérifier la trace dans AutopilotDecisionLog
    decision = db_session.query(AutopilotDecisionLog).filter(
        AutopilotDecisionLog.entity_id == created_tx.id,
        AutopilotDecisionLog.decision_type == "new_entry"
    ).first()
    assert decision is not None
    assert decision.action == "AUTO_COMMIT"
    assert decision.confidence_score >= 85.0
    assert decision.is_undone is False


# ── TEST 26 : Préservation de la zone d'arbitrage (Caméléon et Provisoire) ──
def test_autopilot_leaves_chameleon_and_provisional_in_pending(db_session):
    from app.models import Account, Category, BankLabelMapping, Transaction, GlobalConfig
    from app.services.autopilot_service import process_incoming_batch

    db_session.query(GlobalConfig).filter(GlobalConfig.key == "auto_pilot_enabled").delete()
    db_session.add(GlobalConfig(key="auto_pilot_enabled", value="true"))

    acc = Account(name="Compte Courant Test 2", type="checking", initial_balance=1500.0)
    db_session.add(acc)
    db_session.add(Category(name="Loisirs", type="expense_var"))
    db_session.commit()
    autopilot_on(db_session)

    # Règle caméléon (Amazon)
    db_session.add(BankLabelMapping(
        raw_pattern="AMAZON EU",
        clean_description="Amazon",
        category=None,
        is_manual=True,
        is_multi_category=True
    ))
    # Règle auto provisoire (N=1)
    db_session.add(BankLabelMapping(
        raw_pattern="KILOSHOP VINTAGE",
        clean_description="Kilo Shop",
        category="Loisirs",
        is_manual=False,
        is_multi_category=False,
        match_count=1
    ))
    db_session.commit()

    preview = {
        "accounts": [{
            "account_id": acc.id,
            "account_name": acc.name,
            "transactions": [
                {
                    "csv_id": "csv_tx_amazon_01",
                    "date_operation": "2026-09-08",
                    "raw_description": "CB AMAZON EU SARL",
                    "raw_amount": -45.00,
                    "is_reconciled": False,
                    "matched_db_id": None,
                    "is_coming": False
                },
                {
                    "csv_id": "csv_tx_kiloshop_01",
                    "date_operation": "2026-09-08",
                    "raw_description": "CB KILOSHOP VINTAGE PARIS",
                    "raw_amount": -22.00,
                    "is_reconciled": False,
                    "matched_db_id": None,
                    "is_coming": False
                }
            ]
        }]
    }

    res = process_incoming_batch(db_session, 1, preview)

    # Mode Full-Auto : enregistrées en base pour garantir l'alignement du solde, avec needs_review = True
    assert res["status"] == "completed"
    assert res["auto_committed"] == 2
    assert res["needs_review"] == 2
    assert res["pending"] == 0

    tx_list = db_session.query(Transaction).filter(Transaction.csv_id.in_(["csv_tx_amazon_01", "csv_tx_kiloshop_01"])).all()
    assert len(tx_list) == 2
    for t in tx_list:
        assert t.needs_review is True



# ── TEST 27 : Auto-Pilote inactif -> Délégation intégrale au Sas ──
def test_autopilot_disabled_delegates_everything_to_sas(db_session):
    from app.models import Account, GlobalConfig
    from app.services.autopilot_service import process_incoming_batch

    db_session.query(GlobalConfig).filter(GlobalConfig.key == "auto_pilot_enabled").delete()
    db_session.add(GlobalConfig(key="auto_pilot_enabled", value="false"))
    db_session.commit()

    acc = Account(name="Compte Test 3", type="checking", initial_balance=500.0)
    db_session.add(acc)
    db_session.commit()

    preview = {
        "accounts": [{
            "account_id": acc.id,
            "account_name": acc.name,
            "transactions": [{
                "csv_id": "csv_tx_off_01",
                "date_operation": "2026-09-08",
                "raw_description": "CB TEST",
                "raw_amount": -10.00,
                "is_reconciled": False,
                "matched_db_id": None,
                "is_coming": False
            }]
        }]
    }

    res = process_incoming_batch(db_session, 1, preview)

    assert res["status"] == "delegated_to_sas"
    assert res["auto_committed"] == 0
    assert res["auto_reconciled"] == 0
    assert res["pending"] == 1


def test_wero_transfer_not_confused_with_ca_refund(db_session):
    """
    Vérifie qu'un virement Wero personnel (ex: 'VIR INST WERO de LUCAS BLANCA') ne match pas
    abusivement une écriture 'CA Remboursement Cotisation carte' par inclusion erronée de 'CA' dans 'BLANCA'.
    """
    import datetime
    hist_tx = Transaction(
        description="CA Remboursement Cotisation carte",
        category="Remboursement",
        amount=10.15,
        type="income",
        date_operation=datetime.date(2026, 8, 1)
    )
    db_session.add(hist_tx)
    db_session.commit()

    raw_label = "VIR INST WERO de LUCAS BLANCA"
    res = resolve_smart_label(db_session, raw_label, use_ai_fallback=False, auto_fallback_category=True)

    assert res["description"] != "CA Remboursement Cotisation carte"
    assert res["category"] != "Remboursement"
    assert res["category"] == "Virements reçus"  # sans IA : virement entre personnes reconnu, à vérifier


def test_wero_standalone_name_rejected_by_validator():
    """
    Vérifie qu'une proposition de nom générique d'application de paiement (ex: 'Wero', 'Paylib', 'Lydia')
    est strictement rejetée par le garde-fou validate_ai_suggested_name afin de ne pas masquer le vrai destinataire.
    """
    from app.services.smart_label_service import validate_ai_suggested_name
    assert validate_ai_suggested_name("Wero", raw_label="VIR INST WERO de LUCAS BLANCA", clean_label="WERO DE LUCAS BLANCA") is None
    assert validate_ai_suggested_name("Paylib", raw_label="VIR PAYLIB DE DUPONT", clean_label="PAYLIB DUPONT") is None
    assert validate_ai_suggested_name("Lydia", raw_label="LYDIA REMBOURSEMENT PIERRE", clean_label="LYDIA PIERRE") is None
    # En revanche, un nom complet contenant le destinataire est accepté
    assert validate_ai_suggested_name("Lucas Blanca", raw_label="VIR INST WERO de LUCAS BLANCA", clean_label="WERO DE LUCAS BLANCA") == "Lucas Blanca"


def test_pending_sync_smart_source_ai_anti_demotion(db_session):
    """
    Vérifie qu'une transaction enrichie par l'IA (smart_source='ai') ou manuellement
    n'est jamais rétrogradée en 'fallback' (Fourre-tout) lors de la re-évaluation ou de la réouverture du sas.
    """
    from app.services.bank_sync_service import re_evaluate_preview_data
    preview_data = {
        "accounts": [
            {
                "account_id": 1,
                "account_name": "Compte Courant",
                "transactions": [
                    {
                        "csv_id": "tx_wero_ai_1",
                        "date_operation": "2026-09-09",
                        "raw_description": "VIR INST WERO de LUCAS BLANCA",
                        "description": "Wero - Lucas Blanca",
                        "category": "Transfert",
                        "amount": 10.15,
                        "raw_amount": 10.15,
                        "is_reconciled": False,
                        "smart_suggested": True,
                        "smart_source": "ai",
                        "smart_confidence": 0.85,
                        "smart_is_fallback": False
                    }
                ]
            }
        ]
    }
    # Exécution de la réévaluation déterministe (sans appel IA)
    res = re_evaluate_preview_data(db_session, preview_data, use_ai_fallback=False)
    tx_res = res["accounts"][0]["transactions"][0]

    # Doit rester strictement enrichi par l'IA, sans écrasement par le fallback
    assert tx_res["smart_source"] == "ai"
    assert tx_res["category"] == "Transfert"
    assert tx_res["description"] == "Wero - Lucas Blanca"
    assert tx_res["smart_is_fallback"] is False


# ── TEST 31 : Garde-fou de cohérence de type Recette vs Dépense ──
def test_autopilot_prevents_category_type_mismatch(db_session):
    """Vérifie qu'un crédit ne peut recevoir une catégorie de dépense, et bascule sur le filet recette."""
    from app.models import Account, Category, Transaction, GlobalConfig
    from app.services.autopilot_service import process_incoming_batch

    db_session.query(GlobalConfig).filter(GlobalConfig.key.in_(["auto_pilot_enabled", "auto_commit_incoming_transactions"])).delete()
    db_session.add(GlobalConfig(key="auto_commit_incoming_transactions", value="true"))
    db_session.add(GlobalConfig(key="auto_pilot_enabled", value="true"))  # interrupteur général

    acc = Account(name="Compte Courant Test Income", type="checking", initial_balance=1000.0)
    db_session.add(acc)
    db_session.add(Category(name="Informatique", type="expense_var"))
    db_session.add(Category(name="Revenus divers", type="income"))
    db_session.commit()

    # Simuler une transaction positive avec une catégorie de dépense suggérée (ex: IA erronée)
    preview = {
        "accounts": [{
            "account_id": acc.id,
            "transactions": [{
                "csv_id": "csv_tx_income_mismatch_01",
                "date_operation": "2026-09-21",
                "raw_description": "SHIFT4 LIMITED 143465985",
                "description": "Shift4 Limited",
                "category": "Informatique",
                "amount": 129.74,
                "raw_amount": 129.74,  # POSITIF = Recette
                "is_reconciled": False,
                "matched_db_id": None,
                "is_coming": False,
                "smart_suggested": True,
                "smart_source": "ai",
                "smart_confidence": 0.85
            }]
        }]
    }

    res = process_incoming_batch(db_session, 1, preview)
    assert res["auto_committed"] == 1

    created_tx = db_session.query(Transaction).filter(Transaction.csv_id == "csv_tx_income_mismatch_01").first()
    assert created_tx is not None
    assert created_tx.type == "income"
    # Le garde-fou doit avoir corrigé la catégorie vers une catégorie de type recette (Revenus divers)
    assert created_tx.category == "Revenus divers"


def test_raw_description_persistence_and_level2_history_match(db_session):
    """Vérifie que la persistance du raw_description permet au Niveau 2 (historique)
    de résoudre un libellé brut même quand la description a été complètement renommée."""
    from datetime import date
    from app.models import Transaction, Category
    from app.services.smart_label_service import resolve_smart_label

    db_session.add(Category(name="Rembours. Acmex", type="income"))
    tx = Transaction(
        date_operation=date.today(),
        description="Remboursement Acmex Notes de Frais",
        raw_description="SHIFT4 LIMITED 143465985",
        amount=129.74,
        type="income",
        category="Rembours. Acmex"
    )
    db_session.add(tx)
    db_session.commit()

    res = resolve_smart_label(db_session, "SHIFT4 LIMITED 143465985")
    assert res["source"] == "history"
    assert res["description"] == "Remboursement Acmex Notes de Frais"
    assert res["category"] == "Rembours. Acmex"
    assert res["confidence"] >= 0.75


def test_raw_description_batch_history_match(db_session):
    """Vérifie la résolution par lot (batch) sur raw_description via l'historique."""
    from datetime import date
    from app.models import Transaction, Category
    from app.services.smart_label_service import resolve_smart_labels_batch

    db_session.add(Category(name="Rembours. Acmex", type="income"))
    tx = Transaction(
        date_operation=date.today(),
        description="Remboursement Acmex Notes de Frais",
        raw_description="SHIFT4 LIMITED 143465985",
        amount=129.74,
        type="income",
        category="Rembours. Acmex"
    )
    db_session.add(tx)
    db_session.commit()

    batch_res = resolve_smart_labels_batch(db_session, ["SHIFT4 LIMITED 143465985"])
    assert "SHIFT4 LIMITED 143465985" in batch_res
    item = batch_res["SHIFT4 LIMITED 143465985"]
    assert item["source"] == "history"
    assert item["description"] == "Remboursement Acmex Notes de Frais"
    assert item["category"] == "Rembours. Acmex"
    assert item["confidence"] >= 0.75


def test_update_transaction_preserves_raw_description_and_matches_via_history(db_session):
    """Vérifie que l'édition d'une transaction préserve son raw_description, ne pollue pas
    BankLabelMapping, et permet au Niveau 2 (historique) de résoudre instantanément."""
    from datetime import date
    from app.models import Transaction, BankLabelMapping, Category
    from app.routers.transactions import update_transaction
    from app.schemas.api_schemas import TransactionUpdate
    from app.services.smart_label_service import resolve_smart_label

    db_session.add(Category(name="Rembours. Acmex", type="income"))
    tx = Transaction(
        date_operation=date.today(),
        description="Shift4 Limited",
        raw_description="SHIFT4 LIMITED 99999",
        amount=129.74,
        type="income",
        category=None
    )
    db_session.add(tx)
    db_session.commit()

    update_payload = TransactionUpdate(
        description="Remboursement Acmex Notes de Frais",
        category="Rembours. Acmex"
    )
    updated = update_transaction(tx_id=tx.id, tx_update=update_payload, db=db_session)
    assert updated.description == "Remboursement Acmex Notes de Frais"
    assert updated.category == "Rembours. Acmex"
    assert updated.raw_description == "SHIFT4 LIMITED 99999"

    # Vérifie que l'Atelier de règles n'a pas été pollué
    rule = db_session.query(BankLabelMapping).filter(
        BankLabelMapping.clean_description == "Remboursement Acmex Notes de Frais"
    ).first()
    assert rule is None

    # Mais la résolution via l'historique fonctionne immédiatement et parfaitement
    res = resolve_smart_label(db_session, "SHIFT4 LIMITED 99999")
    assert res["source"] == "history"
    assert res["description"] == "Remboursement Acmex Notes de Frais"
    assert res["category"] == "Rembours. Acmex"
    assert res["confidence"] >= 0.75


# ── TEST 25 : Correspondance directe avec les catégories actives (Niveau 2.5) ────────
def test_direct_category_matching_refund_bouilloire(db_session):
    """Vérifie que 'Remboursement Bouilloire Amazon' trouve directement la catégorie 'Remboursement'."""
    from app.models import Category
    from app.services.smart_label_service import resolve_smart_label, match_category_from_text

    db_session.add(Category(name="Remboursement", type="income", is_closed=False))
    db_session.add(Category(name="Revenus divers", type="income", is_closed=False))
    db_session.commit()

    # 1. Test unitaire du matcher
    match = match_category_from_text(db_session, "Remboursement Bouilloire Amazon", tx_type="income")
    assert match is not None
    cat_name, score, src = match
    assert cat_name == "Remboursement"
    assert score >= 0.90
    assert src == "category_match"

    # 2. Test du resolver complet
    res = resolve_smart_label(
        db_session,
        "Remboursement Bouilloire Amazon",
        use_ai_fallback=False,
        tx_type="income"
    )
    assert res["category"] == "Remboursement"
    assert res["source"] == "category_match"
    assert res["confidence"] >= 0.90


def test_simulate_endpoint_with_direct_category_and_tx_type(client, db_session):
    """Vérifie l'endpoint /api/smart-labels/simulate avec suggestion directe et tx_type."""
    from app.models import Category

    db_session.add(Category(name="Remboursement", type="income", is_closed=False))
    db_session.add(Category(name="Santé", type="expense_var", is_closed=False))
    db_session.commit()

    # Simulation d'un remboursement (crédit)
    resp = client.post("/api/smart-labels/simulate", json={
        "raw_label": "Remboursement Bouilloire Amazon",
        "tx_type": "income",
        "use_ai_fallback": True
    })
    assert resp.status_code == 200
    data = resp.json()
    assert data["category"] == "Remboursement"
    assert data["source"] == "category_match"
    assert "Remboursement" in data["explanation"]

    # Simulation avec amount positif (doit déduire income)
    resp2 = client.post("/api/smart-labels/simulate", json={
        "raw_label": "Remboursement Bouilloire Amazon",
        "amount": 45.99,
        "use_ai_fallback": True
    })
    assert resp2.status_code == 200
    data2 = resp2.json()
    assert data2["category"] == "Remboursement"
    assert data2["source"] == "category_match"

    # Simulation dépense santé
    resp3 = client.post("/api/smart-labels/simulate", json={
        "raw_label": "Pharmacie du Centre",
        "tx_type": "expense_var",
        "use_ai_fallback": True
    })
    assert resp3.status_code == 200
    data3 = resp3.json()
    assert data3["category"] == "Santé"
    assert data3["source"] == "category_keyword"


def test_multi_category_rule_preserves_explicit_category_match(client, db_session):
    """Vérifie que même si une règle multi-catégories 'Amazon' existe sans catégorie,
    un libellé 'Remboursement Amazon Bouilloire' assigne la catégorie 'Remboursement'."""
    from app.models import BankLabelMapping, Category
    from app.services.smart_label_service import resolve_smart_label

    db_session.add(Category(name="Remboursement", type="income", is_closed=False))
    db_session.add(BankLabelMapping(
        raw_pattern="AMAZON",
        clean_description="Amazon",
        category=None,
        is_multi_category=True,
        match_count=5
    ))
    db_session.commit()

    res = resolve_smart_label(db_session, "Remboursement Amazon Bouilloire", tx_type="income", use_ai_fallback=True)
    assert res["category"] == "Remboursement"
    assert res["source"] == "category_match"

    # Test via l'API simulate
    resp = client.post("/api/smart-labels/simulate", json={
        "raw_label": "Remboursement Amazon Bouilloire",
        "tx_type": "income",
        "use_ai_fallback": True
    })
    assert resp.status_code == 200
    assert resp.json()["category"] == "Remboursement"


def test_long_statement_prefix_matches_concise_history(db_session):
    """Vérifie qu'un libellé bancaire brut long d'employeur ('ACMEX REINFORCEMENTS ACMEX REI')
    matche l'historique concis ('Acmex') et récupère la catégorie 'Salaire'."""
    from datetime import date
    from app.models import Category, Transaction
    db_session.add(Category(name="Salaire", type="income", is_closed=False))
    db_session.add(Category(name="Rembours. Acmex", type="income", is_closed=False))
    
    # Ajouter des salaires passés dans l'historique
    for m in range(1, 4):
        db_session.add(Transaction(
            date_saisie=date(2026, m, 28),
            date_operation=date(2026, m, 28),
            description="Acmex",
            amount=2500.0,
            type="income",
            category="Salaire",
            reconciliation_date=date(2026, m, 28)
        ))
    db_session.commit()

    # Résolution du libellé bancaire long
    res = resolve_smart_label(db_session, "ACMEX REINFORCEMENTS ACMEX REI", tx_type="income")
    assert res["category"] == "Salaire"
    assert res["source"] == "history"
    assert res["confidence"] >= 0.85
    assert res["description"] == "Acmex"


def test_composite_category_does_not_hijack_single_token(db_session):
    """Vérifie qu'une catégorie composite comme 'Rembours. Acmex' ne s'attribue pas
    avec un score d'auto-commit (0.85) quand seul un mot sur deux est présent."""
    from app.models import Category
    db_session.add(Category(name="Rembours. Acmex", type="income", is_closed=False))
    db_session.commit()

    # Sans historique ni règle, seulement "ACMEX..." dans le libellé (sans "rembours")
    res = resolve_smart_label(db_session, "ACMEX REINFORCEMENTS ACMEX REI", tx_type="income")
    # Le score doit être plafonné à 0.45 (pas de seuil d'auto-commit)
    assert res["confidence"] <= 0.50


def test_carburant_total_not_polluted_by_city_name(db_session):
    """Vérifie que des commerces sans rapport partageant un nom de ville (La Tour du Pin)
    ne polluent pas le matching d'une station service Carburant Total."""
    from datetime import date
    from app.models import Category, Transaction

    db_session.add(Category(name="Essence", type="expense_var", is_closed=False))
    db_session.add(Category(name="Medecin", type="expense_var", is_closed=False))
    db_session.add(Category(name="Divers", type="expense_var", is_closed=False))

    # Historique avec optique et train dans la même ville
    db_session.add(Transaction(
        date_saisie=date.today(),
        date_operation=date.today(),
        description="Centre vision la tour du pin",
        amount=50.0,
        type="expense_var",
        category="Medecin",
        reconciliation_date=date.today()
    ))
    db_session.add(Transaction(
        date_saisie=date.today(),
        date_operation=date.today(),
        description="Trainline - La tour du pin",
        amount=15.0,
        type="expense_var",
        category="Divers",
        reconciliation_date=date.today()
    ))
    # Transaction de carburant réelle
    db_session.add(Transaction(
        date_saisie=date.today(),
        date_operation=date.today(),
        description="Essence (Total la tour Alp'Garage)",
        amount=65.0,
        type="expense_var",
        category="Essence",
        reconciliation_date=date.today()
    ))
    db_session.commit()

    # Résolution de la nouvelle opération bancaire
    res = resolve_smart_label(db_session, "Carburant Total La Tour du Pin", tx_type="expense_var")
    assert res["category"] == "Essence"
    assert res["source"] in ("history", "category_keyword")
    assert res["confidence"] >= 0.75


def test_ambiguity_falls_through_to_semantic_category(db_session):
    """Vérifie qu'en cas d'historique ambigu (plusieurs catégories sans consensus),
    le pipeline continue vers la détection sémantique directe avant d'abandonner."""
    from datetime import date
    from app.models import Category, Transaction

    db_session.add(Category(name="Essence", type="expense_var", is_closed=False))
    db_session.add(Category(name="Shopping", type="expense_var", is_closed=False))

    # Historique conflictuel sur un motif générique sans consensus
    db_session.add(Transaction(
        date_saisie=date.today(),
        date_operation=date.today(),
        description="Carburant Express Multi",
        amount=40.0,
        type="expense_var",
        category="Shopping",
        reconciliation_date=date.today()
    ))
    db_session.add(Transaction(
        date_saisie=date.today(),
        date_operation=date.today(),
        description="Carburant Express Multi",
        amount=45.0,
        type="expense_var",
        category="Essence",
        reconciliation_date=date.today()
    ))
    db_session.commit()

    # Résolution : bien que l'historique soit 50/50, le mot-clé sémantique 'Carburant'
    # doit orienter vers la catégorie active 'Essence'
    res = resolve_smart_label(db_session, "Carburant Express Multi", tx_type="expense_var")
    assert res["category"] == "Essence"















