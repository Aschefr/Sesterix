import pytest
from datetime import date, timedelta
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.models import Account, Transaction, Budget, BudgetCategory, BudgetAllocation, RecurrenceTemplate, GlobalConfig
from app.services.chat.chat_tools import (
    forecast_balances_history_tool,
    detect_anomalies_and_subscriptions_tool,
    get_budgets_status_tool,
    audit_transactions_integrity_tool,
    simulate_financial_scenario_tool,
)

SQLALCHEMY_DATABASE_URL = "sqlite:///:memory:"
engine = create_engine(SQLALCHEMY_DATABASE_URL, connect_args={"check_same_thread": False})
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

@pytest.fixture(scope="function")
def db_session():
    Base.metadata.create_all(bind=engine)
    db = TestingSessionLocal()
    
    # 1. Base Config
    db.add(GlobalConfig(key="base_currency", value="EUR"))
    db.add(GlobalConfig(key="base_pay_day", value="28"))
    
    # 2. Main Account & Savings Account
    acc_main = Account(id=1, name="CA Centre-Est", initial_balance=3000.0, is_closed=False, type="Courant")
    acc_savings = Account(id=2, name="Livret A", initial_balance=5000.0, is_closed=False, type="Épargne")
    db.add_all([acc_main, acc_savings])
    db.flush()
    
    db.add(GlobalConfig(key="main_account_id", value="1"))
    
    # 3. Paycheck override for testing
    today = date.today()
    # Paie du mois en cours : celle d'un mois suivant ne serait pas encore attendue les derniers jours du mois
    next_month_pay = date(today.year, today.month, 28)
    db.add(GlobalConfig(key="override_paycheck_date", value=next_month_pay.isoformat()))
    db.add(GlobalConfig(key="override_paycheck_amount", value="2500.0"))
    db.add(GlobalConfig(key="override_paycheck_period", value=f"{next_month_pay.year:04d}-{next_month_pay.month:02d}"))
    
    # 4. Recurrence templates
    tpl_rent = RecurrenceTemplate(id=1, description="Loyer", amount=800.0, type="expense_fixed", frequency="Monthly", day_of_month=5, from_account_id=1, is_closed=False)
    tpl_sub = RecurrenceTemplate(id=2, description="Netflix", amount=15.99, type="expense_fixed", frequency="Monthly", day_of_month=12, from_account_id=1, is_closed=False)
    db.add_all([tpl_rent, tpl_sub])
    
    # 5. Some past transactions for spending history
    for i in range(1, 4):
        past_date = today - timedelta(days=i * 28)
        db.add(Transaction(
            description="Salaire Entreprise",
            amount=2500.0,
            date_operation=past_date,
            reconciliation_date=past_date,
            type="income",
            to_account_id=1,
            category="Salaire",
            is_salary=True
        ))
        db.add(Transaction(
            description="Courses Alimentation",
            amount=80.0,
            date_operation=past_date + timedelta(days=2),
            reconciliation_date=past_date + timedelta(days=2),
            type="expense_var",
            from_account_id=1,
            category="Alimentation"
        ))
        db.add(Transaction(
            description="Abonnement Spotify",
            amount=10.99 if i > 1 else 12.99, # Simulates a price hike on recent charge!
            date_operation=past_date + timedelta(days=10),
            reconciliation_date=past_date + timedelta(days=10),
            type="expense_fixed",
            from_account_id=1,
            category="Abonnements"
        ))
        
    # 6. Budget envelope
    b_food = Budget(id=1, name="Alimentation", monthly_amount=300.0, envelope_type="spending", period="monthly", is_closed=False)
    db.add(b_food)
    db.flush()
    db.add(BudgetCategory(budget_id=1, category_name="Alimentation"))
    
    # 7. Unreconciled old transaction for auditor test (>35 days ago)
    old_unrec = Transaction(
        description="Paiement Oublié Resto",
        amount=45.0,
        date_operation=today - timedelta(days=40),
        reconciliation_date=None,
        type="expense_var",
        from_account_id=1,
        category="Restaurants"
    )
    db.add(old_unrec)
    
    db.commit()
    yield db
    db.close()
    Base.metadata.drop_all(bind=engine)

