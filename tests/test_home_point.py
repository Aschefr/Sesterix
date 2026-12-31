"""
Le point du Cockpit : prix qui changent, nouveaux abonnements, échéances peu fréquentes, rythme des dépenses,
saisonnalité, et les phrases sans IA. Données inventées.
"""
from datetime import date, timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import Account, RecurrenceTemplate, Transaction
from app.services import home_point as H, home_point_ai as AI, home_point_text as T

TODAY = date(2026, 12, 3)
START, END = date(2026, 12, 1), date(2026, 12, 31)
PREV = (date(2026, 11, 1), date(2026, 11, 30))


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    session = sessionmaker(autocommit=False, autoflush=False, bind=engine)()
    session.add(Account(id=1, name="Compte Test", initial_balance=1000.0))
    session.commit()
    yield session
    session.close()


def _tpl(db, tid, label, amount, freq="Monthly", typ="expense_fixed"):
    db.add(RecurrenceTemplate(id=tid, description=label, amount=amount, type=typ, frequency=freq))


def _op(db, tid, when, amount, real=True, typ="expense_fixed", label=None):
    db.add(Transaction(date_operation=when, description=label or f"Op {tid}", amount=amount, type=typ,
                       from_account_id=1, recurrence_id=tid, reconciliation_date=when if real else None))


def _monthly(db, tid, label, amounts_real, amounts_planned, day=10):
    """Échéances mensuelles le `day` : les payées jusqu'en novembre, puis les prévues à partir de décembre."""
    _tpl(db, tid, label, amounts_real[-1])
    months = len(amounts_real)
    for i, a in enumerate(amounts_real):
        m = 11 - (months - 1 - i)
        _op(db, tid, date(2026, m, day), a)
    for i, a in enumerate(amounts_planned):
        y, m = (2026, 12) if i == 0 else (2027, i)
        _op(db, tid, date(y, m, day), a, real=False)
    db.commit()


def test_price_rise_observed_and_kept_by_forecast(db):
    _monthly(db, 1, "Streaming Test", [13.49, 13.49, 13.49, 15.99], [15.99, 15.99])
    changes, new = H._price_changes(db, H._templates(db), PREV[0], END)
    assert new == []
    c = changes[0]
    assert (c["old"], c["new"], c["delta"], c["status"], c["lasting"]) == (13.49, 15.99, 2.5, "observed", True)
    assert c["per_year"] == 30.0


def test_price_kept_old_by_forecast_is_not_annualised(db):
    """La prévision garde l'ancien prix : on dit le prix payé, sans effet sur un an."""
    _monthly(db, 1, "Assurance Test", [46.20, 46.20, 46.20, 49.10], [46.20])
    c = H._price_changes(db, H._templates(db), PREV[0], END)[0][0]
    assert (c["lasting"], c["per_year"], c["next_amount"]) == (False, None, 46.20)


def test_variable_bill_is_not_a_price_change(db):
    _monthly(db, 1, "Électricité Test", [61.2, 74.8, 58.1, 69.4], [65.0])
    assert H._price_changes(db, H._templates(db), PREV[0], END) == ([], [])


def test_small_change_ignored(db):
    """Moins de 1 € ou moins de 3 % : pas un changement de prix."""
    _monthly(db, 1, "Box Test", [39.99, 39.99, 39.99, 40.49], [40.49])
    assert H._price_changes(db, H._templates(db), PREV[0], END)[0] == []


def test_announced_price_in_current_period(db):
    _monthly(db, 1, "Mutuelle Test", [52.0, 52.0, 52.0], [55.5, 55.5])
    c = H._price_changes(db, H._templates(db), PREV[0], END)[0][0]
    assert (c["status"], c["new"], c["lasting"], c["per_year"]) == ("announced", 55.5, True, 42.0)


def test_new_subscription(db):
    _monthly(db, 1, "Musique Test", [10.99], [10.99])
    _monthly(db, 2, "Ancien Test", [8.0, 8.0, 8.0], [8.0])
    changes, new = H._price_changes(db, H._templates(db), PREV[0], END)
    assert changes == []
    assert [(n["label"], n["amount"], n["per_year"]) for n in new] == [("Musique Test", 10.99, 131.88)]


def test_yearly_change_needs_one_previous_payment(db):
    _tpl(db, 1, "Antivirus Test", 54.0, "Yearly")
    _op(db, 1, date(2025, 11, 20), 45.0)
    _op(db, 1, date(2026, 11, 20), 54.0)
    _op(db, 1, date(2027, 11, 20), 54.0, real=False)
    db.commit()
    c = H._price_changes(db, H._templates(db), PREV[0], END)[0][0]
    assert (c["old"], c["new"], c["per_year"]) == (45.0, 54.0, 9.0)


