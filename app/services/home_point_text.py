"""
Le point du Cockpit, en mots : les phrases courtes (sans IA) et les lignes du détail, en français et en anglais.

Les phrases suivent un ordre fixe : d'abord la capacité de la période (ou le danger s'il y en a un), puis ce qui la
change par rapport à la précédente, puis un point d'attention ou de préparation. Trois phrases au plus : le reste va
dans le détail. Ton impersonnel, comme le reste de l'application.
"""
from datetime import date, datetime, timedelta
from typing import Optional

MONTHS = {
    "fr": ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."],
    "en": ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
}
MONTH_NAMES = {
    "fr": ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre",
           "décembre"],
    "en": ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
           "November", "December"],
}
FREQ = {
    "fr": {"quarterly": "trimestrielle", "semi-annually": "semestrielle", "semiannual": "semestrielle",
           "yearly": "annuelle"},
    "en": {"quarterly": "quarterly", "semi-annually": "half-yearly", "semiannual": "half-yearly", "yearly": "yearly"},
}
SYMBOLS = {"EUR": "€", "USD": "$", "GBP": "£", "CHF": "CHF"}
# Une période suivante à peu près à l'équilibre n'appelle pas d'effort : en deçà, c'est l'incertitude de la prévision
NEXT_MARGIN_MIN = 50.0
NEXT_MARGIN_PCT = 0.02
FIXED_DELTA_MIN = 20.0


def _fr(lang: str) -> bool:
    return lang != "en"


def money(value: Optional[float], lang: str, currency: str = "EUR", signed: bool = False, cents: Optional[bool] = None) -> str:
    """1 236 € / 8,40 € en français, €1,236 / €8.40 en anglais. Les centimes seulement sous 100."""
    v = float(value or 0.0)
    with_cents = abs(v) < 100 if cents is None else cents
    body = f"{abs(v):,.2f}" if with_cents else f"{round(abs(v)):,}"
    sign = ("+" if v > 0 else "−" if v < 0 else "") if signed else ("−" if v < 0 else "")
    sym = SYMBOLS.get((currency or "EUR").upper(), (currency or "").upper())
    if _fr(lang):
        body = body.replace(",", " ").replace(".", ",")
        return f"{sign}{body} {sym}"
    return f"{sign}{sym}{body}" if len(sym) == 1 else f"{sign}{body} {sym}"


def day(iso: Optional[str], lang: str) -> str:
    if not iso:
        return ""
    d = date.fromisoformat(str(iso)[:10])
    m = MONTHS["fr" if _fr(lang) else "en"][d.month - 1]
    return f"{d.day} {m}" if _fr(lang) else f"{m} {d.day}"


def _q(label: str, lang: str) -> str:
    label = (label or "").strip() or ("échéance" if _fr(lang) else "payment")
    return f"« {label} »" if _fr(lang) else f"“{label}”"


def _plural(n: int, one: str, many: str) -> str:
    return (one if n == 1 else many).format(n=n)


def _join(items: list, lang: str) -> str:
    if len(items) <= 1:
        return "".join(items)
    word = " et " if _fr(lang) else " and "
    return ", ".join(items[:-1]) + word + items[-1]


def _cap(text: str) -> str:
    return text[:1].upper() + text[1:] if text else text


def _as_of(iso: str, lang: str) -> str:
    return f"au {day(iso, lang)}" if _fr(lang) else f"as of {day(iso, lang)}"


def _pay_end(f: dict, lang: str) -> str:
    r = f["rav"]
    if f.get("org_mode") or not r.get("pay_date"):
        return (f"jusqu'au {day(f['period']['end'], lang)}" if _fr(lang) else f"until {day(f['period']['end'], lang)}")
    if f.get("today") and r["pay_date"] <= f["today"]:
        # Paie attendue aujourd'hui ou en retard : sa date n'est plus un horizon, le chiffre vaut pour aujourd'hui
        return _as_of(f["today"], lang)
    return (f"jusqu'à la paie du {day(r['pay_date'], lang)}" if _fr(lang) else f"until payday on {day(r['pay_date'], lang)}")


# ── Phrases ──────────────────────────────────────────────────────────────────

