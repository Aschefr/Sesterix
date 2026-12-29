"""
app/services/reconciliation_engine.py — Moteur de Rapprochement Comptable & Détection de Correspondances.
Extrait de csv_parser.py pour éliminer la dépendance inversée service -> routeur
et servir de brique unifiée au mode Auto-Pilote.
"""
import json
import re
import logging
import math
import unicodedata
from datetime import date, timedelta
from typing import Any, Dict, List, Optional, Set, Tuple
from sqlalchemy.orm import Session
from sqlalchemy import or_, and_
from app.models import Account, AutopilotDecisionLog, RecurrenceTemplate, Transaction
from app.services import reconciliation_tolerances as tol

logger = logging.getLogger(__name__)


UNIVERSAL_MERCHANT_ALIASES: Dict[str, List[str]] = {
    "FINANCES PUBLIQUES": ["impot", "taxe", "tresor public", "finances publiques", "dgfip", "foncier", "revenu"],
    "DIRECTION GENERALE DES FINANCES": ["impot", "taxe", "tresor public", "finances publiques", "dgfip", "foncier", "revenu"],
    "DGFIP": ["impot", "taxe", "tresor public", "finances publiques", "foncier", "revenu"],
    "CPAM": ["sante", "remboursement", "secu", "ameli", "soins", "medical", "mutuelle"],
    "AMELI": ["sante", "remboursement", "secu", "cpam", "soins", "medical", "mutuelle"],
    "CAF": ["allocation", "prestations", "caf", "famille", "logement", "apl"],
    "URSSAF": ["cotisations", "charges", "urssaf", "independant", "auto-entrepreneur"],
    "POLE EMPLOI": ["france travail", "chomage", "indemnites", "allocation"],
    "FRANCE TRAVAIL": ["pole emploi", "chomage", "indemnites", "allocation"],
    "FREE MOBILE": ["free", "telecom", "mobile", "internet", "telephone", "forfait"],
    "FREE TELECOM": ["free", "telecom", "mobile", "internet", "telephone", "forfait", "freebox"],
    "ORANGE": ["telecom", "mobile", "internet", "telephone", "sosh", "livebox"],
    "SFR": ["telecom", "mobile", "internet", "telephone", "red"],
    "BOUYGUES": ["telecom", "mobile", "internet", "telephone", "bbox"],
    "EDF": ["electricite", "energie", "edf"],
    "ENGIE": ["gaz", "energie", "engie"],
    "TOTALENERGIES": ["electricite", "gaz", "energie", "carburant", "essence"],
}


def occurrence_bank_labels(rows, template_name: Optional[str]) -> List[str]:
    """
    Libellés bancaires (raw, description) des opérations d'une récurrence qui en sont vraiment des échéances : nom
    proche de celui de la récurrence, ou libellé bancaire partagé avec une autre échéance. Un achat rattaché par
    erreur puis renommé (« Synthé virtuel - Plugin » payé par PayPal dans « Box Internet ») ne désigne pas le
    créancier : sans ce tri, chaque paiement PayPal du même montant reprenait la prévision suivante de la récurrence.
    """
    from app.services.recurrence_detector import label_words
    name = (template_name or "").strip().lower()
    name_words = label_words(template_name)
    raw_words = [label_words(raw) for raw, _ in rows]
    kept = []
    for i, (raw, desc) in enumerate(rows):
        same_name = bool(desc) and (desc.strip().lower() == name or bool(name_words & label_words(desc)))
        shared_raw = any(raw_words[i] & w for j, w in enumerate(raw_words) if j != i)
        if same_name or shared_raw:
            kept.append(raw)
    return kept


def known_bank_label_score(db: Session, recurrence_id: Optional[int], bank_label: Optional[str],
                           cache: Optional[Dict[int, List[str]]] = None) -> int:
    """Meilleur score textuel (0 à 25) entre une ligne de la banque et les libellés bancaires déjà débités sous
    cette récurrence."""
    if not recurrence_id or not bank_label:
        return 0
    cache = cache if cache is not None else {}
    if recurrence_id not in cache:
        rows = db.query(Transaction.raw_description, Transaction.description).filter(
            Transaction.recurrence_id == recurrence_id,
            Transaction.reconciliation_date.isnot(None),
            Transaction.csv_id.isnot(None),
            Transaction.raw_description.isnot(None),
        ).order_by(Transaction.date_operation.desc()).limit(24).all()
        tpl = db.get(RecurrenceTemplate, recurrence_id)
        labels = occurrence_bank_labels(rows, tpl.description if tpl else None)
        cache[recurrence_id] = list(dict.fromkeys(labels))[:10]
    return max((compute_text_score(label, bank_label, db=db) for label in cache[recurrence_id]), default=0)


def deviant_amount_score(expected: float, actual: float) -> int:
    """Proximité d'un montant bancaire à une prévision au montant différent (-30 à 30 pts) : 1 point de moins par
    point d'écart. Au-delà de 30 % d'écart, le score devient négatif : une prévision de 8 € pour un débit de 51 €
    ne doit pas l'emporter sur une de 68 € pour quelques points de date ou de libellé."""
    if expected <= 0:
        return 0
    return max(-30, 30 - round(abs(actual - expected) / expected * 100))


def deviant_amount_confidence(expected: float, actual: float) -> int:
    """Part du montant dans le score d'une liaison « montant changé » (-30 à 40 pts) : 40 comme un montant exact,
    puis de moins en moins à mesure que le montant s'éloigne, autant à la hausse qu'à la baisse (× 3 compte comme ÷ 3) :
    +5 % → 39, +40 % → 30, × 2,5 → 13, × 3 → 7, × 5 ou -80 % → -8. Avec un nom et une date qui concordent, une facture
    jusqu'à × 3 reste liée (à vérifier) ; au-delà de × 4 ce n'est plus qu'une suggestion."""
    if expected <= 0 or actual <= 0:
        return 0
    return max(-30, round(tol.DEVIANT_AMOUNT_POINTS - tol.DEVIANT_POINTS_PER_LOG_RATIO * abs(math.log(actual / expected))))


def compute_temporal_score(candidate_dt, bank_dt) -> int:
    """Calcule le score de proximité temporelle (0 à 35 pts)."""
    if not candidate_dt or not bank_dt:
        return 0
    delta = (candidate_dt - bank_dt).days
    abs_delta = abs(delta)
    if abs_delta == 0:
        return 35
    elif delta in (-1, -2):
        return 30
    elif delta in (1, 2):
        return 28
    elif delta in (-3, -4):
        return 20
    elif delta in (3, 4):
        return 20  # Équilibré à 20 pts (débits anticipés de week-ends/fériés fréquents)
    elif delta in (-5, -6, -7):
        return 10
    elif delta in (5, 6, 7):
        return 10  # Équilibré à 10 pts
    elif 8 <= abs_delta <= 15:
        return 5
    elif 16 <= abs_delta <= 30:
        return 2
    else:
        return 0


def compute_text_score(
    candidate_desc: Optional[str],
    raw_bank_label: Optional[str],
    candidate_cat: Optional[str] = None,
    db: Optional[Session] = None
) -> int:
    """Calcule le score de similarité textuelle marchand (0 à 25 pts) avec sémantique et alias."""
    if not candidate_desc or not raw_bank_label:
        return 0
    try:
        from app.services.smart_label_service import _compute_match_score, normalize_raw_label
        from app.services.recurrence_detector import parse_fractional_signature
        frac_bank = parse_fractional_signature(raw_bank_label)
        cand_upper = candidate_desc.strip().upper()
        if frac_bank and (cand_upper.startswith(frac_bank[0]) or frac_bank[0] in cand_upper):
            return 25

        # 1. Vérification par dictionnaire sémantique universel
        norm_bank = normalize_raw_label(raw_bank_label).upper()
        norm_cand = (normalize_raw_label(candidate_desc) + " " + normalize_raw_label(candidate_cat or "")).upper()

        for alias_key, target_keywords in UNIVERSAL_MERCHANT_ALIASES.items():
            if alias_key in norm_bank or alias_key in raw_bank_label.upper():
                if any(kw.upper() in norm_cand for kw in target_keywords):
                    return 25
            if alias_key in norm_cand:
                if any(kw.upper() in norm_bank or kw.upper() in raw_bank_label.upper() for kw in target_keywords):
                    return 25

        # 2. Libellé déjà validé par l'utilisateur sous un autre nom
        if db:
            try:
                from app.services.smart_label.operation_names import label_aliases
                # Un nom de l'utilisateur ne rapproche que de ce qu'il vise : ce nom dans celui de la prévision,
                # ou exactement sa catégorie. Sa catégorie lue dans un nom (« Boutique » dans « Boutique - Abonnement Annuel »)
                # faisait prendre tout achat chez ce marchand pour l'abonnement annuel.
                cand_cat = normalize_raw_label(candidate_cat or "").upper().strip()
                for alias_pattern, alias_name, alias_category in label_aliases(db):
                    if alias_pattern.upper() in norm_bank:
                        clean_m = normalize_raw_label(alias_name).upper().strip()
                        cat_m = normalize_raw_label(alias_category).upper().strip()
                        if (clean_m and clean_m in norm_cand) or (cat_m and cat_m == cand_cat):
                            return 25
            except Exception:
                pass

        from app.services.smart_label.places import place_words
        ratio = _compute_match_score(raw_bank_label, candidate_desc, place_words(db) if db else frozenset())
        return round(ratio * 25)
    except Exception as e:
        logger.warning(f"[Reconciliation] Erreur calcul score textuel: {e}")
        return 0


def bank_line_variants(csv_id: Optional[str]) -> Set[str]:
    """L'empreinte bancaire d'une ligne et celle de son annonce « à venir » (ou l'inverse)."""
    if not csv_id:
        return set()
    ids = {csv_id}
    if csv_id.startswith("woob_coming_"):
        ids.add(csv_id.replace("woob_coming_", "woob_", 1))
    elif csv_id.startswith("woob_"):
        ids.add(csv_id.replace("woob_", "woob_coming_", 1))
    return ids