def test_rare_payments_in_period_and_upcoming(db):
    _tpl(db, 1, "Eau Test", 85.0, "Semi-Annually")
    _tpl(db, 2, "Assurance Annuelle Test", 412.0, "Yearly")
    _tpl(db, 3, "Petit Annuel Test", 1.2, "Yearly")
    _tpl(db, 4, "Loyer Test", 700.0, "Monthly")
    _op(db, 1, date(2026, 12, 15), 85.0, real=False)
    _op(db, 2, date(2027, 1, 10), 412.0, real=False)
    _op(db, 3, date(2026, 12, 20), 1.2, real=False)
    _op(db, 4, date(2026, 12, 5), 700.0, real=False)
    db.commit()
    tpls = H._templates(db)
    assert [(r["label"], r["frequency"]) for r in H._rare(db, tpls, START, END)] == [("Eau Test", "semi-annually")]
    assert [r["label"] for r in H._rare(db, tpls, END + timedelta(days=1), TODAY + timedelta(days=45))] == [
        "Assurance Annuelle Test"]


def test_pace_against_same_days_of_previous_periods(db):
    for k in range(1, 5):
        s = date(2026, 12 - k, 1)
        db.add(Transaction(date_operation=s + timedelta(days=1), description="Courses", amount=100.0, type="expense_var",
                           from_account_id=1, reconciliation_date=s))
    db.add(Transaction(date_operation=date(2026, 12, 2), description="Courses", amount=180.0, type="expense_var",
                       from_account_id=1, reconciliation_date=date(2026, 12, 2)))
    db.commit()
    p = H._pace(db, START, TODAY)
    assert (p["spent"], p["usual"], p["status"]) == (180.0, 100.0, "above")


def test_season_from_history(db):
    for y in (2024, 2025):
        for m in range(1, 13):
            amount = 1300.0 if m == 12 else 1000.0
            db.add(Transaction(date_operation=date(y, m, 15), description="Courses", amount=amount, type="expense_var",
                               from_account_id=1, reconciliation_date=date(y, m, 15)))
    db.commit()
    s = H._season(db, START, END, TODAY)
    assert (s["month"], s["source"], s["years"]) == (12, "history", 2)
    assert s["pct"] == 27


def test_season_generic_only_without_history(db):
    assert H._season(db, START, END, TODAY) == {"month": 12, "pct": 30, "source": "generic", "years": 0}
    assert H._season(db, date(2026, 3, 1), date(2026, 3, 31), date(2026, 3, 3)) is None


def _facts(**over):
    f = {
        "today": TODAY.isoformat(), "currency": "EUR", "org_mode": False, "provisional": False, "health": "ok",
        "period": {"kind": "cycle", "start": START.isoformat(), "end": END.isoformat(), "days_total": 31,
                   "days_elapsed": 3, "days_left": 28},
        "rav": {"amount": 612.0, "with_income": 612.0, "pay_date": "2027-01-01", "days": 29, "per_day": 21.1},
        "fixed": {"total": 1240.0, "passed": 860.0, "upcoming": 380.0, "upcoming_count": 7, "previous_total": 1150.0,
                  "delta": 90.0},
        "rare": [], "rare_upcoming": [], "price_changes": [], "new_subscriptions": [], "late": [], "overdraft": None,
        "forecast": None, "pace": None, "season": None, "next": None, "to_review": 0, "freshness": None,
    }
    f.update(over)
    return f


def test_summary_capacity_then_changes():
    f = _facts(rare=[{"label": "Eau Test", "amount": 85.0, "date": "2026-12-15", "frequency": "semi-annually",
                      "passed": False, "recurrence_id": 1}])
    text = T.summary(f, "fr")
    assert text.startswith("Reste à vivre : 612 € jusqu'à la paie du 1 janv., soit 21,10 € par jour.")
    assert "L'échéance semestrielle « Eau Test » tombe cette période (85,00 €)" in text
    assert "charges fixes en hausse de 90 €." in text
    assert text.count(".") >= 2 and len(text.split(". ")) <= 3


def test_summary_overdraft_first():
    f = _facts(overdraft={"date": "2026-12-20", "projected_balance": -85.0, "covered_by_income": False})
    assert T.summary(f, "fr").startswith("Risque de découvert le 20 déc.")


