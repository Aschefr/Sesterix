"""Premier relevé avec un long historique : récurrences encore vivantes, charges fixes gardées à leur place, compte
principal utile et paie versée en avance. Données inventées."""
import json
from datetime import date, timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import Account, AutopilotDecisionLog, GlobalConfig, RecurrenceTemplate, Transaction
from app.services import finance_engine, stats_cache
from app.services.autopilot_service import process_incoming_batch, set_autopilot_enabled
from app.services.bank_sync.opening_balance import settle_old_twins
from app.services.bank_sync.woob_adapter import _format_account_type

TODAY = date.today()


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    s = sessionmaker(autocommit=False, autoflush=False, bind=engine)()
    s.add(GlobalConfig(key="enable_ai", value="false"))
    s.commit()
    stats_cache.invalidate()
    yield s
    s.close()


def _account(db, name="Compte courant", kind="Compte courant"):
    acc = Account(name=name, type=kind, initial_balance=0)
    db.add(acc)
    db.commit()
    return acc


def _statement(db, acc, payments):
    """payments : (jours avant aujourd'hui, montant signé, libellé)."""
    set_autopilot_enabled(db, True, preset="full")
    lines = [{"date_operation": (TODAY - timedelta(days=ago)).isoformat(), "date": (TODAY - timedelta(days=ago)).isoformat(),
              "amount": abs(raw), "raw_amount": raw, "description": label, "raw_description": label, "csv_id": f"woob_h_{n}",
              "account_id": acc.id, "account_name": acc.name, "is_reconciled": False, "already_reconciled": False,
              "matched_db_id": None} for n, (ago, raw, label) in enumerate(payments)]
    process_incoming_batch(db, conn_id=1, preview_data={"connection_id": 1, "accounts": [
        {"account_id": acc.id, "account_name": acc.name, "transactions": lines}]})
    db.expire_all()


def _monthly(first, last, amount, label):
    """Un paiement tous les 30 jours, du plus récent (first) au plus ancien (last), en jours avant aujourd'hui."""
    return [(ago, amount, label) for ago in range(first, last, 30)]


def test_a_living_charge_becomes_recurring_and_a_stopped_one_stays_history(db):
    acc = _account(db)
    _statement(db, acc, _monthly(6, 600, -13.90, "PRLV CLUB LECTURE DUVALLON")
               + _monthly(200, 600, -29.90, "PRLV SALLE GYM MARTELIN") + [(1, -8.0, "CB BOULANGERIE")])
    templates = db.query(RecurrenceTemplate).all()
    assert [t.amount for t in templates] == [13.90]
    linked = db.query(Transaction).filter(Transaction.recurrence_id == templates[0].id,
                                          Transaction.reconciliation_date.isnot(None)).count()
    assert linked == len(range(6, 600, 30))


def test_an_old_chain_is_not_revived_after_the_start_date(db):
    """Profil déjà utilisé : la date d'effet choisie protège toujours des séries arrêtées avant elle."""
    acc = _account(db)
    db.add(GlobalConfig(key="auto_promote_recurrences_since", value=(TODAY - timedelta(days=3)).isoformat()))
    db.commit()
    _statement(db, acc, _monthly(6, 300, -13.90, "PRLV CLUB LECTURE DUVALLON"))
    assert db.query(RecurrenceTemplate).count() == 0


def test_a_deleted_recurrence_is_not_created_again(db):
    from app.services.recurrence_detector import process_recurrence_promotions
    acc = _account(db)
    _statement(db, acc, _monthly(6, 300, -13.90, "PRLV CLUB LECTURE DUVALLON"))
    tpl = db.query(RecurrenceTemplate).one()
    db.query(Transaction).filter(Transaction.reconciliation_date.is_(None)).delete()
    db.query(RecurrenceTemplate).filter(RecurrenceTemplate.id == tpl.id).delete()
    db.query(Transaction).filter(Transaction.csv_id == "woob_h_0").update({"recurrence_id": None})
    db.commit()
    process_recurrence_promotions(db, acc.id)
    assert db.query(RecurrenceTemplate).count() == 0