def _capacity(f: dict, lang: str, cur: str) -> str:
    fr = _fr(lang)
    od, r = f.get("overdraft"), f["rav"]
    if od and not od.get("covered_by_income"):
        return (f"Risque de découvert le {day(od.get('date'), lang)} : le solde prévu descend à "
                f"{money(od.get('projected_balance'), lang, cur)}." if fr else
                f"Overdraft risk on {day(od.get('date'), lang)}: the projected balance falls to "
                f"{money(od.get('projected_balance'), lang, cur)}.")
    if r["amount"] < 0:
        return (f"Le reste à vivre est négatif : {money(r['amount'], lang, cur)} {_pay_end(f, lang)}." if fr else
                f"The money left to spend is negative: {money(r['amount'], lang, cur)} {_pay_end(f, lang)}.")
    label = ("Trésorerie disponible" if fr else "Available cash") if f.get("org_mode") else (
        "Reste à vivre" if fr else "Left to spend")
    text = (f"{label} : {money(r['amount'], lang, cur)} {_pay_end(f, lang)}" if fr else
            f"{label}: {money(r['amount'], lang, cur)} {_pay_end(f, lang)}")
    # Un montant par jour parle d'un budget personnel ; pour la trésorerie d'une association, il ne veut rien dire
    # Sans reste à vivre, pas de montant par jour (comme le Cockpit)
    if not f.get("org_mode") and r["per_day"] > 0:
        text += (f", soit {money(r['per_day'], lang, cur)} par jour" if fr else f", {money(r['per_day'], lang, cur)} a day")
    if f.get("provisional"):
        text += " (provisoire, historique encore court)" if fr else " (provisional, short history)"
    return text + "."


def _change_items(f: dict, lang: str, cur: str, with_sign: bool = False) -> list:
    """Ce qui change la période, du plus lourd au plus léger : morceaux de phrase, ou (morceau, effet signé sur les
    charges fixes) avec `with_sign`."""
    fr = _fr(lang)
    items = []
    for r in f.get("rare") or []:
        freq = FREQ["fr" if fr else "en"].get(r["frequency"], "")
        items.append((r["amount"], r["amount"], f"l'échéance {freq} {_q(r['label'], lang)} tombe cette période ({money(r['amount'], lang, cur)})"
                      if fr else f"the {freq} {_q(r['label'], lang)} falls due this period ({money(r['amount'], lang, cur)})"))
    for c in f.get("price_changes") or []:
        old, new = money(c["old"], lang, cur), money(c["new"], lang, cur)
        if c.get("per_year") is not None:
            # Un nouveau prix qui dure pèse ce qu'il coûte sur un an
            items.append((abs(c["per_year"]), c["delta"], f"{_q(c['label'], lang)} passe de {old} à {new}" if fr else
                          f"{_q(c['label'], lang)} goes from {old} to {new}"))
        else:
            # Un montant isolé (la prévision suivante garde l'ancien prix) pèse seulement son écart
            items.append((abs(c["delta"]), c["delta"], f"{_q(c['label'], lang)} {'est prévue' if c['status'] == 'announced' else 'a été prélevée'} {new} au lieu de {old}"
                          if fr else f"{_q(c['label'], lang)} {'is planned at' if c['status'] == 'announced' else 'was charged'} {new} instead of {old}"))
    for n in f.get("new_subscriptions") or []:
        items.append((n["per_year"], n["amount"], f"nouvelle charge fixe {_q(n['label'], lang)} ({money(n['amount'], lang, cur)})"
                      if fr else f"new fixed cost {_q(n['label'], lang)} ({money(n['amount'], lang, cur)})"))
    ranked = sorted(items, key=lambda x: -x[0])
    return [(t, sign) for _, sign, t in ranked] if with_sign else [t for _, _, t in ranked]