def test_forecast_balances_history_multicycle(db_session):
    """La prévision à 90 jours est celle du Cockpit : mêmes mois, mêmes revenus, mêmes soldes. Quand la prochaine
    période de paie tombe surtout dans le mois suivant (paie en fin de mois), l'assistant compte en périodes de paie :
    chaque mois s'ouvre sur la paie du mois précédent et finit avant la sienne, comme le bloc « mois suivant » du
    Cockpit, alors que la courbe sur 3 mois reste calendaire. Les salaires du jeu de test suivent la date du jour :
    les deux cas arrivent selon le jour, chacun est vérifié avec sa règle."""
    from app.services.simulator_engine import get_cockpit_forecast_summary
    from app.services.chat import figures
    result = forecast_balances_history_tool(db_session, days=90)

    assert "error" not in result
    assert result["forecast_days"] == 90
    assert len(result["monthly_breakdown"]) >= 3
    summary = get_cockpit_forecast_summary(db_session)
    cockpit = summary["trajectory_3m"]["months"]
    months = result["monthly_breakdown"]
    pay_cycle = figures.forecast(db_session, result["horizon_months"])["pay_cycle_months"]
    for i, (mine, ref) in enumerate(zip(months, cockpit)):
        assert mine["period"] == ref["month"]
        parts = mine["income_breakdown_euros"]
        assert round(sum(parts.values()), 2) == mine["projected_income_euros"]
        if not pay_cycle:
            assert mine["projected_income_euros"] == ref["income"]
            assert mine["projected_end_balance_euros"] == ref["end_balance"]
        elif i + 1 < len(months):
            # La paie de ce mois ouvre le suivant : elle quitte ce mois, celle du mois précédent y entre
            own_pay = months[i + 1]["income_breakdown_euros"]["expected_pay"]
            assert mine["projected_end_balance_euros"] == round(ref["end_balance"] - own_pay, 2)
            assert mine["projected_income_euros"] == round(ref["income"] - own_pay + parts["expected_pay"], 2)
    # La prochaine période de paie est celle du Cockpit, quelle que soit la convention
    nxt, ref = result["next_pay_period"], summary["next_month"]
    if nxt and ref.get("period_start"):
        assert (nxt["start"], nxt["end"]) == (ref["period_start"], ref["period_end"])
        assert nxt["projected_income_euros"] == ref["projected_income"]
        assert nxt["projected_end_balance_euros"] == ref["projected_end_balance"]
    assert result["monthly_breakdown"][-1]["projected_end_balance_euros"] > 0
    assert result["total_liquid_savings_cushion_euros"] >= 5000.0 # Patrimoine liquide total bien comptabilisé

def test_detect_anomalies_and_subscriptions(db_session):
    """Vérifie la détection d'abonnements, de hausses tarifaires et de risque de découvert."""
    result = detect_anomalies_and_subscriptions_tool(db_session)
    
    assert "detected_subscriptions" in result
    # Spotify doit être détecté comme abonnement
    subs_descs = [s["description"].lower() for s in result["detected_subscriptions"]]
    assert any("spotify" in s for s in subs_descs)
    
    # La hausse de Spotify (10.99 € -> 12.99 €) doit être détectée
    assert "price_increases_detected" in result
    price_hikes = [p["description"].lower() for p in result["price_increases_detected"]]
    assert any("spotify" in p for p in price_hikes)
    
    # Spotify n'est pas dans les templates officiels -> doit être dans unregistered_subscriptions
    unreg = [u["description"].lower() for u in result["unregistered_subscriptions"]]
    assert any("spotify" in u for u in unreg)

def test_get_budgets_status_historical_averages(db_session):
    """Vérifie que le statut des budgets remonte bien les moyennes réelles 3m et 6m."""
    result = get_budgets_status_tool(db_session)
    
    assert "budgets" in result
    b_food = next((b for b in result["budgets"] if b["name"] == "Alimentation"), None)
    assert b_food is not None
    assert "historical_monthly_avg_spent_3m" in b_food
    assert "historical_monthly_avg_spent_6m" in b_food
    assert b_food["historical_monthly_avg_spent_3m"] > 0