def test_summary_season_warns_early_in_period():
    f = _facts(fixed={"total": 1000.0, "passed": 0, "upcoming": 1000.0, "upcoming_count": 3, "previous_total": 1000.0,
                      "delta": 0.0},
               season={"month": 12, "pct": 25, "source": "history", "years": 3})
    assert T.summary(f, "fr").startswith(
        "Reste à vivre : 612 € jusqu'à la paie du 1 janv., soit 21,10 € par jour ; décembre coûte d'habitude "
        "25 % de plus en dépenses courantes : un reste à vivre à ménager.")
    late = _facts(season={"month": 12, "pct": 25, "source": "history", "years": 3},
                  period={**_facts()["period"], "days_elapsed": 20, "days_left": 11})
    assert "décembre coûte" not in T.summary(late, "fr")


def test_summary_end_of_period_talks_about_next_one():
    f = _facts(period={**_facts()["period"], "days_elapsed": 27, "days_left": 4},
               next={"start": "2027-01-01", "end": "2027-01-31", "fixed": 1200.0, "rare": [], "income": 2500.0,
                     "expenses": 2800.0, "net": -300.0, "seasonal_pct": 0})
    sentences = T.summary(f, "fr")
    assert "Période suivante : les dépenses prévues dépassent les revenus de 300 € ; un effort d'épargne est à prévoir." in sentences
    assert sentences.index("Période suivante") < sentences.lower().index("charges fixes")


def test_summary_english_and_quiet_period():
    f = _facts(fixed={"total": 1000.0, "passed": 0, "upcoming": 1000.0, "upcoming_count": 3, "previous_total": 1000.0,
                      "delta": 0.0})
    assert T.summary(f, "en") == ("Left to spend: €612 until payday on Jan 1, €21.10 a day. "
                                  "Nothing changes from last period.")


def test_details_price_change_lines():
    f = _facts(price_changes=[
        {"label": "Streaming Test", "old": 13.49, "new": 15.99, "delta": 2.5, "date": "2026-11-10", "status": "observed",
         "frequency": "monthly", "lasting": True, "next_amount": 15.99, "per_year": 30.0, "recurrence_id": 1},
        {"label": "Assurance Test", "old": 46.20, "new": 49.10, "delta": 2.9, "date": "2026-11-18", "status": "observed",
         "frequency": "monthly", "lasting": False, "next_amount": 46.20, "per_year": None, "recurrence_id": 2}])
    lines = {d["text"]: d for d in T.details(f, "fr") if d["kind"] == "price"}
    assert lines["« Streaming Test »"]["sub"].endswith("+30,00 € par an")
    assert "l'échéance suivante reste prévue à 46,20 €" in lines["« Assurance Test »"]["sub"]
    assert lines["« Assurance Test »"]["value"] == "+2,90 €"
    # Le nouveau prix qui dure passe devant le montant isolé, même plus petit
    assert T.summary(f, "fr").index("Streaming Test") < T.summary(f, "fr").index("Assurance Test")


def test_money_formats():
    assert T.money(1236.4, "fr") == "1 236 €"
    assert T.money(-9.5, "fr", signed=True) == "−9,50 €"
    assert T.money(1236.4, "en") == "€1,236"
    assert T.money(12.0, "en", "CHF") == "12.00 CHF"


def test_fingerprint_ignores_small_spending_but_not_new_facts():
    base = _facts()
    assert AI.fingerprint(base, "fr") == AI.fingerprint(_facts(rav={**base["rav"], "amount": 590.0}), "fr")
    assert AI.fingerprint(base, "fr") != AI.fingerprint(_facts(rav={**base["rav"], "amount": 250.0}), "fr")
    late = _facts(late=[{"id": 9, "label": "X", "amount": 5.0, "date": "2026-11-30", "skip_pending": False,
                         "recurrence_id": 1}])
    assert AI.fingerprint(base, "fr") != AI.fingerprint(late, "fr")
    assert AI.fingerprint(base, "fr") != AI.fingerprint(base, "en")


def test_ai_off_without_model(db):
    assert AI.stored(db, _facts(), "fr")["state"] == "off"