def _changes(f: dict, lang: str, cur: str) -> Optional[str]:
    fr = _fr(lang)
    signed = _change_items(f, lang, cur, with_sign=True)
    items = [t for t, _ in signed]
    fixed = f.get("fixed") or {}
    delta = fixed.get("delta") or 0.0
    big_delta = fixed.get("delta") is not None and abs(delta) >= FIXED_DELTA_MIN and abs(delta) >= 0.03 * max(1.0, fixed.get("previous_total") or 0.0)
    if not items:
        if not big_delta:
            return None
        return (f"Charges fixes en {'hausse' if delta > 0 else 'baisse'} de {money(abs(delta), lang, cur)} par rapport à la période précédente."
                if fr else f"Fixed costs are {money(abs(delta), lang, cur)} {'higher' if delta > 0 else 'lower'} than last period.")
    shown = items[:2]
    rest = len(items) - len(shown)
    if rest:
        shown.append(_plural(rest, "{n} autre changement", "{n} autres changements") if fr else
                     _plural(rest, "{n} other change", "{n} other changes"))
    text = _cap(_join(shown, lang))
    if big_delta:
        # « : » quand le total suit les changements cités ; sinon une phrase à part, pour ne pas lire « un prix monte :
        # charges fixes en baisse » comme une cause
        effect = sum(e for _, e in signed[:2])
        if (effect > 0) == (delta > 0) and effect != 0:
            text += (f" : charges fixes en {'hausse' if delta > 0 else 'baisse'} de {money(abs(delta), lang, cur, cents=False)}"
                     if fr else f": fixed costs {money(abs(delta), lang, cur, cents=False)} {'higher' if delta > 0 else 'lower'}")
        else:
            text += (f". Au total, charges fixes en {'hausse' if delta > 0 else 'baisse'} de {money(abs(delta), lang, cur, cents=False)} "
                     "par rapport à la période précédente" if fr else
                     f". Overall, fixed costs are {money(abs(delta), lang, cur, cents=False)} {'higher' if delta > 0 else 'lower'} "
                     "than last period")
    return text + "."


def _late(f: dict, lang: str, cur: str) -> Optional[str]:
    late = f.get("late") or []
    if not late:
        return None
    fr = _fr(lang)
    first = late[0]
    if len(late) == 1:
        return (f"{_q(first['label'], lang)} ({money(first['amount'], lang, cur)}, prévue le {day(first['date'], lang)}) n'est pas encore passée."
                if fr else f"{_q(first['label'], lang)} ({money(first['amount'], lang, cur)}, due {day(first['date'], lang)}) has not gone through yet.")
    total = sum(x["amount"] for x in late)
    return (f"{len(late)} échéances prévues ne sont pas encore passées ({money(total, lang, cur)}), dont {_q(first['label'], lang)}."
            if fr else f"{len(late)} expected payments have not gone through yet ({money(total, lang, cur)}), including {_q(first['label'], lang)}.")


def _next(f: dict, lang: str, cur: str) -> Optional[str]:
    n = f.get("next")
    if not n or "net" not in n:
        return None
    fr = _fr(lang)
    margin = max(NEXT_MARGIN_MIN, NEXT_MARGIN_PCT * (n.get("income") or 0.0))
    rare = n.get("rare") or []
    extra = ""
    if rare:
        extra = (f", avec {_q(rare[0]['label'], lang)} ({money(rare[0]['amount'], lang, cur)})" if fr else
                 f", including {_q(rare[0]['label'], lang)} ({money(rare[0]['amount'], lang, cur)})")
    if n["net"] < -margin:
        return (f"Période suivante : les dépenses prévues dépassent les revenus de {money(-n['net'], lang, cur)}{extra} ; "
                f"un effort d'épargne est à prévoir." if fr else
                f"Next period: planned spending exceeds income by {money(-n['net'], lang, cur)}{extra}; some saving effort is needed.")
    if n["net"] > margin:
        return (f"Période suivante : {money(n['net'], lang, cur)} de marge prévue{extra}." if fr else
                f"Next period: a margin of {money(n['net'], lang, cur)} is expected{extra}.")
    return (f"Période suivante : à l'équilibre{extra}." if fr else f"Next period: about break-even{extra}.")


def _season(f: dict, lang: str) -> Optional[str]:
    s = f.get("season")
    p = f["period"]
    # Seulement en début de période, quand un reste à vivre élevé pourrait rassurer à tort
    if not s or s["pct"] < 10 or p["days_elapsed"] > p["days_total"] / 3 or f["rav"]["amount"] <= 0:
        return None
    fr = _fr(lang)
    month = MONTH_NAMES["fr" if fr else "en"][s["month"] - 1]
    if s["source"] == "generic":
        return (f"en {month}, les dépenses courantes sont souvent plus élevées : un reste à vivre à ménager" if fr else
                f"everyday spending often runs higher in {month}, so this needs pacing")
    return (f"{month} coûte d'habitude {s['pct']} % de plus en dépenses courantes : un reste à vivre à ménager"
            if fr else f"{month} usually costs {s['pct']}% more in everyday spending, so this needs pacing")


def _days(n: int, lang: str) -> str:
    """« 1 jour », « 4 jours » : le premier jour d'une période ne s'écrit pas « 1 jours »."""
    return f"{n} {'jour' if _fr(lang) else 'day'}{'' if n == 1 else 's'}"