def test_audit_transactions_integrity(db_session):
    """Vérifie que l'auditeur détecte l'opération non rapprochée > 30j."""
    result = audit_transactions_integrity_tool(db_session)
    
    assert "summary" in result
    assert result["summary"]["unreconciled_past_count"] >= 1
    unrec_descs = [t["description"] for t in result["unreconciled_past_transactions"]]
    assert "Paiement Oublié Resto" in unrec_descs

def test_simulate_financial_scenario(db_session):
    """Vérifie que le simulateur calcule correctement l'impact d'un projet What-If."""
    result = simulate_financial_scenario_tool(
        db_session,
        horizon_months=12,
        project_name="Achat Vélo Électrique",
        one_off_amount=1500.0,
        recurring_monthly_amount=50.0,
        recurring_duration_months=12
    )
    
    assert result["project_name"] == "Achat Vélo Électrique"
    assert result["project_cost_summary"]["total_project_cost_euros"] == 2100.0
    assert "user_borrowing_capacity" in result
    assert result["user_borrowing_capacity"]["monthly_average_income_euros"] > 0
    assert "trajectory_comparison" in result
    assert "is_financially_viable" in result

def test_saving_recommendations_cold_start(db_session):
    """Vérifie que les recommandations d'épargne fonctionnent en cascade pour un profil neuf."""
    from app.services.chat.chat_tools import get_spending_trends_tool
    from app.models import Transaction
    
    db_session.query(Transaction).delete()
    db_session.commit()
    
    res = get_spending_trends_tool(db_session)["rule_50_30_20"]
    assert res["data_source_mode"] in ("projected_envelopes_and_templates", "projected_prudential_ratio")
    assert res["monthly_averages"]["income_euros"] == 2500.0
    assert "target_50_30_20_benchmarks" in res
    assert res["target_50_30_20_benchmarks"]["target_savings_20pct_euros"] == 500.0


def test_get_budgets_status_future_period(db_session):
    """Vérifie que get_budgets_status_tool détecte les périodes futures et projette les récurrences."""
    today = date.today()
    future_year = today.year + 1
    future_month = 9

    res = get_budgets_status_tool(db_session, year=future_year, month=future_month)
    assert "target_period" in res
    assert res["target_period"]["year"] == future_year
    assert res["target_period"]["month"] == future_month
    assert res["target_period"]["is_future"] is True
    assert res["target_period"]["is_past"] is False
    assert res["target_period"]["is_current"] is False

    # Check budget items
    assert len(res["budgets"]) > 0
    food_budget = next((b for b in res["budgets"] if b["name"] == "Alimentation"), None)
    assert food_budget is not None
    assert food_budget["is_future_period"] is True


def test_build_entity_snapshots_future_period(db_session):
    """Vérifie que build_entity_snapshots génère des snapshots correctement datés pour un mois futur."""
    from app.services.chat.chat_snapshot import build_entity_snapshots

    text_ai = "Votre budget Alimentation est bien dimensionné pour le mois prochain."
    today = date.today()
    future_year = today.year + 1
    future_month = 10

    snaps = build_entity_snapshots(text_ai, db_session, year=future_year, month=future_month)
    assert "budget:Alimentation" in snaps
    snap = snaps["budget:Alimentation"]
    assert snap["snapshot_year"] == future_year
    assert snap["snapshot_month"] == future_month
    assert snap["is_future"] is True