def test_a_two_monthly_bill_is_not_taken_for_a_monthly_one(db):
    acc = _account(db)
    _statement(db, acc, [(5, -140.0, "PRLV OCTOPUS ENERGY"), (66, -151.0, "PRLV OCTOPUS ENERGY"),
                         (127, -133.0, "PRLV OCTOPUS ENERGY")])
    assert db.query(RecurrenceTemplate).count() == 0


def test_regular_fixed_charges_keep_their_category(db):
    """Cotisation dont le prix change : les anciens paiements restent en assurance, un achat isolé repart à vérifier."""
    acc = _account(db)
    _statement(db, acc, _monthly(6, 100, -42.10, "ORANGE SA-ORANGE") + _monthly(126, 400, -39.90, "ORANGE SA-ORANGE")
               + [(3, -99.0, "X1234 APPLE.COM/FR STORE")])
    box = db.query(Transaction).filter(Transaction.raw_description == "ORANGE SA-ORANGE",
                                       Transaction.reconciliation_date.isnot(None)).all()
    assert len(box) == 14 and {(t.type, t.category) for t in box} == {("expense_fixed", "Télécoms et internet")}
    apple = db.query(Transaction).filter(Transaction.raw_description.like("%APPLE%")).one()
    assert (apple.type, apple.needs_review) == ("expense_var", True)
    demoted = [d for d in db.query(AutopilotDecisionLog) if d.raw_snapshot
               and json.loads(d.raw_snapshot).get("decision_reason") == "fixed_category_without_recurrence"]
    assert [d.entity_id for d in demoted] == [apple.id]


def _main(db):
    db.expire_all()
    return finance_engine.get_main_account(db).id


def test_an_empty_main_account_gives_way_to_the_bank_account(db):
    empty, bank = _account(db, "Compte saisi"), _account(db, "Compte de la banque")
    db.add(GlobalConfig(key="main_account_id", value=str(empty.id)))
    db.commit()
    _statement(db, bank, [(3, -20.0, "CB LIBRAIRIE")])
    assert _main(db) == bank.id


def test_savings_or_a_chosen_or_used_main_account_are_left_alone(db):
    main, bank, savings = _account(db, "Compte saisi"), _account(db, "Compte de la banque"), _account(db, "Livret", "Livret")
    db.add(GlobalConfig(key="main_account_id", value=str(main.id)))
    db.commit()
    _statement(db, savings, [(3, 20.0, "INTERETS")])
    assert _main(db) == main.id
    db.add(GlobalConfig(key=finance_engine.MAIN_ACCOUNT_KEPT_KEY, value=str(main.id)))
    db.commit()
    db.add(Transaction(description="Achat", amount=5, type="expense_var", from_account_id=bank.id, date_operation=TODAY))
    db.commit()
    assert finance_engine.adopt_main_account(db, [bank.id]) is None
    db.query(GlobalConfig).filter(GlobalConfig.key == finance_engine.MAIN_ACCOUNT_KEPT_KEY).delete()
    db.add(Transaction(description="Achat", amount=5, type="expense_var", from_account_id=main.id, date_operation=TODAY))
    db.commit()
    assert finance_engine.adopt_main_account(db, [bank.id]) is None


def _pays(db, monkeypatch, today, pays, pay_day="3"):
    acc = _account(db)
    monkeypatch.setattr("app.profile_manager.get_active_profile", lambda *a, **k: {"id": "default", "pay_cycle_day": pay_day})
    monkeypatch.setattr("app.database.profile_id_for_session", lambda s: None)
    for day, amount, label in pays:
        db.add(Transaction(description=label, amount=amount, type="income", to_account_id=acc.id, date_operation=day,
                           reconciliation_date=day))
    db.commit()

    class _Meta(type):
        def __instancecheck__(cls, other):
            return isinstance(other, date)

    class Frozen(date, metaclass=_Meta):
        @classmethod
        def today(cls):
            return cls(today.year, today.month, today.day)
    monkeypatch.setattr("datetime.date", Frozen)
    return finance_engine.predict_next_paycheck(db)


