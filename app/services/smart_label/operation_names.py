"""
OmniBank-Local — Smart Label : noms et catégories déduits des opérations déjà nommées.

Rien n'est mémorisé à part : chaque opération garde le libellé de la banque, le nom et la catégorie donnés. Renommer
une opération, l'annuler ou la supprimer suffit donc à changer ce qui sera proposé la fois suivante.
« Commerçant - détail » : le détail (l'article acheté) n'est repris que s'il revient d'un achat à l'autre.
"""

import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import date
from types import SimpleNamespace
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy import event
from sqlalchemy.orm import Session

from app.models import BankLabelMapping, Transaction
from .bank_movements import is_cash_withdrawal
from .gateway import gateway_of_label
from .normalization import _GENERIC_TOKENS, _tokenize, is_multi_category_merchant, normalize_raw_label

RECENT_NAMES = 5            # opérations les plus récentes prises en compte pour le nom
DOMINANT_CATEGORY = 0.60    # part minimale d'une catégorie pour être proposée
USER_CONFIDENCE = 100.0     # score d'une opération validée ou corrigée par l'utilisateur
AUTOMATIC_MAX = 99.0        # au plus, pour une opération que personne n'a validée
AMOUNT_FACTOR = 10          # un nom vu à 0,99 € ne nomme pas un virement de 250 €

_CACHE_KEY = "operation_names"
_ALIAS_KEY = "operation_label_aliases"
_SEPARATOR = re.compile(r"\s+[-–—|]\s+|\s*:\s+|\s+\(")
# Moyens de paiement et mots passe-partout : seuls, ils ne désignent personne
_NOT_A_MERCHANT = {"WERO", "VIREMENT", "VIR", "PRLV", "PRELEVEMENT", "PRÉLÈVEMENT", "CB", "CARTE", "CHEQUE", "CHÈQUE",
                   "REMBOURSEMENT", "RETRAIT", "ACHAT", "PAIEMENT", "ABONNEMENT", "FACTURE", "LYDIA", "PAYLIB", "PAYPAL"}


@dataclass
class KnownName:
    """Ce que les opérations d'un même libellé bancaire apprennent, dans un sens (dépense ou revenu)."""
    pattern: str
    income: Optional[bool]          # None : virement entre deux comptes, vu de l'un ou de l'autre
    name: str                       # nom proposé
    merchant: Optional[str]         # nom sans le détail, quand il se lit sans hésiter
    category: Optional[str]
    category_sure: bool             # faux : le dernier choix de l'utilisateur contredit l'habitude, à vérifier une fois
    amounts: Tuple[float, float]
    # Dernière opération validée par l'utilisateur : (nom entier, catégorie). Sert à reconnaître une prévision
    confirmed: Optional[Tuple[str, Optional[str]]]
    trusted: bool = False           # la plus récente ne doit rien à l'Auto-Pilote : saisie, importée ou validée à la main
    cash: bool = False              # retraits : la ville du distributeur ne nomme pas un commerçant
    operation_ids: List[int] = field(default_factory=list)
    tokens: set = field(default_factory=set)
    sig: set = field(default_factory=set)

    def fits(self, amount: Optional[float]) -> bool:
        low, high = self.amounts
        return not amount or high <= 0 or low / AMOUNT_FACTOR <= abs(amount) <= high * AMOUNT_FACTOR


