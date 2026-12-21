"""Lecture d'une capture d'achat sans IA, à partir du texte lu par l'OCR de l'appareil (tesseract.js).

L'OCR rend des lignes de texte sans les comprendre : ces règles retrouvent les commandes (en-tête avec date et total,
comme sur les listes de commandes en ligne), les colis (« Livré le… ») et les articles ; pour un ticket de caisse, la
date, la ligne TOTAL et les lignes « article prix ». Le résultat a la même forme que la recopie du modèle d'IA et
passe par la même vérification (reader.normalize : sommes, totaux, dates).
Banc du 20/12/2026 (4 captures Amazon réelles + 3 inventées) : totaux et dates justes partout ; les noms d'articles
sont parfois du bruit (texte lu dans une photo de produit), d'où « garder le libellé actuel » proposé par défaut.
"""
import re
from typing import Dict, List, Optional

_MONTH = (r"(?:janv(?:ier)?|f[ée]vr(?:ier)?|mars|avr(?:il)?|mai|juin|juil(?:let)?|ao[uû]t|sept(?:embre)?|oct(?:obre)?|"
          r"nov(?:embre)?|d[ée]c(?:embre)?|january|february|march|april|may|june|july|august|september|october|"
          r"november|december|jan|feb|mar|apr|jun|jul|aug|sep|nov|dec)\.?")
_DATE_LONG = re.compile(rf"\b\d{{1,2}}(?:er)?\s+{_MONTH}\s+\d{{4}}\b|\b{_MONTH}\s+\d{{1,2}},?\s+\d{{4}}\b", re.I)
_DATE_NUM = re.compile(r"\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b")
_AMOUNT = r"(?:[€$£]\s?)?\d{1,3}(?:[  .,]\d{3})*[.,]\d{2}(?:\s?(?:€|EUR|\$|£))?"
_AMOUNT_RE = re.compile(_AMOUNT)
_AMOUNT_ONLY = re.compile(rf"^\s*{_AMOUNT}\s*$")
_TRAILING_PRICE = re.compile(rf"\s({_AMOUNT})\s*$")
_GROUP = re.compile(r"^(?:livr[ée]|livraison pr[ée]vue|date de livraison|arriv[ée]e|arrive|delivered|arriving|"
                    r"expected|shipped|exp[ée]di[ée])", re.I)
_TOTAL = re.compile(r"\btotal\b|\bnet [àa] payer\b|\b[àa] payer\b|\bmontant (?:d[ûu]|ttc)\b|\bamount due\b", re.I)
_SUBTOTAL = re.compile(r"sous.total|subtotal|\b[ti1l]\.?v\.?a\b|\bvat\b|\btax\b|\bh\.?t\b|hors taxe|remise|[ée]conomi", re.I)
# Total sûr d'une note : ce qui est payé, taxes comprises
_PAID_TOTAL = re.compile(r"\bttc\b|\b[àa] payer\b|\bmontant d[ûu]\b|\bamount due\b", re.I)
# Espace glissé par l'OCR dans un prix : « 63, 30 », ou « RHONE 5 50 » en fin de ligne de ticket
_SPLIT_CENTS = re.compile(r"(\d[.,]) (\d{2})(?!\d)")
_LOST_COMMA = re.compile(r"(?<=[A-Za-zÀ-ÿ] )(\d{1,3}) (\d{2})$")
# Boutons, mentions de suivi, en-têtes et lignes de paiement : jamais des articles
_NOISE = re.compile(
    r"retour ou|retour,|retour \(|suivez|votre colis|afficher|facture|obtenir|plus d.options|partager|[ée]crire|"
    r"[ée]ligible|acheter|livraison [àa]|n° de commande|commande effectu|ajouter un plan|probl[èe]me|consulter|"
    r"merci|sans contact|\brue\b|annul|vos commandes|commande a [ée]t[ée]|\bcb\b|carte bancaire|esp[èe]ces|rendu|"
    r"paiement|track package|view order|invoice|write a|buy it again|order placed|ship to|order #|return or|"
    r"return items|your orders|cancel|payment|thank you|change due|\bvisa\b|mastercard", re.I)
# « Annulé(s) », « a été annulée », mais pas le bouton « Annuler la commande »
_CANCELLED = re.compile(r"\bannul[ée](?!r)|\bcancell?ed\b", re.I)
_NAME_WORDS = re.compile(r"[A-Za-zÀ-ÿ]{3,}")


