"""
OmniBank-Local — Smart Label : Pipeline de résolution unitaire et par lot.
Orchestre les 4 étages de résolution :
1. Base de règles déterministes (BankLabelMapping)
2. Historique des transactions réelles (Fuzzy matching avec détection d'ambiguïté)
3. Fallback IA locale Ollama groupé par lot (Batch Prompting)
4. Filet de sécurité déterministe (Catégories fourre-tout)
"""

import logging
from collections import Counter
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models import BankLabelMapping, Category, Transaction
from .ai_guard import validate_ai_suggested_name
from .bank_movements import is_cash_withdrawal, withdrawal_names
from .categories import (
    count_real_categories,
    is_fallback_category,
    looks_like_income_category,
    match_category_from_text,
    resolve_fallback_category,
    keyword_before_ai,
    starter_match,
    strong_category_for,
)
from .gateway import gateway_of_label
from .learning import get_user_habit_descriptions
from .operation_names import carried_labels, AMOUNT_FACTOR, known_names, proposed_name
from .matcher import _compute_match_score, _compute_match_score_precomputed
from .places import place_words
from .normalization import (
    _GENERIC_TOKENS,
    _tokenize,
    is_multi_category_merchant,
    display_name_from_label,
    is_probable_income_label,
    normalize_raw_label,
)

logger = logging.getLogger(__name__)

# Profil qui démarre : moins de vraies catégories que cela (hors fourre-tout). L'IA peut alors en créer davantage par
# lot, sinon tout un premier relevé finit dans « Dépenses diverses ».
STARTING_PROFILE_MAX_CATEGORIES = 8
STARTING_PROFILE_NEW_CATEGORIES_PER_BATCH = 15
# Confiance d'un résultat qu'on ne doit pas tenir pour sûr (sous le seuil d'auto-validation, 70 au plus bas)
_REVIEW_CONFIDENCE = 0.5
# Catégorie de départ trouvée par mots-clés, sans IA : à vérifier (sous le seuil par défaut de 85), sauf familles fiables
_STARTER_CONFIDENCE = 0.8
# Mot-clé sans ambiguïté (« DAC » = pompe à carburant) : tenu pour sûr
_STRONG_CONFIDENCE = 0.9


def _ai_enabled(db: Session) -> bool:
    try:
        from app.services.chat.ollama_client import get_ollama_config
        cfg = get_ollama_config(db)
        return bool(cfg and cfg.get("enabled") and cfg.get("url") and cfg.get("model"))
    except Exception:
        return False


def is_category_compatible_with_tx_type(cat_type: Optional[str], tx_type: Optional[str]) -> bool:
    """
    Vérifie la compatibilité stricte entre le type d'une catégorie et le sens réel du flux de transaction.
    - Une recette (income) ne peut recevoir qu'une catégorie 'income'.
    - Une dépense (expense_var, expense_fixed) ne peut JAMAIS recevoir une catégorie 'income'.
    - Un virement (transfer) ne peut recevoir qu'une catégorie 'transfer'.
    """
    if not tx_type or not cat_type:
        return True
    if tx_type == "income":
        return cat_type == "income"
    if tx_type in ("expense_var", "expense_fixed", "expense"):
        return cat_type in ("expense_var", "expense_fixed", "expense")
    if tx_type == "transfer":
        return cat_type == "transfer"
    return True