def test_get_recurrence_templates_tool_excludes_completed_occurrences(db_session):
    """Vérifie que get_recurrence_templates_tool et get_active_recurrence_templates excluent strictement les modèles dont max_occurrences est atteint."""
    from app.services.chat.chat_tools import get_recurrence_templates_tool, get_active_recurrence_templates

    # Template 10: 3 occurrences max, 3 déjà faites -> DOIT être exclu
    tpl_completed = RecurrenceTemplate(
        id=10,
        description="Delko - Freins Prius",
        amount=179.28,
        type="expense_var",
        category="Automobile",
        frequency="Monthly",
        day_of_month=18,
        max_occurrences=3,
        from_account_id=1,
        is_closed=False
    )
    # Template 11: 4 occurrences max, 2 faites -> DOIT rester actif (remaining=2)
    tpl_partial = RecurrenceTemplate(
        id=11,
        description="Paiement 4x Smartphone",
        amount=200.0,
        type="expense_var",
        category="High-Tech",
        frequency="Monthly",
        day_of_month=10,
        max_occurrences=4,
        from_account_id=1,
        is_closed=False
    )
    # Template 12: Illimité -> DOIT rester actif
    tpl_unlimited = RecurrenceTemplate(
        id=12,
        description="Assurance Habitation",
        amount=45.0,
        type="expense_fixed",
        category="Logement",
        frequency="Monthly",
        day_of_month=1,
        max_occurrences=None,
        from_account_id=1,
        is_closed=False
    )
    db_session.add_all([tpl_completed, tpl_partial, tpl_unlimited])
    db_session.flush()

    today = date.today()
    # 3 txs pour tpl_completed
    for i in range(3):
        db_session.add(Transaction(
            recurrence_id=10,
            description="Delko - Freins Prius",
            amount=179.28,
            date_operation=today - timedelta(days=30 * (3 - i)),
            reconciliation_date=today - timedelta(days=30 * (3 - i)),
            from_account_id=1,
            type="expense_var",
            category="Automobile"
        ))

    # 2 txs pour tpl_partial
    for i in range(2):
        db_session.add(Transaction(
            recurrence_id=11,
            description="Paiement 4x Smartphone",
            amount=200.0,
            date_operation=today - timedelta(days=30 * (2 - i)),
            reconciliation_date=today - timedelta(days=30 * (2 - i)),
            from_account_id=1,
            type="expense_var",
            category="High-Tech"
        ))

    db_session.commit()

    # 1. get_active_recurrence_templates
    active_tpls = get_active_recurrence_templates(db_session)
    active_ids = {t.id for t in active_tpls}
    assert 10 not in active_ids, "Le template 10 (Delko) avec 3/3 occurrences complétées ne doit PAS être dans les actifs"
    assert 11 in active_ids, "Le template 11 (2/4 occurrences) doit être actif"
    assert 12 in active_ids, "Le template 12 (illimité) doit être actif"

    # 2. get_recurrence_templates_tool (default include_completed=False)
    tool_res = get_recurrence_templates_tool(db_session)
    tool_ids = {t["id"] for t in tool_res["templates"]}
    assert 10 not in tool_ids
    assert 11 in tool_ids
    assert 12 in tool_ids

    # Vérifier les métadonnées du template partiel
    tpl_partial_data = next(t for t in tool_res["templates"] if t["id"] == 11)
    assert tpl_partial_data["max_occurrences"] == 4
    assert tpl_partial_data["occurrences_generated"] == 2
    assert tpl_partial_data["remaining_occurrences"] == 2
    assert tpl_partial_data["status"] == "active"
    assert tpl_partial_data["is_completed"] is False

    # 3. get_recurrence_templates_tool avec include_completed=True
    tool_all_res = get_recurrence_templates_tool(db_session, include_completed=True)
    all_tool_ids = {t["id"] for t in tool_all_res["templates"]}
    assert 10 in all_tool_ids
    tpl_completed_data = next(t for t in tool_all_res["templates"] if t["id"] == 10)
    assert tpl_completed_data["is_completed"] is True
    assert tpl_completed_data["status"] == "completed"
    assert tpl_completed_data["remaining_occurrences"] == 0


