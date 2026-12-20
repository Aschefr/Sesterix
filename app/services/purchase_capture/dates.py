"""Dates lues sur une capture d'achat, recopiées telles qu'écrites par le modèle, converties ici.

Le modèle d'IA convertit mal les dates (« 9 décembre » rendu en septembre lors des essais) : il recopie le texte,
Sesterix le convertit. Formats pris en charge : « 9 décembre 2026 », « Livré le 11 déc. », « lundi 9 décembre »,
« 15/12/2026 », « 15/12/26 », « 15.12.2026 », « 2026-12-15 », « December 9, 2026 », « 9 Dec 2026 ».
"""
import re
import unicodedata
from datetime import date, timedelta
from typing import Optional

_MONTHS = {
    "janvier": 1, "janv": 1, "jan": 1, "january": 1,
    "fevrier": 2, "fevr": 2, "fev": 2, "february": 2, "feb": 2,
    "mars": 3, "mar": 3, "march": 3,
    "avril": 4, "avr": 4, "april": 4, "apr": 4,
    "mai": 5, "may": 5,
    "juin": 6, "june": 6, "jun": 6,
    "juillet": 7, "juil": 7, "july": 7, "jul": 7,
    "aout": 8, "august": 8, "aug": 8,
    "septembre": 9, "sept": 9, "sep": 9, "september": 9,
    "octobre": 10, "oct": 10, "october": 10,
    "novembre": 11, "nov": 11, "november": 11,
    "decembre": 12, "dec": 12, "december": 12,
}


def _fold(text: str) -> str:
    """Minuscules sans accents ni ponctuation superflue."""
    text = unicodedata.normalize("NFKD", text or "")
    return "".join(c for c in text if not unicodedata.combining(c)).lower()


def _year(value: str) -> int:
    year = int(value)
    return year + 2000 if year < 100 else year


def _safe(year: int, month: int, day: int) -> Optional[date]:
    try:
        return date(year, month, day)
    except ValueError:
        return None


def _without_year(month: int, day: int, reference: Optional[date], today: date) -> Optional[date]:
    """Date sans année : celle de la commande si on la connaît (une livraison de janvier pour une commande de
    décembre passe à l'année suivante), sinon la plus récente qui n'est pas dans le futur."""
    if reference:
        found = _safe(reference.year, month, day)
        if found and found < reference and (reference - found).days > 180:
            found = _safe(reference.year + 1, month, day)
        return found
    found = _safe(today.year, month, day)
    if found and found > today:
        found = _safe(today.year - 1, month, day)
    return found


def parse_capture_date(text: Optional[str], reference: Optional[date] = None,
                       today: Optional[date] = None) -> Optional[date]:
    """Date écrite sur une capture → date, ou None si rien de lisible."""
    if not text or not str(text).strip():
        return None
    today = today or date.today()
    raw = str(text).strip()
    iso = re.search(r"\b(\d{4})-(\d{1,2})-(\d{1,2})\b", raw)
    if iso:
        return _safe(int(iso.group(1)), int(iso.group(2)), int(iso.group(3)))
    numeric = re.search(r"\b(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?\b", raw)
    if numeric:
        day, month = int(numeric.group(1)), int(numeric.group(2))
        if numeric.group(3):
            return _safe(_year(numeric.group(3)), month, day)
        return _without_year(month, day, reference, today)
    folded = re.sub(r"[.,]", " ", _fold(raw))
    words = folded.split()
    for i, word in enumerate(words):
        month = _MONTHS.get(word)
        if not month:
            continue
        day = year = None
        if i > 0 and words[i - 1].rstrip("er").isdigit():          # 9 décembre, 1er mars
            day = int(words[i - 1].rstrip("er"))
            if i + 1 < len(words) and re.fullmatch(r"\d{4}", words[i + 1]):
                year = int(words[i + 1])
        elif i + 1 < len(words) and re.fullmatch(r"\d{1,2}(?:st|nd|rd|th)?", words[i + 1]):   # December 9, 2026
            day = int(re.sub(r"\D", "", words[i + 1]))
            if i + 2 < len(words) and re.fullmatch(r"\d{4}", words[i + 2]):
                year = int(words[i + 2])
        if day is None:
            continue
        return _safe(year, month, day) if year else _without_year(month, day, reference, today)
    # « Livré aujourd'hui », « Livraison prévue demain » (listes de commandes Amazon)
    for shift, pattern in ((0, r"\baujourd\W?hui\b|\btoday\b"), (1, r"\bdemain\b|\btomorrow\b"),
                           (-1, r"\bhier\b|\byesterday\b")):
        if re.search(pattern, folded):
            return today + timedelta(days=shift)
    return None