def _pace(f: dict, lang: str, cur: str) -> Optional[str]:
    p = f.get("pace")
    if not p or p["status"] != "above":
        return None
    return (f"Dépenses courantes au-dessus de l'habitude : {money(p['spent'], lang, cur)} en {_days(p['days'], lang)}, "
            f"contre {money(p['usual'], lang, cur)} d'habitude à ce stade." if _fr(lang) else
            f"Everyday spending is above usual: {money(p['spent'], lang, cur)} in {_days(p['days'], lang)}, "
            f"against {money(p['usual'], lang, cur)} usually by now.")


def _covered_dip(f: dict, lang: str, cur: str) -> Optional[str]:
    od = f.get("overdraft")
    if not od or not od.get("covered_by_income"):
        return None
    return (f"Creux de trésorerie le {day(od.get('date'), lang)} ({money(od.get('projected_balance'), lang, cur)}), "
            f"couvert par les rentrées prévues." if _fr(lang) else
            f"Cash dip on {day(od.get('date'), lang)} ({money(od.get('projected_balance'), lang, cur)}), covered by expected income.")


def _upcoming(f: dict, lang: str, cur: str) -> Optional[str]:
    up = f.get("rare_upcoming") or []
    if not up:
        return None
    u = up[0]
    return (f"À prévoir : {_q(u['label'], lang)} ({money(u['amount'], lang, cur)}) le {day(u['date'], lang)}." if _fr(lang) else
            f"Coming up: {_q(u['label'], lang)} ({money(u['amount'], lang, cur)}) on {day(u['date'], lang)}.")


def summary(f: dict, lang: str = "fr") -> str:
    """Deux ou trois phrases : la capacité, ce qui change, un point d'attention ou de préparation."""
    cur = f.get("currency") or "EUR"
    first = _capacity(f, lang, cur)
    season = _season(f, lang)
    if season:
        # La saison nuance la capacité : un reste à vivre élevé en début de période ne doit pas rassurer à tort
        first = f"{first[:-1]} ; {season}." if _fr(lang) else f"{first[:-1]}; {season}."
    sentences = [first]
    # En fin de période, la suivante passe avant ce qui a changé dans celle qui se termine
    ending = _next(f, lang, cur)
    if ending:
        sentences.append(ending)
    change = _changes(f, lang, cur)
    if change and len(sentences) < 3:
        sentences.append(change)
    for build in (lambda: _late(f, lang, cur), lambda: _covered_dip(f, lang, cur),
                  lambda: _pace(f, lang, cur), lambda: _upcoming(f, lang, cur)):
        if len(sentences) >= 3:
            break
        s = build()
        if s:
            sentences.append(s)
    if len(sentences) == 1:
        sentences.append("Rien ne change par rapport à la période précédente." if _fr(lang) else
                         "Nothing changes from last period.")
    return " ".join(sentences)


# ── Détail ───────────────────────────────────────────────────────────────────

def _line(kind: str, text: str, value: str = "", tone: str = "", sub: str = "", link: Optional[dict] = None) -> dict:
    return {"kind": kind, "text": text, "sub": sub, "value": value, "tone": tone, "link": link}


def _rec(item: dict, date_key: str = "date", tx_key: str = "tx_id") -> dict:
    """Ouvre la page Récurrences sur l'année de l'échéance, cette récurrence dépliée et l'échéance mise en évidence."""
    tx = item.get(tx_key)
    return {"view": "recurrences", "focus": {"year": int(str(item[date_key])[:4]),
                                             "template_ids": [item["recurrence_id"]] if item.get("recurrence_id") else [],
                                             "tx_ids": [tx] if tx else []}}