def test_close_recurrence_template_tool(db_session):
    """Vérifie que close_recurrence_template_tool propose puis clôture correctement une récurrence en purgeant le futur non rapproché tout en préservant le passé."""
    from app.services.chat.chat_tools import (
        close_recurrence_template_tool,
        get_recurrence_templates_tool,
    )

    today = date.today()
    tpl = RecurrenceTemplate(
        id=63,
        description="Wordpress.com - Domaine Lyris-projet.fr",
        amount=0.0,
        type="expense_fixed",
        category="Abonnements",
        frequency="Yearly",
        day_of_month=15,
        is_closed=False,
        from_account_id=1,
    )
    db_session.add(tpl)
    db_session.flush()

    # Past reconciled transaction (doit être préservée)
    past_tx = Transaction(
        recurrence_id=63,
        description="Wordpress.com - Domaine Lyris-projet.fr",
        amount=18.0,
        date_operation=today - timedelta(days=60),
        reconciliation_date=today - timedelta(days=60),
        from_account_id=1,
        type="expense_fixed",
        category="Abonnements",
    )
    # Future unreconciled transaction (doit être supprimée lors de la clôture)
    future_tx = Transaction(
        recurrence_id=63,
        description="Wordpress.com - Domaine Lyris-projet.fr",
        amount=18.0,
        date_operation=today + timedelta(days=30),
        reconciliation_date=None,
        from_account_id=1,
        type="expense_fixed",
        category="Abonnements",
    )
    db_session.add_all([past_tx, future_tx])
    db_session.commit()

    # 1. Vérification avec get_recurrence_templates_tool
    overview = get_recurrence_templates_tool(db_session, include_closed=True)
    tpl_data = next(t for t in overview["templates"] if t["id"] == 63)
    assert tpl_data["is_closed"] is False
    assert tpl_data["status"] == "active"

    # 2. Dry run / Proposition de clôture (force_write=False)
    proposal = close_recurrence_template_tool(db_session, template_id=63, force_write=False)
    assert proposal["success"] is True
    assert proposal["pending_validation"] is True
    assert proposal["template_id"] == 63
    assert proposal["is_closed"] is True
    # Le template ne doit pas encore être clôturé en base
    db_session.refresh(tpl)
    assert tpl.is_closed is False

    # 3. Exécution de la clôture (force_write=True)
    result = close_recurrence_template_tool(db_session, template_id=63, force_write=True)
    assert result["success"] is True
    assert result["template_id"] == 63
    assert result["future_transactions_purged"] == 1

    db_session.refresh(tpl)
    assert tpl.is_closed is True

    # La transaction passée rapprochée est préservée
    past_db = db_session.query(Transaction).filter(Transaction.recurrence_id == 63, Transaction.reconciliation_date != None).first()
    assert past_db is not None
    # La future non rapprochée est supprimée
    future_db = db_session.query(Transaction).filter(Transaction.recurrence_id == 63, Transaction.reconciliation_date == None).first()
    assert future_db is None

    # 4. get_recurrence_templates_tool reflète le nouvel état
    closed_view = get_recurrence_templates_tool(db_session, include_closed=True)
    closed_tpl_data = next(t for t in closed_view["templates"] if t["id"] == 63)
    assert closed_tpl_data["is_closed"] is True
    assert closed_tpl_data["status"] == "closed"

    # Et si include_closed=False, il est exclu
    active_only_view = get_recurrence_templates_tool(db_session, include_closed=False)
    active_ids = {t["id"] for t in active_only_view["templates"]}
    assert 63 not in active_ids


def test_get_upcoming_expenses_tool(db_session):
    """Vérifie que get_upcoming_expenses_tool retourne les transactions futures et identifie la plus grosse dépense."""
    from app.services.chat.tools.read_tools import get_upcoming_expenses_tool
    from app.models import Transaction, RecurrenceTemplate
    from datetime import date, timedelta

    today = date.today()
    # Créer 2 transactions futures non rapprochées
    tx_small = Transaction(
        id=901,
        date_operation=today + timedelta(days=2),
        description="Assurance Habitation",
        amount=48.0,
        type="expense_fixed",
        from_account_id=1,
        reconciliation_date=None
    )
    tx_big = Transaction(
        id=902,
        date_operation=today + timedelta(days=5),
        description="Complément Impôts",
        amount=331.0,
        type="expense_var",
        from_account_id=1,
        reconciliation_date=None
    )
    tx_after_pay = Transaction(
        id=903,
        date_operation=today + timedelta(days=25),
        description="Prêt Immobilier",
        amount=500.0,
        type="expense_fixed",
        from_account_id=1,
        reconciliation_date=None
    )
    db_session.add_all([tx_small, tx_big, tx_after_pay])
    db_session.commit()

    res = get_upcoming_expenses_tool(db_session, days=30, sort_by="amount")
    assert "summary" in res
    assert res["summary"]["total_upcoming_expenses_count"] >= 3
    assert res["summary"]["biggest_upcoming_expense_overall"] is not None
    assert res["summary"]["biggest_upcoming_expense_overall"]["amount"] == 800.0
    assert any(x["description"] == "Complément Impôts" for x in res["all_upcoming_expenses"])

    # Vérifier le tri chronologique
    res_date = get_upcoming_expenses_tool(db_session, days=30, sort_by="date")
    dates = [x["date"] for x in res_date["all_upcoming_expenses"]]
    assert dates == sorted(dates)


