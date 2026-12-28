"""Captures d'achats envoyées à l'assistant : dates, lecture, recherche des débits, application (données inventées)."""
import json
from datetime import date

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base, get_db
from app.models import Account, ActionHistory, Category, ChatMessage, ChatSession, GlobalConfig, Transaction
from app.services import history_service
from app.services.purchase_capture import categories, content, matcher, ocr_rules, reader, service
from app.services.purchase_capture.dates import parse_capture_date
from app.services.purchase_capture.matcher import match_orders

TODAY = date(2026, 12, 20)
PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    session = sessionmaker(bind=engine)()
    try:
        yield session
    finally:
        session.close()


def _tx(db, amount, day, description="CB AMAZON PAYMENTS", csv_id=True, **extra):
    tx = Transaction(**{"amount": amount, "date_operation": day, "description": description, "type": "expense_var",
                        "category": "Divers", "csv_id": f"line-{amount}-{day}-{description}" if csv_id else None, **extra})
    db.add(tx)
    db.commit()
    return tx


# ── Dates recopiées par le modèle ────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("written,expected", [
    ("9 décembre 2026", date(2026, 12, 9)),
    ("Livré le 11 déc.", date(2026, 12, 11)),
    ("lundi 1er décembre 2025", date(2025, 12, 1)),
    ("15/12/2026", date(2026, 12, 15)),
    ("15/12/26", date(2026, 12, 15)),
    ("15.12.2026 17:42", date(2026, 12, 15)),
    ("2026-12-15", date(2026, 12, 15)),
    ("December 9, 2026", date(2026, 12, 9)),
    ("9 Dec 2026", date(2026, 12, 9)),
])
def test_written_dates_are_converted_by_sesterix(written, expected):
    assert parse_capture_date(written, today=TODAY) == expected


def test_a_date_without_year_takes_the_order_year_or_the_latest_past_one():
    assert parse_capture_date("11 décembre", reference=date(2026, 12, 9), today=TODAY) == date(2026, 12, 11)
    # Livraison de janvier pour une commande de décembre : année suivante
    assert parse_capture_date("3 janvier", reference=date(2026, 12, 28), today=TODAY) == date(2027, 1, 3)
    # Sans commande : jamais dans le futur
    assert parse_capture_date("24 décembre", today=TODAY) == date(2025, 12, 24)
    assert parse_capture_date("pas de date", today=TODAY) is None
    assert parse_capture_date("", today=TODAY) is None


# ── Lecture : Sesterix additionne et vérifie ─────────────────────────────────────────────────────────────────────

RAW_TWO_PARCELS = {"shop": "", "orders": [{
    "order_date": "9 décembre 2026", "number": "402-5518230-7741296", "total": 57.48, "groups": [
        {"date": "11 décembre", "items": [{"label": "Câble USB-C tressé 2 m", "price": 12.99},
                                          {"label": "Ampoules LED E27, lot de 4", "price": 14.5}]},
        {"date": "14 décembre", "items": [{"label": "Puzzle 1000 pièces", "price": 29.99}]}]}]}


def test_reading_is_summed_and_checked_against_the_displayed_total():
    reading = reader.normalize(RAW_TWO_PARCELS, today=TODAY)
    order = reading["orders"][0]
    assert order["complete"] and order["items_sum"] == 57.48
    assert [g["sum"] for g in order["groups"]] == [27.49, 29.99]
    assert [g["date"] for g in order["groups"]] == [date(2026, 12, 11), date(2026, 12, 14)]
    # Un colis oublié par le modèle : les articles ne font plus le total affiché
    missing = {**RAW_TWO_PARCELS, "orders": [{**RAW_TWO_PARCELS["orders"][0], "groups": RAW_TWO_PARCELS["orders"][0]["groups"][:1]}]}
    assert reader.normalize(missing, today=TODAY)["orders"][0]["complete"] is False


def test_an_incomplete_reading_is_read_again_once(monkeypatch):
    first = {**RAW_TWO_PARCELS, "orders": [{**RAW_TWO_PARCELS["orders"][0], "groups": RAW_TWO_PARCELS["orders"][0]["groups"][:1]}]}
    answers = [first, RAW_TWO_PARCELS]
    monkeypatch.setattr(reader, "_ask_model", lambda image, cfg, ocr_text="": answers.pop(0))
    assert reader.read_capture(PNG, {}, today=TODAY)["orders"][0]["complete"]
    assert answers == []


def test_only_png_and_jpeg_are_accepted():
    assert reader.is_supported_image(PNG)
    assert reader.is_supported_image(b"\xff\xd8\xff\xe0rest")
    assert not reader.is_supported_image(b"GIF89a")
    assert not reader.is_supported_image(b"")


# ── Recherche des débits ─────────────────────────────────────────────────────────────────────────────────────────

def _cards(db, raw=RAW_TWO_PARCELS):
    return match_orders(db, reader.normalize(raw, today=TODAY), "uploads/captures/a.png", today=TODAY)


def test_each_parcel_is_matched_to_its_own_payment(db):
    first = _tx(db, 27.49, date(2026, 12, 10))
    second = _tx(db, 29.99, date(2026, 12, 15), description="AMZN MKTP FR")
    cards = _cards(db)
    assert [(c["status"], c["candidates"][0]["id"]) for c in cards] == [("matched", first.id), ("matched", second.id)]
    assert cards[0]["kind"] == "parcel" and cards[0]["amount"] == 27.49


def test_a_parcel_not_yet_paid_is_reported_without_guessing(db):
    _tx(db, 27.49, date(2026, 12, 10))
    cards = _cards(db)
    assert [c["status"] for c in cards] == ["matched", "not_found"]
    assert cards[1]["candidates"] == []


def test_the_whole_order_is_tried_when_no_parcel_matches(db):
    whole = _tx(db, 57.48, date(2026, 12, 14))
    cards = _cards(db)
    assert len(cards) == 1 and cards[0]["kind"] == "order" and cards[0]["candidates"][0]["id"] == whole.id
    assert len(cards[0]["items"]) == 3


def test_amount_must_match_to_the_cent_within_the_date_window(db):
    _tx(db, 27.50, date(2026, 12, 10))                   # un centime d'écart
    _tx(db, 29.99, date(2026, 11, 20))                   # bien avant la commande
    _tx(db, 29.99, date(2026, 12, 15), csv_id=False, is_skipped=True)
    assert [c["status"] for c in _cards(db)] == ["not_found"]


