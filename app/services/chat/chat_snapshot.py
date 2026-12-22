"""
app/services/chat/chat_snapshot.py — Capture des snapshots d'entités financières
au moment de la génération d'une réponse IA.

Les données sont stockées dans ChatMessage.entity_snapshots (JSON) pour que les
badges interactifs affichent des chiffres historiquement fidèles lors de la relecture
d'une ancienne conversation.
"""
import json
import logging
import calendar
import re
import unicodedata
from datetime import date
from typing import Optional
from sqlalchemy.orm import Session

from app.models import Transaction, Account, Category, Budget, BudgetAllocation, RecurrenceTemplate

logger = logging.getLogger(__name__)


# Mots qui ne distinguent pas un élément d'un autre : « CA Assurance - Habitation » se reconnaît à « assurance habitation »
_STOPWORDS = {"de", "du", "des", "la", "le", "les", "et", "d", "l", "a", "au", "aux", "pour", "en", "sur", "par", "un", "une"}
# À même passage dans le texte, l'élément le plus précis l'emporte : un prélèvement plutôt que sa catégorie
_PRIORITY = {"recurrence": 0, "budget": 1, "transaction": 2, "account": 3, "category": 4}


def _fold(text: str) -> str:
    """Minuscules sans accents, caractère pour caractère : les positions restent celles du texte d'origine."""
    return "".join((unicodedata.normalize("NFKD", c)[:1] or c).lower() for c in text)


def _tokens(name: str) -> list:
    """Mots qui distinguent le nom : sans liaisons ni sigles courts (« CA »)."""
    return [w for w in re.findall(r"[^\W_]+", _fold(name)) if w not in _STOPWORDS and not (len(w) <= 2 and w.isalpha())]


def _phrase_regex(words: list) -> str:
    """Les mots dans l'ordre, séparés par des espaces, tirets, apostrophes ou liaisons (« assurance de l'habitation »)."""
    gap = r"(?:[\s\-–—'’.,/]+(?:(?:" + "|".join(sorted(_STOPWORDS, key=len, reverse=True)) + r")[\s'’]+)*)"
    return r"(?<![^\W_])" + gap.join(re.escape(w) for w in words) + r"(?![^\W_])"


MAX_NAME_CHARS = 300
MAX_NAME_WORDS = 16


def _find_mentions(text: str, entities: list) -> list:
    """Passages du texte qui désignent un élément : (début, fin, type, nom, objet).

    - le nom entier, sans tenir compte des accents ni des majuscules ;
    - un nom d'un seul mot (« Assurance », « Divers ») seulement écrit tel quel, majuscule comprise : en minuscules,
      c'est un mot courant de la phrase (« l'assurance habitation »), pas la catégorie ;
    - une partie distinctive d'au moins deux mots d'un nom plus long, si elle ne désigne qu'un seul élément
      (« assurance habitation » → « CA Assurance - Habitation ») ;
    - le passage le plus long l'emporte, puis l'élément le plus précis.
    """
    folded = _fold(text)
    found = []
    # Un libellé démesuré (relevé piégé) ferait exploser le nombre de passages à chercher
    entities = [e for e in entities if len(e[1]) <= MAX_NAME_CHARS]
    phrase_owners = {}
    for kind, name, obj in entities:
        words = _tokens(name)[:MAX_NAME_WORDS]
        for n in range(2, len(words) + 1):
            for i in range(len(words) - n + 1):
                # Un même nom en récurrence et en opération reste un seul élément (la priorité choisit)
                phrase_owners.setdefault(tuple(words[i:i + n]), set()).add(_fold(name.strip()))
    for kind, name, obj in entities:
        words = _tokens(name)[:MAX_NAME_WORDS]
        if len(re.findall(r"[^\W_]+", name)) <= 1:
            for m in re.finditer(r"(?<![^\W_])" + re.escape(name.strip()) + r"(?![^\W_])", text):
                found.append((m.start(), m.end(), kind, name, obj))
            continue
        for m in re.finditer(r"(?<![^\W_])" + re.escape(_fold(name.strip())) + r"(?![^\W_])", folded):
            found.append((m.start(), m.end(), kind, name, obj))
        for n in range(len(words), 1, -1):
            for i in range(len(words) - n + 1):
                part = tuple(words[i:i + n])
                if len(phrase_owners.get(part, ())) != 1:
                    continue
                for m in re.finditer(_phrase_regex(list(part)), folded):
                    found.append((m.start(), m.end(), kind, name, obj))
    found.sort(key=lambda f: (-(f[1] - f[0]), _PRIORITY.get(f[2], 9), f[0]))
    kept = []
    for f in found:
        if all(f[1] <= k[0] or f[0] >= k[1] for k in kept):
            kept.append(f)
    return sorted(kept)


