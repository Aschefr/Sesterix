"""Le Journal a les mêmes périodes que le Cockpit et les Budgets : du jour de paie à la veille de la paie suivante.
Avant, il partait du lendemain de la paie et allait jusqu'à la paie suivante incluse. Dates et montants inventés."""
from datetime import date, timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import Account, Transaction
from app.services.budget_service import budget_period, pay_periods

TODAY = date(2026, 6, 12)


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    s = sessionmaker(bind=engine)()
    s.add(Account(id=1, name="Courant Test", type="Compte courant", initial_balance=500.0))
    for d in (date(2026, 2, 6), date(2026, 3, 6), date(2026, 4, 3), date(2026, 5, 6), date(2026, 6, 5)):
        s.add(Transaction(date_saisie=d, date_operation=d, description="Salaire Test", amount=2100.0, type="income",
                          category="Salaire", to_account_id=1, reconciliation_date=d, is_salary=True))
    s.commit()
    yield s
    s.close()


def test_the_journal_periods_are_the_cockpit_periods(db):
    periods = pay_periods(db, TODAY)
    assert periods, "aucune période de paie"
    for k, p in enumerate(periods):
        b = budget_period(db, -k, TODAY)
        assert (p["start"], p["end"]) == (b["start"], b["end"]), k


def test_a_period_starts_on_pay_day_and_ends_the_day_before_the_next(db):
    periods = pay_periods(db, TODAY)
    for newer, older in zip(periods, periods[1:]):
        assert date.fromisoformat(older["end"]) + timedelta(days=1) == date.fromisoformat(newer["start"])
    assert periods[0]["start"] == "2026-06-05"


# ── Paie en retard : la période en cours dure jusqu'à l'arrivée de la paie ──

class _Day(date):
    @classmethod
    def today(cls):
        return cls.current


def _late(monkeypatch, db, day, pays=((2026, 8, 27), (2026, 9, 28), (2026, 10, 29), (2026, 11, 26)), config=()):
    """Paie le 29 du mois, dernière paie reçue le 26 novembre : l'état du compte au jour donné."""
    import datetime

    from app.models import GlobalConfig
    from app.services.finance_engine import predict_next_paycheck
    db.query(Transaction).delete()
    for d in (date(*p) for p in pays):
        db.add(Transaction(date_saisie=d, date_operation=d, description="Salaire Test", amount=2100.0, type="income",
                           category="Salaire", to_account_id=1, reconciliation_date=d))
    for key, value in (("base_pay_day", "29"),) + tuple(config):
        db.add(GlobalConfig(key=key, value=value))
    db.commit()
    monkeypatch.setattr("app.profile_manager.get_active_profile", lambda: None)
    _Day.current = day
    with monkeypatch.context() as patch:
        patch.setattr(datetime, "date", _Day)
        info = predict_next_paycheck(db)
    periods = pay_periods(db, day, info)
    return info, periods


@pytest.mark.parametrize("day", [date(2026, 12, 28), date(2026, 12, 29), date(2026, 12, 31), date(2027, 1, 3)])
def test_a_late_pay_does_not_open_the_next_period(monkeypatch, db, day):
    info, periods = _late(monkeypatch, db, day)
    assert info["logical_period"] == "2026-12"
    assert info["date"].strftime("%Y-%m") == "2026-12"
    assert periods[0]["start"] == "2026-11-26"
    assert periods[0]["end"] == max(day, date(2026, 12, 28)).isoformat()


def test_the_next_period_opens_when_the_pay_arrives(monkeypatch, db):
    pays = ((2026, 10, 29), (2026, 11, 26), (2026, 12, 30))
    info, periods = _late(monkeypatch, db, date(2026, 12, 31), pays)
    assert info["logical_period"] == "2027-01"
    assert (periods[0]["start"], periods[1]["start"], periods[1]["end"]) == ("2026-12-30", "2026-11-26", "2026-12-29")


def test_a_pay_that_never_comes_ends_the_wait(monkeypatch, db):
    info, periods = _late(monkeypatch, db, date(2027, 1, 4))
    assert info["logical_period"] == "2027-01"
    assert periods[0]["start"] == "2026-12-29"


def test_a_pay_typed_by_hand_is_still_awaited(monkeypatch, db):
    config = (("override_paycheck_date", "2026-12-28"), ("override_paycheck_amount", "2300"), ("override_paycheck_period", "2026-12"))
    info, periods = _late(monkeypatch, db, date(2026, 12, 29), config=config)
    assert info["is_override"] and periods[0]["start"] == "2026-11-26"


def test_a_validated_month_opens_the_next_period_without_pay(monkeypatch, db):
    info, periods = _late(monkeypatch, db, date(2026, 12, 29), config=(("last_validated_pay_period", "2026-12"),))
    assert info["logical_period"] == "2027-01"
    assert periods[0]["start"] == "2026-12-29"


def test_without_any_known_pay_the_planned_day_still_opens_the_period(monkeypatch, db):
    _, periods = _late(monkeypatch, db, date(2026, 12, 30), pays=())
    assert periods[0]["start"] == "2026-12-29"


# ── Reste à vivre pendant l'attente : les sorties prévues comptent jusqu'à aujourd'hui inclus ──

@pytest.mark.parametrize("today, expected", [
    (date(2026, 12, 28), 1000 - 10),            # la veille : ce qui est daté du jour de paie n'est pas encore déduit
    (date(2026, 12, 29), 1000 - 10 - 20),       # paie attendue aujourd'hui, pas encore là
    (date(2026, 12, 30), 1000 - 10 - 20 - 40),  # en retard d'un jour
])
def test_the_debits_count_until_today_while_the_pay_is_awaited(db, today, expected):
    from app.services.finance_engine import calculate_rest_to_live
    db.query(Transaction).delete()
    db.query(Account).update({"initial_balance": 1000.0})
    for day, amount in ((26, 10.0), (29, 20.0), (30, 40.0), (31, 80.0)):
        d = date(2026, 12, day)
        db.add(Transaction(date_saisie=d, date_operation=d, description=f"Achat Test {day}", amount=amount,
                           type="expense_var", from_account_id=1))
    db.commit()
    assert calculate_rest_to_live(db, today, date(2026, 12, 29)) == pytest.approx(expected)


def test_a_shortfall_before_a_late_pay_arrives_is_not_after_it(monkeypatch, db):
    from app.services import finance_engine
    monkeypatch.setattr(finance_engine, "predict_next_paycheck", lambda _db: {"date": date(2026, 12, 29), "amount": 2100.0})
    db.query(Transaction).delete()
    d = date(2026, 12, 30)
    db.add(Transaction(date_saisie=d, date_operation=d, description="Gros Achat Test", amount=900.0, type="expense_var", from_account_id=1))
    db.commit()
    late = finance_engine.get_overdraft_warning(db, 1, current_date=date(2026, 12, 30))
    before = finance_engine.get_overdraft_warning(db, 1, current_date=date(2026, 12, 28))
    assert (late["is_after_next_paycheck"], before["is_after_next_paycheck"]) == (False, True)


def test_without_any_known_pay_the_next_one_is_never_in_the_past(db, monkeypatch):
    from app.services.finance_engine import predict_next_paycheck
    db.query(Transaction).delete()
    db.commit()
    today = date.today()
    monkeypatch.setattr("app.profile_manager.get_active_profile", lambda: {"id": "t", "pay_cycle_day": (today - timedelta(days=1)).day})
    info = predict_next_paycheck(db)
    assert today <= info["date"] <= today + timedelta(days=31)
    assert info["logical_period"] == info["date"].strftime("%Y-%m")