def test_two_possible_payments_are_left_to_the_user_unless_the_shop_decides(db):
    raw = {"shop": "Brico du Val", "orders": [{"order_date": "15/12/2026", "number": "", "total": 53.45,
                                               "groups": [{"date": "15/12/2026", "items": [{"label": "Peinture blanc mat", "price": 53.45}]}]}]}
    _tx(db, 53.45, date(2026, 12, 15), description="CB BRICO DU VAL 15/12")
    _tx(db, 53.45, date(2026, 12, 16), description="CB PHARMACIE")
    assert [c["status"] for c in _cards(db, raw)] == ["matched"]
    raw["shop"] = ""
    cards = _cards(db, raw)
    assert cards[0]["status"] == "ambiguous" and len(cards[0]["candidates"]) == 2


def test_a_bank_line_wins_over_a_manual_entry_and_future_lines_are_ignored(db):
    _tx(db, 27.49, date(2026, 12, 10), csv_id=False)
    bank = _tx(db, 27.49, date(2026, 12, 11), description="PAIEMENT CB")
    _tx(db, 29.99, date(2026, 12, 21), csv_id=False)     # prévision après aujourd'hui
    cards = _cards(db)
    assert cards[0]["status"] == "matched" and cards[0]["candidates"][0]["id"] == bank.id
    assert cards[1]["status"] == "not_found"


def test_an_incomplete_order_proposes_nothing(db):
    _tx(db, 27.49, date(2026, 12, 10))
    raw = {**RAW_TWO_PARCELS, "orders": [{**RAW_TWO_PARCELS["orders"][0], "groups": RAW_TWO_PARCELS["orders"][0]["groups"][:1]}]}
    cards = _cards(db, raw)
    assert cards[0]["status"] == "incomplete" and cards[0]["items_sum"] == 27.49 and cards[0]["candidates"] == []


RAW_TOTALS_ONLY = {"shop": "", "orders": [
    {"order_date": "7 décembre 2026", "number": "407-1", "total": 0,
     "groups": [{"date": "", "items": [{"label": "Lampe de bureau annulée", "price": 0}]}]},
    {"order_date": "17 décembre 2026", "number": "407-2", "total": 48.70, "groups": [
        {"date": "Livraison prévue demain", "items": [{"label": "Affiche rétro", "price": 0}, {"label": "Affiche vintage", "price": 0}]},
        {"date": "Livré : 18 décembre", "items": [{"label": "Livre de cuisine", "price": 0}]}]},
    {"order_date": "9 décembre 2026", "number": "407-3", "total": 112.45,
     "groups": [{"date": "Livré aujourd'hui", "items": [{"label": "Clavier sans fil", "price": 0}]}]}]}


def test_amounts_copied_as_text_are_converted_by_sesterix():
    """Le modèle recopie « 7,40 € » : rendu en nombre, il perdait parfois les centimes (7,40 → 7)."""
    assert [reader._number(v) for v in ("7,40 €", "163,25 €", "1 234,56 €", "1.234,56", "€12.99", 12.5, "", None)] == \
        [7.4, 163.25, 1234.56, 1234.56, 12.99, 12.5, None, None]
    # Liste de paiements (PayPal, appli bancaire) : « -9,99 € » est un achat de 9,99 €
    assert [reader._number(v) for v in ("-9,99 €", "−244,41 €", -0.99)] == [9.99, 244.41, 0.99]
    raw = {"shop": "", "orders": [{"order_date": "7 décembre 2026", "total": "7,40 €",
                                   "groups": [{"date": "Livré : 11 décembre", "items": [{"label": "Câble HDMI", "price": ""}]}]}]}
    order = reader.normalize(raw, today=TODAY)["orders"][0]
    assert order["total"] == 7.4 and order["complete"] and not order["priced"]


def test_an_order_list_without_item_prices_is_searched_by_its_total(db):
    """Liste de commandes Amazon sur ordinateur : seuls les totaux sont affichés ; l'annulée est ignorée."""
    _tx(db, 48.70, date(2026, 12, 19))
    cards = _cards(db, RAW_TOTALS_ONLY)
    assert [(c["number"], c["status"], c["amount"]) for c in cards] == [("407-2", "matched", 48.70), ("407-3", "not_found", 112.45)]
    assert cards[0]["priced"] is False and [i["price"] for i in cards[0]["items"]] == [None, None, None]
    assert "chaque commande est cherchée sur son total" in content.reply_content(cards, 2, "fr")


def test_a_bank_debit_dated_tomorrow_is_found_but_not_a_forecast(db):
    forecast = _tx(db, 112.45, date(2026, 12, 21), description="Amazon prévu", csv_id=False)
    assert _cards(db, RAW_TOTALS_ONLY)[1]["status"] == "not_found"
    bank = _tx(db, 112.45, date(2026, 12, 21), description="AMAZON EU SARL")
    card = _cards(db, RAW_TOTALS_ONLY)[1]
    assert card["status"] == "matched" and card["candidates"][0]["id"] == bank.id != forecast.id


def test_a_payment_already_named_after_these_items_is_flagged(db):
    _tx(db, 27.49, date(2026, 12, 10), description="Câble USB-C tressé 2 m, Ampoules LED E27")
    assert _cards(db)[0]["status"] == "noted"


def test_the_new_label_keeps_the_shop_and_stays_short():
    items = [{"label": "Câble USB-C tressé 2 m, charge rapide 100 W"}, {"label": "Ampoules LED E27, lot de 4"}]
    assert matcher.purchase_label("Amazon", items) == "Amazon : Câble USB-C tressé 2 m, Ampoules LED E27"
    assert matcher.purchase_label("", items[:1]) == "Câble USB-C tressé 2 m"
    assert parse_capture_date("Livré aujourd'hui", today=TODAY) == TODAY
    assert parse_capture_date("Livré aujourd’hui", today=TODAY) == TODAY
    assert parse_capture_date("Livraison prévue demain", today=TODAY) == date(2026, 12, 21)
    assert matcher.purchase_label("", [{"label": "PEINTURE BLANC MAT 2,5L"}]) == "PEINTURE BLANC MAT 2,5L"
    amazon = [{"label": "ACME K310 Clavier Mécanique Sans Fil – Compatible Windows et Mac, Rétroéclairage"},
              {"label": "Support Ordinateur Portable Réglable en Aluminium pour Bureau Ergonomique | Ventilé"}]
    assert matcher.purchase_label("", amazon) == "ACME K310 Clavier Mécanique Sans Fil, Support Ordinateur Portable Réglable en…"
    assert matcher.purchase_label("", amazon[:1]) == "ACME K310 Clavier Mécanique Sans Fil"
    many = [{"label": f"Article {n} au nom moyen"} for n in range(6)]
    label = matcher.purchase_label("Amazon", many)
    assert len(label) <= matcher.LABEL_MAX and label.endswith("Article 2 au nom moyen +3")