def build_entity_snapshots(final_text: str, db: Session, year: int, month: int, context: Optional[str] = None) -> dict:
    """
    Détecte les éléments financiers (enveloppes, comptes, catégories, récurrences, opérations) cités dans la réponse
    affichée et capture leur état au moment de la réponse, pour les badges de la conversation.

    context : ce que le modèle a lu pour répondre (résumé, conversation, résultats des consultations). Donné, seuls les
    éléments qui y figurent deviennent des badges : ceux dont la réponse parle vraiment, pas un mot qui ressemble
    par hasard au nom d'une catégorie.

    Returns:
        Dict sérialisable en JSON, clé = "type:nom" ; chaque snapshot porte « mention », le passage exact du texte.
    """
    from app.services.chat.thinking import without_thinking
    # Les entités viennent de la réponse affichée, pas du raisonnement du modèle
    final_text = without_thinking(final_text, unclosed=True)
    if not final_text or not final_text.strip():
        return {}
    # Les suggestions et les cartes ne sont pas du texte affiché avec des badges
    final_text = re.sub(r"```(?:suggestions|action|json)[\s\S]*?(?:```|$)", " ", final_text)

    entities = []
    try:
        budgets = {b["name"]: b for b in _get_all_budgets_with_status(db, year, month) if b.get("name")}
        entities += [("budget", n, b) for n, b in budgets.items()]
    except Exception as e:
        logger.warning(f"[Snapshot] Erreur budgets: {e}")
    try:
        entities += [("account", a.name, a) for a in db.query(Account).all() if a.name and len(a.name) >= 3]
        entities += [("category", c.name, c) for c in db.query(Category).all() if c.name and len(c.name) >= 3]
        entities += [("recurrence", r.description, r) for r in db.query(RecurrenceTemplate).filter(
            (RecurrenceTemplate.is_closed == False) | (RecurrenceTemplate.is_closed == None)  # noqa: E712
        ).all() if r.description and len(r.description) >= 3]
        start_date = date(year, month, 1)
        end_date = date(year, month, calendar.monthrange(year, month)[1])
        month_txs = db.query(Transaction).filter(Transaction.date_operation >= start_date,
                                                 Transaction.date_operation <= end_date,
                                                 Transaction.counted_cross_profile()).all()
        recent_txs = db.query(Transaction).filter(Transaction.counted_cross_profile()).order_by(Transaction.id.desc()).limit(150).all()
        seen_tx = set()
        for t in {t.id: t for t in (month_txs + recent_txs)}.values():
            desc = (t.description or "").strip()
            if desc and len(desc) >= 4 and not desc.isdigit() and desc.lower() not in seen_tx:
                seen_tx.add(desc.lower())
                entities.append(("transaction", desc, t))
    except Exception as e:
        logger.warning(f"[Snapshot] Erreur entités: {e}")

    ctx = _fold(context) if context else None
    snapshots = {}
    for start, end, kind, name, obj in _find_mentions(final_text, entities):
        key = f"{kind}:{name}"
        # Un élément que le modèle n'a jamais vu ne peut pas être celui dont il parle. Le filtre vient après le
        # choix des passages : « Assurance » dans « CA Assurance - Habitation » reste le nom entier, pas la catégorie
        if key in snapshots or (ctx is not None and _fold(name.strip()) not in ctx):
            continue
        try:
            snap = {"budget": lambda: _snapshot_budget(db, obj, year, month),
                    "account": lambda: _snapshot_account(db, obj),
                    "category": lambda: _snapshot_category(db, obj, year, month),
                    "recurrence": lambda: _snapshot_recurrence(db, obj),
                    "transaction": lambda: _snapshot_transaction(db, obj)}[kind]()
        except Exception as e:
            logger.warning(f"[Snapshot] Erreur {key}: {e}")
            snap = None
        if snap:
            snap["mention"] = final_text[start:end]
            snapshots[key] = snap

    logger.debug(f"[Snapshot] {len(snapshots)} entités snapshotées pour {year}-{month:02d}")
    return snapshots