def tied_to_other_bank_line(candidate_tx: Transaction, bank_label: Optional[str], own_csv_ids: Set[str],
                            db: Optional[Session] = None) -> bool:
    """La prévision est déjà rattachée à une autre ligne de la banque, dont le libellé n'a rien de commun avec
    celui-ci (« 0000123 ECHEANCE » face à « X1234 LABO MORVANCE ») : ce ne peut pas être la même opération."""
    cand_csv = str(candidate_tx.csv_id or "")
    if not cand_csv.startswith("woob_") or cand_csv in own_csv_ids:
        return False
    if not candidate_tx.raw_description or not bank_label:
        return False
    return compute_text_score(candidate_tx.raw_description, bank_label, db=db) == 0


# Un achat par carte, un retrait, un chèque ou un prélèvement n'est pas un virement entre deux comptes de l'utilisateur
_CARD_LABEL = re.compile(r"^\W*(?:(?:PAIEMENT|ACHAT|OPERATION)\s+)?(?:PAR\s+)?(?:CB|CARTE|RETRAIT|CHEQUE|CHQ)\b", re.IGNORECASE)
_DEBIT_LABEL = re.compile(r"^\W*(?:PRLV|PRELEVEMENT|PRÉLÈVEMENT)\b", re.IGNORECASE)


def is_purchase_label(label: Optional[str]) -> bool:
    return bool(label and (_CARD_LABEL.match(label) or _DEBIT_LABEL.match(label)))


def purchase_not_transfer(db: Session, candidate_tx: Transaction, bank_label: Optional[str]) -> bool:
    """La ligne est un achat, le candidat un virement, et aucun mot ne les relie : seul le montant est le même. Les
    réunir ferait passer l'argent de l'achat sur l'autre compte. L'échéance d'un prêt, elle, est bien prélevée."""
    both = candidate_tx.from_account_id is not None and candidate_tx.to_account_id is not None
    if not (both or candidate_tx.cross_profile_link_id) or not is_purchase_label(bank_label):
        return False
    if both and _DEBIT_LABEL.match(bank_label):
        from app.services.bank_sync.transfer_pairing import _is_loan
        other = db.query(Account).filter(Account.id == candidate_tx.to_account_id).first()
        if other and _is_loan(other):
            return False
    return not any(compute_text_score(text, bank_label, db=db) for text in (candidate_tx.description, candidate_tx.raw_description))


def label_paid_elsewhere(db: Session, candidate_tx: Transaction, bank_label: Optional[str],
                         cache: Optional[Dict[str, list]] = None) -> bool:
    """Le libellé de la banque a déjà été pointé, toujours pour d'autres dépenses : jamais sous la récurrence de la
    prévision ni dans sa catégorie, et rien en commun avec son nom. Un montant égal ne suffit alors pas à les lier :
    un achat AMAZON de 12,49 € n'est pas la cotisation de la banque à 12,50 € (récurrence sans libellé connu).
    Seulement pour l'échéance d'une récurrence : une opération saisie à la main (« Cadeau » de 27 €, payé chez Amazon)
    attend justement son débit, quel que soit le libellé."""
    if not bank_label or not candidate_tx.recurrence_id or candidate_tx.type in ("income", "transfer"):
        return False
    from app.services.smart_label.normalization import normalize_raw_label
    key = normalize_raw_label(bank_label)
    if not key:
        return False
    if compute_text_score(candidate_tx.description, bank_label, candidate_cat=candidate_tx.category, db=db) > 0:
        return False
    if candidate_tx.raw_description and compute_text_score(candidate_tx.raw_description, bank_label, db=db) > 0:
        return False
    cache = cache if cache is not None else {}
    if key not in cache:
        word = max(key.split(), key=len)
        rows = db.query(Transaction.raw_description, Transaction.category, Transaction.recurrence_id).filter(
            Transaction.reconciliation_date.isnot(None),
            Transaction.raw_description.isnot(None),
            Transaction.raw_description.ilike(f"%{word}%"),
        ).all()
        cache[key] = [(cat, rec) for raw, cat, rec in rows if normalize_raw_label(raw) == key]
    seen = cache[key]
    if not seen:
        return False
    if any(cat == candidate_tx.category for cat, _ in seen):
        return False
    # Un rattachement isolé dans une autre catégorie peut être une erreur de pointage.
    if any(rec == candidate_tx.recurrence_id for _, rec in seen):
        return known_bank_label_score(db, candidate_tx.recurrence_id, bank_label) < 20
    return True


def amount_paid_to_other_payee(db: Session, candidate_tx: Transaction, bank_label: Optional[str], amount: float,
                               bank_day) -> bool:
    """Ce montant exact a déjà été pointé sous ce libellé bancaire dans les trois derniers mois, hors de la récurrence
    de la prévision : deux créanciers partagent le libellé (deux impôts du même service public, prélevés le même
    jour). Le débit n'est alors pas une échéance de la récurrence au montant changé : 10 € déjà payés deux fois pour
    une autre activité ne sont pas la taxe de 72 €."""
    if not bank_label or not candidate_tx.recurrence_id or not bank_day or amount <= 0:
        return False
    rows = db.query(Transaction.raw_description).filter(
        Transaction.reconciliation_date.isnot(None),
        Transaction.raw_description.isnot(None),
        Transaction.amount.between(amount - 0.005, amount + 0.005),
        Transaction.date_operation >= bank_day - timedelta(days=100),
        Transaction.date_operation < bank_day - timedelta(days=3),
        or_(Transaction.recurrence_id.is_(None), Transaction.recurrence_id != candidate_tx.recurrence_id),
    ).all()
    return any(compute_text_score(raw, bank_label, db=db) >= 20 for (raw,) in rows)


def generic_merchant_only(name: Optional[str], bank_label: Optional[str]) -> bool:
    """Seul le nom d'une enseigne qui vend de tout relie le nom de la prévision au libellé (« Amazon » dans « Livres
    Amazon » face à « AMAZON PAYMENTS EUROPE ») : il ne désigne pas la prévision, n'importe quel achat le porte."""
    from app.services.smart_label.normalization import is_multi_category_merchant, normalize_raw_label

    def words(text: Optional[str]) -> Set[str]:
        flat = unicodedata.normalize("NFKD", normalize_raw_label(text or "")).encode("ascii", "ignore").decode()
        return {w for w in flat.split() if len(w) >= 3}

    shared = words(name) & words(bank_label)
    return bool(shared) and all(is_multi_category_merchant(w) for w in shared)


def gateway_label_unrelated(db: Session, candidate_tx: Transaction, bank_label: Optional[str],
                            cache: Optional[Dict[int, List[str]]] = None) -> bool:
    """Le libellé de la banque ne nomme qu'une passerelle de paiement (« PayPal Europe S.a.r.l. et Cie S.C.A ») et rien
    ne le relie à la récurrence de la prévision : ni son nom, ni un libellé bancaire de ses vraies échéances. Le même
    libellé couvre alors n'importe quel marchand : un achat de 39,99 € à trois jours du prélèvement de la box n'est pas
    la box. La ligne va dans le sas, où la prévision reste proposée. Une récurrence réellement payée par PayPal garde
    son rattachement (libellé de ses échéances) ; une opération saisie à la main attend toujours son débit."""
    if not bank_label or not candidate_tx.recurrence_id or candidate_tx.type in ("income", "transfer"):
        return False
    from app.services.smart_label.gateway import gateway_of_label
    if not gateway_of_label(bank_label):
        return False
    if compute_text_score(candidate_tx.description, bank_label, candidate_cat=candidate_tx.category, db=db) > 0:
        return False
    if candidate_tx.raw_description and compute_text_score(candidate_tx.raw_description, bank_label, db=db) > 0:
        return False
    return known_bank_label_score(db, candidate_tx.recurrence_id, bank_label, cache) == 0


def candidate_score_parts(
    candidate_tx: Transaction,
    target_dt,
    bank_label: Optional[str],
    db: Optional[Session] = None,
    is_coming: bool = False
) -> Dict[str, int]:
    """Détail du score d'un candidat au même montant : montant (40), date (0-35), libellé (0-25), annonce que le débit
    confirme (15)."""
    amt_score = 40
    t_dt = candidate_tx.date_operation if hasattr(candidate_tx.date_operation, "strftime") else (candidate_tx.date_operation if candidate_tx.date_operation else None)
    temp_score = compute_temporal_score(t_dt, target_dt)

    # Si la transaction est issue d'une récurrence, évaluer également la proximité par rapport
    # au jour théorique du modèle (template.day_of_month) pour absorber les dérives d'instances
    if candidate_tx.recurrence_id and target_dt:
        try:
            from app.models import RecurrenceTemplate
            session = db or Session.object_session(candidate_tx)
            if session:
                tmpl = session.query(RecurrenceTemplate).filter(RecurrenceTemplate.id == candidate_tx.recurrence_id).first()
                cand_dt = t_dt
                if isinstance(cand_dt, str):
                    from datetime import datetime
                    try:
                        cand_dt = datetime.strptime(cand_dt[:10], "%Y-%m-%d").date()
                    except Exception:
                        cand_dt = None
                if tmpl and tmpl.day_of_month and cand_dt and hasattr(cand_dt, "year"):
                    import calendar
                    from datetime import date
                    max_day = calendar.monthrange(cand_dt.year, cand_dt.month)[1]
                    target_day = min(tmpl.day_of_month, max_day)
                    tmpl_dt = date(cand_dt.year, cand_dt.month, target_day)
                    tmpl_score = compute_temporal_score(tmpl_dt, target_dt)
                    if tmpl_score > temp_score:
                        temp_score = tmpl_score
        except Exception as e:
            logger.debug(f"[Reconciliation] Note récurrence day_of_month ignorée: {e}")

    session_for_text = db or Session.object_session(candidate_tx)
    # Double comparaison textuelle : libellé propre (description) ET libellé bancaire d'origine (raw_description)
    text_score_desc = compute_text_score(
        candidate_tx.description,
        bank_label,
        candidate_cat=candidate_tx.category,
        db=session_for_text
    )
    text_score_raw = 0
    if candidate_tx.raw_description and candidate_tx.raw_description.strip() != (candidate_tx.description or "").strip():
        text_score_raw = compute_text_score(
            candidate_tx.raw_description,
            bank_label,
            candidate_cat=candidate_tx.category,
            db=session_for_text
        )
    text_score = max(text_score_desc, text_score_raw)

    # Bonus de cycle de vie : si le candidat en base attendait la confirmation d'une opération "À venir" (woob_coming_)
    # et qu'on traite un débit bancaire confirmé (not is_coming)
    coming_transition_bonus = 0
    if not is_coming and candidate_tx.csv_id and str(candidate_tx.csv_id).startswith("woob_coming_"):
        if temp_score >= 5:  # delta <= 15 jours
            coming_transition_bonus = 15

    parts = {"amount": amt_score, "date": temp_score, "text": text_score}
    if coming_transition_bonus:
        parts["coming"] = coming_transition_bonus
    return parts


