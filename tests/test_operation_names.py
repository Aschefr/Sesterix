"""Le nom proposé pour une opération bancaire vient des opérations déjà nommées du même libellé."""
import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import Category, GlobalConfig, Transaction
from app.services.reconciliation_engine import compute_text_score
from app.services.smart_label import resolve_smart_label, resolve_smart_labels_batch
from app.services.smart_label.operation_names import known_names, merchant_part
from tests.operation_helpers import named_operation, old_rule

SHOP = "CB PIXELSHOP COM VILLENEUVE"


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    s = sessionmaker(autocommit=False, autoflush=False, bind=engine)()
    s.add(GlobalConfig(key="enable_ai", value="false"))
    s.add_all([Category(name=n, type=t) for n, t in (
        ("Informatique", "expense_var"), ("Sport", "expense_var"), ("Dépenses diverses", "expense_var"),
        ("Remboursement", "income"), ("Virement", "transfer"))])
    s.commit()
    yield s
    s.close()


def _next(db, raw, amount=20.0, tx_type="expense_var"):
    """Ce que le relevé et le banc d'essai proposent : ils doivent dire la même chose."""
    batch = resolve_smart_labels_batch(db, [raw], tx_types={raw: tx_type}, amounts={raw: amount})[raw]
    one = resolve_smart_label(db, raw, tx_type=tx_type)
    assert (one["description"], one["category"]) == (batch["description"], batch["category"])
    return batch["description"], batch["category"]


@pytest.mark.parametrize("name, label, merchant", [
    ("PixelShop - Processeur", "PIXELSHOP COM VILLENEUVE", "PixelShop"),
    ("Pixelshop câbles réseau x3", "PIXELSHOP COM VILLENEUVE", "Pixelshop"),
    ("Jeanne Martin (vente vélo)", "DE JEANNE MARTIN", "Jeanne Martin"),
    ("Wero - Remboursement repas", "WERO VERS JEANNE M", None),     # « Wero » ne désigne personne
    ("Pâtisserie des Halles Morvance", "PATISSERIE DES HALL", None),   # pas un achat : le nom reste entier
    ("Garage du Pont", "GDP AUTO", None),
])
def test_merchant_part(name, label, merchant):
    assert merchant_part(name, label) == merchant


def test_a_purchase_detail_does_not_name_the_next_purchase(db):
    named_operation(db, SHOP, "PixelShop - Processeur", "Informatique")
    assert _next(db, SHOP) == ("PixelShop", "Informatique")


def test_a_full_name_given_twice_is_kept(db):
    named_operation(db, SHOP, "PixelShop - Abonnement", "Informatique", days=40)
    named_operation(db, SHOP, "PixelShop - Abonnement", "Informatique", days=10)
    assert _next(db, SHOP) == ("PixelShop - Abonnement", "Informatique")
    # Un achat particulier entre deux échéances ne change rien
    named_operation(db, SHOP, "PixelShop - Clavier", "Informatique", days=2)
    assert _next(db, SHOP)[0] == "PixelShop - Abonnement"


def test_a_recurring_payment_keeps_its_full_name_from_the_first_time(db):
    named_operation(db, "PRLV TELCO SA", "Telco - Mensualité", "Informatique", recurrence_id=4)
    assert _next(db, "PRLV TELCO SA")[0] == "Telco - Mensualité"


def test_a_new_name_replaces_an_old_habit_at_once(db):
    for days in (60, 40, 20):
        named_operation(db, "CB GDP AUTO", "Garage du Pont", "Sport", days=days)
    named_operation(db, "CB GDP AUTO", "Essence", "Sport", days=1)
    assert _next(db, "CB GDP AUTO")[0] == "Essence"


def test_operations_to_review_and_deleted_ones_teach_nothing(db):
    tx = named_operation(db, SHOP, "Mauvais nom", "Sport", needs_review=True)
    assert _next(db, SHOP)[0] != "Mauvais nom"
    tx.needs_review = False
    db.commit()
    assert _next(db, SHOP) == ("Mauvais nom", "Sport")
    db.delete(tx)
    db.commit()
    assert _next(db, SHOP)[0] != "Mauvais nom"


def test_bulk_changes_are_seen_at_once(db):
    named_operation(db, SHOP, "Ancien", "Sport")
    assert _next(db, SHOP)[0] == "Ancien"
    db.query(Transaction).update({Transaction.description: "Nouveau"}, synchronize_session=False)
    assert _next(db, SHOP)[0] == "Nouveau"


def test_expense_and_income_of_one_label_are_kept_apart(db):
    named_operation(db, SHOP, "PixelShop - Processeur", "Informatique", days=9)
    named_operation(db, SHOP, "PixelShop - Avoir", "Remboursement", days=2, type="income")
    assert _next(db, SHOP) == ("PixelShop", "Informatique")
    assert _next(db, SHOP, tx_type="income") == ("PixelShop", "Remboursement")