# ── Conversation et application ──────────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def ready(db, tmp_path, monkeypatch):
    """Profil avec l'IA réglée, un compte, des catégories et une conversation ; Ollama simulé."""
    db.add_all([GlobalConfig(key="enable_ai", value="true"), GlobalConfig(key="ollama_url", value="http://ollama.test"),
                GlobalConfig(key="ollama_model", value="vision:test"), Account(id=1, name="Compte courant", type="Compte courant"),
                Category(name="Maison", type="expense_var"), Category(name="Loisirs", type="expense_var"),
                Category(name="Divers", type="expense_var"), ChatSession(id=7, title="Achats")])
    db.commit()
    monkeypatch.setattr(service, "_uploads_dir", lambda: str(tmp_path))
    monkeypatch.setattr(service, "model_reads_images", lambda cfg: True)
    monkeypatch.setattr(reader, "_ask_model", lambda image, cfg, ocr_text="": RAW_TWO_PARCELS)

    class Answer:
        def json(self):
            return {"message": {"content": json.dumps({"purchases": [{"n": 1, "what": "câble", "category": "Maison"},
                                                                     {"n": 2, "what": "jeu", "category": "Loisirs"}]})}}
    monkeypatch.setattr(categories, "post_chat", lambda *a, **k: Answer())
    return tmp_path


def test_captures_become_a_user_message_and_proposals(db, ready):
    _tx(db, 27.49, date(2026, 12, 10), from_account_id=1)
    _tx(db, 29.99, date(2026, 12, 15))
    user, reply = service.process_captures(db, 7, [PNG], "", "fr", today=TODAY)
    paths = json.loads(content.CAPTURES_BLOCK_RE.search(user.content).group(1))
    assert user.content.startswith("Relier ces achats à mes comptes") and paths[0].startswith("uploads/captures/")
    assert (ready / "captures" / paths[0].rsplit("/", 1)[1]).read_bytes() == PNG
    cards = service._cards_of(reply)
    assert [c["status"] for c in cards] == ["matched", "matched"]
    assert [c["category"] for c in cards] == ["Maison", "Loisirs"]
    assert cards[0]["candidates"][0]["account"] == "Compte courant"
    assert "1 commande(s) lue(s), 3 article(s)" in reply.content


# ── Lecture sans IA : texte lu par l'OCR de l'appareil (textes inventés, dans la forme rendue par tesseract.js) ──
OCR_ORDER_LIST = """Vos commandes
COMMANDE EFFECTUÉE TOTAL LIVRAISON À N° DE COMMANDE
9 décembre 2026 57,48€ Camille Martin 402-5518230-7741296
Livré le 11 décembre
Câble USB-C vers USB-C tressé 2 m, charge rapide 100 W
12,99€
Ampoules LED E27 blanc chaud 9 W, lot de 4
14,50€
Livré le 14 décembre
Puzzle 1000 pièces « Phare breton au coucher du soleil »
29,99€
COMMANDE EFFECTUÉE | TOTAL LIVRAISON À N° DE COMMANDE
2 décembre 2026 23,90€ Camille Martin 171-0093374-2265018
Livré le 4 décembre
Croquettes chat stérilisé saumon 3 kg
23,90€
"""
OCR_RECEIPT = """BRICO DU VAL

12 rue des Tanneurs

Le 15/12/2026 17:42
VIS AGGLO 4X40 X200 6,90
CHEVILLES NYLON X50 3,45
PEINTURE BLANC MAT 2,5L 34,90
ROULEAU ANTI-GOUTTE 8,20
TOTAL TTC 53,45 EUR
CB SANS CONTACT 53,45

Merci de votre visite
"""
# Liste en ligne qui n'affiche que les totaux : boutons collés aux lignes, miettes lues dans les photos, commande annulée
OCR_TOTALS_ONLY = """COMMANDE EFFECTUÉE LE N° DE COMMANDE 402-1111111-2222222
5 décembre 2026 Afficher des détails de commande
Annulé(s)
Votre commande a été annulée. Cette commande ne vous a pas été facturée.
Lampe de bureau LED pliable, 3 modes d'éclairage |
COMMANDE EFFECTUÉE LE TOTAL LIVRAISON À N° DE COMMANDE 402-3333333-4444444
7 décembre 2026 7,40 € Camille Martin wv Afficher des détails de commande Facture Y
Livré : 11 décembre ( Suivez le colis )
ACME Câble HDMI 2.1 tressé 2 m, 8K ( Retour ou rétractation )
[8 = A Ce Lo ( Partager le reçu de l'article )
COMMANDE EFFECTUÉE LE TOTAL LIVRAISON À N° DE COMMANDE 402-5555555-6666666
7 décembre 2026 163,25 € Camille Martin wv Afficher des détails de commande Facture Y
Date de livraison actuellement indisponible
inter RCE a on
core v Plus d'options
"""
OCR_ENGLISH = """Your Orders
ORDER PLACED TOTAL SHIP TO ORDER # 111-2222222-3333333
December 7, 2026 $48.70 Alex Doe View order details Invoice
Delivered December 10
Wireless Keyboard and Mouse Combo, Quiet Keys
Return or replace items
"""


def test_without_ai_an_order_list_is_read_from_the_ocr_text():
    reading = reader.read_text_capture(OCR_ORDER_LIST, today=TODAY)
    assert reading["source"] == "ocr"
    first, second = reading["orders"]
    assert (first["total"], first["order_date"], first["complete"]) == (57.48, date(2026, 12, 9), True)
    assert [g["sum"] for g in first["groups"]] == [27.49, 29.99]
    assert [g["date"] for g in first["groups"]] == [date(2026, 12, 11), date(2026, 12, 14)]
    assert first["groups"][1]["items"][0]["label"].startswith("Puzzle 1000 pièces")
    assert (second["total"], second["order_date"]) == (23.9, date(2026, 12, 2))
    assert "Camille" not in json.dumps(reading, default=str)