def evaluate_candidate(
    candidate_tx: Transaction,
    target_dt,
    bank_label: Optional[str],
    db: Optional[Session] = None,
    is_coming: bool = False
) -> int:
    """Calcule le score composite total (0-100 pts) pour un candidat."""
    return min(100, sum(candidate_score_parts(candidate_tx, target_dt, bank_label, db=db, is_coming=is_coming).values()))


def score_detail(candidate_tx: Transaction, target_dt, bank_label: Optional[str], final_score: int,
                 db: Optional[Session] = None, is_coming: bool = False, transfer_bonus: int = 0) -> Dict[str, int]:
    """Ce qui compose le score retenu, pour le journal : les parts du candidat, plus le bonus de candidat unique
    ajouté par best_scored_tx et, pour un virement, celui des deux comptes connus."""
    parts = candidate_score_parts(candidate_tx, target_dt, bank_label, db=db, is_coming=is_coming)
    unique = final_score - transfer_bonus - min(100, sum(parts.values()))
    if unique > 0:
        parts["unique"] = unique
    if transfer_bonus:
        parts["transfer"] = transfer_bonus
    return parts


def best_scored_tx(
    candidates: List[Transaction],
    target_dt,
    bank_label: Optional[str],
    db: Optional[Session] = None,
    is_coming: bool = False
) -> Tuple[Optional[Transaction], int, bool]:
    """
    Sélectionne le meilleur candidat parmi une liste avec tri score décroissant puis proximité date.
    Retourne (best_candidate, best_score, collision_detected).
    """
    if not candidates:
        return None, 0, False
    scored = []
    for c in candidates:
        s = evaluate_candidate(c, target_dt, bank_label, db=db, is_coming=is_coming)
        if s >= 40:
            scored.append((s, c))
    if not scored:
        return None, 0, False
    # Trier par score décroissant, puis par proximité de date la plus faible
    scored.sort(
        key=lambda item: (
            item[0],
            -abs((item[1].date_operation - target_dt).days) if item[1].date_operation else -9999
        ),
        reverse=True
    )
    best_score, best_candidate = scored[0]

    # Détection des candidats concurrents crédibles (score >= 60)
    eligible_candidates = [item for item in scored if item[0] >= 60]

    collision_detected = False
    if len(eligible_candidates) > 1:
        second_score, _ = eligible_candidates[1]
        if (best_score - second_score) < 10:
            collision_detected = True
    elif len(eligible_candidates) == 1 and not collision_detected:
        # Candidat unique sans concurrent immédiat au centime près :
        # Si la date est très proche (delta <= 2j), bonus d'unicité évident (+15 pts, max 100)
        c_dt = best_candidate.date_operation
        if c_dt and hasattr(c_dt, "strftime"):
            delta_d = abs((c_dt - target_dt).days)
            if delta_d <= 2:
                best_score = min(100, best_score + 15)
            else:
                best_score = min(100, best_score + 5)
        else:
            best_score = min(100, best_score + 5)

    return best_candidate, best_score, collision_detected


def _woob_line_prefix(csv_id: Optional[str]) -> Optional[str]:
    """« woob_cragr_00011122233 » pour une ligne bancaire de ce compte (confirmée ou à venir), sinon None."""
    if not csv_id or not str(csv_id).startswith("woob_"):
        return None
    cid = str(csv_id).replace("woob_coming_", "woob_", 1)
    return cid.rsplit("_", 1)[0] if cid.count("_") >= 3 else None


def _journal_bank_lines(db: Session, tx_id: int) -> List[Tuple[str, Optional[date]]]:
    """Lignes bancaires réunies dans une opération (empreinte, date), d'après le journal de l'Auto-Pilote. Un virement
    ne garde dans csv_id que la ligne d'un de ses deux comptes : l'autre n'est connue que par là."""
    found = []
    for (raw,) in db.query(AutopilotDecisionLog.raw_snapshot).filter(
        AutopilotDecisionLog.entity_type == "transaction",
        AutopilotDecisionLog.entity_id == tx_id,
        AutopilotDecisionLog.is_undone == False
    ):
        try:
            line = json.loads(raw or "{}").get("bank_tx") or {}
        except (ValueError, AttributeError):
            continue
        if line.get("csv_id"):
            found.append((str(line["csv_id"]), _line_date(line)))
    return found


def _can_be_mirror_of(db: Session, cand, target_dt, target_csv_ids: List[str]) -> bool:
    """
    Un virement déjà pointé n'est le pendant d'une ligne bancaire que s'il ne porte pas déjà une autre ligne de ce
    même compte, et, s'il est déjà lié à la banque, à quelques jours près (comme _find_already_reconciled). Sinon,
    un second virement du même montant est pris pour un doublon du premier et manque sur l'un des deux comptes.
    """
    cand_csv = cand.csv_id or ""
    own_side = {_woob_line_prefix(c) for c in target_csv_ids} - {None}
    held = {cand_csv, cand.mirror_csv_id or ""}
    # La ligne que l'opération porte aujourd'hui pour ce compte l'emporte sur le journal, qui garde aussi les anciennes
    if not held & set(target_csv_ids) and any(_woob_line_prefix(c) in own_side for c in held if not c.startswith("woob_coming_")):
        return False
    journal = _journal_bank_lines(db, cand.id)
    known = {csv for csv, _day in journal} | held
    if known & set(target_csv_ids):
        return True
    # Une annonce « à venir » ne compte pas : son empreinte peut changer quand la banque confirme l'opération
    if any(_woob_line_prefix(c) in own_side for c in known if not c.startswith("woob_coming_")):
        return False
    if not cand_csv.startswith("woob_"):
        return True
    # Ce côté n'était qu'annoncé quand l'autre compte a complété le virement : sa ligne confirmée est attendue
    if any(c.startswith("woob_coming_") and _woob_line_prefix(c) in own_side for c in known):
        return _days_from_transfer(cand, journal, target_dt) <= tol.EXACT_FORECAST_COMING_DAYS
    return _days_from_transfer(cand, journal, target_dt) <= tol.ALREADY_RECONCILED_BANK_LINE_DAYS


def _split_by_undo(db: Session, cand) -> bool:
    """L'utilisateur a défait le rapprochement de ce virement et la ligne d'un de ses comptes vit maintenant dans une
    autre opération : le pointer par la ligne de l'autre compte compterait la première deux fois."""
    if cand.settled or cand.from_account_id is None or cand.to_account_id is None:
        return False
    for (raw,) in db.query(AutopilotDecisionLog.raw_snapshot).filter(
            AutopilotDecisionLog.entity_type == "transaction", AutopilotDecisionLog.entity_id == cand.id,
            AutopilotDecisionLog.decision_type == "reconciliation",
            AutopilotDecisionLog.is_undone == True):  # noqa: E712
        try:
            line = str((json.loads(raw or "{}").get("bank_tx") or {}).get("csv_id") or "")
        except (ValueError, AttributeError):
            continue
        if line and db.query(Transaction.id).filter(Transaction.id != cand.id,
                                                    Transaction.carries_line(*bank_line_variants(line))).first():
            return True
    return False


def _days_from_transfer(cand, journal: List[Tuple[str, Optional[date]]], target_dt) -> int:
    """Écart entre une ligne et un virement déjà pointé. La date de ses lignes bancaires vaut mieux que celle du
    pointage, qui est le jour du relevé : tout virement récent y paraîtrait proche."""
    line_days = [day for _csv, day in journal if day]
    days = [cand.date_operation] + (line_days or [cand.reconciliation_date])
    return min((abs((target_dt - d).days) for d in days if d), default=0)