def merchant_part(name: str, pattern: str) -> Optional[str]:
    """Le commerçant dans « PixelShop - Clavier » ou « Pixelshop câbles réseau x3 » ; None quand rien ne permet de le dire."""
    name = (name or "").strip()
    head = _SEPARATOR.split(name, maxsplit=1)[0].strip()
    if head and head != name:
        words = {w.upper() for w in head.split()}
        return head if len(head) >= 2 and not words <= _NOT_A_MERCHANT else None
    # Sans séparateur : les premiers mots sont ceux de la banque, aucun des suivants ne l'est, et ils décrivent un
    # achat (un chiffre, ou une enseigne qui vend de tout). Sinon le nom reste entier
    label = [w for w in pattern.upper().split() if len(w) >= 2]

    def from_bank(word: str) -> bool:
        w = normalize_raw_label(word) or word.upper()
        return any(w == b or (len(b) >= 3 and w.startswith(b)) or (len(w) >= 3 and b.startswith(w)) for b in label)

    words = name.split()
    known = 0
    while known < len(words) and from_bank(words[known]):
        known += 1
    rest = words[known:]
    head_words = {w.upper() for w in words[:known]}
    is_purchase = any(c.isdigit() for w in rest for c in w) or is_multi_category_merchant(pattern)
    if known and len(rest) >= 2 and is_purchase and not any(from_bank(w) for w in rest) and not head_words <= (
            _NOT_A_MERCHANT | _GENERIC_TOKENS):
        return " ".join(words[:known])
    return None


def _choose_name(names: List[str], pattern: str, recurring: bool = False) -> Tuple[str, Optional[str]]:
    """(nom proposé, commerçant) d'après les noms donnés, du plus récent au plus ancien. `recurring` : la dernière
    opération est l'échéance d'une récurrence, son nom entier vaut pour les suivantes."""
    given = [n for n in names if (normalize_raw_label(n) or n.upper()) != pattern] or names
    recent = given[:RECENT_NAMES]
    merchant = merchant_part(recent[0], pattern)
    counts = Counter(n.casefold() for n in recent)
    if recurring and len(counts) == 1 and not is_multi_category_merchant(pattern):
        return recent[0], merchant
    top, seen = counts.most_common(1)[0]
    repeated = next(n for n in recent if n.casefold() == top) if seen >= 2 and seen > len(recent) / 2 else None
    if len(recent) >= 2 and recent[0].casefold() == recent[1].casefold():
        repeated = recent[0]
    if repeated:
        latest = recent[0]
        # Un achat particulier chez un commerçant bien connu ne change rien ; un autre nom, si : il vient d'être corrigé
        if latest.casefold() == repeated.casefold() or merchant:
            return repeated, merchant_part(repeated, pattern) or merchant
        return latest, None
    return merchant or recent[0], merchant


def _by_user(row: Any) -> bool:
    return (row.confidence_score or 0) >= USER_CONFIDENCE


def _not_automatic(row: Any) -> bool:
    """Validée par l'utilisateur, ou sans score : saisie ou importée à la main, jamais classée par l'Auto-Pilote."""
    return row.confidence_score is None or _by_user(row)


def mark_corrected(tx: Transaction) -> None:
    """L'utilisateur vient de corriger le nom ou la catégorie : cette opération nomme la suite."""
    if tx.confidence_score is not None:
        tx.confidence_score = USER_CONFIDENCE


def _choose_category(ops: List[Any], pattern: str) -> Tuple[Optional[str], bool]:
    """(catégorie, certaine) : la dernière choisie par l'utilisateur, sinon la plus fréquente si elle domine."""
    from .categories import is_fallback_category
    # « Dépenses diverses » mise faute de mieux ne se propage pas ; choisie par l'utilisateur, si
    votes = Counter(o.category for o in ops if o.category and (_by_user(o) or not is_fallback_category(o.category)))
    if not votes:
        return None, True
    chosen = [o.category for o in ops if o.category in votes and _not_automatic(o)][:2]
    generalist = is_multi_category_merchant(pattern)
    category = chosen[0] if chosen and not generalist else votes.most_common(1)[0][0]
    dominant = votes[category] / sum(votes.values()) >= DOMINANT_CATEGORY
    if generalist:
        # Une enseigne qui vend de tout n'est pas rangée d'après un seul achat que personne n'a validé
        return (category if dominant and (votes[category] >= 2 or chosen) else None), True
    if chosen:
        return category, dominant or chosen == [category, category]
    return (category if dominant else None), True