def test_without_ai_a_receipt_is_read_from_the_ocr_text():
    reading = reader.read_text_capture(OCR_RECEIPT, today=TODAY)
    assert reading["shop"] == "BRICO DU VAL"
    (order,) = reading["orders"]
    assert (order["total"], order["order_date"], order["complete"]) == (53.45, date(2026, 12, 15), True)
    assert [i["label"] for i in order["groups"][0]["items"]] == [
        "VIS AGGLO 4X40 X200", "CHEVILLES NYLON X50", "PEINTURE BLANC MAT 2,5L", "ROULEAU ANTI-GOUTTE"]


OCR_RESTAURANT = """~ . EE
LE BISTROT DU QUAI
12 quai des Tilleuls
Table 14 2 couverts
20/12/2026 13:07
2 MENU DU JOUR 37.80
1 VERRE COTES DU RHONE 5 50
1 EAU GAZEUSE 50CL 4,20
2 CAFE GOURMAND 15.80
TOTAL TTC 63, 30 €
Total HT 57,00
TVA 10.00 % 5,20
IVA 20.00 % 1.10
CARTE BANCAIRE 63,30
Merci de votre visite"""


def test_without_ai_a_photographed_restaurant_bill_keeps_the_paid_total():
    """Photo d'une note : miettes du décor en tête, prix coupés par l'OCR, total HT et TVA après le total payé."""
    order = reader.normalize(ocr_rules.read_text(OCR_RESTAURANT), today=TODAY)["orders"][0]
    assert (order["total"], order["order_date"]) == (63.3, date(2026, 12, 20))
    assert [i["price"] for g in order["groups"] for i in g["items"]] == [37.8, 5.5, 4.2, 15.8]
    assert ocr_rules.read_text(OCR_RESTAURANT)["shop"] == "LE BISTROT DU QUAI"


@pytest.mark.parametrize("lines,total", [
    ("TOTAL HT 20,00\nTVA 2,00\nTOTAL TTC 22,00", 22.0), ("TOTAL 22,00\nNET A PAYER 19,50\nTOTAL REMISE 2,50", 19.5),
    ("Sous-total 20,00\nMontant dû 22,00\nTotal 5 articles 3,00", 22.0)])
def test_without_ai_the_amount_really_paid_is_the_total(lines, total):
    text = f"Chez Marguerite\n20/12/2026\nPLAT DU JOUR 22,00\n{lines}"
    assert reader.normalize(ocr_rules.read_text(text), today=TODAY)["orders"][0]["total"] == total


def test_without_ai_buttons_and_cancelled_orders_are_left_out():
    reading = reader.read_text_capture(OCR_TOTALS_ONLY, today=TODAY)
    assert [(o["total"], o["order_date"], o["priced"]) for o in reading["orders"]] == [
        (7.4, date(2026, 12, 7), False), (163.25, date(2026, 12, 7), False)]
    cable, cpu = reading["orders"]
    assert [i["label"] for g in cable["groups"] for i in g["items"]] == ["ACME Câble HDMI 2.1 tressé 2 m, 8K"]
    assert cable["groups"][-1]["date"] == date(2026, 12, 11)
    # Le seul texte sous la commande est lu dans la photo du produit : pris pour un article, il ne fera pas le libellé
    # par défaut (la carte propose de garder le libellé actuel)
    assert all(o["complete"] for o in reading["orders"])


def test_without_ai_an_english_order_page_is_read():
    (order,) = reader.read_text_capture(OCR_ENGLISH, today=TODAY)["orders"]
    assert (order["total"], order["order_date"]) == (48.7, date(2026, 12, 7))
    assert order["groups"][-1]["date"] == date(2026, 12, 10)
    assert order["groups"][-1]["items"][0]["label"].startswith("Wireless Keyboard")


def test_button_crumbs_at_the_end_of_an_item_name_are_dropped():
    from app.services.purchase_capture.ocr_rules import _label
    assert _label("ACME Clavier Mécanique Sans Fil - Prend 7 EE <") == "ACME Clavier Mécanique Sans Fil - Prend"
    assert _label("Support Ordinateur Portable Réglable, Bureau —") == "Support Ordinateur Portable Réglable, Bureau"
    assert _label("PEINTURE BLANC MAT 2,5L") == "PEINTURE BLANC MAT 2,5L"
    assert _label("CHEVILLES NYLON X50") == "CHEVILLES NYLON X50"
    assert _label("[8 = Lampe de bureau LED ( Retour ou rétractation )") == "Lampe de bureau LED"


def test_without_a_delivery_date_the_payment_is_searched_up_to_today(db):
    """Titre « Livré aujourd'hui » sauté par l'OCR : commande du 9, débit différé daté de demain (ligne de banque)."""
    reading = reader.read_text_capture("""COMMANDE EFFECTUÉE LE TOTAL LIVRAISON À
9 décembre 2026 112,45 € Camille Martin
Votre colis a été déposé dans la boîte aux lettres.
ACME Clavier sans fil, rétroéclairé
""", today=TODAY)
    tx = _tx(db, 112.45, date(2026, 12, 21))
    _tx(db, 112.45, date(2027, 1, 2))                       # au-delà d'aujourd'hui + 7 jours : pas proposé
    (card,) = matcher.match_orders(db, reading, "uploads/captures/a.png", today=TODAY)
    assert (card["status"], card["candidates"][0]["id"], card["date"]) == ("matched", tx.id, "2026-12-09")
    late = reader.normalize({"shop": "", "orders": [{"order_date": "1 octobre 2026", "total": "112,45 €",
                                                      "groups": [{"date": "", "items": [{"label": "Clavier", "price": ""}]}]}]},
                            today=TODAY)
    assert matcher.match_orders(db, late, "uploads/captures/b.png", today=TODAY)[0]["status"] == "not_found"


def test_an_order_total_without_any_recognised_item_is_still_searched(db):
    reading = reader.normalize({"shop": "", "orders": [{"order_date": "7 décembre 2026", "total": "7,40 €", "groups": []}]},
                               today=TODAY)
    (order,) = reading["orders"]
    assert (order["total"], order["complete"], order["groups"][0]["items"]) == (7.4, True, [])
    tx = _tx(db, 7.40, date(2026, 12, 8))
    (card,) = matcher.match_orders(db, reading, "uploads/captures/a.png", today=TODAY)
    assert (card["status"], card["candidates"][0]["id"], card["new_label"]) == ("matched", tx.id, "")
    session = ChatSession(id=8, title="Achats")
    reply = ChatMessage(session_id=8, role="assistant", content=content.reply_content([card], 1, "fr"))
    db.add_all([session, reply])
    db.commit()
    done = service.apply_card(db, reply.id, 0, tx.id, None)
    assert done["description"] == "CB AMAZON PAYMENTS" == db.get(Transaction, tx.id).description