def test_a_name_seen_for_a_tiny_amount_does_not_name_a_large_one(db):
    named_operation(db, "VIR MARTIN JEANNE", "Stockage Jeanne", "Informatique", amount=0.99, days=9)
    raw = "VIR MARTIN JEANNE"
    far = resolve_smart_labels_batch(db, [raw], tx_types={raw: "expense_var"}, amounts={raw: 250.0})[raw]
    assert far["description"] != "Stockage Jeanne"


def test_a_name_given_to_a_transfer_is_kept_but_never_its_category(db):
    named_operation(db, "WEB JEANNE MARTIN", "Épargne du mois", "Virement", type="transfer")
    res = resolve_smart_labels_batch(db, ["WEB JEANNE MARTIN"], tx_types={"WEB JEANNE MARTIN": "expense_var"})
    assert (res["WEB JEANNE MARTIN"]["description"], res["WEB JEANNE MARTIN"]["category"]) == ("Épargne du mois", None)
    assert res["WEB JEANNE MARTIN"]["source"] == "rule"   # transfer_pairing garde ce nom


def test_multi_category_exception_wins_over_operations(db):
    named_operation(db, SHOP, "PixelShop - Processeur", "Informatique")
    old_rule(db, "PIXELSHOP", "Pixel", is_multi_category=True)
    name, category = _next(db, SHOP)
    assert name == "Pixel" and category != "Informatique"


def test_unknown_category_keeps_the_known_name_for_review(db):
    named_operation(db, SHOP, "PixelShop - Processeur", None)
    res = resolve_smart_labels_batch(db, [SHOP], tx_types={SHOP: "expense_var"}, auto_fallback_category=True)[SHOP]
    assert (res["description"], res["category"], res["source"]) == ("PixelShop", "Dépenses diverses", "fallback")
    assert res["confidence"] < 0.85 and res["smart_is_fallback"]


def test_a_keyword_gives_the_category_but_keeps_the_known_name(db):
    named_operation(db, "CB SNCF CONNECT", "Train - Lyon", None)
    res = resolve_smart_labels_batch(db, ["CB SNCF CONNECT"], tx_types={"CB SNCF CONNECT": "expense_var"})["CB SNCF CONNECT"]
    assert res["description"] == "Train" and res["category"]


@pytest.mark.parametrize("confirmed, times, label, provisional", [
    (True, 1, SHOP, False),
    (False, 1, SHOP, True),                          # posé par l'Auto-Pilote, personne ne l'a confirmé
    (False, 2, SHOP, False),
    (True, 1, "CB PIXELSHOP COM LYON", True),       # libellé seulement ressemblant
])
def test_a_name_seen_once_stays_to_review_unless_validated_for_that_label(db, confirmed, times, label, provisional):
    for i in range(times):
        named_operation(db, SHOP, "PixelShop", "Informatique", confirmed=confirmed, days=3 + i)
    res = resolve_smart_labels_batch(db, [label])[label]
    assert res["description"] == "PixelShop" and res["is_provisional"] is provisional
    assert (res["confidence"] < 0.85) is provisional


def test_an_old_rule_replaced_by_an_operation_does_not_name_a_similar_label(db):
    old_rule(db, SHOP, "PixelShop - Processeur", "Informatique")
    named_operation(db, SHOP, "PixelShop - Processeur", "Informatique")
    assert _next(db, "CB PIXELSHOP") == ("PixelShop", "Informatique")


def test_a_corrected_category_wins_and_is_checked_once(db):
    for days in (90, 60, 30):
        named_operation(db, "PRLV ZZQ CORP", "Zzq", "Informatique", days=days)
    named_operation(db, "PRLV ZZQ CORP", "Zzq", "Sport", days=3)
    first = resolve_smart_label(db, "PRLV ZZQ CORP")
    assert (first["category"], first["is_provisional"]) == ("Sport", True)
    named_operation(db, "PRLV ZZQ CORP", "Zzq", "Sport", days=1)
    second = resolve_smart_label(db, "PRLV ZZQ CORP")
    assert (second["category"], second["confidence"]) == ("Sport", 1.0)


def test_an_automatic_operation_never_counts_as_validated(db):
    for days in (9, 5):
        named_operation(db, "PRLV ZZQ CORP", "Zzq", "Sport", days=days, confidence_score=99.0)
    assert not any(k.confirmed or k.trusted for k in known_names(db))
    assert compute_text_score("Cours de tennis", "PRLV ZZQ CORP", db=db, candidate_cat="Sport") < 25