def _group_key(row: Any, gateways: Dict[str, bool]) -> Optional[Tuple[str, Optional[bool]]]:
    """(libellé, revenu) sous lequel l'opération compte, ou None si elle n'apprend rien."""
    raw, name = (row.raw_description or "").strip(), (row.description or "").strip()
    if not raw or not name:
        return None
    if raw not in gateways:
        gateways[raw] = bool(gateway_of_label(raw))
    transfer = row.type == "transfer"
    # Un virement ne compte que nommé par l'utilisateur : les autres portent le nom de leurs deux comptes
    if gateways[raw] or (transfer and not _by_user(row)):
        return None
    return normalize_raw_label(raw) or raw.upper(), None if transfer else row.type == "income"


def _known_name(key: Tuple[str, Optional[bool]], ops: List[Any]) -> KnownName:
    pattern, income = key
    if income is None:
        name, merchant = ops[0].description.strip(), None
    else:
        name, merchant = _choose_name([o.description.strip() for o in ops], pattern, bool(ops[0].recurrence_id))
    category, category_sure = _choose_category(ops, pattern)
    checked = next((o for o in ops if _by_user(o)), None)
    amounts = [abs(float(o.amount or 0)) for o in ops]
    tokens = _tokenize(pattern)
    return KnownName(
        pattern=pattern, income=income, name=name, merchant=merchant, category=category, category_sure=category_sure,
        amounts=(min(amounts), max(amounts)),
        confirmed=(checked.description.strip(), checked.category) if checked else None,
        trusted=_not_automatic(ops[0]),
        cash=income is False and is_cash_withdrawal(ops[0].raw_description),
        operation_ids=[o.id for o in ops], tokens=tokens, sig=tokens - _GENERIC_TOKENS,
    )


def _transfers_last(known: List[KnownName]) -> List[KnownName]:
    """À ressemblance égale, la dépense ou le revenu passe avant le virement."""
    return sorted(known, key=lambda k: k.income is None)


def build_known_names(rows: List[Any]) -> List[KnownName]:
    """`rows` : opérations (colonnes de _COLUMNS), les plus récentes d'abord."""
    groups: Dict[Tuple[str, Optional[bool]], List[Any]] = defaultdict(list)
    gateways: Dict[str, bool] = {}
    for row in rows:
        key = _group_key(row, gateways)
        if key:
            groups[key].append(row)
    return _transfers_last([_known_name(key, ops) for key, ops in groups.items()])


_COLUMNS = ("id", "raw_description", "description", "category", "type", "amount", "confidence_score", "recurrence_id",
            "date_operation", "needs_review")


class _Names:
    """Noms connus d'une session, tenus à jour opération par opération : un relevé en crée des dizaines à la suite."""

    def __init__(self, rows: List[Any]):
        self.gateways: Dict[str, bool] = {}
        self.groups: Dict[Tuple[str, Optional[bool]], Dict[int, Any]] = defaultdict(dict)
        self.key_of: Dict[int, Tuple[str, Optional[bool]]] = {}
        for row in rows:
            self._add(row)
        self.names = {key: self._build(key) for key in self.groups}
        self.known: Optional[List[KnownName]] = None
        self.stale: set = set()

    def _add(self, row: Any) -> None:
        # Une opération encore à vérifier n'apprend rien
        if row.needs_review or not row.date_operation or row.date_operation > date.today():
            return
        key = _group_key(row, self.gateways)
        if key:
            self.groups[key][row.id] = row
            self.key_of[row.id] = key

    def _build(self, key: Tuple[str, Optional[bool]]) -> KnownName:
        return _known_name(key, sorted(self.groups[key].values(), key=lambda o: (o.date_operation, o.id), reverse=True))

    def change(self, row_id: int, row: Optional[Any]) -> None:
        """L'opération a été créée ou modifiée (`row`), ou supprimée (None)."""
        old = self.key_of.pop(row_id, None)
        if old:
            self.groups[old].pop(row_id, None)
        if row is not None:
            self._add(row)
        touched = {key for key in (old, self.key_of.get(row_id)) if key}
        if touched:
            self.stale |= touched
            self.known = None

    def get(self) -> List[KnownName]:
        for key in self.stale:
            if self.groups.get(key):
                self.names[key] = self._build(key)
            else:
                self.names.pop(key, None)
        self.stale.clear()
        if self.known is None:
            self.known = _transfers_last(list(self.names.values()))
        return self.known


