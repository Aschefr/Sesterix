"""
Le point du Cockpit : la période en cours en quelques phrases.

Deux couches, comme le point de situation de Sentinel :
- les faits, calculés ici depuis la base, sans IA, donc toujours à jour : capacité de la période (reste à vivre,
  prévision), et ce qui la change par rapport à la précédente (échéances peu fréquentes, prix qui changent,
  nouveaux abonnements), puis ce qui demande de l'attention (retards, découvert) ;
- les phrases (home_point_text) et, si l'IA est réglée, un court paragraphe qui relie ces faits (home_point_ai).

Mode personnel : en haut du Cockpit. Mode organisation : le bilan périodique en notification, mêmes faits.
"""
import logging
import statistics
from collections import defaultdict
from datetime import date, datetime, timedelta
from typing import Optional

from dateutil.relativedelta import relativedelta
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.models import Account, BankConnection, RecurrenceTemplate, Transaction
from app.services.budget_service import budget_period, is_org_mode
from app.services.finance_engine import get_base_currency, rest_to_live_per_day

logger = logging.getLogger(__name__)

# Rythmes qu'on oublie facilement : une échéance « normale » mais qui pèse sur la période où elle tombe
RARE_FREQUENCIES = {"quarterly": 4, "semi-annually": 2, "semiannual": 2, "yearly": 1}
PER_YEAR = {"weekly": 52, "bi-monthly": 24, "monthly": 12, **RARE_FREQUENCIES}
RARE_MIN_AMOUNT = 20.0       # en deçà, une échéance annuelle ne change pas la période
UPCOMING_DAYS = 45           # échéances peu fréquentes annoncées au-delà de la fin de période
PRICE_MIN_DELTA = 1.0        # un changement de prix : au moins 1 € et 3 %, sur un prix d'abord stable
PRICE_MIN_PCT = 0.03
STABLE_PCT = 0.01
NEW_MIN_HISTORY_DAYS = 25      # une période connue en entier avant de dire qu'une charge fixe est nouvelle
PACE_MIN_PERIODS = 3         # périodes passées comparables avant de parler d'habitude
PACE_ABOVE = 1.15            # au-dessus de 115 % de l'habitude au même stade : ça se dit
SEASON_MIN_MONTHS = 12
SEASON_MIN_PCT = 10
NEXT_PERIOD_DAYS_LEFT = 7    # en fin de période, on parle aussi de la suivante
# Saisonnalité générique, seulement quand l'historique ne suffit pas (mêmes valeurs que le simulateur)
GENERIC_SEASON = {12: 30, 8: 20, 7: 15}
LOAN_ACCOUNT = "Prêt / Emprunt"


def _active(query):
    """Opérations qui comptent : ni sautées, ni en attente d'un autre profil."""
    return query.filter(
        or_(Transaction.is_skipped == False, Transaction.is_skipped.is_(None)),  # noqa: E712
        Transaction.counted_cross_profile(),
    )


def _freq(template: Optional[RecurrenceTemplate]) -> str:
    return (template.frequency or "").strip().lower() if template else ""


def _period_dates(db: Session, today: date) -> tuple:
    cur = budget_period(db, 0, today)
    prev = budget_period(db, -1, today)
    start, end = date.fromisoformat(cur["start"]), date.fromisoformat(cur["end"])
    # budget_period ne connaît pas le cycle suivant (paie pas encore arrivée) : même durée qu'un mois
    nxt_start = end + timedelta(days=1)
    nxt = (nxt_start, nxt_start + relativedelta(months=1) - timedelta(days=1))
    return cur, (date.fromisoformat(prev["start"]), date.fromisoformat(prev["end"])), nxt, start, end


def _fixed_ops(db: Session, start: date, end: date) -> list:
    """Charges fixes entre start et end. Comme pour le simulateur, une mensualité de prêt saisie comme virement vers
    le compte du prêt en est une : l'argent quitte les comptes courants et d'épargne."""
    loans = {a.id for a in db.query(Account.id).filter(Account.type == LOAN_ACCOUNT).all()}
    rows = _active(db.query(Transaction).filter(
        Transaction.type.in_(("expense_fixed", "transfer")),
        Transaction.date_operation >= start, Transaction.date_operation <= end,
    )).all()
    return [t for t in rows if t.type == "expense_fixed"
            or (t.to_account_id in loans and t.from_account_id and t.from_account_id not in loans)]