def test_with_ai_off_the_captures_are_read_from_the_device_text(db, ready, monkeypatch):
    db.query(GlobalConfig).filter(GlobalConfig.key == "enable_ai").update({"value": "false"})
    db.commit()
    monkeypatch.setattr(reader, "_ask_model", lambda *a, **k: pytest.fail("le modèle ne doit pas être appelé"))
    monkeypatch.setattr(categories, "post_chat", lambda *a, **k: pytest.fail("pas de catégorie demandée sans IA"))
    tx = _tx(db, 53.45, date(2026, 12, 16))
    _user, reply = service.process_captures(db, 7, [PNG], "", "fr", today=TODAY, ocr_texts=[OCR_RECEIPT])
    (card,) = service._cards_of(reply)
    assert (card["status"], card["source"], card["candidates"][0]["id"]) == ("matched", "ocr", tx.id)
    assert card["new_label"] == "BRICO DU VAL : VIS AGGLO 4X40 X200, CHEVILLES NYLON X50, PEINTURE BLANC MAT 2,5L +1"
    assert "Lu sans IA" in reply.content


def test_with_ai_off_and_no_device_text_the_user_is_told_why(db, ready):
    db.query(GlobalConfig).filter(GlobalConfig.key == "enable_ai").update({"value": "false"})
    db.commit()
    with pytest.raises(reader.CaptureError) as error:
        service.process_captures(db, 7, [PNG], "", "fr", today=TODAY, ocr_texts=["  "])
    assert error.value.key == "capture_err_no_text"
    with pytest.raises(reader.CaptureError) as error:
        service.process_captures(db, 7, [b"GIF89a"], "", "fr", today=TODAY)
    assert error.value.key == "capture_err_format"


def test_a_model_that_cannot_read_images_leaves_the_reading_to_the_device_text(db, ready, monkeypatch):
    monkeypatch.setattr(service, "model_reads_images", lambda cfg: False)
    monkeypatch.setattr(reader, "_ask_model", lambda *a, **k: pytest.fail("ce modèle ne lit pas les images"))
    _user, reply = service.process_captures(db, 7, [PNG], "", "fr", today=TODAY, ocr_texts=[OCR_RECEIPT])
    assert [c["source"] for c in service._cards_of(reply)] == ["ocr"]


def test_the_device_text_helps_the_model_and_replaces_it_when_ollama_is_down(db, ready, monkeypatch):
    seen = []

    def model(image, cfg, ocr_text=""):
        seen.append(ocr_text)
        return RAW_TWO_PARCELS
    monkeypatch.setattr(reader, "_ask_model", model)
    _user, reply = service.process_captures(db, 7, [PNG], "", "fr", today=TODAY, ocr_texts=[OCR_ORDER_LIST])
    assert seen == [OCR_ORDER_LIST] and service._cards_of(reply)[0]["source"] == "ai"

    def down(image, cfg, ocr_text=""):
        raise reader.CaptureError("capture_err_ollama", detail="refused")
    monkeypatch.setattr(reader, "_ask_model", down)
    _user, reply = service.process_captures(db, 7, [PNG], "", "fr", today=TODAY, ocr_texts=[OCR_ORDER_LIST])
    assert {c["source"] for c in service._cards_of(reply)} == {"ocr"}
    with pytest.raises(reader.CaptureError) as error:
        service.process_captures(db, 7, [PNG], "", "fr", today=TODAY, ocr_texts=[""])
    assert error.value.key == "capture_err_ollama"


def test_the_ocr_hint_is_added_to_the_model_prompt(monkeypatch):
    sent = {}

    class Answer:
        status_code = 200
        text = ""

        def json(self):
            return {"message": {"content": "{}"}}

    def post(url, payload, timeout=None):
        sent.update(payload)
        return Answer()
    monkeypatch.setattr(reader, "post_chat", post)
    reader._ask_model(PNG, {"url": "http://ollama.test", "model": "m"}, "TOTAL 7,40 €")
    assert sent["messages"][0]["content"].endswith(reader.OCR_HINT + "TOTAL 7,40 €")
    reader._ask_model(PNG, {"url": "http://ollama.test", "model": "m"}, "  ")
    assert sent["messages"][0]["content"] == reader.PROMPT


def _copied(total, label, day="7 décembre 2026", price=""):
    return {"order_date": day, "total": total, "groups": [{"date": "", "items": [{"label": label, "price": price}]}]}


OCR_TWO_ORDERS = """COMMANDE EFFECTUÉE LE N° DE COMMANDE 402-1111111-2222222
7 décembre 2026 Afficher des détails de commande
Annulé(s)
Votre commande a été annulée. Cette commande ne vous a pas été facturée.
Lampe de bureau LED pliable, 3 modes d'éclairage |
COMMANDE EFFECTUÉE LE TOTAL LIVRAISON À N° DE COMMANDE 402-3333333-4444444
7 décembre 2026 7,40 € Camille Martin wv Afficher des détails de commande Facture Y
Livré : 11 décembre ( Suivez le colis )
Tapis de souris grand format antidérapant ( Retour ou rétractation )
COMMANDE EFFECTUÉE LE TOTAL LIVRAISON À N° DE COMMANDE 402-5555555-6666666
7 décembre 2026 61,20 € Camille Martin wv Afficher des détails de commande Facture Y
Clavier mécanique sans fil rétroéclairé ( Suivez le colis )
"""