def test_live_per_day_written_to_the_euro_follows_the_tile():
    """Sous 100, l'IA arrondit parfois le « par jour » à l'euro : il suit aussi la tuile, sans toucher un autre montant égal."""
    written = {"rav": 812.30, "per_day": 27.08}
    now = _facts(rav={**_facts()["rav"], "amount": 902.30, "per_day": 30.08})
    text = "Le reste à vivre est de 812 € jusqu'à la prochaine paie, soit 27 € par jour. L'abonnement passe de 27 € à 15 €."
    rav, day = T.money(902.30, "fr"), T.money(30.08, "fr", cents=False)
    assert AI.live_figures(text, written, now, "fr") == (
        f"Le reste à vivre est de {rav} jusqu'à la prochaine paie, soit {day} par jour. L'abonnement passe de 27 € à 15 €.")
    assert AI.live_figures("Money left: €812, €27 a day. A €27 plan.", written, now, "en") == "Money left: €902, €30 a day. A €27 plan."
    # Même arrondi qu'avant : rien ne bouge
    close = _facts(rav={**_facts()["rav"], "amount": 812.30, "per_day": 27.4})
    assert AI.live_figures("Soit 27 € par jour.", written, close, "fr") == "Soit 27 € par jour."
    # À ,50 pile, l'IA a pu écrire l'un ou l'autre des deux entiers voisins
    half = {"rav": 812.30, "per_day": 26.50}
    assert AI.live_figures("Soit 27 € par jour.", half, now, "fr") == f"Soit {day} par jour."
    assert AI.live_figures("Soit 26 € par jour.", half, now, "fr") == f"Soit {day} par jour."
    # Rien n'a bougé depuis la rédaction : le texte reste tel quel, quel que soit l'arrondi choisi par l'IA
    still = _facts(rav={**_facts()["rav"], "amount": 812.30, "per_day": 26.50})
    assert AI.live_figures("Soit 27 € par jour.", half, still, "fr") == "Soit 27 € par jour."


def test_live_figures_follow_the_tile():
    # Paragraphe écrit avec 1 248,34 € (43,05 € par jour) ; depuis, une dépense de 12,80 €
    written = {"rav": 1248.34, "per_day": 43.05}
    now = _facts(rav={**_facts()["rav"], "amount": 1235.54, "per_day": 42.61})
    text = ("Le reste à vivre s'élève à 1 248 € pour la période, soit 43,05 € par jour. "
            "L'abonnement annuel coûte 1248,34 euros de moins que prévu, et 248 € restent prévus.")
    out = AI.live_figures(text, written, now, "fr")
    rav, day = T.money(1235.54, "fr"), T.money(42.61, "fr")  # espaces insécables, comme partout dans le point
    assert out == (f"Le reste à vivre s'élève à {rav} pour la période, soit {day} par jour. "
                   f"L'abonnement annuel coûte {rav} de moins que prévu, et 248 € restent prévus.")
    assert AI.live_figures("Money left: €1,248, €43.05 a day.", written, now, "en") == "Money left: €1,236, €42.61 a day."
    # Rien d'enregistré (paragraphe écrit avant) ou chiffres inchangés à l'affichage : le texte reste tel quel
    assert AI.live_figures(text, {}, now, "fr") == text
    same = _facts(rav={**_facts()["rav"], "amount": 1248.1, "per_day": 43.05})
    assert AI.live_figures(text, written, same, "fr") == text


def test_clean_keeps_one_paragraph():
    assert AI.clean("Ligne **un**\n\nligne deux") == "Ligne un ligne deux"


def _stub_point(monkeypatch, org):
    import threading
    from app.routers import home_point as R
    from app.services import budget_service, home_point_report
    # Un test précédent a pu arrêter l'application (TestClient) : le signal d'arrêt du bilan resterait levé
    monkeypatch.setattr(home_point_report, "shutdown_event", threading.Event())
    f = _facts(org_mode=org)
    point = {"facts": f, "health": "watch", "period": f["period"], "summary": T.summary(f, "fr"),
             "details": T.details(f, "fr"), "freshness": "", "lang": "fr"}
    monkeypatch.setattr(R, "build", lambda db, lang: point)
    monkeypatch.setattr(budget_service, "is_org_mode", lambda db: org)
    return point


def test_periodic_report_in_org_mode_without_ai(db, monkeypatch):
    from app.models import Notification
    from app.services import home_point_report as R
    point = _stub_point(monkeypatch, org=True)
    n = R.generate(db, force=True)
    assert (n.type, n.title, n.content) == ("ai_report", "Bilan : points d'attention", point["summary"])
    assert n.content.startswith("Trésorerie disponible : 612 € jusqu'au 31 déc.")
    assert "par jour" not in n.content and "par jour" not in n.detailed_content
    assert "- **Charges fixes de la période** : 1 240 €" in n.detailed_content
    assert db.query(Notification).count() == 1


def test_no_periodic_report_in_personal_mode(db, monkeypatch):
    from app.models import Notification
    from app.services import home_point_report as R
    _stub_point(monkeypatch, org=False)
    assert R.generate(db, force=True) is None
    assert db.query(Notification).count() == 0