# ─── Helpers internes ────────────────────────────────────────────────────────

def _get_all_budgets_with_status(db: Session, year: int, month: int) -> list:
    """Charge tous les budgets avec leur statut dépenses/solde pour year/month."""
    from app.services.chat.chat_tools import get_budgets_status_tool
    result = get_budgets_status_tool(db, year, month)
    return result.get("budgets", [])


def _snapshot_budget(db: Session, budget_data: dict, year: int, month: int) -> Optional[dict]:
    """Capture le snapshot d'une enveloppe budgétaire."""
    try:
        budget_id = budget_data.get("id")
        budget_name = budget_data.get("name", "")
        spent = float(budget_data.get("spent", 0.0))
        limit_ = float(budget_data.get("limit", 0.0))
        remaining = float(budget_data.get("remaining", limit_ - spent))
        percent = float(budget_data.get("percent", (spent / limit_ * 100) if limit_ > 0 else 0.0))

        # Dernières transactions du mois pour ce budget (par catégories et budget_id)
        recent_txs = []
        if budget_id:
            try:
                start_date = date(year, month, 1)
                end_date = date(year, month, calendar.monthrange(year, month)[1])
                from app.models import BudgetCategory
                b_cats = [bc.category_name for bc in db.query(BudgetCategory).filter(BudgetCategory.budget_id == budget_id).all()]
                
                query = db.query(Transaction).filter(
                    Transaction.date_operation >= start_date,
                    Transaction.date_operation <= end_date,
                    (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
                    Transaction.counted_cross_profile()
                )
                if b_cats:
                    query = query.filter((Transaction.budget_id == budget_id) | (Transaction.category.in_(b_cats)))
                else:
                    query = query.filter(Transaction.budget_id == budget_id)

                txs = query.order_by(Transaction.date_operation.desc()).limit(5).all()
                for t in txs:
                    recent_txs.append({
                        "description": t.description or "",
                        "amount": float(t.amount),
                        "date": t.date_operation.isoformat() if t.date_operation else "",
                        "is_income": t.amount > 0,
                    })
            except Exception as e:
                logger.debug(f"[Snapshot] Transactions budget {budget_id}: {e}")

        today = date.today()
        is_future = (year > today.year) or (year == today.year and month > today.month)

        return {
            "type": "budget",
            "id": budget_id,
            "name": budget_name,
            "snapshot_year": year,
            "snapshot_month": month,
            "is_future": is_future,
            "spent": round(spent, 2),
            "limit": round(limit_, 2),
            "percent": round(percent, 1),
            "balance": round(remaining, 2),
            "recent_txs": recent_txs,
        }
    except Exception as e:
        logger.warning(f"[Snapshot] _snapshot_budget error: {e}")
        return None


def _snapshot_account(db: Session, account: Account) -> Optional[dict]:
    """Capture le snapshot d'un compte bancaire (soldes réconcilié et projeté)."""
    try:
        from app.services.finance_engine import calculate_balances
        rec_balances = calculate_balances(db, only_reconciled=True)
        proj_balances = calculate_balances(db, end_date=date.today(), only_reconciled=False)

        return {
            "type": "account",
            "id": account.id,
            "name": account.name,
            "account_type": account.type or "",
            "snapshot_date": date.today().isoformat(),
            "balance_reconciled": round(float(rec_balances.get(account.id, 0.0)), 2),
            "balance_projected": round(float(proj_balances.get(account.id, 0.0)), 2),
        }
    except Exception as e:
        logger.warning(f"[Snapshot] _snapshot_account error: {e}")
        return None


def _snapshot_category(db: Session, category: Category, year: int = None, month: int = None) -> Optional[dict]:
    """Capture les 4 dernières transactions d'une catégorie."""
    try:
        today = date.today()
        y = year or today.year
        m = month or today.month
        
        # Try finding transactions in targeted month first
        start_date = date(y, m, 1)
        end_date = date(y, m, calendar.monthrange(y, m)[1])
        
        txs = (
            db.query(Transaction)
            .filter(
                Transaction.category == category.name,
                Transaction.date_operation >= start_date,
                Transaction.date_operation <= end_date,
                Transaction.counted_cross_profile(),
            )
            .order_by(Transaction.date_operation.desc())
            .limit(4)
            .all()
        )
        
        if not txs:
            # Fallback to recent transactions up to today
            txs = (
                db.query(Transaction)
                .filter(
                    Transaction.category == category.name,
                    Transaction.date_operation <= today,
                    Transaction.counted_cross_profile(),
                )
                .order_by(Transaction.date_operation.desc())
                .limit(4)
                .all()
            )
            
        recent_txs = [
            {
                "description": t.description or "",
                "amount": float(t.amount),
                "date": t.date_operation.isoformat() if t.date_operation else "",
                "is_income": t.amount > 0,
            }
            for t in txs
        ]
        return {
            "type": "category",
            "name": category.name,
            "snapshot_year": y,
            "snapshot_month": m,
            "snapshot_date": today.isoformat(),
            "recent_txs": recent_txs,
        }
    except Exception as e:
        logger.warning(f"[Snapshot] _snapshot_category error: {e}")
        return None


def _snapshot_recurrence(db: Session, rec: RecurrenceTemplate) -> Optional[dict]:
    """Capture le snapshot d'un modèle de récurrence / abonnement."""
    try:
        from_acc = db.query(Account).filter(Account.id == rec.from_account_id).first() if rec.from_account_id else None
        to_acc = db.query(Account).filter(Account.id == rec.to_account_id).first() if rec.to_account_id else None
        return {
            "type": "recurrence",
            "id": rec.id,
            "description": rec.description,
            "amount": round(float(rec.amount or 0.0), 2),
            "frequency": rec.frequency or "Monthly",
            "category": rec.category or "",
            "from_account_name": from_acc.name if from_acc else None,
            "to_account_name": to_acc.name if to_acc else None,
            "from_account": from_acc.name if from_acc else None,
            "to_account": to_acc.name if to_acc else None,
            "day_of_month": rec.day_of_month,
        }
    except Exception as e:
        logger.warning(f"[Snapshot] _snapshot_recurrence error: {e}")
        return None


def _snapshot_transaction(db: Session, tx: Transaction) -> Optional[dict]:
    """Capture le snapshot d'une transaction."""
    try:
        acc_id = tx.from_account_id or tx.to_account_id
        acc = db.query(Account).filter(Account.id == acc_id).first() if acc_id else None
        return {
            "type": "transaction",
            "id": tx.id,
            "description": tx.description,
            "amount": round(float(tx.amount or 0.0), 2),
            "date": tx.date_operation.isoformat() if tx.date_operation else "",
            "date_operation": tx.date_operation.isoformat() if tx.date_operation else "",
            "category": tx.category or "",
            "account_name": acc.name if acc else None,
            "from_account": acc.name if acc else None,
            "is_income": tx.type == "income" or (tx.amount and tx.amount < 0),
        }
    except Exception as e:
        logger.warning(f"[Snapshot] _snapshot_transaction error: {e}")
        return None