def check_reconciliation(
    db: Session,
    tx_date,
    tx_amount,
    matched_ids: Optional[Set[int]] = None,
    account_id: Optional[int] = None,
    is_coming: bool = False,
    bank_label: Optional[str] = None,
    csv_id: Optional[str] = None,
    exact_only: bool = False,
    allow_deviant: bool = True,
    taken_transfers: Optional[Set[int]] = None,
    seen_on_other_accounts: Optional[Set[int]] = None,
    file_period: Optional[Tuple[date, date]] = None
) -> Optional[Dict[str, Any]]:
    """
    `file_period` : la ligne vient d'un fichier de relevé qui couvre ces jours-là et n'est pas encore enregistrée.
    Vérifie si une transaction correspondante existe en base via un score composite (0-100 pts):
      - Priorité 0: Correspondance exacte par empreinte unique bancaire (csv_id) : 100 pts
      - Montant exact (+/- 0.01 €) : 40 pts
      - Proximité temporelle (delta asymétrique) : 0 à 35 pts
      - Similarité textuelle marchand (SmartLabelService) : 0 à 25 pts
    Retenu dès 60 ; « sûr » ou « à vérifier » se décide ensuite au seuil de l'Auto-Pilote.
    Gère l'anti-collision sur montants homonymes, les virements internes et orphelins.
    `taken_transfers` : virements déjà pointés qu'une autre ligne du même compte a retrouvés dans ce relevé.
    `seen_on_other_accounts` : opérations de `matched_ids` retrouvées par les lignes des autres comptes.
    """
    if tx_date is None or tx_amount is None:
        return None
    try:
        raw_val = float(tx_amount)
        abs_amount = abs(raw_val)
    except (ValueError, TypeError):
        return None

    epsilon = tol.SAME_AMOUNT_EPSILON
    is_credit = (raw_val > 0)

    # Clause de filtre par compte et par sens de flux (crédit vs débit)
    # Empêche strictement d'apparier une recette/remboursement bancaire avec une dépense en base, ou inversement
    acc_filter = None
    if account_id:
        if is_credit:
            acc_filter = or_(
                Transaction.to_account_id == account_id,
                and_(Transaction.type == "income", Transaction.from_account_id == account_id)
            )
        else:
            acc_filter = or_(
                and_(Transaction.from_account_id == account_id, Transaction.type != "income"),
                and_(Transaction.to_account_id == None, Transaction.from_account_id == account_id)
            )
    else:
        if is_credit:
            acc_filter = or_(
                Transaction.type == "income",
                and_(Transaction.type == "transfer", Transaction.to_account_id.isnot(None))
            )
        else:
            acc_filter = or_(
                Transaction.type.notin_(["income"]),
                and_(Transaction.type == "transfer", Transaction.from_account_id.isnot(None))
            )

    # ── PASSE 0 : Correspondance exacte et prioritaire par empreinte bancaire (csv_id) ──
    target_csv_ids = []
    if csv_id:
        target_csv_ids = [csv_id]
        if csv_id.startswith("woob_") and not csv_id.startswith("woob_coming_"):
            target_csv_ids.append(csv_id.replace("woob_", "woob_coming_"))
        elif csv_id.startswith("woob_coming_"):
            target_csv_ids.append(csv_id.replace("woob_coming_", "woob_"))

        csv_query = db.query(Transaction).filter(
            Transaction.not_refused_cross_profile(),
            Transaction.carries_line(*target_csv_ids),
            Transaction.amount >= abs_amount - epsilon,
            Transaction.amount <= abs_amount + epsilon
        )
        if acc_filter is not None:
            csv_query = csv_query.filter(acc_filter)
        if matched_ids:
            csv_query = csv_query.filter(
                or_(
                    Transaction.id.notin_(matched_ids),
                    and_(Transaction.from_account_id.isnot(None), Transaction.to_account_id.isnot(None))
                )
            )
        exact_csv_match = csv_query.first()
        if exact_csv_match:
            # Échéance annoncée puis sautée, que la banque débite quand même : rien n'est encore compté
            is_already = bool(exact_csv_match.settled or (
                exact_csv_match.reconciliation_date and not (exact_csv_match.csv_id or "").startswith("woob_coming_")))
            return {
                "id": exact_csv_match.id,
                "description": exact_csv_match.description,
                "category": exact_csv_match.category,
                "type": exact_csv_match.type,
                "already_reconciled": is_already,
                "match_rule": "fingerprint",
                "score_detail": {},
                "match_score": 100,
                "collision_detected": False
            }

    if exact_only:
        return None

    target_dt = tx_date.date() if hasattr(tx_date, "date") and callable(tx_date.date) else tx_date

    # 1. Recherche d'un doublon déjà rapproché / existant
    def _find_already_reconciled():
        if is_coming:
            # Pour une opération à venir (autorisation CB récente / débit annoncé),
            # elle ne peut correspondre à une opération déjà pointée que si le pointage ou l'opération
            # a eu lieu dans un intervalle temporel ultra-resserré (max 2 jours).
            # Une opération pointée il y a plus de 2 jours (ex: 13 jours) est une opération passée distincte.
            start_op_limit_c = tx_date - timedelta(days=tol.ALREADY_RECONCILED_COMING_DAYS)
            end_op_limit_c = tx_date + timedelta(days=tol.ALREADY_RECONCILED_COMING_DAYS)
            recon_query = db.query(Transaction).filter(
                Transaction.not_refused_cross_profile(),
                Transaction.reconciliation_date != None,
                Transaction.is_skipped.isnot(True),  # échéance sautée : rien n'est encore passé
                Transaction.amount >= abs_amount - epsilon,
                Transaction.amount <= abs_amount + epsilon,
                Transaction.date_operation >= start_op_limit_c,
                Transaction.date_operation <= end_op_limit_c
            )
        else:
            start_recon = tx_date - timedelta(days=tol.ALREADY_RECONCILED_DAYS)
            end_recon = tx_date + timedelta(days=tol.ALREADY_RECONCILED_DAYS)
            start_op_limit = tx_date - timedelta(days=tol.ALREADY_RECONCILED_DAYS)
            end_op_limit = tx_date + timedelta(days=tol.ALREADY_RECONCILED_DAYS)
            recon_query = db.query(Transaction).filter(
                Transaction.not_refused_cross_profile(),
                Transaction.reconciliation_date != None,
                Transaction.is_skipped.isnot(True),  # échéance sautée : rien n'est encore passé
                Transaction.amount >= abs_amount - epsilon,
                Transaction.amount <= abs_amount + epsilon,
                Transaction.date_operation >= start_op_limit,
                Transaction.date_operation <= end_op_limit,
                or_(
                    (Transaction.reconciliation_date >= start_recon) & (Transaction.reconciliation_date <= end_recon),
                    (Transaction.date_operation >= start_op_limit) & (Transaction.date_operation <= end_op_limit)
                )
            )

        if acc_filter is not None:
            recon_query = recon_query.filter(acc_filter)

        # Garde-fou anti-usurpation csv_id : ne jamais capturer une transaction DB possédant déjà un csv_id distinct,
        # sauf s'il s'agit d'un virement interne à apparier ou d'une pré-autorisation 'woob_coming_'
        if target_csv_ids:
            recon_query = recon_query.filter(
                or_(
                    Transaction.csv_id.is_(None),
                    Transaction.csv_id.in_(target_csv_ids),
                    Transaction.csv_id.like("woob_coming_%"),
                    ~Transaction.csv_id.like("woob_%"),
                    and_(
                        or_(Transaction.type == "transfer", Transaction.category == "Virement interne"),
                        or_(Transaction.from_account_id.is_(None), Transaction.to_account_id.is_(None))
                    )
                )
            )

        # Pour les virements internes, autoriser la détection même si l'ID a déjà été vu dans le lot
        if matched_ids:
            recon_query_filtered = recon_query.filter(
                or_(
                    Transaction.id.notin_(matched_ids),
                    and_(Transaction.from_account_id.isnot(None), Transaction.to_account_id.isnot(None)),
                    # Importée d'un fichier, puis complétée dans ce relevé par l'autre compte : sa propre ligne la retrouve
                    and_(Transaction.id.in_(seen_on_other_accounts or ()), ~Transaction.csv_id.like("woob_%"))
                )
            )
        else:
            recon_query_filtered = recon_query

        recon_candidates = [
            c for c in recon_query_filtered.all()
            if not purchase_not_transfer(db, c, bank_label) and (not (c.type == "transfer" or c.category == "Virement interne")
            or (c.id not in (taken_transfers or ()) and _can_be_mirror_of(db, c, target_dt, target_csv_ids)))
        ]
        if file_period:
            recon_candidates = [c for c in recon_candidates if _may_be_this_file_line(c, target_dt, bank_label, file_period)]
        recon_match, recon_score, recon_collision = best_scored_tx(recon_candidates, target_dt, bank_label, db=db, is_coming=is_coming)
        if recon_match and recon_score >= 60:
            cand_dt = recon_match.date_operation
            if cand_dt:
                # Une saisie manuelle pointée peut précéder son débit de plusieurs semaines (30 jours). Une opération
                # déjà liée à une autre ligne de la banque ne l'est qu'à quelques jours près : au-delà, c'est l'abonnement
                # d'un autre mois, et la ligne bancaire serait absorbée sans compter dans le solde. Une ligne de relevé
                # importé (csv_) compte autant qu'une ligne de la synchronisation en ligne (woob_)
                delta_days = abs((target_dt - cand_dt).days)
                linked_to_bank_line = bool(recon_match.csv_id and str(recon_match.csv_id).startswith(("woob_", "csv_")))
                max_days = (tol.ALREADY_RECONCILED_COMING_DAYS if is_coming else
                            (tol.ALREADY_RECONCILED_BANK_LINE_DAYS if linked_to_bank_line else tol.ALREADY_RECONCILED_DAYS))
                if delta_days > max_days:
                    logger.debug(f"[Reconciliation] Candidat déjà pointé écarté car delta={delta_days}j > {max_days}j")
                    return None

            is_mirror = bool(
                recon_match.type == "transfer" or
                (recon_match.from_account_id is not None and recon_match.to_account_id is not None)
            )
            return {
                "id": recon_match.id,
                "description": recon_match.description,
                "category": recon_match.category,
                "type": recon_match.type,
                "already_reconciled": True,
                "is_mirror_transfer": is_mirror,
                "match_rule": "already_reconciled",
                "score_detail": score_detail(recon_match, target_dt, bank_label, recon_score, db=db, is_coming=is_coming),
                "match_score": recon_score,
                "collision_detected": recon_collision
            }
        return None

    # 2. Recherche d'une prédiction non pointée / transaction planifiée
    def _find_unreconciled_prediction():
        if is_coming:
            start_op = tx_date - timedelta(days=tol.EXACT_FORECAST_COMING_DAYS)
            end_op = tx_date + timedelta(days=tol.EXACT_FORECAST_COMING_DAYS)
        else:
            start_op = tx_date - timedelta(days=tol.EXACT_FORECAST_DAYS_BEFORE)
            end_op = tx_date + timedelta(days=tol.EXACT_FORECAST_DAYS_AFTER)

        op_query = db.query(Transaction).filter(
            Transaction.not_refused_cross_profile(),
            or_(Transaction.reconciliation_date == None, Transaction.is_skipped == True),  # noqa: E711,E712
            Transaction.date_operation >= start_op,
            Transaction.date_operation <= end_op,
            Transaction.amount >= abs_amount - epsilon,
            Transaction.amount <= abs_amount + epsilon
        )
        if acc_filter is not None:
            op_query = op_query.filter(acc_filter)

        # Garde-fou anti-usurpation csv_id : ne jamais capturer une transaction DB possédant déjà un csv_id distinct,
        # sauf s'il s'agit d'un virement interne ou d'une pré-autorisation 'woob_coming_'
        if target_csv_ids:
            op_query = op_query.filter(
                or_(
                    Transaction.csv_id.is_(None),
                    Transaction.csv_id.in_(target_csv_ids),
                    Transaction.csv_id.like("woob_coming_%"),
                    ~Transaction.csv_id.like("woob_%"),
                    and_(
                        or_(Transaction.type == "transfer", Transaction.category == "Virement interne"),
                        or_(Transaction.from_account_id.is_(None), Transaction.to_account_id.is_(None))
                    ),
                    # Virement dépointé qui garde la ligne de l'autre compte : celle-ci est sa seconde
                    and_(Transaction.from_account_id.isnot(None), Transaction.to_account_id.isnot(None),
                         Transaction.mirror_csv_id.is_(None),
                         *(~Transaction.csv_id.startswith(f"{side}_", autoescape=True)
                           for side in {_woob_line_prefix(c) for c in target_csv_ids} - {None}))
                )
            )

        available_op_query = op_query
        if matched_ids:
            available_op_query = op_query.filter(Transaction.id.notin_(matched_ids))

        label_cache: Dict[str, list] = {}
        gateway_cache: Dict[int, List[str]] = {}
        op_candidates = [c for c in available_op_query.all() if not label_paid_elsewhere(db, c, bank_label, label_cache)
                         and not purchase_not_transfer(db, c, bank_label) and not _split_by_undo(db, c)
                         and not gateway_label_unrelated(db, c, bank_label, gateway_cache)]
        op_match, op_score, op_collision = best_scored_tx(op_candidates, target_dt, bank_label, db=db, is_coming=is_coming)
        # Opération créée depuis une capture d'achat : son libellé vient des articles, il ne ressemble pas à celui de
        # la banque, et une commande est débitée à l'expédition. Seule à ce montant, elle est retenue au score minimal
        if op_match and op_score < 60 and len(op_candidates) == 1 and op_match.date_operation:
            from app.services.purchase_capture.creation import PAYMENT_DELAY_DAYS, comes_from_capture
            if (target_dt - op_match.date_operation).days <= PAYMENT_DELAY_DAYS and comes_from_capture(db, op_match):
                op_score = 60
        if op_match and op_score >= 60:
            return {
                "id": op_match.id,
                "description": op_match.description,
                "category": op_match.category,
                "type": op_match.type,
                "already_reconciled": False,
                "match_rule": "exact_amount",
                "score_detail": score_detail(op_match, target_dt, bank_label, op_score, db=db, is_coming=is_coming),
                "match_score": op_score,
                "collision_detected": op_collision
            }
        return None

    # 2.C : Recherche d'une prévision de récurrence active avec montant déviant (Hors-forfait / Frais variables)
    def _find_deviant_recurrence():
        # Automatisme de l'Auto-Pilote : il faut l'Auto-Pilote actif et la case cochée (case jamais enregistrée =
        # décochée). Sinon le sas ne propose que les montants exacts ; une liaison reste possible à la main
        from app.models import GlobalConfig

        def _on(key: str) -> bool:
            cfg = db.query(GlobalConfig).filter(GlobalConfig.key == key).first()
            return bool(cfg and cfg.value and cfg.value.strip().lower() in ("true", "1", "yes", "on"))

        is_enabled = _on("auto_pilot_enabled") and _on("auto_link_deviant_recurrences")

        if not is_enabled or not bank_label:
            return None

        # Chercher des prévisions non pointées issues d'une récurrence
        # Fenêtre temporelle : tx_date +/- 7 jours
        start_op = tx_date - timedelta(days=tol.DEVIANT_DAYS)
        end_op = tx_date + timedelta(days=tol.DEVIANT_DAYS)

        op_query = db.query(Transaction).filter(
            Transaction.not_refused_cross_profile(),
            Transaction.reconciliation_date == None,
            Transaction.recurrence_id != None,
            Transaction.date_operation >= start_op,
            Transaction.date_operation <= end_op,
            or_(Transaction.is_skipped == False, Transaction.is_skipped == None)
        )
        if acc_filter is not None:
            op_query = op_query.filter(acc_filter)

        # Garde-fou anti-usurpation csv_id : ne jamais capturer une transaction DB possédant déjà un csv_id distinct
        if target_csv_ids:
            op_query = op_query.filter(
                or_(
                    Transaction.csv_id.is_(None),
                    Transaction.csv_id.in_(target_csv_ids),
                    Transaction.csv_id.like("woob_coming_%"),
                    ~Transaction.csv_id.like("woob_%")
                )
            )

        if matched_ids:
            op_query = op_query.filter(Transaction.id.notin_(matched_ids))

        candidates = op_query.all()
        if not candidates:
            return None

        valid_matches = []
        known_labels_cache: Dict[int, List[str]] = {}
        paid_cache: Dict[str, list] = {}
        own_csv_ids = bank_line_variants(csv_id)
        for cand in candidates:
            if tied_to_other_bank_line(cand, bank_label, own_csv_ids, db=db):
                continue
            # Mêmes garde-fous que pour un montant exact : libellé toujours payé ailleurs, passerelle sans rapport
            if (label_paid_elsewhere(db, cand, bank_label, paid_cache)
                    or gateway_label_unrelated(db, cand, bank_label, known_labels_cache)):
                continue
            # Vérifier sens du flux (dépense vs recette)
            raw_float = float(tx_amount)
            cand_is_expense = (cand.type in ("expense_fixed", "expense_var", "transfer") or (cand.from_account_id and not cand.to_account_id))
            is_expense = (raw_float < 0)
            if is_expense != cand_is_expense:
                continue

            # Similarité textuelle marchand
            txt_score = compute_text_score(cand.description, bank_label, candidate_cat=cand.category, db=db)
            # Libellé bancaire déjà débité sous cette récurrence : il désigne le créancier mieux que le nom donné à la
            # prévision (« Assurance - Prot. juridique » face à « 0765432 MUTUELLE DU NORD »). Pris pour toutes les
            # prévisions, sinon celle dont le nom ressemble moins au libellé gagne des points sur les autres.
            known_label = known_bank_label_score(db, cand.recurrence_id, bank_label, known_labels_cache)
            txt_score = max(txt_score, known_label)
            # Seule une enseigne généraliste en commun, jamais vue sous cette récurrence : pas la même dépense
            if known_label < 20 and generic_merchant_only(cand.description, bank_label):
                continue
            if txt_score < tol.DEVIANT_MIN_TEXT_SCORE:
                # Vérifier aussi si clean merchants concordent nettement
                try:
                    from app.services.recurrence_detector import get_clean_merchant
                    cm_cand = get_clean_merchant(cand.description)
                    cm_bank = get_clean_merchant(bank_label)
                    if cm_cand and cm_bank and (cm_cand in cm_bank or cm_bank in cm_cand):
                        txt_score = 25
                    else:
                        continue
                except Exception:
                    continue

            # Tolérance de montant assouplie pour factures fluctuantes / hors-forfait (le nom est proche à ce stade)
            exp_amt = abs(float(cand.amount or 0.0))
            act_amt = abs_amount
            if exp_amt <= 0 or act_amt <= 0:
                continue

            min_allowed = exp_amt / tol.DEVIANT_MAX_FACTOR
            max_allowed = exp_amt * tol.DEVIANT_MAX_FACTOR
            if not (min_allowed <= act_amt <= max_allowed):
                continue
            if amount_paid_to_other_payee(db, cand, bank_label, act_amt, target_dt):
                continue

            tmp_score = compute_temporal_score(cand.date_operation, target_dt)
            # Le montant le plus proche l'emporte : plusieurs prévisions d'un même créancier (les assurances d'une
            # banque, sous un seul libellé) ne se départagent ni par le libellé ni par la date
            amount_score = deviant_amount_score(exp_amt, act_amt)
            amount_conf = deviant_amount_confidence(exp_amt, act_amt)
            valid_matches.append((cand, exp_amt, act_amt, txt_score + tmp_score + amount_score,
                                  {"text": txt_score, "date": tmp_score, "amount": amount_conf}))

        if not valid_matches:
            return None

        # Trier par score décroissant
        valid_matches.sort(key=lambda x: x[3], reverse=True)
        collision = (len(valid_matches) > 1 and (valid_matches[0][3] - valid_matches[1][3]) < 10)
        best_cand, best_exp, best_act, _total, parts = valid_matches[0]

        # Le tri départage les prévisions d'un même créancier par l'écart de montant (le plus proche gagne) ; le score
        # rendu se lit comme celui d'un montant exact : texte + date + montant, le montant perdant un point par 2 %
        # d'écart. C'est le seuil de l'Auto-Pilote qui décide ensuite « sûre » ou « à vérifier »
        final_score = max(0, min(100, parts["text"] + parts["date"] + parts["amount"]))

        return {
            "id": best_cand.id,
            "description": best_cand.description,
            "category": best_cand.category,
            "type": best_cand.type,
            "already_reconciled": False,
            "is_amount_deviant": True,
            "original_forecast_amount": best_exp,
            "actual_amount": best_act,
            "amount_gap": abs(best_act - best_exp) / best_exp,
            "match_rule": "changed_amount",
            "score_detail": parts,
            "match_score": final_score,
            "collision_detected": collision
        }

    def _find_orphan_half(max_days: int, repeated_from: Set[int]) -> Optional[Dict[str, Any]]:
        """Autre moitié d'un virement, déjà apportée par un autre compte (« virement orphelin »)."""
        start_orphan = tx_date - timedelta(days=max_days)
        end_orphan = tx_date + timedelta(days=max_days)

        raw_num = float(tx_amount)
        if raw_num < 0:
            orphan_q = db.query(Transaction).filter(
                Transaction.cross_profile_link_id.is_(None),  # son autre côté est déjà dans un autre profil
                Transaction.from_account_id == None,
                Transaction.to_account_id != None,
                Transaction.to_account_id != account_id,
                Transaction.date_operation >= start_orphan,
                Transaction.date_operation <= end_orphan,
                Transaction.amount >= abs_amount - epsilon,
                Transaction.amount <= abs_amount + epsilon
            )
        else:
            orphan_q = db.query(Transaction).filter(
                Transaction.cross_profile_link_id.is_(None),  # son autre côté est déjà dans un autre profil
                Transaction.from_account_id != None,
                Transaction.from_account_id != account_id,
                Transaction.to_account_id == None,
                Transaction.date_operation >= start_orphan,
                Transaction.date_operation <= end_orphan,
                Transaction.amount >= abs_amount - epsilon,
                Transaction.amount <= abs_amount + epsilon
            )

        orphan_q = orphan_q.filter(Transaction.is_skipped.isnot(True))  # échéance sautée : rien n'est passé
        # Une dépense seulement prévue n'a pas quitté son compte : reliée à cette rentrée, elle passerait pour débitée
        orphan_q = orphan_q.filter(or_(Transaction.reconciliation_date.isnot(None), Transaction.type == "transfer",
                                       Transaction.category == "Virement interne"))
        # Ni une opération seulement annoncée : elle serait pointée par la ligne de l'autre compte avant d'être passée
        orphan_q = orphan_q.filter(or_(Transaction.csv_id.is_(None), ~Transaction.csv_id.like("woob_coming_%")))
        if target_csv_ids:
            orphan_q = orphan_q.filter(
                or_(
                    Transaction.csv_id.is_(None),
                    Transaction.csv_id.in_(target_csv_ids),
                    Transaction.type == "transfer",
                    Transaction.category == "Virement interne",
                    Transaction.from_account_id.is_(None),
                    Transaction.to_account_id.is_(None)
                )
            )

        # Une opération déjà retrouvée dans le relevé n'est plus libre, sauf un second virement du même montant entre
        # les mêmes comptes, resté une simple dépense (ou un revenu) : sa propre ligne, sur l'autre compte, l'a retrouvé
        taken = set(matched_ids or ())
        if repeated_from and not is_coming:
            other_side = Transaction.from_account_id if is_credit else Transaction.to_account_id
            near = timedelta(days=tol.TRANSFER_REVIEW_DAYS)
            taken -= {tx_id for (tx_id,) in db.query(Transaction.id).filter(
                Transaction.id.in_(seen_on_other_accounts or ()),
                other_side.in_(repeated_from),
                Transaction.date_operation >= target_dt - near,
                Transaction.date_operation <= target_dt + near
            )}
        if taken:
            orphan_q = orphan_q.filter(Transaction.id.notin_(taken))

        # Deux mouvements dont l'un est un achat ne font pas un virement, même au même montant
        orphans = [c for c in orphan_q.all() if not any(
            is_purchase_label(label) for label in (bank_label, c.raw_description)) or compute_text_score(c.raw_description, bank_label, db=db)]
        orphan_match, orphan_score, orphan_collision = best_scored_tx(orphans, target_dt, bank_label, db=db, is_coming=is_coming)
        if orphan_match:
            other_acc_id = orphan_match.to_account_id if raw_num < 0 else orphan_match.from_account_id
            other_acc = db.query(Account).filter(Account.id == other_acc_id).first()
            other_acc_name = other_acc.name if other_acc else f"Compte #{other_acc_id}"

            return {
                "id": orphan_match.id,
                "description": orphan_match.description,
                "category": orphan_match.category,
                "type": orphan_match.type,
                "already_reconciled": False,
                "is_orphan_transfer_link": True,
                "orphan_account_id": other_acc_id,
                "orphan_account_name": other_acc_name,
                "match_rule": "transfer_link",
                "score_detail": score_detail(orphan_match, target_dt, bank_label, orphan_score, db=db, is_coming=is_coming),
                "match_score": orphan_score,
                "collision_detected": orphan_collision
            }
        return None

    # Recherche des candidats parmi les prédictions non pointées et les opérations déjà pointées
    unrec_match = _find_unreconciled_prediction()
    # Un virement que la ligne de l'autre compte vient de retrouver dans ce relevé attend celle-ci : à score égal, il
    # passe avant une autre prévision du même montant
    if unrec_match and seen_on_other_accounts and not is_coming:
        waiting_q = db.query(Transaction).filter(
            Transaction.id.in_(seen_on_other_accounts), Transaction.reconciliation_date.is_(None),
            Transaction.from_account_id.isnot(None), Transaction.to_account_id.isnot(None),
            Transaction.date_operation >= target_dt - timedelta(days=tol.ALREADY_RECONCILED_BANK_LINE_DAYS),
            Transaction.date_operation <= target_dt + timedelta(days=tol.ALREADY_RECONCILED_BANK_LINE_DAYS),
            Transaction.amount >= abs_amount - epsilon, Transaction.amount <= abs_amount + epsilon)
        if acc_filter is not None:
            waiting_q = waiting_q.filter(acc_filter)
        waiting = [c for c in waiting_q.all() if c.id not in (taken_transfers or ())
                   and not purchase_not_transfer(db, c, bank_label) and not _split_by_undo(db, c)]
        found, score, collision = best_scored_tx(waiting, target_dt, bank_label, db=db)
        if found and min(100, score + 15) >= unrec_match.get("match_score", 0):
            return {"id": found.id, "description": found.description, "category": found.category, "type": found.type,
                    "already_reconciled": True, "is_mirror_transfer": True, "match_rule": "mirror_transfer",
                    "score_detail": score_detail(found, target_dt, bank_label, min(100, score + 15), db=db,
                                                 transfer_bonus=min(100, score + 15) - score),
                    "match_score": min(100, score + 15), "collision_detected": collision}
    recon_match = _find_already_reconciled()

    if unrec_match and recon_match:
        # Si les deux existent, comparer leurs scores de confiance respectifs. Presque à égalité, un virement dont l'autre compte
        # a déjà passé passe avant une autre prévision : cette ligne est son second côté
        both_known = recon_match.get("is_mirror_transfer") and db.query(Transaction.id).filter(
            Transaction.id == recon_match["id"], Transaction.from_account_id.isnot(None), Transaction.to_account_id.isnot(None)).first()
        if both_known and recon_match.get("match_score", 0) + 15 >= unrec_match.get("match_score", 0):
            return recon_match
        if unrec_match.get("match_score", 0) >= recon_match.get("match_score", 0):
            return unrec_match
        else:
            return recon_match
    elif unrec_match:
        return unrec_match
    elif recon_match:
        return recon_match

    # 2.C : Si aucun match exact en montant, tenter l'auto-liaison tolérante sur récurrence active
    deviant_match = _find_deviant_recurrence() if allow_deviant else None
    if deviant_match:
        return deviant_match

    # 2.B : Si aucun match libre, vérifier si c'est le pendant miroir d'un virement interne
    # (soit déjà apparié dans ce même lot dans matched_ids, soit déjà rapproché sur l'autre compte)
    start_mirror = tx_date - timedelta(days=tol.TRANSFER_DAYS)
    end_mirror = tx_date + timedelta(days=tol.TRANSFER_DAYS)
    base_mirror_query = db.query(Transaction).filter(
        Transaction.not_refused_cross_profile(),
        Transaction.date_operation >= start_mirror,
        Transaction.date_operation <= end_mirror,
        Transaction.amount >= abs_amount - epsilon,
        Transaction.amount <= abs_amount + epsilon,
        or_(
            Transaction.type == "transfer",
            and_(Transaction.from_account_id.isnot(None), Transaction.to_account_id.isnot(None))
        )
    )
    if acc_filter is not None:
        base_mirror_query = base_mirror_query.filter(acc_filter)

    if matched_ids:
        mirror_candidates = base_mirror_query.filter(
            or_(
                Transaction.id.in_(matched_ids),
                and_(Transaction.reconciliation_date.isnot(None), Transaction.is_skipped.isnot(True))
            )
        ).all()
    else:
        mirror_candidates = base_mirror_query.filter(
            Transaction.reconciliation_date.isnot(None), Transaction.is_skipped.isnot(True)
        ).all()

    # Comptes d'où vient un virement du même montant, déjà complet : cette ligne peut être le second côté d'un autre
    repeated_from: Set[int] = set()
    if mirror_candidates:
        accepted = [c for c in mirror_candidates if c.id not in (taken_transfers or ())
                    and _can_be_mirror_of(db, c, target_dt, target_csv_ids) and not purchase_not_transfer(db, c, bank_label)
                    and not _split_by_undo(db, c)]
        repeated_from = {acc for c in mirror_candidates if c not in accepted
                         for acc in (c.from_account_id, c.to_account_id) if acc and acc != account_id}
        mirror_candidates = accepted

    if mirror_candidates:
        mirror_match, mirror_score, mirror_collision = best_scored_tx(mirror_candidates, target_dt, bank_label, db=db, is_coming=is_coming)
        transfer_bonus = 0
        if mirror_match:
            # Bonus de confiance pour virement interne avéré entre deux comptes connus du profil
            if mirror_match.from_account_id and mirror_match.to_account_id:
                transfer_bonus = min(100, mirror_score + 15) - mirror_score
                mirror_score += transfer_bonus
        # Le miroir fait disparaître la ligne (déjà comptée) : 60 points comme toute autre liaison
        if mirror_match and mirror_score >= 60:
            return {
                "id": mirror_match.id,
                "description": mirror_match.description,
                "category": mirror_match.category,
                "type": mirror_match.type,
                "already_reconciled": True,
                "is_mirror_transfer": True,
                "match_rule": "mirror_transfer",
                "score_detail": score_detail(mirror_match, target_dt, bank_label, mirror_score, db=db,
                                             is_coming=is_coming, transfer_bonus=transfer_bonus),
                "match_score": mirror_score,
                "collision_detected": mirror_collision
            }

    # 3. Recherche d'un virement orphelin inter-comptes (Auto-linking). Jamais sur une simple annonce : relier les deux
    # comptes compterait tout de suite un mouvement qui n'est pas passé, et que la banque confirme parfois autrement
    if account_id and not is_coming:
        return _find_orphan_half(tol.TRANSFER_DAYS, repeated_from)

    return None


