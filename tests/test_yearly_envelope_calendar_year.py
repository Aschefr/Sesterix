"""Enveloppes annuelles : toujours l'année civile, même quand la période de paie est à cheval sur deux années
(paie fin décembre, consultation début janvier). Le Cockpit, le résumé des comptes, l'assistant et les alertes
lisent ce calcul avec la période de paie en cours."""
from datetime import date

import pytest
from freezegun import freeze_time
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.models import Base, Budget, BudgetCategory, Notification, Transaction
from app.services import budget_service as bs
from app.services import finance_engine

PAYS = [date(2026, 12, 30), date(2026, 11, 30), date(2026, 10, 30), date(2026, 9, 30)]


@pytest.fixture
def db(monkeypatch):
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    s = sessionmaker(bind=engine)()
    # Dernière paie le 30 décembre 2026, la suivante attendue le 29 janvier 2027
    monkeypatch.setattr(finance_engine, "predict_next_paycheck", lambda db: {
        "date": date(2027, 1, 29), "amount": 2500.0, "history": [{"date": p.isoformat()} for p in PAYS]})
    yield s
    s.close()


def _envelope(db, name, cat, amount, period):
    b = Budget(name=name, monthly_amount=amount, period=period, envelope_type="spending")
    db.add(b)
    db.flush()
    db.add(BudgetCategory(budget_id=b.id, category_name=cat))
    db.commit()


def _spend(db, cat, amount, when):
    db.add(Transaction(date_operation=when, description=cat, amount=-amount, type="expense_var", category=cat,
                       from_account_id=1))
    db.commit()


def _seed(db):
    _envelope(db, "Abonnements", "Abonnements", 200.0, "yearly")
    _envelope(db, "Courses", "Courses", 400.0, "monthly")
    _spend(db, "Abonnements", 310.0, date(2026, 6, 15))   # l'année passée, au-dessus du plafond
    _spend(db, "Courses", 45.0, date(2026, 12, 31))       # dans la période de paie en cours


def _row(data, name):
    return next(b for b in data["budgets"] if b["name"] == name)


@freeze_time("2027-01-01 12:00:00")
def test_yearly_envelope_restarts_on_january_first_inside_a_pay_period(db):
    _seed(db)
    assert bs.budget_period(db, 0)["start"] == "2026-12-30"
    data = bs.get_budget_status_data(db=db, period_filter="all", cycle_offset=0)
    yearly = _row(data, "Abonnements")
    assert yearly["spent_to_date"] == 0.0 and yearly["status"] == "ok"
    assert data["statusByType"]["yearly"]["year"] == 2027
    # La page Budgets (année demandée) et la période de paie disent la même chose
    page = bs.get_budget_status_data(db=db, period_filter="yearly", year=2027)
    assert _row(page, "Abonnements")["spent_to_date"] == yearly["spent_to_date"]
    # L'enveloppe mensuelle garde sa période de paie, commencée en décembre
    assert _row(data, "Courses")["spent_to_date"] == 45.0
    assert data["year"] == 2026 and data["month"] == 12


@freeze_time("2027-01-01 12:00:00")
def test_yearly_envelope_counts_the_new_year_only(db):
    _seed(db)
    _spend(db, "Abonnements", 12.5, date(2027, 1, 1))
    yearly = _row(bs.get_budget_status_data(db=db, cycle_offset=0), "Abonnements")
    assert yearly["spent_to_date"] == 12.5


@freeze_time("2027-01-01 12:00:00")
def test_previous_pay_period_keeps_its_own_year(db):
    _seed(db)
    data = bs.get_budget_status_data(db=db, period_filter="all", cycle_offset=-1)
    assert data["period"]["end"] == "2026-12-29"
    assert _row(data, "Abonnements")["spent_to_date"] == 310.0
    assert data["statusByType"]["yearly"]["year"] == 2026


@freeze_time("2026-12-31 12:00:00")
def test_yearly_envelope_stays_on_the_old_year_until_december_31(db):
    _seed(db)
    yearly = _row(bs.get_budget_status_data(db=db, cycle_offset=0), "Abonnements")
    assert yearly["spent_to_date"] == 310.0 and yearly["status"] == "over"


@freeze_time("2027-01-01 12:00:00")
def test_no_overrun_alert_for_last_year_spending(db):
    _envelope(db, "Abonnements", "Abonnements", 200.0, "yearly")
    assert bs.check_envelope_alerts(db, force=True) == []   # point de départ, rien de dépensé
    _spend(db, "Abonnements", 310.0, date(2026, 6, 15))     # saisie après coup, datée de l'an passé
    assert bs.check_envelope_alerts(db, force=True) == []
    assert db.query(Notification).count() == 0
    from app.services.chat.tools.read_tools import get_budgets_status_tool
    env = next(e for e in get_budgets_status_tool(db)["budgets"] if e["name"] == "Abonnements")
    assert env["spent"] == 0.0 and env["remaining"] == 200.0