REGULAR = [(date(2026, 8, 3), 2000.0, "VIR ATELIER VERDIER SALAIRE"), (date(2026, 9, 2), 2010.0, "VIR ATELIER VERDIER SALAIRE"),
           (date(2026, 10, 2), 1990.0, "VIR ATELIER VERDIER SALAIRE")]


@pytest.mark.parametrize("today", [date(2026, 10, 27), date(2026, 11, 2), date(2026, 11, 20)])
def test_a_pay_received_early_counts_for_the_coming_month(db, monkeypatch, today):
    info = _pays(db, monkeypatch, today, REGULAR + [(date(2026, 10, 26), 2005.0, "VIR ATELIER VERDIER SALAIRE")])
    assert info["logical_period"] == "2026-12"
    ids = [h["id"] for h in info["history"] if h.get("id")]
    assert len(ids) == len(set(ids)) == 4


@pytest.mark.parametrize("early", [(date(2026, 10, 26), 2005.0, "VIR AGENCE MOREAU"),
                                   (date(2026, 10, 26), 150.0, "VIR ATELIER VERDIER FRAIS")])
def test_another_income_before_the_pay_day_is_not_the_pay(db, monkeypatch, early):
    assert _pays(db, monkeypatch, date(2026, 11, 2), REGULAR + [early])["logical_period"] == "2026-11"


@pytest.mark.parametrize("extra", [
    [(date(2026, 10, 26), 2000.0, "VIR ATELIER VERDIER PRIME")],
    [(date(2026, 9, 22), 2000.0, "VIR ATELIER VERDIER SALAIRE"), (date(2026, 10, 22), 2000.0, "VIR ATELIER VERDIER SALAIRE")],
    [(date(2026, 9, 26), 2000.0, "VIR ATELIER VERDIER SALAIRE"), (date(2026, 10, 26), 2000.0, "VIR ATELIER VERDIER SALAIRE")]],
    ids=["prime", "second_versement_le_22", "second_versement_le_26"])
def test_a_bonus_or_a_second_regular_payment_is_not_an_early_pay(db, monkeypatch, extra):
    assert _pays(db, monkeypatch, date(2026, 10, 27), REGULAR + extra)["logical_period"] == "2026-11"


def test_common_words_do_not_make_an_employer():
    assert not finance_engine._employer_words("VIREMENT RECU EN VOTRE FAVEUR TIERS")


def _twins(db, opening, twin_date):
    _account(db).initial_balance = opening
    for n, known in (("a", True), ("a2", False)):
        db.add(Transaction(description="Ticket", amount=2.0, type="expense_var", from_account_id=1, csv_id=f"woob_b_1_{n}",
                           date_operation=twin_date, reconciliation_date=twin_date))
    db.commit()
    lines = [{"csv_id": f"woob_b_1_{n}", "raw_amount": -2.0, "date_operation": str(twin_date), "same_day_twin": n == "a2",
              "already_reconciled": n == "a"} for n in ("a", "a2")]
    settle_old_twins(db, [{"account_id": 1, "bank_balance": 100.0, "transactions": lines}], set())
    return db.get(Account, 1).initial_balance


@pytest.mark.parametrize("opening, after", [(102.0, 104.0), (104.0, 104.0), (110.0, 110.0)],
                         ids=["deja_dans_le_solde_de_depart", "vraiment_oublie", "autre_ecart"])
def test_a_twin_purchase_read_after_the_update_keeps_the_balance_of_the_bank(db, opening, after):
    assert _twins(db, opening, date.today() - timedelta(days=9)) == after


def test_bank_account_types_all_have_a_name():
    assert [_format_account_type(n) for n in (14, 15, 19, 20)] == ["Assurance-Vie", "PER", "Crédit Consommation", "PER"]