def _may_be_this_file_line(tx: Transaction, line_date: date, bank_label: Optional[str], file_period: Tuple[date, date]) -> bool:
    """Une opération déjà lue par la banque en ligne peut-elle être cette ligne d'un fichier, pas encore enregistrée ?
    Oui si le fichier couvre son jour : il contient alors sa ligne, et c'est celle-ci. Hors des jours du fichier, seule
    une ligne du même jour, ou voisine de trois jours et du même nom, est la même. Sinon c'est un autre achat du même
    montant, et le prendre pour « déjà connu » le ferait manquer au solde."""
    online = [l for l in (tx.csv_id, tx.mirror_csv_id) if l and str(l).startswith("woob_") and not str(l).startswith("woob_coming_")]
    if not online or not tx.date_operation or not line_date:
        return True
    if file_period[0] <= tx.date_operation <= file_period[1]:
        return True
    gap = abs((tx.date_operation - line_date).days)
    if gap == 0:
        return True
    from app.services.recurrence_detector import label_words
    return gap <= 3 and bool(label_words(tx.raw_description or tx.description) & label_words(bank_label))


def _file_period(csv_id: Optional[str], new_file_lines: Optional[Set[str]], period: Optional[Tuple[date, date]],
                 from_file: bool) -> Optional[Tuple[date, date]]:
    """Jours couverts par le fichier, pour une de ses lignes pas encore enregistrée ; None pour toute autre ligne."""
    if period is None:
        return None
    if csv_id:
        return period if csv_id in (new_file_lines or ()) else None
    return period if from_file else None