def test_short_history_has_no_new_fixed_costs_nor_comparison(db):
    """Premier relevé : toutes les récurrences commencent dans la période précédente, aucune n'est « nouvelle », et la
    période précédente, connue en partie, ne sert pas de comparaison."""
    _tpl(db, 1, "Prêt Test", 190.0)
    _op(db, 1, date(2026, 11, 5), 190.0)
    _op(db, 1, date(2026, 12, 5), 190.0, real=False)
    db.commit()
    assert H._price_changes(db, H._templates(db), PREV[0], END) == ([], [])
    fixed = H._fixed(db, START, END, PREV)
    assert (fixed["total"], fixed["previous_total"], fixed["delta"]) == (190.0, None, None)
    f = _facts(fixed=fixed)
    assert "charges fixes" not in T.summary(f, "fr").lower()


def test_prompt_talks_about_next_period_only_when_facts_do():
    """Donnée à chaque fois, la consigne « prépare la période suivante » faisait annoncer un effort d'épargne en début
    de période (4 fois sur 6 avec gemma4:e4b)."""
    early = AI.prompt(_facts(), "fr")
    assert "Ne parle pas de la période suivante" in early and "effort d'épargne" not in early
    ending = AI.prompt(_facts(period={**_facts()["period"], "days_elapsed": 27, "days_left": 4},
                              next={"start": "2027-01-01", "end": "2027-01-31", "fixed": 1200.0, "rare": [],
                                    "income": 2500.0, "expenses": 2800.0, "net": -300.0, "seasonal_pct": 0}), "fr")
    assert "La période se termine" in ending
    # Saison : seulement un mois plus cher, en début de période
    assert "ménager" not in AI.prompt(_facts(season={"month": 12, "pct": -18, "source": "history", "years": 3}), "fr")
    assert "ménager" in AI.prompt(_facts(season={"month": 12, "pct": 25, "source": "history", "years": 3}), "fr")


def test_summary_total_against_the_change_is_a_separate_sentence():
    """Un prix qui monte quand le total des charges fixes baisse : pas de « : » qui en ferait une cause."""
    f = _facts(fixed={"total": 1000.0, "passed": 700.0, "upcoming": 300.0, "upcoming_count": 5, "previous_total": 1150.0,
                      "delta": -150.0},
               price_changes=[{"label": "Box Test", "old": 30.0, "new": 42.0, "delta": 12.0, "date": "2026-12-05",
                               "status": "observed", "frequency": "monthly", "lasting": False, "next_amount": 30.0,
                               "per_year": None, "recurrence_id": 2, "tx_id": 9}])
    text = T.summary(f, "fr").replace(" ", " ")
    assert "« Box Test » a été prélevée 42,00 € au lieu de 30,00 €. Au total, charges fixes en baisse de 150 € par rapport à la période précédente." in text
    assert "Overall, fixed costs are €150 lower than last period." in T.summary(f, "en").replace(" ", " ")


def test_rest_to_live_per_day_is_one_rule():
    """Un seul calcul du reste à vivre par jour (Cockpit, Le point, assistant) : jours pleins jusqu'à la paie, au
    moins 1 ; aucun montant par jour sans reste à vivre."""
    from app.services.finance_engine import rest_to_live_per_day
    today = date(2026, 12, 12)
    assert rest_to_live_per_day(2934.77, date(2026, 12, 28), today) == {"days": 16, "per_day": 183.42}
    assert rest_to_live_per_day(50.0, today, today) == {"days": 1, "per_day": 50.0}
    assert rest_to_live_per_day(0.0, date(2026, 12, 28), today)["per_day"] == 0.0
    assert rest_to_live_per_day(-320.0, date(2026, 12, 28), today)["per_day"] == 0.0
    assert rest_to_live_per_day(500.0, None, today) == {"days": None, "per_day": 0.0}


def test_summary_without_rest_to_live_gives_no_amount_per_day():
    f = _facts(rav={**_facts()["rav"], "amount": -320.0, "with_income": -320.0, "per_day": 0.0})
    assert "par jour" not in T.summary(f, "fr")
    rav_line = next(line for line in T.details(f, "fr") if line["kind"] == "rav")
    assert "par jour" not in str(rav_line)


def test_forecast_line_is_the_day_before_pay_on_the_cockpit_account():
    f = _facts(forecast={"end_balance": -34.43, "account": "Compte courant", "pay_cycle": True, "status": None, "gap": None})
    line = next(x for x in T.details(f, "fr") if x["kind"] == "forecast")
    assert line["text"] == "Solde prévu la veille de la paie, Compte courant" and line["tone"] == "danger"
    f = _facts(forecast={"end_balance": 900.0, "account": None, "pay_cycle": False, "status": None, "gap": None})
    assert next(x for x in T.details(f, "fr") if x["kind"] == "forecast")["text"] == "Solde prévu en fin de mois, tous comptes"