def test_recurrence_schedule_follows_the_last_operation_like_the_simulator(db_session):
    """Une trimestrielle créée depuis une opération pas encore pointée de novembre tombe en février, mai, août et
    novembre pour tous les outils, comme pour le simulateur (figures.commitments), et non en janvier, avril, juillet
    et octobre. Une annuelle suit sa dernière opération avant son mois enregistré."""
    from app.services.chat import figures
    from app.services.chat.tools.read_tools import get_recurrence_templates_tool, get_upcoming_expenses_tool

    db_session.add_all([
        RecurrenceTemplate(id=971, description="Assurance trimestrielle", amount=120.0, type="expense_fixed",
                           frequency="Quarterly", day_of_month=10, from_account_id=1, category="Assurance"),
        RecurrenceTemplate(id=972, description="Cotisation annuelle", amount=90.0, type="expense_fixed",
                           frequency="Yearly", day_of_month=28, month_of_year=3, from_account_id=1, category="Loisirs"),
        Transaction(date_operation=date(2025, 11, 10), description="Assurance trimestrielle", amount=120.0,
                    type="expense_fixed", from_account_id=1, recurrence_id=971, reconciliation_date=None),
        Transaction(date_operation=date(2025, 3, 28), description="Cotisation annuelle", amount=90.0,
                    type="expense_fixed", from_account_id=1, recurrence_id=972, reconciliation_date=date(2025, 3, 28)),
        Transaction(date_operation=date(2026, 4, 2), description="Cotisation annuelle", amount=90.0,
                    type="expense_fixed", from_account_id=1, recurrence_id=972, reconciliation_date=None),
    ])
    db_session.commit()

    templates = {t["id"]: t for t in get_recurrence_templates_tool(db_session)["templates"]}
    assert templates[971]["applicable_months"] == [2, 5, 8, 11]
    assert int(templates[971]["next_expected_date"][5:7]) in (2, 5, 8, 11)
    assert templates[972]["applicable_months"] == [4]
    assert templates[972]["last_payment_date"] == "2025-03-28"  # la dernière opération pointée reste le dernier paiement

    in_month = {m: {i["id"]: i["in_month"] for i in figures.commitments(db_session, month=m)["items"]} for m in range(1, 13)}
    assert [m for m in range(1, 13) if in_month[m][971]] == templates[971]["applicable_months"]
    assert [m for m in range(1, 13) if in_month[m][972]] == templates[972]["applicable_months"]

    upcoming = get_upcoming_expenses_tool(db_session, days=180)["all_upcoming_expenses"]
    quarterly = [u for u in upcoming if u.get("recurrence_id") == 971]
    assert len(quarterly) == 1 and int(quarterly[0]["date"][5:7]) in (2, 5, 8, 11)


def test_upcoming_expenses_do_not_propose_a_skipped_occurrence_again(db_session):
    """Une échéance sautée reste inscrite pour son mois : l'assistant ne la reprogramme pas comme dépense à venir."""
    from datetime import timedelta
    from app.services.chat.tools.read_tools import get_upcoming_expenses_tool

    due = date.today() + timedelta(days=12)
    db_session.add_all([
        RecurrenceTemplate(id=981, description="Salle de sport", amount=35.0, type="expense_fixed",
                           frequency="Monthly", day_of_month=due.day, from_account_id=1, category="Loisirs"),
        Transaction(date_operation=due, description="Salle de sport", amount=35.0, type="expense_fixed",
                    from_account_id=1, recurrence_id=981, reconciliation_date=None, is_skipped=True),
    ])
    db_session.commit()

    upcoming = get_upcoming_expenses_tool(db_session, days=20)["all_upcoming_expenses"]
    assert [u for u in upcoming if u.get("recurrence_id") == 981] == []