def resolve_smart_label(
    db: Session,
    raw_label: str,
    use_ai_fallback: bool = False,
    auto_fallback_category: bool = False,
    tx_type: Optional[str] = None
) -> Dict[str, Any]:
    """
    Résout un libellé bancaire brut via le pipeline :
    1. Exceptions de l'utilisateur (libellé ignoré, enseigne à plusieurs catégories), puis nom et catégorie des
       opérations de même libellé, puis anciennes règles pour les libellés qu'aucune opération ne porte
    2. Détection marchand caméléon natif (nom propre sans catégorie figée)
    3. Fuzzy match sur l'historique des transactions réelles avec détection d'ambiguïté (>= 75% confiance)
    4. Étage 3 (Optionnel) : Fallback IA local Ollama groupé par lot
    5. Sans correspondance (fallback brut)
    """
    if not raw_label or not str(raw_label).strip():
        return {
            "description": "",
            "category": None,
            "source": "none",
            "confidence": 0.0,
            "mapping_id": None,
            "is_manual": False,
            "is_multi_category": False
        }

    raw_str = str(raw_label).strip()
    # PayPal & co : même traitement que par lot (exclusions respectées, ni règle ni historique ni IA)
    if gateway_of_label(raw_str):
        return resolve_smart_labels_batch(
            db, [raw_str], use_ai_fallback=False, tx_types={raw_str: tx_type} if tx_type else None,
            auto_fallback_category=auto_fallback_category,
        )[raw_str]
    pattern = normalize_raw_label(raw_str)
    cat_type_map = {c.name: c.type for c in db.query(Category).all() if c.name}
    places = place_words(db)

    # ---------------------------------------------------------
    # NIVEAU 1 : Base de règles (BankLabelMapping)
    # ---------------------------------------------------------
    # 1.1 Match exact sur raw_pattern
    p_tokens = _tokenize(pattern)
    p_sig = p_tokens - _GENERIC_TOKENS
    exceptions = []
    for rule in db.query(BankLabelMapping).filter(
            (BankLabelMapping.is_ignored == True) | (BankLabelMapping.is_multi_category == True)).all():  # noqa: E712
        r_clean = normalize_raw_label(rule.raw_pattern)
        r_tokens = _tokenize(r_clean)
        exceptions.append((rule, r_clean, r_tokens, r_tokens - _GENERIC_TOKENS))
    known = None
    if not _matches_exception(pattern, p_tokens, p_sig, exceptions, places):
        known = _name_from_operations(db, raw_str, pattern, p_tokens, p_sig, tx_type, None, cat_type_map, places)
    if known and not known["category"] and (use_ai_fallback or auto_fallback_category):
        return resolve_smart_labels_batch(
            db, [raw_str], use_ai_fallback=use_ai_fallback, tx_types={raw_str: tx_type} if tx_type else None,
            auto_fallback_category=auto_fallback_category,
        )[raw_str]
    exact_rule = db.query(BankLabelMapping).filter(BankLabelMapping.raw_pattern == pattern).first()
    is_cash = is_cash_withdrawal(raw_str, tx_type)
    if known and known["match_score"] >= 1.0 and not (is_cash and known.get("is_provisional")):
        return _backed_by_rule(known, exact_rule)
    named = carried_labels(db, tx_type)
    if exact_rule and not _still_useful(exact_rule, named):
        exact_rule = None

    if exact_rule:
        if exact_rule.is_ignored:
            return {
                "description": raw_str,
                "category": None,
                "source": "ignored",
                "confidence": 0.0,
                "mapping_id": exact_rule.id,
                "is_manual": bool(exact_rule.is_manual),
                "is_multi_category": False
            }

        # Marchand multi-catégories configuré explicitement ou marchand caméléon sans catégorie manuelle
        if exact_rule.is_multi_category or (not exact_rule.is_manual and is_multi_category_merchant(pattern) and not exact_rule.category):
            cat_match = match_category_from_text(db, raw_str, tx_type=tx_type)
            if not cat_match and pattern != raw_str:
                cat_match = match_category_from_text(db, pattern, tx_type=tx_type)

            if cat_match:
                cat_name, conf, src_type = cat_match
                return {
                    "description": exact_rule.clean_description or pattern.title(),
                    "category": cat_name,
                    "source": src_type,
                    "confidence": conf,
                    "mapping_id": exact_rule.id,
                    "is_manual": bool(exact_rule.is_manual),
                    "is_multi_category": True
                }

            if use_ai_fallback:
                batch_res = resolve_smart_labels_batch(
                    db,
                    [raw_str],
                    use_ai_fallback=True,
                    tx_types={raw_str: tx_type} if tx_type else None,
                    auto_fallback_category=auto_fallback_category
                )
                if raw_str in batch_res and batch_res[raw_str].get("category"):
                    res = batch_res[raw_str]
                    res["description"] = exact_rule.clean_description or res.get("description")
                    return res

            return {
                "description": exact_rule.clean_description or pattern.title(),
                "category": None,
                "source": "multi_category",
                "confidence": 1.0,
                "mapping_id": exact_rule.id,
                "is_manual": bool(exact_rule.is_manual),
                "is_multi_category": True
            }

        # Règle manuelle sanctuarisée
        rule_cat = exact_rule.category
        if rule_cat and tx_type and not is_category_compatible_with_tx_type(cat_type_map.get(rule_cat), tx_type):
            logger.warning(f"[SmartLabel] Règle #{exact_rule.id} ignorée pour catégorie '{rule_cat}' incompatible avec tx_type='{tx_type}'")
            rule_cat = None

        if exact_rule.is_manual:
            if not rule_cat and tx_type:
                cat_match = match_category_from_text(db, raw_str, tx_type=tx_type)
                rule_cat = cat_match[0] if cat_match else None
            return {
                "description": exact_rule.clean_description or raw_str,
                "category": rule_cat,
                "source": "rule",
                "confidence": 1.0,
                "mapping_id": exact_rule.id,
                "is_manual": True,
                "is_multi_category": False
            }

        # Règle auto-apprise : apprentissage progressif (seuil N >= 2)
        match_count = exact_rule.match_count or 1
        is_provisional = match_count < 2
        confidence = 0.60 if is_provisional else 1.0
        if not rule_cat and tx_type:
            cat_match = match_category_from_text(db, raw_str, tx_type=tx_type)
            rule_cat = cat_match[0] if cat_match else None
        return {
            "description": exact_rule.clean_description or raw_str,
            "category": rule_cat,
            "source": "rule",
            "confidence": confidence,
            "mapping_id": exact_rule.id,
            "is_manual": False,
            "is_provisional": is_provisional,
            "is_multi_category": False
        }

    # Retrait d'espèces : même traitement que par lot
    if is_cash:
        return resolve_smart_labels_batch(
            db, [raw_str], use_ai_fallback=False, tx_types={raw_str: tx_type} if tx_type else None,
            auto_fallback_category=auto_fallback_category,
        )[raw_str]

    # 1.2 Match partiel sur l'ensemble des règles
    all_rules = [r for r in db.query(BankLabelMapping).all() if _still_useful(r, named)]
    best_rule = None
    best_rule_score = 0.0

    for rule in all_rules:
        score = _compute_match_score(pattern, rule.raw_pattern, places)
        if score > best_rule_score:
            best_rule_score = score
            best_rule = rule

    if known and known["match_score"] >= round(best_rule_score, 2):
        return known

    if best_rule and best_rule_score >= 0.75:
        if best_rule.is_ignored:
            return {
                "description": raw_str,
                "category": None,
                "source": "ignored",
                "confidence": 0.0,
                "mapping_id": best_rule.id,
                "is_manual": bool(best_rule.is_manual),
                "is_multi_category": False
            }

        if best_rule.is_multi_category or (not best_rule.is_manual and is_multi_category_merchant(pattern) and not best_rule.category):
            cat_match = match_category_from_text(db, raw_str, tx_type=tx_type)
            if not cat_match and pattern != raw_str:
                cat_match = match_category_from_text(db, pattern, tx_type=tx_type)

            if cat_match:
                cat_name, conf, src_type = cat_match
                return {
                    "description": best_rule.clean_description or pattern.title(),
                    "category": cat_name,
                    "source": src_type,
                    "confidence": conf,
                    "mapping_id": best_rule.id,
                    "is_manual": bool(best_rule.is_manual),
                    "is_multi_category": True
                }

            if use_ai_fallback:
                batch_res = resolve_smart_labels_batch(
                    db,
                    [raw_str],
                    use_ai_fallback=True,
                    tx_types={raw_str: tx_type} if tx_type else None,
                    auto_fallback_category=auto_fallback_category
                )
                if raw_str in batch_res and batch_res[raw_str].get("category"):
                    res = batch_res[raw_str]
                    res["description"] = best_rule.clean_description or res.get("description")
                    return res

            return {
                "description": best_rule.clean_description or pattern.title(),
                "category": None,
                "source": "multi_category",
                "confidence": round(best_rule_score, 2),
                "mapping_id": best_rule.id,
                "is_manual": bool(best_rule.is_manual),
                "is_multi_category": True
            }

        rule_cat = best_rule.category
        if rule_cat and tx_type and not is_category_compatible_with_tx_type(cat_type_map.get(rule_cat), tx_type):
            logger.warning(f"[SmartLabel] Règle #{best_rule.id} (match partiel) ignorée pour catégorie '{rule_cat}' incompatible avec tx_type='{tx_type}'")
            rule_cat = None

        if best_rule.is_manual:
            if not rule_cat and tx_type:
                cat_match = match_category_from_text(db, raw_str, tx_type=tx_type)
                rule_cat = cat_match[0] if cat_match else None
            return {
                "description": best_rule.clean_description or raw_str,
                "category": rule_cat,
                "source": "rule",
                "confidence": round(best_rule_score, 2),
                "mapping_id": best_rule.id,
                "is_manual": True,
                "is_multi_category": False
            }

        match_count = best_rule.match_count or 1
        is_provisional = match_count < 2
        confidence = min(0.60, round(best_rule_score, 2)) if is_provisional else round(best_rule_score, 2)
        if not rule_cat and tx_type:
            cat_match = match_category_from_text(db, raw_str, tx_type=tx_type)
            rule_cat = cat_match[0] if cat_match else None
        return {
            "description": best_rule.clean_description or raw_str,
            "category": rule_cat,
            "source": "rule",
            "confidence": confidence,
            "mapping_id": best_rule.id,
            "is_manual": False,
            "is_provisional": is_provisional,
            "is_multi_category": False
        }

    # ---------------------------------------------------------
    # NIVEAU 1.5 : Marchand caméléon natif sans règle enregistrée
    # ---------------------------------------------------------
    if is_multi_category_merchant(pattern):
        cat_match = match_category_from_text(db, raw_str, tx_type=tx_type)
        if not cat_match and pattern != raw_str:
            cat_match = match_category_from_text(db, pattern, tx_type=tx_type)

        if cat_match:
            cat_name, conf, src_type = cat_match
            return {
                "description": pattern.title(),
                "category": cat_name,
                "source": src_type,
                "confidence": conf,
                "mapping_id": None,
                "is_manual": False,
                "is_multi_category": True
            }

        if use_ai_fallback:
            batch_res = resolve_smart_labels_batch(
                db,
                [raw_str],
                use_ai_fallback=True,
                tx_types={raw_str: tx_type} if tx_type else None,
                auto_fallback_category=auto_fallback_category
            )
            if raw_str in batch_res and batch_res[raw_str].get("category"):
                return batch_res[raw_str]

        return {
            "description": pattern.title(),
            "category": None,
            "source": "multi_category",
            "confidence": 1.0,
            "mapping_id": None,
            "is_manual": False,
            "is_multi_category": True
        }

    # ---------------------------------------------------------
    # NIVEAU 2 : Fuzzy Matching sur l'historique des transactions (dépenses variables / recettes uniquement)
    # ---------------------------------------------------------
    cat_type_map = {c.name: c.type for c in db.query(Category).all() if c.name}

    # Récupérer les couples récents distincts (sur raw_description ou description)
    distinct_lbl_expr = func.coalesce(Transaction.raw_description, Transaction.description)
    subquery = db.query(
        distinct_lbl_expr.label('distinct_lbl'),
        Transaction.category,
        func.max(Transaction.date_operation).label('max_date')
    ).filter(
        Transaction.description.isnot(None),
        Transaction.description != ''
    ).group_by(distinct_lbl_expr, Transaction.category).subquery()

    all_recent_txs = db.query(Transaction).join(
        subquery,
        (distinct_lbl_expr == subquery.c.distinct_lbl) &
        (Transaction.date_operation == subquery.c.max_date)
    ).order_by(Transaction.date_operation.desc()).all()

    # Ne conserver que les transactions variables ou revenus (jamais de dépenses fixes récurrentes pour du ponctuel)
    # et STRICTEMENT compatibles avec la direction tx_type (pas de catégorie recette pour une dépense)
    # Une opération encore à vérifier n'apprend rien : sa catégorie de repli ne doit pas se propager à 100 % de confiance
    recent_txs = [
        tx for tx in all_recent_txs
        if not tx.needs_review and not is_cash_withdrawal(tx.raw_description, tx.type)
        and tx.category
        and is_category_compatible_with_tx_type(cat_type_map.get(tx.category), tx_type)
        and (cat_type_map.get(tx.category) != 'transfer' if tx_type != 'transfer' else True)
        and (cat_type_map.get(tx.category) != 'expense_fixed' if tx_type == 'expense_var' else True)
    ]

    candidate_matches: List[Tuple[Transaction, float]] = []

    for tx in recent_txs:
        score_desc = _compute_match_score(pattern, tx.description, places)
        score_raw = 0.0
        if tx.raw_description:
            raw_norm = normalize_raw_label(tx.raw_description)
            score_raw = _compute_match_score(pattern, raw_norm or tx.raw_description, places)
        score = max(score_desc, score_raw)
        if score >= 0.75:
            candidate_matches.append((tx, score))

    is_history_ambiguous = False
    if candidate_matches:
        candidate_matches.sort(key=lambda x: x[1], reverse=True)
        best_tx, best_tx_score = candidate_matches[0]

        # Détection d'ambiguïté si multiples catégories distinctes sont associées à ce motif
        categories_with_matches = [tx.category for tx, _ in candidate_matches if tx.category]
        if len(set(categories_with_matches)) >= 2:
            cat_counts = Counter(categories_with_matches)
            top_cat_count = cat_counts.most_common(1)[0][1]
            total_cats = len(categories_with_matches)
            # S'il n'y a pas de catégorie dominante (>= 75% de consensus), considérer comme ambigu
            if (top_cat_count / total_cats) < 0.75:
                logger.info(f"[SmartLabel] Ambiguïté historique détectée pour '{pattern}' ({dict(cat_counts)}) -> Tentative de résolution sémantique/IA")
                is_history_ambiguous = True

        if not is_history_ambiguous:
            return {
                "description": proposed_name(db, best_tx.description, pattern, bool(best_tx.recurrence_id)),
                "category": best_tx.category,
                "source": "history",
                "confidence": min(1.0, round(best_tx_score, 2)),
                "mapping_id": None,
                "is_manual": False,
                "is_multi_category": False
            }

    # ---------------------------------------------------------
    # NIVEAU 2.5 : Correspondance sémantique directe avec les catégories actives SQLite
    # ---------------------------------------------------------
    cat_match = match_category_from_text(db, raw_str, tx_type=tx_type)
    if not cat_match and pattern != raw_str:
        cat_match = match_category_from_text(db, pattern, tx_type=tx_type)

    if cat_match:
        cat_name, conf, src_type = cat_match
        clean_desc = normalize_raw_label(raw_str).title() if pattern else raw_str
        return {
            "description": clean_desc if clean_desc and len(clean_desc) >= 2 else raw_str,
            "category": cat_name,
            "source": src_type,
            "confidence": conf,
            "mapping_id": None,
            "is_manual": False,
            "is_multi_category": False
        }

    # ---------------------------------------------------------
    # NIVEAU 3 : Aucun match mathématique -> Étage 3 IA ou fallback brut
    # ---------------------------------------------------------
    if use_ai_fallback or auto_fallback_category:
        batch_res = resolve_smart_labels_batch(
            db,
            [raw_str],
            use_ai_fallback=use_ai_fallback,
            tx_types={raw_str: tx_type} if tx_type else None,
            auto_fallback_category=auto_fallback_category
        )
        if raw_str in batch_res:
            return batch_res[raw_str]

    return {
        "description": raw_str,
        "category": None,
        "source": "ambiguous" if is_history_ambiguous else "none",
        "confidence": 0.0,
        "mapping_id": None,
        "is_manual": False,
        "is_multi_category": False
    }