def test_forecast_line_says_when_the_real_balance_leaves_the_forecast():
    """Les états sont ceux du suivi de la prévision (forecast_tracking) : on_track, above, below."""
    def sub(status, lang="fr"):
        f = _facts(forecast={"end_balance": 900.0, "account": None, "pay_cycle": True, "status": status, "gap": 320.0})
        return next(x for x in T.details(f, lang) if x["kind"] == "forecast")["sub"]

    assert sub("on_track") == "réel conforme à la prévision"
    assert sub("above") == "réel au-dessus de la prévision"
    assert sub("below") == "réel en dessous de la prévision"
    assert sub("below", "en") == "actual below the forecast"
    assert sub(None) == ""


def test_forecast_status_waits_for_the_day_after_the_forecast_is_recorded():
    assert H._tracking_status({"available": True, "status": "below", "is_first_day": False}) == "below"
    assert H._tracking_status({"available": True, "status": "on_track", "is_first_day": True}) is None
    assert H._tracking_status({"available": False, "status": "on_track"}) is None
    assert H._tracking_status(None) is None


# ── Contrôle du Cockpit : Le point et la carte « Cap sur la prochaine période » disent la même chose ──────────────

def _forecast_next(raw_net=490.0, **next_month):
    """La prévision du Cockpit, réduite à ce que lit Le point : le mois calendaire brut (2 000 de paie) et la période
    de paie de la carte, qui s'ouvre sur la paie de décembre et sa prime (4 000)."""
    month = {"month": "2027-01", "income": 2000.0, "total_expense": 2000.0 - raw_net, "net_savings": raw_net,
             "seasonal_pct": 0}
    card = {"month": "2027-01", "projected_income": 4000.0, "fixed_charges": 1000.0, "total_expenses": 1510.0,
            "projected_net": 2490.0, "seasonal_pct": 0, "period_start": "2026-12-29", "period_end": "2027-01-28"}
    return {"trajectory_3m": {"months": [month]}, "next_month": {**card, **next_month}}


def test_next_period_reads_the_pay_period_of_the_cockpit_card(db):
    """Paie le 29 avec une prime en décembre : la période du 29 déc. au 28 janv. reçoit la paie de décembre. Le point
    lisait le mois de janvier brut et annonçait une autre marge que la carte."""
    nxt = (date(2026, 12, 29), date(2027, 1, 28))
    out = H._next_period(db, {}, nxt, _forecast_next())
    assert (out["income"], out["expenses"], out["net"]) == (4000.0, 1510.0, 2490.0)
    assert (out["start"], out["end"]) == ("2026-12-29", "2027-01-28")
    f = _facts(period={**_facts()["period"], "days_elapsed": 27, "days_left": 4}, next=out)
    assert f"Période suivante : {T.money(2490.0, 'fr')} de marge prévue." in T.summary(f, "fr")
    line = next(x for x in T.details(f, "fr") if x["kind"] == "next")
    assert line["value"] == T.money(2490.0, "fr", signed=True)
    assert line["sub"].startswith(f"revenus {T.money(4000.0, 'fr')}, dépenses {T.money(1510.0, 'fr')}")


def test_health_follows_the_margin_of_the_cockpit_card(db):
    """Mois brut dans le rouge, période de paie dans le vert : la couleur du point suit la carte."""
    nxt = (date(2026, 12, 29), date(2027, 1, 28))
    out = H._next_period(db, {}, nxt, _forecast_next(raw_net=-300.0, projected_net=200.0))
    assert H._health(_facts(next=out)) == "ok"
    out = H._next_period(db, {}, nxt, _forecast_next(raw_net=300.0, projected_net=-200.0))
    assert H._health(_facts(next=out)) == "watch"


def test_next_period_without_pay_cycle_reads_the_next_calendar_month(db):
    """Sans cycle de paie, la carte montre le mois suivant : Le point le lit s'il est bien celui qu'il annonce."""
    january = (date(2027, 1, 1), date(2027, 1, 31))
    card = _forecast_next(period_start=None, period_end=None)
    assert H._next_period(db, {}, january, card)["net"] == 2490.0
    assert "net" not in H._next_period(db, {}, january, _forecast_next(period_start=None, period_end=None, month="2027-02"))
    assert "net" not in H._next_period(db, {}, january, None)


def test_next_period_fixed_costs_are_those_of_the_simulator(db):
    """« dont … de charges fixes » : le chiffre de la carte (mensualité de prêt comprise), pas un autre calcul."""
    _tpl(db, 1, "Loyer Test", 700.0)
    _op(db, 1, date(2027, 1, 5), 700.0, real=False)
    db.commit()
    out = H._next_period(db, H._templates(db), (date(2026, 12, 29), date(2027, 1, 28)), _forecast_next())
    assert out["fixed"] == 1000.0


