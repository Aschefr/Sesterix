"""La carte de prévision affiche des lignes arrondies : la marge et le total des dépenses suivent ces lignes au centime."""
from app.services.simulator_engine import square_lines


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
