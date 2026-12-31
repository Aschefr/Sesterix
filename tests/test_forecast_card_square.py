"""La carte de prévision affiche des lignes arrondies : la marge et le total des dépenses suivent ces lignes au centime."""
import random

import pytest

from app.services import simulator_engine as se
from app.services.chat import figures
from app.services.simulator_engine import square_lines
from tests.test_simulator_target_account import COURANT, _tx, db  # noqa: F401


def test_net_is_the_difference_of_the_displayed_lines():
    card = {"projected_income": 3100.44, "fixed_charges": 1200.42, "variable_expenses": 900.81, "total_expenses": 2101.22,
            "projected_net": 999.22, "start_balance": 5000.10, "projected_end_balance": 5999.32}
    square_lines(card)
    assert card["projected_net"] == 999.21
    assert card["total_expenses"] == 2101.23
    assert card["projected_end_balance"] == 5999.32  # le solde final reste celui des courbes et de la tuile


def test_a_real_difference_is_not_a_rounding_and_stays():
    card = {"projected_income": 3000.0, "fixed_charges": 1000.0, "variable_expenses": 800.0, "total_expenses": 2300.0,
            "projected_net": 700.0}
    square_lines(card)
    assert (card["projected_net"], card["total_expenses"]) == (700.0, 2300.0)


def test_the_assistant_row_is_squared_with_its_own_names():
    row = {"income": 3100.44, "fixed": 1200.42, "variable": 900.81, "expenses": 2101.22, "net": 999.22}
    square_lines(row, "income", "fixed", "variable", "expenses", "net")
    assert (row["net"], row["expenses"]) == (999.21, 2101.23)


def _history_with_cents(db, seed, salary):
    rnd = random.Random(seed)
    for offset in range(-5, 0):
        if salary:
            _tx(db, offset, 2000.0 + rnd.randint(0, 99) / 100, "income", to_acc=COURANT, is_salary=True, category="Salaire", day=27)
        else:
            _tx(db, offset, 1500.0 + rnd.randint(0, 99) / 100, "income", to_acc=COURANT, category="Ventes", day=12)
        _tx(db, offset, 600.0 + rnd.randint(0, 99) / 100, "expense_fixed", from_acc=COURANT, category="Logement", day=3)
        _tx(db, offset, 300.0 + rnd.randint(0, 99) / 100, "expense_var", from_acc=COURANT, category="Courses", day=8)
    db.commit()


@pytest.mark.parametrize("salary", [True, False])
@pytest.mark.parametrize("seed", [2, 3, 5, 7, 12])
def test_card_and_assistant_give_the_same_cents(db, seed, salary):
    """La carte du Cockpit, la prochaine période de l'assistant et le même mois de son détail mensuel disent la même
    marge et le même total, au centime : tous repris sur les lignes affichées."""
    _history_with_cents(db, seed, salary)

    card = se.get_cockpit_forecast_summary(db=db)["next_month"]
    forecast = figures.forecast(db, 3)
    period = forecast["next_period"]

    for row in forecast["months"] + [period]:
        assert row["net"] == round(row["income"] - row["fixed"] - row["variable"], 2)
        assert row["expenses"] == round(row["fixed"] + row["variable"], 2)
    assert (card["projected_net"], card["total_expenses"]) == (period["net"], period["expenses"])
    same_month = next(r for r in forecast["months"] if r["month"] == period["month"])
    if (same_month["income"], same_month["fixed"], same_month["variable"]) == (period["income"], period["fixed"], period["variable"]):
        assert same_month["net"] == period["net"]