def _history_start(db: Session) -> Optional[date]:
    """Date de la plus ancienne opération rapprochée : d'où part ce que la banque a vraiment montré."""
    row = db.query(Transaction.date_operation).filter(Transaction.reconciliation_date.isnot(None)).order_by(
        Transaction.date_operation).first()
    return row[0] if row else None


def _fixed(db: Session, start: date, end: date, prev: tuple) -> dict:
    ops = _fixed_ops(db, start, end)
    passed = [t for t in ops if t.reconciliation_date]
    upcoming = [t for t in ops if not t.reconciliation_date]
    total = sum(t.amount for t in ops)
    out = {
        "total": round(total, 2), "passed": round(sum(t.amount for t in passed), 2),
        "upcoming": round(sum(t.amount for t in upcoming), 2), "upcoming_count": len(upcoming),
        "previous_total": None, "delta": None,
    }
    # Pas de comparaison avec une période précédente que l'historique ne couvre pas en entier
    known_since = _history_start(db)
    if known_since is not None and known_since <= prev[0]:
        prev_total = sum(t.amount for t in _fixed_ops(db, *prev))
        out.update({"previous_total": round(prev_total, 2), "delta": round(total - prev_total, 2)})
    return out


def _templates(db: Session) -> dict:
    return {t.id: t for t in db.query(RecurrenceTemplate).all()}


def _label(t: Transaction, templates: dict) -> str:
    tpl = templates.get(t.recurrence_id)
    return ((tpl.description if tpl else None) or t.description or "").strip()


def _rare(db: Session, templates: dict, start: date, end: date) -> list:
    """Échéances trimestrielles, semestrielles ou annuelles qui tombent entre start et end."""
    out = []
    for t in _fixed_ops(db, start, end):
        freq = _freq(templates.get(t.recurrence_id))
        if freq in RARE_FREQUENCIES and t.amount >= RARE_MIN_AMOUNT:
            out.append({"label": _label(t, templates), "amount": round(t.amount, 2), "date": t.date_operation.isoformat(),
                        "frequency": freq, "passed": bool(t.reconciliation_date), "recurrence_id": t.recurrence_id,
                        "tx_id": t.id})
    return sorted(out, key=lambda x: x["date"])


def _stable(values: list) -> bool:
    ref = values[0]
    return ref > 0 and all(abs(v - ref) <= max(0.01, ref * STABLE_PCT) for v in values)


def _changed(old: float, new: float) -> bool:
    return abs(new - old) >= PRICE_MIN_DELTA and abs(new - old) >= old * PRICE_MIN_PCT