def test_fixed_costs_count_loan_instalments_entered_as_transfers(db):
    """Une mensualité de prêt saisie comme virement vers le compte du prêt est une charge fixe, comme pour le
    simulateur ; un virement vers un livret n'en est pas une."""
    db.add(Account(id=2, name="Prêt Test", type="Prêt / Emprunt", initial_balance=0.0))
    db.add(Account(id=3, name="Livret Test", type="Livret", initial_balance=0.0))
    _tpl(db, 1, "Loyer Test", 700.0)
    for month in (11, 12):
        _op(db, 1, date(2026, month, 5), 700.0, real=month == 11)
        for to, amount in ((2, 300.0), (3, 150.0)):
            db.add(Transaction(date_operation=date(2026, month, 8), description="Virement Test", amount=amount,
                               type="transfer", from_account_id=1, to_account_id=to,
                               reconciliation_date=date(2026, 11, 8) if month == 11 else None))
    db.add(Transaction(date_operation=date(2026, 10, 1), description="Ancienne Test", amount=1.0, type="expense_var",
                       from_account_id=1, reconciliation_date=date(2026, 10, 1)))
    db.commit()
    fixed = H._fixed(db, START, END, PREV)
    assert (fixed["total"], fixed["upcoming"], fixed["upcoming_count"]) == (1000.0, 1000.0, 2)
    assert (fixed["previous_total"], fixed["delta"]) == (1000.0, 0.0)


def test_facts_carry_the_card_period_and_the_day_the_forecast_stops(db, monkeypatch):
    """Les faits reprennent la prochaine période de la carte et la date où s'arrête le solde prévu."""
    from app.routers import simulator, stats
    from app.services import cockpit_warmup
    forecast = {**_forecast_next(),
                "cycle_forecast": {"end_of_cycle_balance": 640.0, "next_pay_date": None,
                                   "detail": {"end_date": "2026-12-31"}}}
    monkeypatch.setattr(stats, "get_dashboard_stats", lambda db: {"rest_to_live": 500.0})
    monkeypatch.setattr(simulator, "get_forecast_summary", lambda account_id=None, db=None: forecast)
    monkeypatch.setattr(simulator, "get_forecast_tracking_route", lambda account_id=None, db=None: None)
    monkeypatch.setattr(cockpit_warmup, "_selected_account", lambda db: None)
    f = H.facts(db, date(2026, 12, 26))
    assert (f["next"]["start"], f["next"]["end"]) == ("2026-12-29", "2027-01-28")
    assert (f["next"]["income"], f["next"]["net"], f["next"]["fixed"]) == (4000.0, 2490.0, 1000.0)
    assert f["forecast"]["end_date"] == "2026-12-31"


# ── Paie en retard ───────────────────────────────────────────────────────────

def _late_pay(**over):
    """Le 30 déc., la paie attendue le 29 n'est pas arrivée : la période dure jusqu'à aujourd'hui."""
    late = {"today": "2026-12-30",
            "period": {"kind": "cycle", "start": "2026-11-29", "end": "2026-12-30", "days_total": 32,
                       "days_elapsed": 32, "days_left": 0},
            "rav": {"amount": 432.0, "with_income": 432.0, "pay_date": "2026-12-29", "days": 1, "per_day": 432.0},
            "forecast": {"end_balance": 951.0, "account": None, "pay_cycle": True, "end_date": "2026-12-30",
                         "status": None, "gap": None}}
    return _facts(**{**late, **over})


def test_late_pay_is_not_announced_as_a_day_to_come():
    f = _late_pay()
    assert T.summary(f, "fr").startswith(f"Reste à vivre : {T.money(432.0, 'fr')} au 30 déc.")
    assert T.summary(f, "en").startswith(f"Left to spend: {T.money(432.0, 'en')} as of Dec 30")
    lines = {x["kind"]: x["text"] for x in T.details(f, "fr")}
    assert lines["rav"] == "Reste à vivre au 30 déc."
    assert lines["forecast"] == "Solde prévu au 30 déc., tous comptes"
    assert {x["kind"]: x["text"] for x in T.details(f, "en")}["forecast"] == "Projected balance as of Dec 30, all accounts"
    # Paie attendue aujourd'hui et pas encore vue : le calcul s'arrête aujourd'hui, pas la veille
    today = _late_pay(rav={**f["rav"], "pay_date": "2026-12-30"})
    assert "paie" not in T.summary(today, "fr").split(".")[0]
    assert {x["kind"]: x["text"] for x in T.details(today, "fr")}["forecast"] == "Solde prévu au 30 déc., tous comptes"


