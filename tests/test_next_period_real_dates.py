"""Carte « Cap sur la prochaine période » : opérations planifiées comptées sur les vraies dates de la période, épargne
planifiée à part des charges fixes, et origine de la paie attendue. Données synthétiques."""
from datetime import date

import pytest
from freezegun import freeze_time

from app.models import Account, RecurrenceTemplate
from app.services import simulator_engine as se
from app.services.finance_engine import expected_pay, expected_pay_basis
from tests.test_simulator_target_account import (  # noqa: F401
    COURANT, LIVRET, VIREMENT, _expense_history, _month_start, _monthly_transfer, _run, _salary_history, _tx, db,
)


def _months():
    """Paie le 29 : la période du 29 janv. au 27 févr. est portée par février."""
    return [
        {"month": "2027-01", "income_pay": 2000.0, "pay_expected": 2000.0, "pay_basis": {"kind": "same_month", "year": 2026},
         "baseline_income": 2000.0, "baseline_fixed": 554.5, "planned_weight": {"fixed": 1.0, "income": 1.0},
         "fixed_items": [{"description": "loyer", "amount": 500.0, "date": "2027-01-15", "planned": True},
                         {"description": "annuelle", "amount": 24.5, "date": "2027-01-29", "planned": True},
                         {"description": "mensuelle", "amount": 30.0, "date": "2027-01-30", "planned": True}],
         "dated_flows": [{"date": "2027-01-15", "kind": "fixed", "amount": 500.0},
                         {"date": "2027-01-29", "kind": "fixed", "amount": 24.5},
                         {"date": "2027-01-30", "kind": "fixed", "amount": 30.0},
                         {"date": "2027-01-31", "kind": "income", "amount": 80.0},
                         {"date": "2027-01-29", "kind": "income", "amount": 2000.0, "salary": True}]},
        {"month": "2027-02", "income_pay": 2000.0, "pay_expected": 2000.0, "pay_basis": {"kind": "median", "year": None},
         "baseline_income": 2000.0, "baseline_fixed": 536.67, "baseline_variable": 800.0, "baseline_expense": 1336.67,
         "baseline_net": 663.33, "start_balance_baseline": 5000.0, "baseline_end_balance": 5663.33,
         "optimistic_end_balance": 6000.0, "pessimistic_end_balance": 5300.0, "income_planned": 0.0,
         "planned_weight": {"fixed": 1.0, "income": 1.0},
         "fixed_items": [{"description": "loyer", "amount": 500.0, "date": "2027-02-15", "planned": True},
                         {"description": "mensuelle", "amount": 30.0, "day": 30, "frequency": "monthly"},
                         {"description": "moyenne", "amount": 6.67, "average": True}],
         "dated_flows": [{"date": "2027-02-15", "kind": "fixed", "amount": 500.0},
                         {"date": "2027-02-28", "kind": "fixed", "amount": 30.0}]},
    ]


def test_a_charge_between_pay_day_and_month_end_belongs_to_the_next_period(monkeypatch, db):
    """La charge annuelle du 29 janvier n'était comptée ni dans la période qui finit le 28, ni dans la suivante (lue
    sur février). La mensuelle du 30 ne compte qu'une fois : celle de janvier entre, celle du 28 février sort."""
    monkeypatch.setattr(se, "_next_pay_period", lambda *a: {"index": 1, "start": "2027-01-29", "end": "2027-02-27"})
    months = _months()

    row = se.next_period_month(db, date(2027, 1, 5), months)

    assert row["baseline_fixed"] == pytest.approx(536.67 + 24.5)
    assert row["baseline_income"] == pytest.approx(2000.0 + 80.0)       # la rentrée planifiée du 31 janvier aussi
    assert row["baseline_net"] == pytest.approx(663.33 - 24.5 + 80.0)
    assert row["baseline_end_balance"] == pytest.approx(5663.33 - 24.5 + 80.0 - 2000.0)   # veille de la paie suivante
    assert row["start_balance_baseline"] + row["baseline_net"] == pytest.approx(row["baseline_end_balance"])
    assert sorted(i["description"] for i in row["fixed_items"]) == ["annuelle", "loyer", "mensuelle", "moyenne"]
    assert sum(i["amount"] for i in row["fixed_items"]) == pytest.approx(row["baseline_fixed"])
    assert row["calendar_end_balance"] == 5663.33
    assert months[1]["baseline_fixed"] == 536.67    # le mois calendaire, lui, ne change pas


def test_the_pay_that_opens_the_period_says_where_it_comes_from(monkeypatch, db):
    monkeypatch.setattr(se, "_next_pay_period", lambda *a: {"index": 1, "start": "2027-01-29", "end": "2027-02-27"})

    row = se.next_period_month(db, date(2027, 1, 5), _months())

    assert (row["pay_month"], row["pay_basis"]) == ("2027-01", {"kind": "same_month", "year": 2026})