def _price_changes(db: Session, templates: dict, since: date, until: date) -> tuple:
    """Prix qui changent et nouveaux abonnements, charges fixes seulement.

    Un changement de prix part d'un prix stable (au moins deux échéances identiques, une seule pour une échéance
    annuelle) : une facture qui varie chaque mois (électricité au réel) n'en produit pas. Il est soit constaté (la
    dernière échéance payée depuis `since` a un autre prix), soit annoncé (la prochaine échéance prévue d'ici `until`
    a un autre prix que le prix stable, saisi à la main ou repris par l'Auto-Pilote).
    `lasting` dit si l'échéance prévue d'après garde le nouveau prix : seulement alors l'effet sur un an a un sens.
    Sinon (prévision restée à l'ancien prix, dernière mensualité d'un impôt), on dit le prix, sans l'annualiser.
    Un nouvel abonnement : une récurrence de charge fixe dont la première échéance tombe depuis `since`."""
    changes, new = [], []
    # Historique trop court (premier relevé) : toutes les récurrences paraîtraient nouvelles
    known_since = _history_start(db)
    can_tell_new = known_since is not None and known_since <= since - timedelta(days=NEW_MIN_HISTORY_DAYS)
    for tpl in templates.values():
        if tpl.is_closed or tpl.type != "expense_fixed":
            continue
        rows = _active(db.query(Transaction).filter(Transaction.recurrence_id == tpl.id)).order_by(
            Transaction.date_operation).all()
        if not rows:
            continue
        freq = _freq(tpl)
        per_year = PER_YEAR.get(freq, 12)
        real = [t for t in rows if t.reconciliation_date]
        planned = [t for t in rows if not t.reconciliation_date and t.date_operation >= since]
        label = (tpl.description or rows[0].description or "").strip()
        if rows[0].date_operation >= since and not [t for t in real if t.date_operation < since]:
            if not can_tell_new:
                continue
            first = real[0] if real else rows[0]
            new.append({"label": label, "amount": round(first.amount, 2), "date": first.date_operation.isoformat(),
                        "frequency": freq, "per_year": round(first.amount * per_year, 2), "recurrence_id": tpl.id,
                        "tx_id": first.id})
            continue
        need = 1 if freq in RARE_FREQUENCIES else 2
        if real and real[-1].date_operation >= since and len(real) > need:
            last, before = real[-1], [t.amount for t in real[-1 - need:-1]]
            if _stable(before) and _changed(before[-1], last.amount):
                after = planned[0] if planned else None
                changes.append(_change(label, before[-1], last, after, "observed", freq, per_year, tpl.id))
                continue
        if planned and planned[0].date_operation <= until and len(real) >= need:
            before = [t.amount for t in real[-need:]]
            if _stable(before) and _changed(before[-1], planned[0].amount):
                after = planned[1] if len(planned) > 1 else None
                changes.append(_change(label, before[-1], planned[0], after, "announced", freq, per_year, tpl.id))
    changes.sort(key=lambda c: -abs(c["per_year"] if c["per_year"] is not None else c["delta"]))
    new.sort(key=lambda n: -n["per_year"])
    return changes, new


def _same(a: float, b: float) -> bool:
    return abs(a - b) <= max(0.01, abs(a) * STABLE_PCT)


def _change(label, old, op, after, status, freq, per_year, tpl_id) -> dict:
    delta = round(op.amount - old, 2)
    # Sans échéance prévue derrière (dernière de la récurrence), le nouveau prix est celui qui reste
    lasting = after is None or _same(after.amount, op.amount)
    return {"label": label, "old": round(old, 2), "new": round(op.amount, 2), "delta": delta,
            "date": op.date_operation.isoformat(), "status": status, "frequency": freq, "lasting": lasting,
            "next_amount": round(after.amount, 2) if after else None,
            "per_year": round(delta * per_year, 2) if lasting else None, "recurrence_id": tpl_id, "tx_id": op.id}


def _variable_between(db: Session, start: date, end: date) -> float:
    rows = _active(db.query(Transaction.amount).filter(
        Transaction.type == "expense_var", Transaction.to_account_id.is_(None),
        Transaction.date_operation >= start, Transaction.date_operation <= end,
    )).all()
    return sum(r[0] or 0.0 for r in rows)


def _pace(db: Session, start: date, today: date) -> Optional[dict]:
    """Dépenses courantes de la période jusqu'à aujourd'hui, comparées aux mêmes jours des six périodes précédentes
    (médiane : un mois de vacances ne fait pas l'habitude)."""
    elapsed = (today - start).days
    if elapsed < 2:
        return None
    spent = _variable_between(db, start, today)
    past = []
    for k in range(1, 7):
        s = start - relativedelta(months=k)
        if not _active(db.query(Transaction.id).filter(Transaction.date_operation < s)).first():
            break
        past.append(_variable_between(db, s, s + timedelta(days=elapsed)))
    if len(past) < PACE_MIN_PERIODS:
        return None
    usual = statistics.median(past)
    status = "above" if usual > 0 and spent > usual * PACE_ABOVE else ("below" if spent < usual * 0.85 else "usual")
    return {"spent": round(spent, 2), "usual": round(usual, 2), "days": elapsed + 1, "status": status}


def _main_month(start: date, end: date) -> tuple:
    """(année, mois) du mois calendaire qui occupe le plus de jours de la période (un cycle du 25/11 au 24/12 :
    décembre)."""
    days = defaultdict(int)
    d = start
    while d <= end:
        days[(d.year, d.month)] += 1
        d += timedelta(days=1)
    return max(days, key=days.get)