def _matches_exception(pattern, p_tokens, p_sig, exceptions, places) -> bool:
    """Le libellé tombe sous une exception de l'utilisateur (libellé ignoré, ou enseigne à plusieurs catégories)."""
    return any(_compute_match_score_precomputed(pattern, p_tokens, p_sig, clean, tokens, sig, places) >= 0.75
               for _rule, clean, tokens, sig in exceptions)


def _backed_by_rule(known, rule) -> Dict[str, Any]:
    """Un nom vu une seule fois est sûr si l'ancienne règle du même libellé disait déjà la même chose."""
    if known.get("is_provisional") and rule and (rule.is_manual or (rule.match_count or 1) >= 2) \
            and rule.category == known["category"] and (rule.clean_description or "").startswith(known["description"]):
        return {**known, "confidence": 1.0, "is_provisional": False}
    return known


def _still_useful(rule, named) -> bool:
    """Une ancienne règle ne sert plus dès qu'une opération porte son libellé ; une exception sert toujours."""
    return bool(rule.is_ignored or rule.is_multi_category or rule.raw_pattern not in named)


def _name_from_operations(db, raw_str, pattern, p_tokens, p_sig, tx_type, amount, cat_type_map,
                          places) -> Optional[Dict[str, Any]]:
    """Nom et catégorie repris des opérations de même libellé, ou d'un libellé très proche (voir operation_names)."""
    best, best_score = None, 0.0
    cash = is_cash_withdrawal(raw_str, tx_type)
    for k in known_names(db):
        if k.cash != cash:  # la ville d'un distributeur n'est pas un commerçant, ni l'inverse
            continue
        if tx_type and k.income is not None and k.income != (tx_type == "income"):
            continue
        score = _compute_match_score_precomputed(pattern, p_tokens, p_sig, k.pattern, k.tokens, k.sig, places)
        if k.income is None and score < 1.0:
            continue
        if score > best_score and (k.fits(amount) or (k.merchant and score >= 1.0)):
            best, best_score = k, score
    if best is None or best_score < 0.75:
        return None
    if best.income is None:
        return {"description": best.name, "category": None, "source": "rule", "confidence": 1.0, "match_score": 1.0, "mapping_id": None,
                "is_manual": False, "is_multi_category": False, "smart_known_name": True, "operation_ids": best.operation_ids[:3]}
    category = best.category
    if category and not is_category_compatible_with_tx_type(cat_type_map.get(category), tx_type):
        category = None
    if not category:
        found = match_category_from_text(db, raw_str, tx_type=tx_type) or match_category_from_text(db, pattern, tx_type=tx_type)
        category = found[0] if found else None
    # Vu une seule fois : sûr seulement si le libellé est le même et que l'utilisateur a validé l'opération
    sure = (len(best.operation_ids) >= 2 or (best_score >= 1.0 and best.trusted)) and (
        best.category_sure or category != best.category)
    return {
        "description": best.name if best.fits(amount) else best.merchant,
        "category": category,
        "source": "history" if category else "ambiguous",
        "match_score": round(best_score, 2),
        "confidence": min(1.0 if sure else 0.60, round(best_score, 2)),
        "is_provisional": not sure,
        "mapping_id": None,
        "is_manual": False,
        "is_multi_category": not category and is_multi_category_merchant(pattern),
        "smart_known_name": True,
        "operation_ids": best.operation_ids[:3],
    }