def test_months_without_dated_operations_are_left_alone(monkeypatch, db):
    monkeypatch.setattr(se, "_next_pay_period", lambda *a: {"index": 1, "start": "2027-01-29", "end": "2027-02-27"})
    months = [{k: v for k, v in m.items() if k not in ("dated_flows", "planned_weight")} for m in _months()]

    assert se.next_period_month(db, date(2027, 1, 5), months)["baseline_fixed"] == 536.67


def test_the_simulator_dates_every_planned_operation(db):
    _salary_history(db)
    _expense_history(db)
    _monthly_transfer(db)
    _tx(db, 1, 24.5, "expense_fixed", from_acc=COURANT, reconciled=False, day=28, description="annuelle")
    _tx(db, 1, 45.0, "expense_var", from_acc=COURANT, reconciled=False, day=20)
    db.commit()

    month = _run(db, COURANT, horizon=3)["monthly_data"][1]

    flows = {(f["date"], f["kind"], round(f["amount"], 2), bool(f.get("savings"))) for f in month["dated_flows"]}
    start = _month_start(1)
    assert (start.replace(day=28).isoformat(), "fixed", 24.5, False) in flows
    assert (start.replace(day=20).isoformat(), "variable", 45.0, False) in flows
    assert (start.replace(day=14).isoformat(), "fixed", VIREMENT, True) in flows
    assert month["savings_out"] == VIREMENT
    assert sum(f["amount"] for f in month["dated_flows"] if f["kind"] == "fixed") == pytest.approx(month["baseline_fixed"] - month["fixed_usual"])


@freeze_time("2027-03-20 12:00:00")
def test_planned_savings_leave_the_fixed_charges_of_the_card(db):
    """Le virement vers le livret est de l'argent mis de côté : il n'est plus rangé sous « Loyer, crédits,
    abonnements », la marge se lit avant lui et le solde final en tient compte. Jour figé après la paie du 15 : la
    prochaine période est alors portée par le mois suivant (avant la paie, elle l'est par le mois en cours, que la
    carte lit encore tel quel)."""
    _salary_history(db)
    _expense_history(db)
    _monthly_transfer(db)
    _tx(db, 1, 600.0, "expense_fixed", from_acc=COURANT, reconciled=False, day=5)
    db.commit()

    card = se.get_cockpit_forecast_summary(db, account_id=COURANT)["next_month"]

    assert card["savings_transfers"] == VIREMENT
    assert card["fixed_charges"] == pytest.approx(600.0)
    assert card["projected_net"] == pytest.approx(card["projected_income"] - card["fixed_charges"] - card["variable_expenses"])
    assert card["total_expenses"] == pytest.approx(card["fixed_charges"] + card["variable_expenses"])
    assert card["start_balance"] + card["projected_net"] - VIREMENT == pytest.approx(card["projected_end_balance"], abs=0.02)
    # tous comptes : le virement reste dans la maison, rien n'est mis à part
    assert se.get_cockpit_forecast_summary(db)["next_month"]["savings_transfers"] == 0.0


def test_a_transfer_to_a_loan_account_stays_a_charge(db):
    db.add(Account(id=9, name="Pret", type="Prêt / Emprunt", initial_balance=-9000.0))
    _salary_history(db)
    db.add(RecurrenceTemplate(description="Mensualite", amount=400.0, type="transfer", frequency="Monthly", day_of_month=6,
                              from_account_id=COURANT, to_account_id=9))
    db.commit()

    card = se.get_cockpit_forecast_summary(db, account_id=COURANT)["next_month"]

    assert (card["savings_transfers"], card["fixed_charges"]) == (0.0, pytest.approx(400.0))


def test_the_card_details_its_income_and_says_whether_seasonality_is_on(db):
    _salary_history(db)
    db.commit()

    card = se.get_cockpit_forecast_summary(db, account_id=COURANT)["next_month"]

    assert card["seasonality_mode"] == "disabled"
    assert card["income_pay"] + card["income_planned"] + card["income_usual"] == pytest.approx(card["projected_income"])
    assert card["pay_basis"]["kind"] == "median"


def test_expected_pay_basis_follows_the_same_rule_as_the_amount():
    year = {(2026, m): 2500.0 for m in range(1, 13)}
    year[(2026, 1)] = 3200.0
    assert expected_pay(year, {}, 2027, 1, 0.0) == 3200.0
    assert expected_pay_basis(year, {}, 2027, 1) == {"kind": "same_month", "year": 2026}
    assert expected_pay_basis(year, {(2027, 1): 2600.0}, 2027, 1) == {"kind": "override", "year": None}
    assert expected_pay_basis({(2026, 11): 2500.0, (2026, 12): 2700.0}, {}, 2027, 1) == {"kind": "median", "year": None}
    assert expected_pay_basis({}, {}, 2027, 1) == {"kind": "fallback", "year": None}