def _season(db: Session, start: date, end: date, today: date) -> Optional[dict]:
    """Ce mois-là coûte-t-il d'habitude plus en dépenses courantes ? D'après l'historique (mois complets), sinon
    d'après les repères généraux pour décembre et l'été."""
    month = _main_month(start, end)[1]
    first_month = date(today.year, today.month, 1)
    since = first_month - relativedelta(months=36)
    rows = _active(db.query(Transaction.date_operation, Transaction.amount).filter(
        Transaction.type == "expense_var", Transaction.to_account_id.is_(None),
        Transaction.date_operation >= since, Transaction.date_operation < first_month,
    )).all()
    per_month = defaultdict(float)
    for d, amount in rows:
        per_month[(d.year, d.month)] += amount or 0.0
    if len(per_month) >= SEASON_MIN_MONTHS:
        same = [v for (y, m), v in per_month.items() if m == month]
        avg = sum(per_month.values()) / len(per_month)
        if same and avg > 0:
            pct = round((sum(same) / len(same) / avg - 1) * 100)
            if abs(pct) >= SEASON_MIN_PCT:
                return {"month": month, "pct": pct, "source": "history", "years": len(same)}
        return None
    if month in GENERIC_SEASON:
        return {"month": month, "pct": GENERIC_SEASON[month], "source": "generic", "years": 0}
    return None


def _next_period(db: Session, templates: dict, nxt: tuple, forecast: Optional[dict]) -> Optional[dict]:
    """La période suivante, annoncée en fin de période : échéances peu fréquentes, et les chiffres de la carte « Cap
    sur la prochaine période » du Cockpit (`next_month` de la prévision : la période de paie, pas le mois calendaire
    brut), charges fixes comprises. Une seule marge pour la carte et Le point."""
    start, end = nxt
    card = (forecast or {}).get("next_month") or {}
    if card.get("period_start") and card.get("period_end"):
        start, end = date.fromisoformat(card["period_start"]), date.fromisoformat(card["period_end"])
        known = True
    else:
        # Sans cycle de paie, la carte montre le mois suivant : seulement s'il est bien la période annoncée ici
        year, mon = _main_month(start, end)
        known = card.get("month") == f"{year}-{mon:02d}"
    fixed = sum(t.amount for t in _fixed_ops(db, start, end))
    out = {"start": start.isoformat(), "end": end.isoformat(), "fixed": round(fixed, 2),
           "rare": _rare(db, templates, start, end)}
    if known:
        out.update({"income": round(float(card.get("projected_income") or 0.0), 2),
                    "expenses": round(float(card.get("total_expenses") or 0.0), 2),
                    "net": round(float(card.get("projected_net") or 0.0), 2),
                    "fixed": round(float(card.get("fixed_charges") or 0.0), 2),
                    "seasonal_pct": card.get("seasonal_pct") or 0})
    return out


def _late(db: Session, templates: dict, dash: dict) -> list:
    ids = [i["id"] for key in ("late_echeances", "skip_pending_echeances") for i in (dash.get(key) or {}).get("items") or []]
    if not ids:
        return []
    pending = {i["id"] for i in (dash.get("skip_pending_echeances") or {}).get("items") or []}
    rows = db.query(Transaction).filter(Transaction.id.in_(ids)).order_by(Transaction.date_operation).all()
    return [{"id": t.id, "label": _label(t, templates), "amount": round(t.amount, 2), "date": t.date_operation.isoformat(),
             "skip_pending": t.id in pending, "recurrence_id": t.recurrence_id} for t in rows]


def _freshness(db: Session) -> Optional[dict]:
    syncs = [c.last_sync_at for c in db.query(BankConnection).filter(BankConnection.is_active == True).all()  # noqa: E712
             if c.last_sync_at]
    last_rec = db.query(Transaction.reconciliation_date).filter(Transaction.reconciliation_date.isnot(None)).order_by(
        Transaction.reconciliation_date.desc()).first()
    if syncs:
        last = max(syncs)
        return {"kind": "bank_sync", "at": last.isoformat() if isinstance(last, datetime) else str(last)}
    if last_rec:
        return {"kind": "reconciled", "at": last_rec[0].isoformat()}
    return None


