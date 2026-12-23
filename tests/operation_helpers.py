"""Opérations déjà nommées et anciennes règles, pour les tests des noms bancaires."""
from datetime import date, timedelta

from app.models import BankLabelMapping, Transaction
from app.services.smart_label import normalize_raw_label


def named_operation(db, raw, name, category=None, days=5, amount=20.0, confirmed=True, **fields):
    """Opération de la banque nommée par l'utilisateur (ou par l'Auto-Pilote si `confirmed` est faux)."""
    day = date.today() - timedelta(days=days)
    values = dict(raw_description=raw, description=name, category=category, amount=amount, type="expense_var",
                  date_saisie=day, date_operation=day, reconciliation_date=day, needs_review=False,
                  confidence_score=100.0 if confirmed else 80.0)
    values.update(fields)
    tx = Transaction(**values)
    db.add(tx)
    db.commit()
    return tx


def old_rule(db, raw, name=None, category=None, is_ignored=False, is_manual=True, is_multi_category=False, match_count=1):
    """Règle mémorisée par une version précédente, ou exception de l'utilisateur."""
    rule = BankLabelMapping(raw_pattern=normalize_raw_label(raw), clean_description=name, category=category,
                            is_ignored=is_ignored, is_manual=is_manual, is_multi_category=is_multi_category,
                            match_count=match_count)
    db.add(rule)
    db.commit()
    return rule