@pytest.mark.parametrize("copied, expected", [
    # Total laissé vide par le modèle : repris du texte de l'appareil, avec les articles bien lus par le modèle
    ([_copied("", "Lampe de bureau LED pliable"), _copied("", "Tapis de souris grand format, antidérapant XL"), _copied("61,20 €", "Clavier")],
     [(7.4, "Tapis de souris grand format, antidérapant XL"), (61.2, "Clavier")]),
    # Commande sautée par le modèle : ajoutée telle que l'appareil l'a lue ; l'annulée reste écartée
    ([_copied("61,20 €", "Clavier")], [(61.2, "Clavier"), (7.4, "Tapis de souris grand format antidérapant")]),
    # Total lu autrement par l'appareil : une faute de lecture, pas une commande en plus
    ([_copied("7,46 €", "Tapis de souris"), _copied("61,20 €", "Clavier")], [(7.46, "Tapis de souris"), (61.2, "Clavier")]),
    # Total absent mais articles chiffrés : la somme suffit
    ([_copied("", "Tapis de souris", price="7,40 €"), _copied("61,20 €", "Clavier")], [(7.4, "Tapis de souris"), (61.2, "Clavier")]),
])
def test_an_order_whose_total_the_model_missed_is_not_lost(monkeypatch, copied, expected):
    monkeypatch.setattr(reader, "_ask_model", lambda image, cfg, ocr_text="": {"shop": "", "orders": copied})
    reading = reader.read_capture(PNG, {}, today=TODAY, ocr_text=OCR_TWO_ORDERS)
    assert [(o["total"], o["groups"][0]["items"][0]["label"]) for o in reading["orders"]] == expected


def test_applying_renames_sets_the_category_and_attaches(db, ready):
    tx = _tx(db, 27.49, date(2026, 12, 10), raw_description="CB AMAZON PAYMENTS 0912 PARIS")
    db.add(GlobalConfig(key="enable_attachments", value="true"))
    db.commit()
    _, reply = service.process_captures(db, 7, [PNG], "", "fr", today=TODAY)
    result = service.apply_card(db, reply.id, 0, tx.id, "Maison")
    db.refresh(tx)
    assert result["success"] and result["attached"]
    assert tx.description == result["description"] == "Câble USB-C tressé 2 m, Ampoules LED E27"
    assert tx.raw_description == "CB AMAZON PAYMENTS 0912 PARIS"
    assert tx.category == "Maison" and tx.attachments == service._cards_of(reply)[0]["capture"]
    assert db.query(ActionHistory).filter(ActionHistory.entity_id == tx.id).count() == 1
    # Une seconde fois : rien de plus
    assert service.apply_card(db, reply.id, 0, tx.id, "Maison")["already_applied"]
    db.refresh(tx)
    assert tx.description == "Câble USB-C tressé 2 m, Ampoules LED E27"


def test_the_user_can_keep_the_current_label(db, ready):
    tx = _tx(db, 27.49, date(2026, 12, 10), description="Amazon - Câble et ampoules", raw_description="CB AMAZON PAYMENTS")
    _, reply = service.process_captures(db, 7, [PNG], "", "fr", today=TODAY)
    result = service.apply_card(db, reply.id, 0, tx.id, "Maison", keep_label=True)
    db.refresh(tx)
    assert result["description"] == tx.description == "Amazon - Câble et ampoules"
    assert tx.raw_description == "CB AMAZON PAYMENTS" and tx.category == "Maison"


def test_all_kept_proposals_are_applied_together_with_the_typed_label(db, ready):
    """« Tout appliquer » : libellé écrit à la main, catégories, une seule action à annuler."""
    first, second = _tx(db, 27.49, date(2026, 12, 10)), _tx(db, 29.99, date(2026, 12, 15), description="Puzzle")
    db.add(Category(name="Abonnement", type="expense_fixed"))
    db.commit()
    _, reply = service.process_captures(db, 7, [PNG], "", "fr", today=TODAY)
    done = service.apply_cards(db, reply.id, [
        {"index": 0, "transaction_id": first.id, "category": "Abonnement", "keep_label": False, "label": "  Amazon - câble\n bureau "},
        {"index": 1, "transaction_id": second.id, "category": None, "keep_label": True, "label": "ignoré"}])
    db.refresh(first), db.refresh(second)
    assert [r["index"] for r in done] == [0, 1]
    assert first.description == "Amazon - câble bureau" and first.raw_description == "CB AMAZON PAYMENTS"
    # La dépense suit le type de sa catégorie ; sans choix, la catégorie reste
    assert (first.category, first.type) == ("Abonnement", "expense_fixed")
    assert (second.description, second.category, second.type) == ("Puzzle", "Divers", "expense_var")
    assert json.loads(reply.applied_actions) == ["purchase_0", "purchase_1"]
    history_service.undo_entry(db, history_service.last_undoable(db))
    db.refresh(first), db.refresh(second)
    assert (first.description, first.category, first.type) == ("CB AMAZON PAYMENTS", "Divers", "expense_var")


def test_nothing_is_applied_when_one_proposal_is_refused(db, ready):
    first, second = _tx(db, 27.49, date(2026, 12, 10)), _tx(db, 29.99, date(2026, 12, 15))
    _, reply = service.process_captures(db, 7, [PNG], "", "fr", today=TODAY)
    good = {"index": 0, "transaction_id": first.id, "category": "Maison"}
    for bad, key in (({"index": 1, "transaction_id": second.id, "category": "Disparue"}, "capture_err_category"),
                     ({"index": 1, "transaction_id": first.id}, "capture_err_same_payment")):
        with pytest.raises(reader.CaptureError) as refused:
            service.apply_cards(db, reply.id, [good, bad])
        assert refused.value.key == key
    db.refresh(first), db.refresh(reply)
    assert (first.description, first.category) == ("CB AMAZON PAYMENTS", "Divers") and not reply.applied_actions
    assert db.query(ActionHistory).count() == 0


# ── Catégorie proposée ───────────────────────────────────────────────────────────────────────────────────────────

def _category_card(tx, label, status="matched"):
    return {"status": status, "shop": "", "items": [{"label": label, "price": None}],
            "candidates": [{"id": tx.id, "description": tx.description, "category": tx.category}]}


@pytest.fixture
def habits(db, monkeypatch):
    """Achats passés chez Amazon : surtout « Amazon », l'informatique à part ; ce que reçoit le modèle est gardé."""
    db.add_all([Category(name=name, type="expense_var") for name in ("Amazon", "Informatique", "Cadeaux", "Divers")]
               + [Category(name="Loyer", type="expense_fixed")])
    for n, (label, category) in enumerate([("Amazon - Clavier", "Informatique"), ("Amazon - Gants", "Amazon"),
                                           ("Amazon - Rideau", "Amazon"), ("Amazon - Bougies", "Amazon")]):
        _tx(db, 10 + n, date(2026, 11, 1 + n), description=label, category=category)
    asked = []

    def model(answers):
        class Answer:
            def json(self):
                return {"message": {"content": json.dumps({"purchases": answers})}}
        monkeypatch.setattr(categories, "post_chat", lambda url, payload, timeout=None: asked.append(payload) or Answer())
        return asked
    return model