def _new_file_lines(db: Session, lines: List[Dict[str, Any]]) -> Set[str]:
    """Empreintes de fichier (`csv_…`) de ce relevé qu'aucune opération ne porte encore."""
    file_ids = {str(line["csv_id"]) for line in lines if str(line.get("csv_id") or "").startswith("csv_")}
    if not file_ids:
        return set()
    # (toutes les empreintes de fichier de la base, plutôt qu'une liste : un grand fichier dépasserait ce qu'une requête accepte)
    return file_ids - Transaction.carried_lines(db, Transaction.csv_id.like("csv%") | Transaction.mirror_csv_id.like("csv%"))


def _engine_fingerprint(csv_id: Optional[str], new_file_lines: Optional[Set[str]]) -> Optional[str]:
    """Empreinte donnée au moteur pour une ligne. Celle d'un fichier ne sert qu'à une ligne déjà enregistrée (deux
    lignes identiques gardent chacune leur opération) : sur une ligne nouvelle, elle cacherait les opérations déjà lues
    par la banque en ligne, et la revue les redonnerait à ajouter. La ligne garde son empreinte pour le reste (refus et
    liaisons faits à la main)."""
    return None if csv_id and csv_id in (new_file_lines or ()) else csv_id


def reserve_exact_amount_matches(
    db: Session,
    lines: List[Dict[str, Any]],
    results: List[Optional[Dict[str, Any]]],
    matched_ids: Set[int],
    account_id: Optional[int],
    is_coming: bool = False,
    excluded_by_csv: Optional[Dict[str, Set[int]]] = None,
    taken_transfers: Optional[Set[int]] = None,
    seen_on_other_accounts: Optional[Set[int]] = None,
    new_file_lines: Optional[Set[str]] = None,
    file_period: Optional[Tuple[date, date]] = None,
    from_file: bool = False
) -> None:
    """
    Sert d'abord les lignes dont le montant existe en base, sans la tolérance des montants fluctuants.
    Sinon, une ligne plus ancienne au montant voisin prend la prévision d'une autre (-10 € sur la prévision de 72 €),
    qui se rabat à son tour sur une autre prévision. Remplit `results` et `matched_ids` en place.
    """
    for i, line in enumerate(lines):
        if results[i] is not None or line.get("raw_amount") is None or not line.get("date_operation"):
            continue
        csv_id = line.get("csv_id")
        try:
            rec_info = check_reconciliation(
                db,
                date.fromisoformat(str(line["date_operation"])[:10]),
                float(line["raw_amount"]),
                matched_ids=set(matched_ids) | (excluded_by_csv or {}).get(csv_id, set()),
                account_id=account_id,
                is_coming=is_coming,
                bank_label=line.get("raw_description") or line.get("description"),
                csv_id=_engine_fingerprint(csv_id, new_file_lines),
                file_period=_file_period(csv_id, new_file_lines, file_period, from_file),
                allow_deviant=False,
                taken_transfers=taken_transfers,
                seen_on_other_accounts=seen_on_other_accounts
            )
        except Exception as err:
            logger.warning(f"[Reconciliation] Erreur sur la passe des montants exacts: {err}")
            continue
        if rec_info and rec_info.get("id"):
            results[i] = rec_info
            matched_ids.add(rec_info["id"])
            if taken_transfers is not None and not rec_info.get("already_reconciled"):
                taken_transfers.add(rec_info["id"])