def _health(f: dict) -> str:
    od = f.get("overdraft")
    if (od and not od.get("covered_by_income")) or f["rav"]["amount"] < 0:
        return "alert"
    if od or f["late"] or (f.get("pace") or {}).get("status") == "above" or (
            f.get("next") and f["next"].get("net", 0) < 0):
        return "watch"
    return "ok"


def _account_name(db: Session, account_id: Optional[int]) -> Optional[str]:
    acc = db.query(Account).filter(Account.id == account_id).first() if account_id else None
    return acc.name if acc else None


def _tracking_status(tracking: Optional[dict]) -> Optional[str]:
    """État du suivi de la prévision (on_track, above, below). Aucun le jour où elle est enregistrée : la comparaison
    ne commence que le lendemain."""
    tracking = tracking or {}
    return tracking.get("status") if tracking.get("available") and not tracking.get("is_first_day") else None


def facts(db: Session, today: Optional[date] = None) -> dict:
    """Les faits du point, sans IA. Réutilise le tableau de bord et la prévision du Cockpit (mis en cache)."""
    from app.routers.simulator import get_forecast_summary, get_forecast_tracking_route
    from app.routers.stats import get_dashboard_stats

    today = today or date.today()
    cur, prev, nxt, start, end = _period_dates(db, today)
    templates = _templates(db)
    dash = get_dashboard_stats(db) or {}
    # Le compte choisi en haut du Cockpit (sinon tous) : Le point et les tuiles parlent du même périmètre
    from app.services.cockpit_warmup import _selected_account
    account_id = _selected_account(db)
    try:
        forecast = get_forecast_summary(account_id=account_id, db=db)
    except Exception as e:
        logger.warning(f"[Point] Prévision indisponible : {e}")
        forecast = None
    try:
        tracking = get_forecast_tracking_route(account_id=account_id, db=db)
    except Exception as e:
        logger.warning(f"[Point] Suivi de la prévision indisponible : {e}")
        tracking = None

    pay_date = dash.get("next_pay_date")
    horizon = date.fromisoformat(str(pay_date)[:10]) if pay_date else end
    rav = float(dash.get("rest_to_live") or 0.0)
    per_day = rest_to_live_per_day(rav, horizon, today)
    days_to_pay = per_day["days"]
    changes, new = _price_changes(db, templates, prev[0], end)
    cycle = (forecast or {}).get("cycle_forecast") or {}
    out = {
        "today": today.isoformat(),
        "currency": get_base_currency(db),
        "org_mode": is_org_mode(db),
        "period": {"kind": cur["kind"], "start": cur["start"], "end": cur["end"], "days_total": cur["days_total"],
                   "days_elapsed": cur["days_elapsed"], "days_left": cur["days_left"]},
        "provisional": bool(dash.get("recent_history")),
        "rav": {"amount": round(rav, 2), "with_income": round(float(dash.get("rest_to_live_with_income") or rav), 2),
                "pay_date": str(pay_date)[:10] if pay_date else None, "days": days_to_pay,
                "per_day": per_day["per_day"]},
        "fixed": _fixed(db, start, end, prev),
        "rare": _rare(db, templates, start, end),
        "rare_upcoming": _rare(db, templates, end + timedelta(days=1), today + timedelta(days=UPCOMING_DAYS)),
        "price_changes": changes,
        "new_subscriptions": new,
        "late": _late(db, templates, dash),
        "overdraft": dash.get("overdraft_warning"),
        "forecast": {"end_balance": cycle.get("end_of_cycle_balance"),
                     "account": _account_name(db, account_id), "pay_cycle": bool(cycle.get("next_pay_date")),
                     # Le jour où s'arrête le calcul : la veille de la paie, ou aujourd'hui si elle est en retard
                     "end_date": (cycle.get("detail") or {}).get("end_date"),
                     "status": _tracking_status(tracking),
                     "gap": (tracking or {}).get("gap")} if cycle or tracking else None,
        "pace": _pace(db, start, today),
        "season": _season(db, start, end, today),
        "next": _next_period(db, templates, nxt, forecast) if cur["days_left"] <= NEXT_PERIOD_DAYS_LEFT else None,
        "to_review": db.query(Transaction.id).filter(Transaction.needs_review == True).count(),  # noqa: E712
        "freshness": _freshness(db),
    }
    out["health"] = _health(out)
    return out
