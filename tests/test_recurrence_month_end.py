"""Une récurrence mensuelle du 30 ou du 31 revient à son jour après un mois plus court."""

from datetime import date

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import Account, RecurrenceTemplate, Transaction
from app.routers.recurrences import generate_recurrences


def test_a_monthly_recurrence_of_the_30th_does_not_stay_on_the_28th():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    db = sessionmaker(autocommit=False, autoflush=False, bind=engine)()
    db.add(Account(id=1, name="Compte courant", type="checking", initial_balance=1000.0))
    db.add(RecurrenceTemplate(id=1, description="Assurance habitation", amount=24.9, frequency="Monthly", category="Assurances",
                              type="expense_fixed", from_account_id=1, day_of_month=30))
    db.commit()
    generate_recurrences(template_id=1, db=db)
    days = [d for (d,) in db.query(Transaction.date_operation).filter(Transaction.recurrence_id == 1).order_by(Transaction.date_operation)]
    assert len(days) >= 12
    for day in days:
        last = (date(day.year + day.month // 12, day.month % 12 + 1, 1) - date.resolution).day
        assert day.day == min(30, last), days