CFG = {"url": "http://ollama.test", "model": "m"}


def test_the_model_chooses_the_category_from_the_user_habits(db, habits):
    asked = habits([{"n": 1, "what": "clavier", "category": "Informatique"}])
    card = _category_card(_tx(db, 40, date(2026, 12, 10), category="Amazon"), "Clavier mécanique sans fil")
    categories.suggest_categories(db, CFG, [card])
    prompt = asked[0]["messages"][0]["content"]
    assert card["category"] == "Informatique"
    assert "- Amazon - Clavier => Informatique" in prompt and "usual category for this shop: Amazon" in prompt
    # Un achat ponctuel n'est pas une dépense fixe : ces catégories ne sont pas proposées au modèle
    assert "Loyer" not in prompt


def test_the_usual_category_of_the_shop_is_the_fallback(db, habits):
    habits([{"n": 1, "what": "?", "category": ""}])
    card = _category_card(_tx(db, 40, date(2026, 12, 10), category="Divers"), "Objet inconnu")
    categories.suggest_categories(db, CFG, [card])
    assert card["category"] == "Amazon"


def test_a_category_already_chosen_for_the_payment_is_kept(db, habits):
    asked = habits([{"n": 1, "what": "?", "category": "Cadeaux"}])
    card = _category_card(_tx(db, 40, date(2026, 12, 10), category="Informatique"), "Carte mère")
    categories.suggest_categories(db, CFG, [card])
    assert card["category"] == "Informatique" and not asked


def test_only_a_proposed_payment_can_receive_the_purchase(db, ready):
    _tx(db, 27.49, date(2026, 12, 10))
    other = _tx(db, 99.0, date(2026, 12, 10), description="LOYER")
    _, reply = service.process_captures(db, 7, [PNG], "", "fr", today=TODAY)
    for index, tx_id in ((0, other.id), (1, other.id), (9, other.id)):
        with pytest.raises(reader.CaptureError):
            service.apply_card(db, reply.id, index, tx_id, None)
    db.refresh(other)
    assert other.description == "LOYER"


def test_attachment_is_skipped_when_attachments_are_off(db, ready):
    tx = _tx(db, 27.49, date(2026, 12, 10))
    _, reply = service.process_captures(db, 7, [PNG], "", "en", today=TODAY)
    assert service.apply_card(db, reply.id, 0, tx.id, None)["attached"] is False
    db.refresh(tx)
    assert tx.attachments is None and tx.category == "Divers"
    assert tx.raw_description == "CB AMAZON PAYMENTS" and tx.description.startswith("Câble")


# ── Achat sans débit : de quoi pré-remplir « Ajouter » ───────────────────────────────────────────────────────────

def test_a_purchase_without_payment_gets_the_usual_account_and_category(db, ready, monkeypatch):
    """Ticket d'une boutique connue : compte et catégorie habituels, même sans IA ; un compte fermé n'est pas proposé."""
    db.add_all([Account(id=2, name="Carte bleue", type="Compte courant"), Account(id=3, name="Ancien", type="Compte courant", is_closed=True)])
    db.query(GlobalConfig).filter(GlobalConfig.key == "enable_ai").update({"value": "false"})
    for n, account in enumerate((2, 2, 2, 1, 3, 3, 3, 3)):
        _tx(db, 5 + n, date(2026, 10, 1 + n), description="CB BRICO DU VAL", category="Maison", from_account_id=account)
    _, reply = service.process_captures(db, 7, [PNG], "", "fr", today=TODAY, ocr_texts=[OCR_RECEIPT])
    card = service._cards_of(reply)[0]
    assert (card["status"], card["amount"], card["account_id"], card["category"]) == ("not_found", 53.45, 2, "Maison")


def test_without_a_known_shop_the_account_of_the_other_purchases_is_used(db, ready):
    _tx(db, 27.49, date(2026, 12, 10), from_account_id=1)
    _, reply = service.process_captures(db, 7, [PNG], "", "fr", today=TODAY)
    paid, unpaid = service._cards_of(reply)
    assert (paid["status"], unpaid["status"]) == ("matched", "not_found")
    # La catégorie vient du modèle, comme pour un débit trouvé
    assert unpaid["account_id"] == 1 and unpaid["category"] == "Loisirs" and "account_id" not in paid


def test_the_account_stays_empty_when_nothing_tells_it(db, ready):
    _, reply = service.process_captures(db, 7, [PNG], "", "fr", today=TODAY)
    assert all(card["status"] == "not_found" and "account_id" not in card for card in service._cards_of(reply))


def test_an_incomplete_reading_reports_a_payment_of_the_displayed_total(db):
    """Le total est déjà en banque : l'achat ne doit pas être créé en double."""
    raw = {"shop": "", "orders": [{**RAW_TWO_PARCELS["orders"][0], "groups": RAW_TWO_PARCELS["orders"][0]["groups"][:1]}]}
    assert matcher.without_payment(_cards(db, raw)[0])
    tx = _tx(db, 57.48, date(2026, 12, 11))
    card = _cards(db, raw)[0]
    assert card["status"] == "incomplete" and card["candidates"][0]["id"] == tx.id and not matcher.without_payment(card)


def test_a_created_operation_is_remembered_until_it_is_deleted(db, ready):
    from app.main import app
    _, reply = service.process_captures(db, 7, [PNG], "", "fr", today=TODAY)
    created = _tx(db, 27.49, date(2026, 12, 9), csv_id=False)
    app.dependency_overrides[get_db] = lambda: db
    try:
        client = TestClient(app)

        def shown():
            return client.get("/api/chat/sessions/7/messages").json()["messages"][-1]["applied_actions"]
        body = {"message_id": reply.id, "index": 0, "transaction_id": created.id}
        for _ in range(2):
            assert client.post("/api/chat/purchase-captures/created", json=body).status_code == 200
        assert shown() == [f"created_0_{created.id}"]
        assert client.post("/api/chat/purchase-captures/created", json={**body, "index": 9}).status_code == 400
        assert client.post("/api/chat/purchase-captures/created", json={**body, "transaction_id": 999}).status_code == 400
        db.delete(created)
        db.commit()
        assert shown() == []
    finally:
        app.dependency_overrides.clear()


