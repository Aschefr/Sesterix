"""Préférences d'affichage des enveloppes : enveloppes épinglées et totaux sans les charges prévues
(barre latérale), propres au profil."""
from datetime import date

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.models import Account, Base, Budget, BudgetCategory, GlobalConfig, Transaction
from app.routers import stats
from app.services import budget_service as bs
from app.services import stats_cache

TODAY = date.today()


@pytest.fixture
def db(monkeypatch):
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    s = sessionmaker(bind=engine)()
    s.add(Account(id=1, name="Courant"))
    s.commit()
    monkeypatch.setattr(stats_cache, "get", lambda *a, **k: None)
    monkeypatch.setattr(stats_cache, "set", lambda *a, **k: None)
    yield s
    s.close()


def _envelope(db, name, cat, amount, fixed=False):
    b = Budget(name=name, monthly_amount=amount, period="monthly", envelope_type="spending")
    db.add(b)
    db.flush()
    db.add(BudgetCategory(budget_id=b.id, category_name=cat))
    # Une charge fixe : dépense rattachée à une récurrence
    db.add(Transaction(date_operation=TODAY, description=cat, amount=-40.0, type="expense_fixed" if fixed else "expense_var",
                       category=cat, from_account_id=1, recurrence_id=7 if fixed else None))
    db.commit()
    return b


def _set(db, **conf):
    for k, v in conf.items():
        db.add(GlobalConfig(key=k, value=v))
    db.commit()


def test_defaults_pin_nothing_show_totals_and_exclude_fixed(db):
    assert bs.budget_display_prefs(db) == {"pinned_ids": [], "sidebar_totals": True, "totals_exclude_fixed": True}


def test_malformed_pinned_list_is_ignored(db):
    _set(db, budget_pinned_ids="oops")
    assert bs.budget_display_prefs(db)["pinned_ids"] == []


def test_sidebar_totals_leave_out_fixed_charges_and_list_pinned_envelopes(db):
    food = _envelope(db, "Courses", "Alimentation", 300.0)
    rent = _envelope(db, "Loyer", "Logement", 800.0, fixed=True)
    _set(db, budget_pinned_ids=f"[{rent.id}, {food.id}]")

    data = stats.get_dashboard_stats(db=db)
    monthly = data["budget_summary"]["monthly"]
    assert monthly["target"] == 300.0 and monthly["reconciled_expenses"] == 40.0
    assert data["budget_display"]["fixed_excluded"] == {"monthly": 1}
    # Ordre d'épinglage conservé, charges prévues comprises
    assert [b["name"] for b in data["budget_pinned"]] == ["Loyer", "Courses"]


def test_totals_can_include_fixed_charges(db):
    _envelope(db, "Courses", "Alimentation", 300.0)
    _envelope(db, "Loyer", "Logement", 800.0, fixed=True)
    _set(db, budget_totals_exclude_fixed="false", budget_sidebar_totals="false")

    data = stats.get_dashboard_stats(db=db)
    assert data["budget_summary"]["monthly"]["target"] == 1100.0
    assert data["budget_display"] == {**data["budget_display"], "show_totals": False, "fixed_excluded": {}}


def test_dashboard_sends_the_budget_curve_only_in_organisation_mode(db, monkeypatch):
    """La courbe « Budget engagé » finit sur ce que la tuile additionne : le dépensé à date des groupes dotés."""
    _envelope(db, "Sorties", "Sorties", 300.0)
    _envelope(db, "Sans montant", "Divers", 0.0).period = "yearly"  # groupe sans montant : la tuile l'écarte
    db.add(Budget(name="Tirelire", monthly_amount=500.0, period="indefinite", envelope_type="savings"))
    db.commit()

    assert stats.get_dashboard_stats(db=db)["budget_execution"] is None

    monkeypatch.setattr(bs, "is_org_mode", lambda db: True)
    data = stats.get_dashboard_stats(db=db)
    tile = sum(g["reconciled_expenses"] for g in data["budget_summary"].values() if g["target"] > 0)
    assert tile == 40.0
    assert data["budget_execution"] == [{"date": TODAY.isoformat(), "total": 40.0}]


def test_budget_curve_keeps_one_starting_point_before_the_drawn_span():
    """Seuls les jours tracés servent : ce qui précède tient dans un seul point de départ."""
    days = {date(2020, 1, 5): 10.0, date(2021, 3, 9): 20.0, date(2024, 2, 1): 5.0, date(2024, 2, 3): 1.5}
    assert bs.execution_curve([{"daily": days}], since=date(2024, 1, 1)) == [
        {"date": "2021-03-09", "total": 30.0}, {"date": "2024-02-01", "total": 35.0}, {"date": "2024-02-03", "total": 36.5}]
    assert bs.execution_curve([{"daily": days}], since=date(2019, 1, 1))[0] == {"date": "2020-01-05", "total": 10.0}
    assert bs.execution_curve([{"daily": {}}], since=date(2024, 1, 1)) == []


def test_over_envelopes_are_counted_once_with_the_worst_one(db):
    """Cockpit, bloc « À faire » : une seule ligne, le nombre d'enveloppes dépassées et la plus dépassée."""
    _envelope(db, "Courses", "Alimentation", 300.0)
    assert stats.get_dashboard_stats(db=db)["budget_over"] is None

    small = _envelope(db, "Sorties", "Loisirs", 35.0)       # 40 dépensés : 5 de trop
    worst = _envelope(db, "Cadeaux", "Cadeaux", 10.0)       # 40 dépensés : 30 de trop
    # Le long terme et une enveloppe datée terminée ne sont pas « à surveiller » sur la page Budgets : pas ici non plus
    long_term = _envelope(db, "Travaux", "Travaux", 10.0)
    long_term.period = "indefinite"
    db.commit()

    over = stats.get_dashboard_stats(db=db)["budget_over"]
    assert over == {"count": 2, "id": worst.id, "name": "Cadeaux", "amount": 30.0}
    assert small.id != over["id"]


def test_pinned_envelopes_and_savings_carry_their_icon(db):
    food = _envelope(db, "Courses", "Alimentation", 300.0)
    food.icon = "gift"
    db.add(Budget(name="Vacances", monthly_amount=500.0, period="indefinite", envelope_type="savings", icon="barbell"))
    _set(db, budget_pinned_ids=f"[{food.id}]")

    data = stats.get_dashboard_stats(db=db)
    assert data["budget_pinned"][0]["icon"] == "gift" and data["budget_pinned"][0]["categories"] == ["Alimentation"]
    assert data["savings_details"][0]["icon"] == "barbell"
