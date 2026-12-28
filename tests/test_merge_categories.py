"""Réunir deux catégories en double : supprimer l'une en versant ses opérations dans l'autre."""
from datetime import date

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import BankLabelMapping, Budget, BudgetCategory, Category, RecurrenceTemplate, Transaction
from app.routers.categories import delete_category


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    s = sessionmaker(autocommit=False, autoflush=False, bind=engine)()
    s.add_all([Category(id=1, name="Courses", type="expense_var"), Category(id=2, name="Course", type="expense_var")])
    s.commit()
    yield s
    s.close()


def test_everything_moves_to_the_kept_category(db):
    day = date(2026, 12, 1)
    db.add_all([Transaction(description="Marché", amount=10, type="expense_var", category="Course", date_operation=day),
                RecurrenceTemplate(description="Panier", amount=20, type="expense_var", category="Course", frequency="Monthly"),
                BankLabelMapping(raw_pattern="FRESHMART", clean_description="FreshMart", category="Course"),
                Budget(id=1, name="Les deux", monthly_amount=100), Budget(id=2, name="Une seule", monthly_amount=50)])
    db.flush()
    db.add_all([BudgetCategory(budget_id=1, category_name="Courses"), BudgetCategory(budget_id=1, category_name="Course"),
                BudgetCategory(budget_id=2, category_name="Course")])
    db.commit()

    delete_category(2, reallocate_to="Courses", db=db)

    assert [c.name for c in db.query(Category)] == ["Courses"]
    for model in (Transaction, RecurrenceTemplate, BankLabelMapping):
        assert [r.category for r in db.query(model)] == ["Courses"]
    assert sorted((b.budget_id, b.category_name) for b in db.query(BudgetCategory)) == [(1, "Courses"), (2, "Courses")]


def test_an_unknown_target_changes_nothing(db):
    for target in ("Inconnue", "Course"):
        with pytest.raises(HTTPException):
            delete_category(2, reallocate_to=target, db=db)
    assert db.query(Category).count() == 2