def test_pay_to_come_keeps_its_labels():
    f = _facts(forecast={"end_balance": 951.0, "account": None, "pay_cycle": True, "end_date": "2026-12-31",
                         "status": None, "gap": None})
    lines = {x["kind"]: x["text"] for x in T.details(f, "fr")}
    assert lines["rav"] == "Reste à vivre jusqu'à la paie du 1 janv."
    assert lines["forecast"] == "Solde prévu la veille de la paie, tous comptes"


# ── Paragraphe de l'IA : chiffres du moment ──────────────────────────────────

def test_live_figures_leave_another_amount_equal_to_the_old_rest_to_live():
    """Une échéance du même montant que l'ancien reste à vivre garde son montant."""
    late = [{"id": 9, "label": "Assurance Test", "amount": 800.0, "date": "2026-12-02", "skip_pending": False,
             "recurrence_id": 1}]
    written = {"rav": 800.0, "per_day": 27.59}
    now = _facts(late=late, rav={**_facts()["rav"], "amount": 650.0, "per_day": 22.41})
    rav, day = T.money(650.0, "fr"), T.money(22.41, "fr")
    text = "« Assurance Test » (800 €) n'est pas encore passée. Le reste à vivre est de 800 €, soit 27,59 € par jour."
    assert AI.live_figures(text, written, now, "fr") == (
        f"« Assurance Test » (800 €) n'est pas encore passée. Le reste à vivre est de {rav}, soit {day} par jour.")
    assert AI.live_figures("“Assurance Test” (€800) is not through yet. €800 left to spend, €27.59 a day.", written, now, "en") == (
        "“Assurance Test” (€800) is not through yet. €650 left to spend, €22.41 a day.")
    # Même montant par jour qu'une autre ligne : seul celui suivi de « par jour » bouge
    sub = [{"id": 9, "label": "Journal Test", "amount": 27.59, "date": "2026-12-02", "skip_pending": False,
            "recurrence_id": 1}]
    now = _facts(late=sub, rav={**_facts()["rav"], "amount": 650.0, "per_day": 22.41})
    assert AI.live_figures("« Journal Test » (27,59 €) attend. Reste à vivre : 800 €, soit 27,59 € par jour.", written, now, "fr") == (
        f"« Journal Test » (27,59 €) attend. Reste à vivre : {rav}, soit {day} par jour.")


def test_live_figures_do_not_chain_replacements():
    """Le nouveau reste à vivre égal à l'ancien « par jour » n'est pas remplacé une seconde fois."""
    written = {"rav": 800.0, "per_day": 40.0}
    now = _facts(rav={**_facts()["rav"], "amount": 40.0, "per_day": 2.0})
    rav, day = T.money(40.0, "fr"), T.money(2.0, "fr")
    assert AI.live_figures("Reste à vivre : 800 €, soit 40,00 € par jour.", written, now, "fr") == (
        f"Reste à vivre : {rav}, soit {day} par jour.")
    # Paie en retard : reste à vivre et « par jour » égaux à la rédaction, chacun suit le sien
    written = {"rav": 40.0, "per_day": 40.0}
    now = _facts(rav={**_facts()["rav"], "amount": 2040.0, "per_day": 68.0})
    assert AI.live_figures("Reste à vivre : 40 €, soit 40 € par jour.", written, now, "fr") == (
        f"Reste à vivre : {T.money(2040.0, 'fr')}, soit {T.money(68.0, 'fr')} par jour.")


def test_fingerprint_follows_the_other_figures_given_to_the_ai():
    """Solde prévu, dépenses courantes et total des charges fixes sont donnés à l'IA : s'ils changent nettement,
    le paragraphe est réécrit ; quelques euros de plus ne le réécrivent pas."""
    forecast = {"end_balance": 900.0, "account": None, "pay_cycle": True, "status": None, "gap": None}
    pace = {"spent": 180.0, "usual": 170.0, "days": 3, "status": "usual"}
    base = _facts(forecast=forecast, pace=pace)
    key = AI.fingerprint(base, "fr")
    assert key != AI.fingerprint(_facts(forecast={**forecast, "end_balance": 640.0}, pace=pace), "fr")
    assert key != AI.fingerprint(_facts(forecast=forecast, pace={**pace, "spent": 260.0}), "fr")
    assert key != AI.fingerprint(_facts(forecast=forecast, pace=pace, fixed={**base["fixed"], "total": 1300.0}), "fr")
    # Quelques euros d'écart : pas de réécriture
    assert key == AI.fingerprint(_facts(forecast={**forecast, "end_balance": 912.0}, pace={**pace, "spent": 188.0}), "fr")