def test_an_operation_beats_the_old_rule_of_its_label(db):
    old_rule(db, "PRLV ZZQ CORP", "Piscine", "Informatique")
    tx = named_operation(db, "PRLV ZZQ CORP", "Piscine", "Informatique", confirmed=False)
    assert resolve_smart_label(db, "PRLV ZZQ CORP")["confidence"] == 1.0     # la règle et l'opération sont d'accord
    tx.description, tx.category = "Salle de gym", "Sport"
    db.commit()
    assert _next(db, "PRLV ZZQ CORP") == ("Salle de gym", "Sport")


def test_a_hand_made_operation_without_score_counts_as_chosen(db):
    for days in (90, 60, 30):
        named_operation(db, "PRLV ZZQ CORP", "Zzq", "Informatique", days=days, confidence_score=None)
    named_operation(db, "PRLV ZZQ CORP", "Zzq", "Sport", days=3, confidence_score=None)
    res = resolve_smart_label(db, "PRLV ZZQ CORP")
    assert (res["category"], res["is_provisional"]) == ("Sport", True)


def test_a_replaced_rule_does_not_return_for_another_amount(db):
    old_rule(db, "PRLV ZZQ CORP", "Piscine", "Informatique")
    named_operation(db, "PRLV ZZQ CORP", "Salle de gym", "Sport")
    raw = "PRLV ZZQ CORP"
    res = resolve_smart_labels_batch(db, [raw], tx_types={raw: "expense_var"}, amounts={raw: 250.0})[raw]
    assert res["description"] != "Piscine" and res["category"] != "Informatique"


def test_upgrade_lowers_automatic_scores_only(db):
    from app.migrations.versions import v42_automatic_scores
    from app.models import ActionHistory
    auto, checked, typed = (named_operation(db, SHOP, "PixelShop", "Sport", created_by=by)
                            for by in ("Automatisme (Écriture)", "Automatisme (À vérifier)", None))
    for tx, who in ((auto, "Automatisme (Rapprochement)"), (checked, "Auto-Pilote (Revue validée)")):
        db.add(ActionHistory(entity_type="transaction", entity_id=tx.id, action_type="UPDATE", user_name=who))
    db.commit()
    v42_automatic_scores.upgrade(db.connection())
    db.commit()
    assert [t.confidence_score for t in (auto, checked, typed)] == [99, 100, 100]


def test_names_kept_in_memory_equal_a_full_reading_after_any_change(db):
    import random
    rng, day = random.Random(7), 60
    live = []
    for step in range(120):
        known_names(db)
        action = rng.random()
        if action < 0.5 or not live:
            live.append(named_operation(db, rng.choice([SHOP, "PRLV ZZQ CORP", "PRLV TELCO SA"]), rng.choice(["A - b", "A - c", "D"]),
                                        rng.choice(["Sport", "Informatique", None]), days=rng.randint(1, day),
                                        needs_review=rng.random() < 0.3))
        else:
            tx = rng.choice(live)
            tx.id  # recharge l'opération après le commit
            if action < 0.8:
                tx.description, tx.needs_review = rng.choice(["E", "F - g"]), rng.random() < 0.3
            elif action < 0.9:
                tx.raw_description = "PRLV ZZQ CORP"
            else:
                db.delete(tx)
                live.remove(tx)
            db.flush()
            kept = sorted(map(repr, known_names(db)))
            db.info.clear()
            assert kept == sorted(map(repr, known_names(db)))
            db.rollback() if rng.random() < 0.2 and action < 0.9 else db.commit()


def test_validated_name_links_the_label_to_its_forecast_and_a_rename_undoes_it(db):
    tx = named_operation(db, "PRLV ZZQ CORP", "Salle de gym", "Sport")
    assert compute_text_score("Salle de gym", "PRLV ZZQ CORP", db=db) == 25
    tx.description, tx.category = "Autre", "Informatique"
    db.commit()
    assert compute_text_score("Salle de gym", "PRLV ZZQ CORP", db=db) < 25


def test_an_old_rule_no_longer_links_once_an_operation_carries_the_label(db):
    old_rule(db, "PRLV ZZQ CORP", "Salle de gym", "Sport")
    assert compute_text_score("Salle de gym", "PRLV ZZQ CORP", db=db) == 25
    named_operation(db, "PRLV ZZQ CORP", "Piscine", "Informatique")
    assert compute_text_score("Salle de gym", "PRLV ZZQ CORP", db=db) < 25


def test_names_are_read_once_per_session(db):
    named_operation(db, SHOP, "PixelShop - Processeur", "Informatique")
    first = known_names(db)
    assert known_names(db) is first
    db.execute(text("SELECT 1"))
    assert known_names(db) is first