def _amount_fits(amount: float, seen: Optional[Tuple[float, float]]) -> bool:
    """Montant du même ordre que ceux déjà vus sous ce nom (moins de AMOUNT_FACTOR fois d'écart)."""
    if not seen or seen[1] <= 0:
        return True
    low, high = seen
    amount = abs(amount)
    return low / AMOUNT_FACTOR <= amount <= high * AMOUNT_FACTOR


def _ignored_by_rule(pattern, p_tokens, p_sig, rule_by_pattern, rule_data, places) -> bool:
    """Le libellé tombe sous une règle d'exclusion (exacte, ou partielle comme l'étape 2 de la résolution)."""
    exact = rule_by_pattern.get(pattern)
    if exact is not None:
        return bool(exact.is_ignored)
    best, best_score = None, 0.0
    for r, r_clean, r_tokens, r_sig in rule_data:
        score = _compute_match_score_precomputed(pattern, p_tokens, p_sig, r_clean, r_tokens, r_sig, places)
        if score > best_score:
            best, best_score = r, score
    return bool(best and best_score >= 0.75 and best.is_ignored)


def resolve_smart_labels_batch(
    db: Session,
    raw_labels: List[str],
    use_ai_fallback: bool = False,
    include_user_habits: bool = True,
    tx_types: Optional[Dict[str, str]] = None,
    auto_fallback_category: bool = False,
    amounts: Optional[Dict[str, float]] = None
) -> Dict[str, Dict[str, Any]]:
    """
    Résolution groupée ultra-performante pour un lot de libellés bancaires.
    amounts (libellé -> montant) : l'historique ne prête pas un nom vu pour un montant sans rapport.
    Pré-charge les règles et l'historique en mémoire pour un traitement O(N).
    Si use_ai_fallback=True et Ollama est actif, transmet les libellés inconnus en 1 seule requête groupée.
    Si auto_fallback_category=True, applique le filet de sécurité déterministe ('Dépenses diverses' / 'Revenus divers')
    pour toute opération restant sans catégorie.
    """
    if not raw_labels:
        return {}

    cat_type_map = {c.name: c.type for c in db.query(Category).all() if c.name}
    places = place_words(db)

    # Pré-charger toutes les règles existantes
    all_rules = db.query(BankLabelMapping).all()
    rule_by_pattern = {r.raw_pattern: r for r in all_rules}

    # Pré-charger l'historique des descriptions et catégories distinctes (sur raw_description ou description)
    distinct_lbl_expr = func.coalesce(Transaction.raw_description, Transaction.description)
    subquery = db.query(
        distinct_lbl_expr.label('distinct_lbl'),
        Transaction.category,
        func.max(Transaction.date_operation).label('max_date')
    ).filter(
        Transaction.description.isnot(None),
        Transaction.description != ''
    ).group_by(distinct_lbl_expr, Transaction.category).subquery()

    all_recent_txs = db.query(Transaction).join(
        subquery,
        (distinct_lbl_expr == subquery.c.distinct_lbl) &
        (Transaction.date_operation == subquery.c.max_date)
    ).order_by(Transaction.date_operation.desc()).all()

    # Filtrer pour n'inclure que les transactions variables / recettes
    # Une opération encore à vérifier n'apprend rien : sa catégorie de repli ne doit pas se propager à 100 % de confiance
    recent_txs = [
        tx for tx in all_recent_txs
        if not tx.needs_review and not is_cash_withdrawal(tx.raw_description, tx.type)
        and (not tx.category or cat_type_map.get(tx.category) not in ('expense_fixed', 'transfer'))
    ]

    # Pré-calculer les tokens et chaînes nettoyées des règles (une seule fois pour tout le lot)
    rule_data = []
    for r in all_rules:
        r_clean = normalize_raw_label(r.raw_pattern)
        r_tokens = _tokenize(r_clean)
        r_sig = r_tokens - _GENERIC_TOKENS
        rule_data.append((r, r_clean, r_tokens, r_sig))

    exceptions = [d for d in rule_data if d[0].is_ignored or d[0].is_multi_category]
    named_by_type = {t: carried_labels(db, t) for t in {None, *(tx_types or {}).values()}}

    # Pré-calculer les tokens et chaînes nettoyées des transactions candidates (une seule fois pour tout le lot)
    cand_data = []
    for tx in recent_txs:
        c_clean = normalize_raw_label(tx.description)
        c_tokens = _tokenize(c_clean)
        c_sig = c_tokens - _GENERIC_TOKENS

        raw_clean = normalize_raw_label(tx.raw_description) if tx.raw_description else None
        raw_tokens = _tokenize(raw_clean) if raw_clean else set()
        raw_sig = raw_tokens - _GENERIC_TOKENS if raw_clean else set()

        cand_data.append((tx, c_clean, c_tokens, c_sig, raw_clean, raw_tokens, raw_sig, cat_type_map.get(tx.category)))

    # Montants déjà vus sous chaque nom : un abonnement iCloud à 0,99 € ne nomme pas un virement de 250 €
    amount_ranges: Dict[str, Tuple[float, float]] = {}
    if amounts:
        for desc, low, high in db.query(
            Transaction.description, func.min(func.abs(Transaction.amount)), func.max(func.abs(Transaction.amount))
        ).filter(Transaction.description.isnot(None)).group_by(Transaction.description).all():
            if low is not None and high is not None:
                amount_ranges[desc] = (float(low), float(high))

    results: Dict[str, Dict[str, Any]] = {}

    # Mode hybride : IA activée (passage immédiat ou en arrière-plan), les familles de mots-clés fiables passent avant
    # elle ; on réutilise alors la catégorie de l'utilisateur du même nom
    hybrid_keywords = None
    if _ai_enabled(db):
        hybrid_keywords = {name.lower(): name for (name,) in db.query(Category.name).filter(
            (Category.is_closed == False) | (Category.is_closed == None)).all() if name}  # noqa: E711, E712

    cash = None  # nom et catégorie des retraits, lus une fois pour tout le lot
    for raw in raw_labels:
        if not raw or not str(raw).strip():
            continue
        raw_str = str(raw).strip()
        pattern = normalize_raw_label(raw_str)
        p_tokens = _tokenize(pattern)
        p_sig = p_tokens - _GENERIC_TOKENS

        # 0. Passerelle de paiement seule (« PayPal Europe S.a.r.l. ») : ni règle, ni historique, ni IA ne savent qui
        # a été payé. La ligne prend le repli, puis name_gateway_lines la nomme d'après son montant et sa date.
        # Une règle d'exclusion (« ignorer PayPal ») reste respectée : elle ne nomme personne.
        if gateway_of_label(raw_str) and not _ignored_by_rule(pattern, p_tokens, p_sig, rule_by_pattern, rule_data, places):
            results[raw_str] = {
                "description": raw_str,
                "category": None,
                "source": "none",
                "confidence": 0.0,
                "mapping_id": None,
                "smart_is_gateway": True,
            }
            continue

        # 1. Opérations déjà nommées, puis anciennes règles pour les libellés qu'aucune opération ne porte
        flow = tx_types.get(raw_str) if tx_types else None
        raw_amount = amounts.get(raw_str) if amounts else None
        known = None
        if not _matches_exception(pattern, p_tokens, p_sig, exceptions, places):
            known = _name_from_operations(db, raw_str, pattern, p_tokens, p_sig, flow, raw_amount, cat_type_map, places)
        is_cash = is_cash_withdrawal(raw_str, flow)
        if known and known["match_score"] >= 1.0 and not (is_cash and known.get("is_provisional")):
            results[raw_str] = _backed_by_rule(known, rule_by_pattern.get(pattern))
            continue

        named = named_by_type[flow]
        if pattern in rule_by_pattern and _still_useful(rule_by_pattern[pattern], named):
            r = rule_by_pattern[pattern]
            if r.is_ignored:
                results[raw_str] = {
                    "description": raw_str,
                    "category": None,
                    "source": "ignored",
                    "confidence": 0.0,
                    "mapping_id": r.id,
                    "is_manual": bool(r.is_manual),
                    "is_multi_category": False
                }
            elif r.is_multi_category or (not r.is_manual and is_multi_category_merchant(pattern) and not r.category):
                expected_t = tx_types.get(raw_str) if tx_types else None
                cat_match = match_category_from_text(db, raw_str, tx_type=expected_t)
                if not cat_match and pattern != raw_str:
                    cat_match = match_category_from_text(db, pattern, tx_type=expected_t)

                results[raw_str] = {
                    "description": r.clean_description or pattern.title(),
                    "category": cat_match[0] if cat_match else None,
                    "source": cat_match[2] if cat_match else "multi_category",
                    "confidence": cat_match[1] if cat_match else 1.0,
                    "mapping_id": r.id,
                    "is_manual": bool(r.is_manual),
                    "is_multi_category": True
                }
            elif r.is_manual:
                expected_t = tx_types.get(raw_str) if tx_types else None
                r_cat = r.category
                if r_cat and expected_t and not is_category_compatible_with_tx_type(cat_type_map.get(r_cat), expected_t):
                    r_cat = None
                results[raw_str] = {
                    "description": r.clean_description or raw_str,
                    "category": r_cat,
                    "source": "rule",
                    "confidence": 1.0,
                    "mapping_id": r.id,
                    "is_manual": True,
                    "is_multi_category": False
                }
            else:
                expected_t = tx_types.get(raw_str) if tx_types else None
                r_cat = r.category
                if r_cat and expected_t and not is_category_compatible_with_tx_type(cat_type_map.get(r_cat), expected_t):
                    r_cat = None
                match_count = r.match_count or 1
                is_provisional = match_count < 2
                confidence = 0.60 if is_provisional else 1.0
                results[raw_str] = {
                    "description": r.clean_description or raw_str,
                    "category": r_cat,
                    "source": "rule",
                    "confidence": confidence,
                    "mapping_id": r.id,
                    "is_manual": False,
                    "is_provisional": is_provisional,
                    "is_multi_category": False
                }
            continue

        # 1.5 Retrait d'espèces : il ne reste du libellé que la ville du distributeur, à ne pas rapprocher d'un commerçant
        if is_cash and not _ignored_by_rule(pattern, p_tokens, p_sig, rule_by_pattern, rule_data, places):
            cash_name, cash_category, cash_new = cash = cash or withdrawal_names(db)
            results[raw_str] = {
                "description": cash_name,
                "category": cash_category,
                "source": "keyword",
                "confidence": _STRONG_CONFIDENCE,
                "mapping_id": None,
                "is_manual": False,
                "is_multi_category": False,
                "smart_is_new_category": cash_new,
            }
            continue

        # 2. Match partiel règles
        best_rule = None
        best_rule_score = 0.0
        for r, r_clean, r_tokens, r_sig in rule_data:
            if not _still_useful(r, named):
                continue
            score = _compute_match_score_precomputed(pattern, p_tokens, p_sig, r_clean, r_tokens, r_sig, places)
            if score > best_rule_score:
                best_rule_score = score
                best_rule = r

        if known and known["match_score"] >= round(best_rule_score, 2):
            results[raw_str] = known
            continue

        if best_rule and best_rule_score >= 0.75:
            if best_rule.is_ignored:
                results[raw_str] = {
                    "description": raw_str,
                    "category": None,
                    "source": "ignored",
                    "confidence": 0.0,
                    "mapping_id": best_rule.id,
                    "is_manual": bool(best_rule.is_manual),
                    "is_multi_category": False
                }
            elif best_rule.is_multi_category or (not best_rule.is_manual and is_multi_category_merchant(pattern) and not best_rule.category):
                expected_t = tx_types.get(raw_str) if tx_types else None
                cat_match = match_category_from_text(db, raw_str, tx_type=expected_t)
                if not cat_match and pattern != raw_str:
                    cat_match = match_category_from_text(db, pattern, tx_type=expected_t)

                results[raw_str] = {
                    "description": best_rule.clean_description or pattern.title(),
                    "category": cat_match[0] if cat_match else None,
                    "source": cat_match[2] if cat_match else "multi_category",
                    "confidence": cat_match[1] if cat_match else round(best_rule_score, 2),
                    "mapping_id": best_rule.id,
                    "is_manual": bool(best_rule.is_manual),
                    "is_multi_category": True
                }
            elif best_rule.is_manual:
                expected_t = tx_types.get(raw_str) if tx_types else None
                br_cat = best_rule.category
                if br_cat and expected_t and not is_category_compatible_with_tx_type(cat_type_map.get(br_cat), expected_t):
                    br_cat = None
                results[raw_str] = {
                    "description": best_rule.clean_description or raw_str,
                    "category": br_cat,
                    "source": "rule",
                    "confidence": round(best_rule_score, 2),
                    "mapping_id": best_rule.id,
                    "is_manual": True,
                    "is_multi_category": False
                }
            else:
                expected_t = tx_types.get(raw_str) if tx_types else None
                br_cat = best_rule.category
                if br_cat and expected_t and not is_category_compatible_with_tx_type(cat_type_map.get(br_cat), expected_t):
                    br_cat = None
                match_count = best_rule.match_count or 1
                is_provisional = match_count < 2
                confidence = min(0.60, round(best_rule_score, 2)) if is_provisional else round(best_rule_score, 2)
                results[raw_str] = {
                    "description": best_rule.clean_description or raw_str,
                    "category": br_cat,
                    "source": "rule",
                    "confidence": confidence,
                    "mapping_id": best_rule.id,
                    "is_manual": False,
                    "is_provisional": is_provisional,
                    "is_multi_category": False
                }
            continue

        # 2.5 Marchand caméléon natif sans règle
        if is_multi_category_merchant(pattern):
            expected_t = tx_types.get(raw_str) if tx_types else None
            cat_match = match_category_from_text(db, raw_str, tx_type=expected_t)
            if not cat_match and pattern != raw_str:
                cat_match = match_category_from_text(db, pattern, tx_type=expected_t)

            results[raw_str] = {
                "description": pattern.title(),
                "category": cat_match[0] if cat_match else None,
                "source": cat_match[2] if cat_match else "multi_category",
                "confidence": cat_match[1] if cat_match else 1.0,
                "mapping_id": None,
                "is_manual": False,
                "is_multi_category": True
            }
            continue

        # 3. Match historique (uniquement variables / recettes et compatibles)
        candidate_matches = []
        expected_t = tx_types.get(raw_str) if tx_types else None
        amount = amounts.get(raw_str) if amounts else None
        for tx, c_clean, c_tokens, c_sig, raw_clean, raw_tokens, raw_sig, c_cat_type in cand_data:
            if expected_t and not is_category_compatible_with_tx_type(c_cat_type, expected_t):
                continue
            if amount and not _amount_fits(amount, amount_ranges.get(tx.description)):
                continue
            score_desc = _compute_match_score_precomputed(pattern, p_tokens, p_sig, c_clean, c_tokens, c_sig, places)
            score_raw = 0.0
            if raw_clean:
                score_raw = _compute_match_score_precomputed(pattern, p_tokens, p_sig, raw_clean, raw_tokens, raw_sig, places)
            score = max(score_desc, score_raw)
            if score >= 0.75:
                candidate_matches.append((tx, score))

        is_batch_ambiguous = False
        if candidate_matches:
            candidate_matches.sort(key=lambda x: x[1], reverse=True)
            best_tx, best_score = candidate_matches[0]

            # Détection d'ambiguïté
            categories_with_matches = [tx.category for tx, _ in candidate_matches if tx.category]
            if len(set(categories_with_matches)) >= 2:
                cat_counts = Counter(categories_with_matches)
                top_cat_count = cat_counts.most_common(1)[0][1]
                total_cats = len(categories_with_matches)
                if (top_cat_count / total_cats) < 0.75:
                    is_batch_ambiguous = True

            if not is_batch_ambiguous:
                results[raw_str] = {
                    "description": proposed_name(db, best_tx.description, pattern, bool(best_tx.recurrence_id)),
                    "category": best_tx.category,
                    "source": "history",
                    "confidence": min(1.0, round(best_score, 2)),
                    "mapping_id": None
                }
                continue

        # 3.5 Match catégorie directe / sémantique
        expected_t = tx_types.get(raw_str) if tx_types else None
        cat_match = match_category_from_text(db, raw_str, tx_type=expected_t)
        if not cat_match and pattern != raw_str:
            cat_match = match_category_from_text(db, pattern, tx_type=expected_t)

        if cat_match:
            cat_name, conf, src_type = cat_match
            results[raw_str] = {
                "description": pattern.title() if pattern else raw_str,
                "category": cat_name,
                "source": src_type,
                "confidence": conf,
                "mapping_id": None,
                "is_manual": False,
                "is_multi_category": False
            }
            continue

        # 3.6 Mot-clé sans ambiguïté (carburant « DAC », péages, impôts) : avant l'IA, qui ne connaît pas ces codes
        strong = strong_category_for(db, raw_str, expected_t)
        if strong:
            strong_name, strong_new = strong
            results[raw_str] = {
                "description": display_name_from_label(raw_str) or raw_str,
                "category": strong_name,
                "source": "keyword",
                "confidence": _STRONG_CONFIDENCE,
                "mapping_id": None,
                "is_manual": False,
                "is_multi_category": False,
                "smart_is_new_category": strong_new,
            }
            continue

        # 3.7 Mode hybride : IA active, les familles de mots-clés fiables passent quand même avant elle (les modèles
        # classaient les assurances de la banque en frais bancaires, les virements Wero dans le fourre-tout)
        if hybrid_keywords is not None:
            kw = keyword_before_ai(raw_str, expected_t)
            if kw:
                kw_name, _kw_flow, kw_reliable = kw
                results[raw_str] = {
                    "description": display_name_from_label(raw_str) or raw_str,
                    "category": hybrid_keywords.get(kw_name.lower(), kw_name),
                    "source": "keyword",
                    "confidence": _STRONG_CONFIDENCE if kw_reliable else _STARTER_CONFIDENCE,
                    "mapping_id": None,
                    "is_manual": False,
                    "is_multi_category": False,
                    "smart_is_new_category": kw_name.lower() not in hybrid_keywords,
                }
                continue

        # 4. Aucun match
        results[raw_str] = {
            "description": raw_str,
            "category": None,
            "source": "ambiguous" if is_batch_ambiguous else "none",
            "confidence": 0.0,
            "mapping_id": None
        }

    # ---------------------------------------------------------
    # ÉTAGE 3 : Fallback IA local Ollama Groupé par Lot (Batch Prompting)
    # ---------------------------------------------------------
    ai_failed = False  # IA activée mais injoignable ou muette : les mots-clés prennent le relais
    if use_ai_fallback:
        unresolved_by_clean: Dict[str, List[str]] = {}
        for raw, res in results.items():
            if (
                res.get("category") is None
                and res.get("source") in ("none", "ambiguous", "multi_category")
                and not res.get("is_manual")
                and not res.get("smart_is_gateway")
                and res.get("source") != "ignored"
            ):
                clean_desc = normalize_raw_label(raw).title()
                if not clean_desc or len(clean_desc) < 2:
                    clean_desc = raw.strip()
                unresolved_by_clean.setdefault(clean_desc, []).append(raw)

        if unresolved_by_clean:
            try:
                from app.services.chat.ollama_client import call_ollama_batch, get_ollama_config
                cfg = get_ollama_config(db)
                if cfg and cfg.get("enabled"):
                    starting = count_real_categories(db) < STARTING_PROFILE_MAX_CATEGORIES
                    # Filtrer les catégories proposées si toutes les transactions partagent le même type (recette vs dépense)
                    target_types = {tx_types.get(r) for raw_list in unresolved_by_clean.values() for r in raw_list if tx_types and tx_types.get(r)}
                    cat_query = db.query(Category.name, Category.type).filter(
                        (Category.is_closed == False) | (Category.is_closed == None)
                    )
                    if len(target_types) == 1:
                        single_t = next(iter(target_types))
                        if single_t == "income":
                            cat_query = cat_query.filter(Category.type == "income")
                        else:
                            cat_query = cat_query.filter(Category.type.in_(("expense_var", "expense_fixed")))

                    active_cats = [c[0] for c in cat_query.all() if c and c[0]]
                    if starting:
                        # Profil qui démarre : sans les fourre-tout dans la liste, l'IA crée les catégories qui manquent
                        # au lieu d'y ranger tout le relevé ; ce qu'elle ne sait pas classer y revient par le filet
                        # de sécurité, à vérifier
                        active_cats = [c for c in active_cats if not is_fallback_category(c)]
                    if active_cats or starting:
                        user_habits = get_user_habit_descriptions(db, limit=35) if include_user_habits else None
                        clean_descs = list(unresolved_by_clean.keys())
                        ai_results = call_ollama_batch(
                            descriptions=clean_descs,
                            categories=active_cats,
                            cfg=cfg,
                            user_habits=user_habits,
                            suggest_names=True,
                            max_new_categories=STARTING_PROFILE_NEW_CATEGORIES_PER_BATCH if starting else 2,
                            starting_profile=starting,
                        )
                        # call_ollama_batch ne lève rien : un serveur injoignable donne un lot sans aucune catégorie
                        ai_failed = not any(isinstance(v, dict) and v.get("category") for v in (ai_results or {}).values())
                        for clean_d, ai_data in ai_results.items():
                            candidate_cat = None
                            candidate_name = None
                            cat_is_new = False
                            if isinstance(ai_data, dict):
                                candidate_cat = ai_data.get("category")
                                candidate_name = ai_data.get("name")
                                cat_is_new = bool(ai_data.get("category_is_new", False))
                            elif ai_data:
                                candidate_cat = ai_data

                            for raw in unresolved_by_clean.get(clean_d, []):
                                # 1. Évaluation du nom proposé par l'IA via le garde-fou anti-déchets
                                if results[raw].get("smart_known_name"):
                                    pass  # nom donné par l'utilisateur : l'IA ne cherche que la catégorie
                                elif candidate_name:
                                    validated_name = validate_ai_suggested_name(
                                        candidate_name,
                                        raw_label=raw,
                                        clean_label=clean_d,
                                        user_habits=user_habits
                                    )
                                    if validated_name:
                                        results[raw]["description"] = validated_name
                                    elif results[raw]["description"] == raw:
                                        results[raw]["description"] = clean_d
                                elif results[raw]["description"] == raw:
                                    results[raw]["description"] = clean_d

                                # 2. Affectation de la catégorie validée avec garde-fou strict de cohérence Recette vs Dépense
                                if candidate_cat:
                                    assigned_cat = candidate_cat
                                    assigned_is_new = cat_is_new
                                    expected_t = tx_types.get(raw) if tx_types else None
                                    c_type = cat_type_map.get(candidate_cat)
                                    if c_type is None and cat_is_new and expected_t == "income" \
                                            and not looks_like_income_category(candidate_cat):
                                        # Revenu rangé selon le métier de celui qui paie (salaire → « Matériaux »)
                                        candidate_cat = assigned_cat = resolve_fallback_category(db, "income")
                                        assigned_is_new = cat_is_new = False
                                        c_type = "income"
                                    if c_type is None and cat_is_new and expected_t:
                                        # Catégorie créée dans ce lot : son sens est celui de sa première opération,
                                        # un revenu ne reçoit pas une catégorie que l'IA vient de créer pour des dépenses
                                        cat_type_map[candidate_cat] = "income" if expected_t == "income" else "expense_var"

                                    if expected_t == "income" and c_type and c_type != "income":
                                        logger.warning(f"[SmartLabel] Incohérence type pour '{raw}': catégorie '{candidate_cat}' ({c_type}) invalide pour une recette. Repli automatique.")
                                        assigned_cat = resolve_fallback_category(db, "income")
                                        assigned_is_new = False
                                    elif expected_t in ("expense_var", "expense_fixed") and c_type == "income":
                                        logger.warning(f"[SmartLabel] Incohérence type pour '{raw}': catégorie '{candidate_cat}' (income) invalide pour une dépense. Repli automatique.")
                                        assigned_cat = resolve_fallback_category(db, "expense_var")
                                        assigned_is_new = False

                                    results[raw]["category"] = assigned_cat
                                    results[raw]["source"] = "ai"
                                    results[raw]["confidence"] = 0.85
                                    if assigned_is_new:
                                        results[raw]["smart_is_new_category"] = True
                                    if is_fallback_category(assigned_cat):
                                        # Fourre-tout choisi par l'IA (ou repli) : rien n'est appris, à vérifier
                                        results[raw]["smart_is_fallback"] = True
                                        results[raw]["confidence"] = _REVIEW_CONFIDENCE
            except Exception as e:
                ai_failed = True
                logger.warning(f"[SmartLabel] Échec silencieux du fallback IA par lot : {e}")

    # ---------------------------------------------------------
    # ÉTAGE 3 bis : sans IA, catégories de départ par mots-clés
    # ---------------------------------------------------------
    # Avec l'IA active, c'est elle qui crée les catégories (tout de suite ou en arrière-plan) : on ne la devance pas,
    # sauf si son appel vient d'échouer (serveur injoignable) : mieux vaut une catégorie à vérifier que le fourre-tout.
    # Sans IA, les marchands « caméléons » (Amazon, Auchan) prennent aussi une catégorie de départ, à vérifier :
    # mieux que le fourre-tout. Avec l'IA, ils gardent leur catégorie vide (choix au cas par cas).
    no_ai = ai_failed or not _ai_enabled(db)
    keyword_sources = ("none", "ambiguous", "multi_category") if no_ai else ("none", "ambiguous")
    unresolved = [raw for raw, res in results.items()
                  if res.get("category") is None and res.get("source") in keyword_sources and not res.get("is_manual")
                  and not res.get("smart_is_gateway")]
    if unresolved and no_ai:
        existing = {name.lower(): name for (name,) in db.query(Category.name).filter(
            (Category.is_closed == False) | (Category.is_closed == None)).all() if name}
        for raw in unresolved:
            expected_t = tx_types.get(raw) if tx_types else None
            starter = starter_match(raw, expected_t)
            if not starter:
                continue
            name, _flow, reliable = starter
            known_name = results[raw]["description"] if results[raw].get("smart_known_name") else None
            results[raw].update({
                "description": known_name or display_name_from_label(raw) or raw,
                "category": existing.get(name.lower(), name),
                "source": "keyword",
                "confidence": _STRONG_CONFIDENCE if reliable else _STARTER_CONFIDENCE,
                "smart_is_new_category": name.lower() not in existing,
            })

    # ---------------------------------------------------------
    # ÉTAGE 4 : Filet de sécurité déterministe (Catégories Fourre-tout)
    # ---------------------------------------------------------
    if auto_fallback_category:
        for raw, res in results.items():
            if res.get("source") == "ignored":
                continue
            # Respect strict des règles manuelles où l'utilisateur a explicitement désactivé la catégorie
            if res.get("is_manual") and res.get("is_multi_category") and res.get("category") is None:
                continue
            if res.get("category") is None:
                inferred_type = "expense_var"
                if tx_types and raw in tx_types:
                    inferred_type = tx_types[raw]
                elif is_probable_income_label(raw):
                    inferred_type = "income"

                fallback_cat = resolve_fallback_category(db, inferred_type)
                res["category"] = fallback_cat
                res["smart_is_fallback"] = True
                res["smart_suggested"] = True
                # Fourre-tout : toujours à vérifier, et sa confiance ne dépasse pas celle d'une vraie catégorie
                if res.get("source") == "none":
                    res["source"] = "fallback"
                    res["confidence"] = _REVIEW_CONFIDENCE
                    res["description"] = display_name_from_label(raw)
                elif res.get("source") in ("multi_category", "ambiguous"):
                    res["confidence"] = _REVIEW_CONFIDENCE
                    if res.get("smart_known_name"):
                        res["source"] = "fallback"
                    elif not res.get("is_manual"):
                        res["description"] = display_name_from_label(raw)

    for res in results.values():
        res.setdefault("smart_is_fallback", False)
        res.setdefault("smart_is_new_category", False)

    return results