def _label(line: str) -> str:
    """Nom d'article sans les boutons collés à droite ni les miettes d'image à gauche."""
    line = re.split(r"\s\(|\s+IN\s", line)[0]
    words = line.split()
    while words and not re.search(r"[A-Za-zÀ-ÿ]{2}", words[0]):
        words.pop(0)
    # Fin bruitée par un bouton voisin (« … Prend 7 EE < ») : un signe isolé en dernier, puis des miettes d'une ou
    # deux capitales ou d'un chiffre. Sans signe isolé, rien n'est retiré (« 2,5L », « X50 » restent).
    if words and not re.search(r"\w", words[-1]):
        while words and (not re.search(r"\w", words[-1]) or re.fullmatch(r"[A-Z]{1,2}|\d", words[-1])):
            words.pop()
    return " ".join(words).strip(" |[]—-,")


def _first_amount(text: str) -> str:
    found = _AMOUNT_RE.search(text)
    return found.group(0) if found else ""


def _shop(lines: List[str]) -> str:
    """Ticket : le nom du magasin est en général la première ligne, en capitales. Sur une photo, des miettes du décor
    peuvent la précéder : dès que le texte est bien celui d'un ticket, c'est la première ligne qui a l'air d'un nom."""
    first = next((line.strip() for line in lines if line.strip()), "")
    if (first.isupper() and re.search(r"[A-ZÀ-Þ]{3}", first) and len(first) <= 40 and not _DATE_LONG.search(first) and not _AMOUNT_RE.search(first)
            and not re.search(r"COMMANDE|ORDER", first)):
        return first
    text = "\n".join(lines)
    ticket = _DATE_NUM.search(text) and not _DATE_LONG.search(text) and any(
        _TOTAL.search(line) and _AMOUNT_RE.search(line) for line in lines)
    named = (line.strip() for line in lines[:8]
             if re.search(r"[A-Za-zÀ-ÿ]{4,}", line) and len(line.strip()) <= 40
             and not re.search(r"\d|commande|order|ticket|facture|bienvenue|total", line, re.I))
    return next(named, "") if ticket else ""


def read_text(text: str) -> Dict[str, object]:
    """Texte OCR → {shop, orders[{order_date, total, groups[{date, items[{label, price}]}]}]}, valeurs telles qu'écrites."""
    lines = _SPLIT_CENTS.sub(r"\1\2", text or "").splitlines()
    shop = _shop(lines)
    if shop:
        lines = [_LOST_COMMA.sub(r"\1,\2", line.rstrip()) for line in lines]
    sure = False
    orders: List[dict] = []
    order: Optional[dict] = None
    group: Optional[dict] = None
    want_item = False

    def start(order_date: str, total: str) -> None:
        nonlocal order, group, want_item
        group = {"date": "", "items": []}
        order = {"order_date": order_date, "total": total, "groups": [group]}
        orders.append(order)
        want_item = True

    for raw in lines:
        line = raw.strip()
        if not line:
            continue
        long_date = _DATE_LONG.search(line)
        if long_date and not _GROUP.match(line):
            after = line[long_date.end():]
            if _AMOUNT_RE.search(after) or line.startswith(long_date.group(0)) or "commande" in line.lower():
                start(long_date.group(0), _first_amount(after))       # en-tête de commande en ligne
                continue
        if order is None:
            if not shop:
                continue
            start("", "")                                             # ticket : une seule commande
            want_item = False
            if line == shop:
                continue
        if _CANCELLED.search(line):
            order["cancelled"] = True
        if not order["order_date"] and _DATE_NUM.search(line):
            order["order_date"] = _DATE_NUM.search(line).group(0)
            continue
        if _TOTAL.search(line) and _AMOUNT_RE.search(line) and not long_date:
            paid = bool(_PAID_TOTAL.search(line))
            if not _SUBTOTAL.search(line) and (paid or not sure):
                order["total"] = _first_amount(line[_TOTAL.search(line).end():]) or order["total"]
                sure = paid
            continue
        if _GROUP.match(line):
            group = {"date": line, "items": []}
            order["groups"].append(group)
            want_item = True
            continue
        if _AMOUNT_ONLY.match(line):                                   # prix sous l'article (liste sur téléphone)
            if group["items"] and not group["items"][-1]["price"]:
                group["items"][-1]["price"] = line.strip()
            want_item = True
            continue
        if _DATE_NUM.search(line) or _NOISE.search(_label(line)):
            continue
        trailing = _TRAILING_PRICE.search(line)
        if trailing and shop and _SUBTOTAL.search(line):               # taxes d'une note : pas un article
            continue
        if trailing and shop:                                          # ligne de ticket : article + prix
            group["items"].append({"label": _label(line[:trailing.start()]), "price": trailing.group(1)})
            continue
        label = _label(line)
        if want_item and len(_NAME_WORDS.findall(label)) >= 2:         # 1re ligne du titre de l'article
            group["items"].append({"label": label, "price": ""})
            want_item = False
    return {"shop": shop, "orders": orders}