def known_names(db: Session) -> List[KnownName]:
    """Noms connus du profil ouvert, gardés le temps de la session."""
    cached = db.info.get(_CACHE_KEY)
    if cached is None:
        cached = _Names(db.query(*(getattr(Transaction, c) for c in _COLUMNS)).filter(
            Transaction.raw_description.isnot(None), Transaction.raw_description != "").all())
        db.info[_CACHE_KEY] = cached
    return cached.get()


def carried_labels(db: Session, tx_type: Optional[str]) -> set:
    """Libellés portés par une opération de même sens : une ancienne règle n'a plus rien à dire sur eux."""
    return {k.pattern for k in known_names(db) if not tx_type or k.income is None or k.income == (tx_type == "income")}


def proposed_name(db: Session, description: str, pattern: str, recurring: bool = False) -> str:
    """Nom à reprendre d'une opération ressemblante : entier s'il a déjà servi plusieurs fois, sinon le commerçant."""
    merchant = merchant_part(description, pattern)
    if not merchant or (recurring and not is_multi_category_merchant(pattern)):
        return description
    times = db.query(Transaction.id).filter(Transaction.description == description).limit(2).count()
    return description if times >= 2 else merchant


def label_aliases(db: Session) -> List[Tuple[str, str, str]]:
    """(libellé bancaire, nom, catégorie) validés par l'utilisateur : ce qui relie une ligne de la banque à une
    prévision. Les anciennes règles ne servent plus que pour les libellés qu'aucune opération validée ne porte."""
    cached = db.info.get(_ALIAS_KEY)
    if cached is None:
        cached = [(k.pattern, k.confirmed[0], k.confirmed[1] or "") for k in known_names(db) if k.confirmed]
        seen = {pattern for pattern, _name, _category in cached}
        cached += [(r.raw_pattern, r.clean_description or "", r.category or "") for r in db.query(BankLabelMapping).filter(
            BankLabelMapping.is_ignored == False).all() if r.raw_pattern and r.raw_pattern not in seen]  # noqa: E712
        db.info[_ALIAS_KEY] = cached
    return cached


def _forget(session: Session) -> None:
    session.info.pop(_CACHE_KEY, None)
    session.info.pop(_ALIAS_KEY, None)


@event.listens_for(Session, "after_flush")
def _after_flush(session: Session, _context: Any) -> None:
    changed = [obj for group in (session.new, session.dirty, session.deleted) for obj in group
               if isinstance(obj, (Transaction, BankLabelMapping))]
    if not changed:
        return
    session.info.pop(_ALIAS_KEY, None)
    names = session.info.get(_CACHE_KEY)
    if names is None:
        return
    for obj in changed:
        if isinstance(obj, BankLabelMapping):
            continue
        values = obj.__dict__
        if obj in session.deleted:
            names.change(values["id"], None)
        elif obj in session.new or all(column in values for column in _COLUMNS):
            names.change(values["id"], SimpleNamespace(**{column: values.get(column) for column in _COLUMNS}))
        else:
            _forget(session)  # valeur pas encore chargée : tout sera relu
            return


@event.listens_for(Session, "after_soft_rollback")
def _after_rollback(session: Session, _previous: Any) -> None:
    _forget(session)


@event.listens_for(Session, "after_commit")
def _after_commit(session: Session) -> None:
    _forget(session)


@event.listens_for(Session, "do_orm_execute")
def _on_bulk_change(state: Any) -> None:
    if state.is_update or state.is_delete or state.is_insert:
        _forget(state.session)