def details(f: dict, lang: str = "fr") -> list:
    """Les lignes du détail, dans l'ordre du point. Chacune peut ouvrir la page qui la montre."""
    fr = _fr(lang)
    cur = f.get("currency") or "EUR"
    m = lambda v, **k: money(v, lang, cur, **k)  # noqa: E731
    rec = {"view": "recurrences", "focus": {"year": int(f["period"]["start"][:4]), "template_ids": [], "tx_ids": []}}
    out = []
    r = f["rav"]
    rav_label = ("Trésorerie disponible" if fr else "Available cash") if f.get("org_mode") else (
        "Reste à vivre" if fr else "Left to spend")
    out.append(_line("rav", f"{rav_label} {_pay_end(f, lang)}", m(r["amount"]), "danger" if r["amount"] < 0 else "",
                     "" if f.get("org_mode") or r["per_day"] <= 0 else (f"{m(r['per_day'])} par jour" if fr else f"{m(r['per_day'])} a day")))
    fx = f.get("fixed") or {}
    if fx.get("total"):
        k = fx.get("upcoming_count") or 0
        if fr:
            sub = (f"{m(fx['passed'])} passées, " if fx.get("passed") else "") + (
                _plural(k, "{n} échéance à venir", "{n} échéances à venir") + f" ({m(fx['upcoming'])})" if k else "toutes passées")
        else:
            sub = (f"{m(fx['passed'])} paid, " if fx.get("passed") else "") + (
                _plural(k, "{n} payment to come", "{n} payments to come") + f" ({m(fx['upcoming'])})" if k else "all paid")
        if abs(fx.get("delta") or 0) >= 1:
            sub += (f" · {m(fx['delta'], signed=True)} par rapport à la période précédente" if fr else
                    f" · {m(fx['delta'], signed=True)} vs last period")
        out.append(_line("fixed", "Charges fixes de la période" if fr else "Fixed costs this period", m(fx["total"]), "", sub, rec))
    for x in f.get("rare") or []:
        freq = FREQ["fr" if fr else "en"].get(x["frequency"], "")
        out.append(_line("rare", _cap(_q(x["label"], lang)),
                         m(x["amount"]), "", (f"{freq}, {'passée' if x['passed'] else 'prévue'} le {day(x['date'], lang)}" if fr else
                                              f"{freq}, {'paid' if x['passed'] else 'due'} {day(x['date'], lang)}"), _rec(x)))
    for c in f.get("price_changes") or []:
        sub = (f"{m(c['old'])} → {m(c['new'])}, le {day(c['date'], lang)}" if fr else f"{m(c['old'])} → {m(c['new'])}, {day(c['date'], lang)}")
        if c.get("per_year") is not None:
            sub += f" · {m(c['per_year'], signed=True)} par an" if fr else f" · {m(c['per_year'], signed=True)} a year"
        elif c.get("next_amount") is not None:
            sub += (f" · l'échéance suivante reste prévue à {m(c['next_amount'])}" if fr else
                    f" · the next payment is still planned at {m(c['next_amount'])}")
        out.append(_line("price", _q(c["label"], lang), m(c["delta"], signed=True, cents=True),
                         "up" if c["delta"] > 0 else "down", sub, _rec(c)))
    for n in f.get("new_subscriptions") or []:
        out.append(_line("new", (f"Nouvelle charge fixe {_q(n['label'], lang)}" if fr else f"New fixed cost {_q(n['label'], lang)}"),
                         m(n["amount"]), "", (f"depuis le {day(n['date'], lang)} · {m(n['per_year'])} par an" if fr else
                                              f"since {day(n['date'], lang)} · {m(n['per_year'])} a year"), _rec(n)))
    for x in f.get("late") or []:
        out.append(_line("late", _q(x["label"], lang), m(x["amount"]), "warning",
                         (f"prévue le {day(x['date'], lang)}, pas encore passée" if fr else f"due {day(x['date'], lang)}, not through yet"),
                         _rec(x, tx_key="id")))
    od = f.get("overdraft")
    if od:
        out.append(_line("overdraft", ("Creux de trésorerie couvert par les rentrées" if od.get("covered_by_income") else "Risque de découvert")
                         if fr else ("Cash dip covered by income" if od.get("covered_by_income") else "Overdraft risk"),
                         m(od.get("projected_balance")), "warning" if od.get("covered_by_income") else "danger",
                         (f"le {day(od.get('date'), lang)}" if fr else day(od.get("date"), lang))))
    fc = f.get("forecast") or {}
    if fc.get("end_balance") is not None:
        # Les états du suivi de la prévision (forecast_tracking), avec les mots de sa carte
        status = {"on_track": ("conforme à la prévision", "in line with the forecast"),
                  "above": ("au-dessus de la prévision", "above the forecast"),
                  "below": ("en dessous de la prévision", "below the forecast")}.get(fc.get("status") or "")
        sub = (f"réel {status[0]}" if fr else f"actual {status[1]}") if status else ""
        # Le même chiffre que la tuile « Fin de cycle » du Cockpit, sur le compte qu'elle montre : la ligne dit sa portée
        scope = fc.get("account") or ("tous comptes" if fr else "all accounts")
        # Comme la tuile : « la veille de la paie » seulement si le calcul s'y arrête. Paie en retard ou attendue
        # aujourd'hui : il s'arrête aujourd'hui, la ligne donne cette date
        end = fc.get("end_date")
        before_pay = not end or not r.get("pay_date") or (
            date.fromisoformat(end) + timedelta(days=1)).isoformat() == r["pay_date"]
        when = ((("la veille de la paie" if fr else "the day before pay") if before_pay else _as_of(end, lang))
                if fc.get("pay_cycle") else ("en fin de mois" if fr else "at month end"))
        out.append(_line("forecast", f"Solde prévu {when}, {scope}" if fr else f"Projected balance {when}, {scope}",
                         m(fc["end_balance"]), "danger" if fc["end_balance"] < 0 else "", sub, {"view": "simulator"}))
    p = f.get("pace")
    if p:
        out.append(_line("pace", "Dépenses courantes" if fr else "Everyday spending", m(p["spent"]),
                         "warning" if p["status"] == "above" else "",
                         (f"en {_days(p['days'], lang)}, {m(p['usual'])} d'habitude à ce stade" if fr else
                          f"in {_days(p['days'], lang)}, {m(p['usual'])} usually by now"), {"view": "analytics"}))
    s = f.get("season")
    if s:
        month = MONTH_NAMES["fr" if fr else "en"][s["month"] - 1]
        sub = ((f"d'après {s['years']} an{'s' if s['years'] > 1 else ''} d'historique" if fr else
                f"from {s['years']} year{'s' if s['years'] > 1 else ''} of history") if s["source"] == "history" else
               ("repère général, historique trop court" if fr else "general pattern, history too short"))
        # « −18 % d'habitude » se lisait comme une baisse des dépenses du moment : on dit ce qu'est le mois d'habitude
        more = s["pct"] > 0
        out.append(_line("season", (f"En {month}, les dépenses courantes sont d'habitude {abs(s['pct'])} % plus {'élevées' if more else 'basses'} qu'un autre mois"
                                    if fr else f"In {month}, everyday spending is usually {abs(s['pct'])}% {'higher' if more else 'lower'} than in other months"),
                         "", "", sub))
    for u in f.get("rare_upcoming") or []:
        freq = FREQ["fr" if fr else "en"].get(u["frequency"], "")
        out.append(_line("upcoming", (f"À prévoir : {_q(u['label'], lang)}" if fr else f"Coming up: {_q(u['label'], lang)}"),
                         m(u["amount"]), "", (f"{freq}, le {day(u['date'], lang)}" if fr else f"{freq}, {day(u['date'], lang)}"), _rec(u)))
    n = f.get("next")
    if n and "net" in n:
        sub = (f"revenus {m(n['income'])}, dépenses {m(n['expenses'])}, dont {m(n['fixed'])} de charges fixes" if fr else
               f"income {m(n['income'])}, spending {m(n['expenses'])}, {m(n['fixed'])} of it fixed")
        out.append(_line("next", (f"Période suivante, du {day(n['start'], lang)} au {day(n['end'], lang)}" if fr else
                                  f"Next period, {day(n['start'], lang)} to {day(n['end'], lang)}"),
                         m(n["net"], signed=True), "warning" if n["net"] < 0 else "", sub, {"view": "simulator"}))
    if f.get("to_review"):
        k = f["to_review"]
        out.append(_line("review", (_plural(k, "{n} opération à vérifier", "{n} opérations à vérifier") if fr else
                                    _plural(k, "{n} transaction to review", "{n} transactions to review")),
                         "", "", "", {"view": "all_operations"}))
    return out


def freshness(f: dict, lang: str = "fr", now: Optional[datetime] = None) -> str:
    """« Dernier relevé il y a 2 jours » : l'âge des données sur lesquelles repose le point."""
    fr = _fr(lang)
    x = f.get("freshness")
    if not x:
        return ""
    at = datetime.fromisoformat(str(x["at"])[:19]) if "T" in str(x["at"]) else datetime.fromisoformat(str(x["at"])[:10])
    ref = now.date() if now else (date.fromisoformat(f["today"]) if f.get("today") else date.today())
    days = (ref - at.date()).days
    when = ("aujourd'hui" if days <= 0 else "hier" if days == 1 else f"il y a {days} jours") if fr else (
        "today" if days <= 0 else "yesterday" if days == 1 else f"{days} days ago")
    if x["kind"] == "bank_sync":
        return f"Dernier relevé bancaire {when}" if fr else f"Last bank statement {when}"
    return f"Dernier rapprochement {when}" if fr else f"Last reconciliation {when}"