def reserve_deviant_matches(
    db: Session,
    lines: List[Dict[str, Any]],
    results: List[Optional[Dict[str, Any]]],
    matched_ids: Set[int],
    account_id: Optional[int],
    is_coming: bool = False,
    excluded_by_csv: Optional[Dict[str, Set[int]]] = None,
    taken_transfers: Optional[Set[int]] = None,
    seen_on_other_accounts: Optional[Set[int]] = None,
    new_file_lines: Optional[Set[str]] = None,
    file_period: Optional[Tuple[date, date]] = None,
    from_file: bool = False
) -> None:
    """
    Après les montants exacts, attribue les prévisions de récurrence aux lignes dont le montant a changé, pour tout
    le relevé à la fois : quand deux lignes visent la même prévision, la plus proche en montant la garde et l'autre
    cherche ailleurs. Lues une à une dans l'ordre de la banque, quatre assurances d'un même créancier augmentées de
    quelques pour cent prenaient la première prévision libre (+48 %, -63 %). Remplit `results` et `matched_ids` en place.
    """
    def best_deviant(i: int) -> Optional[Dict[str, Any]]:
        line = lines[i]
        csv_id = line.get("csv_id")
        try:
            rec = check_reconciliation(
                db,
                date.fromisoformat(str(line["date_operation"])[:10]),
                float(line["raw_amount"]),
                matched_ids=set(matched_ids) | (excluded_by_csv or {}).get(csv_id, set()),
                account_id=account_id,
                is_coming=is_coming,
                bank_label=line.get("raw_description") or line.get("description"),
                csv_id=_engine_fingerprint(csv_id, new_file_lines),
                file_period=_file_period(csv_id, new_file_lines, file_period, from_file),
                taken_transfers=taken_transfers,
                seen_on_other_accounts=seen_on_other_accounts,
            )
        except Exception as err:
            logger.warning(f"[Reconciliation] Erreur sur la passe des montants changés: {err}")
            return None
        return rec if rec and rec.get("id") and rec.get("is_amount_deviant") else None

    pending = [
        i for i, line in enumerate(lines)
        if results[i] is None and line.get("raw_amount") is not None and line.get("date_operation")
    ]
    for _round in range(5):
        claims: Dict[int, List[Tuple[float, int, Dict[str, Any]]]] = {}
        for i in pending:
            rec = best_deviant(i)
            if rec:
                claims.setdefault(rec["id"], []).append((rec.get("amount_gap", 0.0), i, rec))
        pending = []
        for forecast_id, claimants in claims.items():
            claimants.sort(key=lambda claim: claim[0])
            _gap, i, rec = claimants[0]
            results[i] = rec
            matched_ids.add(forecast_id)
            pending += [j for _g, j, _r in claimants[1:]]
        if not pending:
            break


def matched_line_category(line: Dict[str, Any], match: Dict[str, Any]) -> Optional[str]:
    """Catégorie montrée dans le sas pour une ligne rapprochée : celle de l'opération en base, qui est gardée au
    pointage, sauf si l'utilisateur a choisi lui-même la catégorie de la ligne."""
    if line.get("smart_is_manual") and line.get("category"):
        return line["category"]
    return match.get("category") or line.get("category")


def _line_date(line: Dict[str, Any]) -> Optional[date]:
    raw = line.get("date_operation")
    if not raw:
        return None
    try:
        return date.fromisoformat(str(raw)[:10])
    except (ValueError, TypeError):
        return None


def _release_shared_transfers(db: Session, lines: List[Dict[str, Any]],
                              results: List[Optional[Dict[str, Any]]]) -> List[int]:
    """Un virement n'a qu'une ligne par compte. Quand plusieurs lignes d'un même relevé retrouvent le même virement
    déjà pointé, la plus proche le garde ; les autres sont rendues (indices) : ce sont d'autres virements."""
    by_transfer: Dict[int, List[int]] = {}
    # Une ligne de fichier arrive sans empreinte : sa place dans le relevé la distingue des autres
    line_key = lambda i: lines[i].get("csv_id") or i
    for i, res in enumerate(results):
        if res and res.get("already_reconciled"):
            by_transfer.setdefault(res["id"], []).append(i)
    released: List[int] = []
    for tx_id, holders in by_transfer.items():
        if len({line_key(i) for i in holders}) < 2:
            continue
        transfer = db.query(Transaction).filter(Transaction.id == tx_id).first()
        journal = _journal_bank_lines(db, tx_id)
        known = {csv for csv, _day in journal}

        def rank(i: int) -> tuple:
            res, line_dt = results[i], _line_date(lines[i])
            is_own_line = not res.get("is_mirror_transfer") or bool(known & bank_line_variants(lines[i].get("csv_id")))
            return (not is_own_line, _days_from_transfer(transfer, journal, line_dt) if line_dt else 0,
                    -(res.get("match_score") or 0))

        keeper = min(holders, key=rank)
        for i in holders:
            if (i != keeper and results[i].get("is_mirror_transfer")
                    and line_key(i) != line_key(keeper)):
                results[i] = None
                released.append(i)
    return released