def _statement_match(db, day, label="CB AMAZON PAYMENTS", amount=29.99):
    from app.services.reconciliation_engine import match_statement_lines
    line = {"csv_id": f"woob_bank_0001_{day}", "date_operation": str(day), "raw_amount": -amount, "amount": amount, "raw_description": label}
    return match_statement_lines(db, [line], 1, set())[0]


@pytest.mark.parametrize("mark", ["attachment", "card"])
@pytest.mark.parametrize("day,found", [(10, True), (14, True), (24, True), (28, False)])
def test_the_next_statement_finds_the_created_operation(db, ready, mark, day, found):
    """Commande du 9, débitée à l'expédition : le libellé (l'article) n'a aucun mot commun avec celui de la banque."""
    created = _tx(db, 29.99, date(2026, 12, 9), description="Puzzle 1000 pièces", csv_id=False, from_account_id=1,
                  attachments="uploads/captures/abc.png" if mark == "attachment" else None)
    if mark == "card":
        _, reply = service.process_captures(db, 7, [PNG], "", "fr", today=TODAY)
        service.note_created(db, reply.id, 1, created.id)
    match = _statement_match(db, date(2026, 12, day))
    assert (match["id"] if match else None) == (created.id if found else None)


def test_the_longer_delay_is_kept_for_captures_without_a_rival(db, ready):
    _tx(db, 29.99, date(2026, 12, 9), description="Puzzle 1000 pièces", csv_id=False, from_account_id=1)
    assert _statement_match(db, date(2026, 12, 16)) is None         # saisie à la main : règle habituelle
    for name in ("Livre de cuisine", "Lampe de bureau"):
        _tx(db, 12.5, date(2026, 12, 9), description=name, csv_id=False, from_account_id=1, attachments="uploads/captures/a.png")
    assert _statement_match(db, date(2026, 12, 16), amount=12.5) is None    # deux achats au même montant : rien n'est deviné


def test_the_model_sees_a_short_text_instead_of_the_blocks(db, ready):
    _tx(db, 27.49, date(2026, 12, 10))
    user, reply = service.process_captures(db, 7, [PNG], "Voici mes achats", "fr", today=TODAY)
    from app.services.chat.chat_compression import clean_for_replay
    replay_user, replay_reply = clean_for_replay(user.content), clean_for_replay(reply.content)
    assert "uploads/" not in replay_user and "[purchase screenshot attached]" in replay_user
    assert "uploads/" not in replay_reply and '"candidates"' not in replay_reply
    assert "27.49 EUR, 2026-12-11 (matched): Câble USB-C tressé 2 m, Ampoules LED E27, lot de 4" in replay_reply


def test_api_reports_errors_as_translation_keys(db, ready):
    from app.main import app
    app.dependency_overrides[get_db] = lambda: db
    try:
        client = TestClient(app)
        sent = client.post("/api/chat/purchase-captures", data={"session_id": "7"},
                           files=[("files", ("a.gif", b"GIF89a", "image/gif"))])
        assert sent.status_code == 400 and sent.json()["detail"] == {"key": "capture_err_format", "values": {}}
        missing = client.post("/api/chat/purchase-captures", data={"session_id": "404"},
                              files=[("files", ("a.png", PNG, "image/png"))])
        assert missing.status_code == 404
        db.query(GlobalConfig).filter(GlobalConfig.key == "enable_ai").update({"value": "false"})
        db.commit()
        by_text = client.post("/api/chat/purchase-captures", data={"session_id": "7", "ocr": json.dumps([OCR_RECEIPT])},
                              files=[("files", ("a.png", PNG, "image/png"))])
        assert by_text.status_code == 200
        reply = db.get(ChatMessage, by_text.json()["reply_message_id"])
        assert service._cards_of(reply)[0]["source"] == "ocr"
        # La fenêtre « Relier un achat » affiche la réponse sans relire la conversation
        assert by_text.json()["reply_content"] == reply.content
        refused = client.post("/api/chat/purchase-captures/apply", json={"message_id": 1, "index": 0, "transaction_id": 1})
        assert refused.status_code == 400 and refused.json()["detail"]["key"] == "capture_err_card"
        tx = _tx(db, 53.45, date(2026, 12, 15))
        found = client.post("/api/chat/purchase-captures", data={"session_id": "7", "ocr": json.dumps([OCR_RECEIPT])},
                            files=[("files", ("a.png", PNG, "image/png"))]).json()
        body = {"message_id": found["reply_message_id"], "choices": [{"index": 0, "transaction_id": tx.id, "label": "Peinture salon"}]}
        done = client.post("/api/chat/purchase-captures/apply-all", json=body)
        assert done.status_code == 200 and done.json()["results"][0]["description"] == "Peinture salon"
        assert client.post("/api/chat/purchase-captures/apply-all", json={"message_id": 1, "choices": []}).status_code == 422
    finally:
        app.dependency_overrides.clear()


def test_an_order_in_two_parcels_without_any_date_does_not_fail(db):
    """Capture coupée sous l'en-tête : ni date de commande ni date de livraison, deux colis."""
    raw = {"shop": "", "orders": [{"order_date": "", "number": "", "total": 57.48, "groups": [
        {"date": "", "items": [{"label": "Câble USB-C", "price": 27.49}]},
        {"date": "", "items": [{"label": "Puzzle 1000 pièces", "price": 29.99}]}]}]}
    assert {c["status"] for c in _cards(db, raw)} == {"not_found"}
    _tx(db, 57.48, date(2026, 10, 1))                    # même montant, trop ancien
    recent = _tx(db, 57.48, date(2026, 12, 12))
    cards = _cards(db, raw)
    assert [(c["status"], c["candidates"][0]["id"]) for c in cards] == [("matched", recent.id)]


def test_a_dated_parcel_and_an_undated_one_without_an_order_date(db):
    reading = {"shop": "", "orders": [{"order_date": None, "number": "", "total": 57.48, "complete": True, "items_sum": 57.48, "groups": [
        {"date": date(2026, 12, 11), "items": [{"label": "Câble USB-C", "price": 27.49}], "sum": 27.49},
        {"date": None, "items": [{"label": "Puzzle 1000 pièces", "price": 29.99}], "sum": 29.99}]}]}
    first, second = _tx(db, 27.49, date(2026, 12, 11)), _tx(db, 29.99, date(2026, 12, 14))
    cards = match_orders(db, reading, "uploads/captures/a.png", today=TODAY)
    assert [c["candidates"][0]["id"] for c in cards] == [first.id, second.id]