# Empreinte de carte (visio, carburant, hôtel) : le débit réel suit l'annonce de quelques jours, jamais au-dessus d'elle
CARD_HOLD_DAYS = 15


def settle_card_holds(db: Session, lines: List[Dict[str, Any]], results: List[Optional[Dict[str, Any]]], matched_ids: Set[int],
                      account_id: int, announced_csv: Set[str], excluded_by_csv: Dict[str, Set[int]]) -> None:
    """La banque annonce 90 € (montant bloqué sur la carte), puis débite 67 € et retire son annonce : c'est le même
    achat. Le débit resté seul prend l'opération annoncée si son libellé est mot pour mot celui de l'annonce, si cette
    annonce n'est plus dans le relevé, et si aucun autre débit ni aucune autre annonce ne peut y prétendre."""
    same = lambda label: " ".join((label or "").upper().split())
    holds = [tx for tx in db.query(Transaction).filter(
        Transaction.from_account_id == account_id, Transaction.to_account_id.is_(None),
        Transaction.reconciliation_date.is_(None), Transaction.recurrence_id.is_(None),
        Transaction.csv_id.like("woob#_coming#_%", escape="#"),
        (Transaction.is_skipped == False) | (Transaction.is_skipped.is_(None)),
    ) if tx.id not in matched_ids and tx.csv_id not in announced_csv]
    claims: Dict[int, List[int]] = {}
    for i, line in enumerate(lines):
        line_dt, raw = _line_date(line), line.get("raw_amount")
        label = same(line.get("raw_description") or line.get("description"))
        if results[i] is not None or not line_dt or raw is None or float(raw) >= 0 or not label:
            continue
        fits = [tx for tx in holds if same(tx.raw_description) == label and abs(float(raw)) <= tx.amount
                and 0 <= (line_dt - tx.date_operation).days <= CARD_HOLD_DAYS
                and tx.id not in excluded_by_csv.get(line.get("csv_id"), set())]
        for tx in fits:
            claims.setdefault(tx.id, []).append(i)
    for tx in holds:
        takers = claims.get(tx.id, [])
        if len(takers) != 1 or sum(takers[0] in others for others in claims.values()) != 1:
            continue
        actual = abs(float(lines[takers[0]]["raw_amount"]))
        results[takers[0]] = {
            "id": tx.id, "description": tx.description, "category": tx.category, "type": tx.type, "already_reconciled": False,
            "is_amount_deviant": True, "original_forecast_amount": tx.amount, "actual_amount": actual,
            "amount_gap": (tx.amount - actual) / tx.amount, "match_rule": "card_hold", "match_score": 95, "collision_detected": False,
        }
        matched_ids.add(tx.id)


def match_statement_lines(
    db: Session,
    lines: List[Dict[str, Any]],
    account_id: Optional[int],
    matched_ids: Set[int],
    is_coming: bool = False,
    excluded_by_csv: Optional[Dict[str, Set[int]]] = None,
    forced_by_csv: Optional[Dict[str, int]] = None,
    require_account: bool = True,
    taken_transfers: Optional[Set[int]] = None,
    announced_csv: Optional[Set[str]] = None,
    from_file: bool = False
) -> List[Optional[Dict[str, Any]]]:
    """
    `from_file` : les lignes sans empreinte sont celles, nouvelles, d'un fichier de relevé.
    Rapproche les lignes d'un relevé (débits passés, ou annonces) d'un même compte avec la base, dans l'ordre :
      0. liaison imposée à la main (`forced_by_csv`) ;
      1. empreinte bancaire (la ligne est déjà en base) ;
      2. montant exact, servi d'abord à tout le relevé ;
      3. montant changé, arbitré sur tout le relevé ; un montant exact sans aucun mot commun avec la prévision ne
         passe qu'après : une ligne qui nomme la prévision la garde ;
      4. le reste du moteur (virements, déjà pointée hors empreinte…), ligne par ligne.
    `excluded_by_csv` : prévisions refusées à la main pour une ligne. `require_account` : sans compte local, seules
    les liaisons imposées valent (sas) ; sinon le moteur cherche sur tous les comptes (imports). `taken_transfers` :
    virements déjà retrouvés par d'autres lignes de ce compte, traitées avant celles-ci. `announced_csv` : annonces
    encore présentes dans ce relevé, qui permet de reconnaître une empreinte de carte soldée. Remplit `matched_ids`
    en place ; rend une correspondance (ou None) par ligne.
    """
    results: List[Optional[Dict[str, Any]]] = [None] * len(lines)
    # Premier relevé d'un profil vide : une correspondance est toujours une opération en base, il n'y en a aucune
    if db.query(Transaction.id).first() is None:
        return results
    excluded_by_csv = excluded_by_csv or {}
    # Le relevé passe compte par compte : ce qui est déjà pris et ne l'a pas été par ce compte vient des autres
    seen_elsewhere = set(matched_ids) - (taken_transfers or set())
    # Un virement n'a qu'une ligne par compte : celui qu'une ligne d'ici vient de prendre n'est plus libre pour une autre
    claimed = set(taken_transfers or ())
    new_file_lines = _new_file_lines(db, lines)
    file_period = None
    if new_file_lines or from_file:
        days = [d for d in map(_line_date, lines) if d]
        file_period = (min(days), max(days)) if days else None
    scope = {"taken_transfers": claimed, "seen_on_other_accounts": seen_elsewhere, "new_file_lines": new_file_lines,
             "file_period": file_period, "from_file": from_file}
    bank_label = lambda line: line.get("raw_description") or line.get("description")

    for i, line in enumerate(lines):
        csv_id = line.get("csv_id")
        if forced_by_csv and csv_id and csv_id in forced_by_csv:
            forced_db_id = forced_by_csv[csv_id]
            forced_tx = db.query(Transaction).filter(Transaction.id == forced_db_id).first()
            if forced_tx:
                results[i] = {
                    "id": forced_db_id,
                    "description": forced_tx.description,
                    "category": forced_tx.category,
                    "type": forced_tx.type,
                    "already_reconciled": bool(forced_tx.reconciliation_date),
                    "match_score": 100
                }
                matched_ids.add(forced_db_id)
                continue

        line_dt = _line_date(line)
        if (line_dt and line.get("raw_amount") is not None and (account_id or not require_account)
                and _engine_fingerprint(csv_id, new_file_lines)):
            try:
                rec_info = check_reconciliation(
                    db,
                    line_dt,
                    float(line["raw_amount"]),
                    matched_ids=set(matched_ids) | excluded_by_csv.get(csv_id, set()),
                    account_id=account_id,
                    is_coming=is_coming,
                    bank_label=bank_label(line),
                    csv_id=csv_id,
                    exact_only=True
                )
            except Exception as err:
                logger.warning(f"[Reconciliation] Erreur sur la passe des empreintes: {err}")
                continue
            if rec_info and rec_info.get("id"):
                results[i] = rec_info
                matched_ids.add(rec_info["id"])

    if require_account and not account_id:
        return results

    reserve_exact_amount_matches(db, lines, results, matched_ids, account_id, is_coming=is_coming,
                                 excluded_by_csv=excluded_by_csv, **scope)
    # Montant exact sans aucun mot commun (« PRLV TELEPHONE ONDO » à 40 € face à « Assurance Habitation » à 40 €) :
    # il rend la main le temps que les lignes au montant changé, qui nomment leur prévision, soient servies. Il la
    # reprend ensuite si personne ne l'a prise (un libellé bancaire sans nom reste lié)
    textless = [i for i, r in enumerate(results)
                if r and r.get("match_rule") == "exact_amount" and not (r.get("score_detail") or {}).get("text")]
    for i in textless:
        matched_ids.discard(results[i]["id"])
        claimed.discard(results[i]["id"])
        results[i] = None
    reserve_deviant_matches(db, lines, results, matched_ids, account_id, is_coming=is_coming,
                            excluded_by_csv=excluded_by_csv, **scope)
    if textless:
        # Seules les lignes qui ont rendu la main repassent, pour qu'aucune autre ne leur prenne la place
        retry = [i for i in textless if results[i] is None]
        retry_results: List[Optional[Dict[str, Any]]] = [None] * len(retry)
        reserve_exact_amount_matches(db, [lines[i] for i in retry], retry_results, matched_ids, account_id,
                                     is_coming=is_coming, excluded_by_csv=excluded_by_csv, **scope)
        for i, res in zip(retry, retry_results):
            results[i] = res

    def match_rest(indexes, taken: Set[int]) -> None:
        for i in indexes:
            line = lines[i]
            line_dt = _line_date(line)
            if results[i] is not None or not line_dt or line.get("raw_amount") is None:
                continue
            csv_id = line.get("csv_id")
            try:
                rec_info = check_reconciliation(
                    db,
                    line_dt,
                    float(line["raw_amount"]),
                    matched_ids=set(matched_ids) | excluded_by_csv.get(csv_id, set()),
                    account_id=account_id,
                    is_coming=is_coming,
                    bank_label=bank_label(line),
                    csv_id=_engine_fingerprint(csv_id, new_file_lines),
                    file_period=_file_period(csv_id, new_file_lines, file_period, from_file),
                    exact_only=False,
                    taken_transfers=taken | {r["id"] for r in results if r and not r.get("already_reconciled")},
                    seen_on_other_accounts=seen_elsewhere
                )
            except Exception as err:
                logger.warning(f"[Reconciliation] Erreur sur la passe générale: {err}")
                continue
            if rec_info and rec_info.get("id"):
                results[i] = rec_info
                matched_ids.add(rec_info["id"])

    match_rest(range(len(lines)), taken_transfers or set())
    if not account_id:
        return results
    if announced_csv is not None and not is_coming:
        settle_card_holds(db, lines, results, matched_ids, account_id, announced_csv, excluded_by_csv)
    # Chaque tour donne au moins un virement à sa ligne ; les lignes rendues cherchent parmi ceux qui restent
    for _round in range(len(lines)):
        released = _release_shared_transfers(db, lines, results)
        if not released:
            break
        match_rest(released, (taken_transfers or set()) | {r["id"] for r in results if r and r.get("already_reconciled")})
    return results
