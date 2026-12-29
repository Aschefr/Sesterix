"""Tolérances du rapprochement, rangées par idée.

Un seul endroit pour les fenêtres de jours, les écarts de montant et les seuils de texte qui décident si une ligne
de la banque et une opération en base sont « la même chose ». Les valeurs sont celles du code d'origine, reprises
telles quelles : changer l'une d'elles change le comportement du rapprochement.
"""

# ── « Même ligne » : même montant, au centime près ──────────────────────────────────────────────────────────────
SAME_AMOUNT_EPSILON = 0.01
# Ligne déjà lue dont la banque change la date après coup : un week-end d'écart au plus
RENAMED_LINE_DAYS = 3

# Prévision non pointée au montant exact : jusqu'à 30 jours avant le débit, 3 jours après ; ± 7 jours pour une annonce
EXACT_FORECAST_DAYS_BEFORE = 30
EXACT_FORECAST_DAYS_AFTER = 3
EXACT_FORECAST_COMING_DAYS = 7

# Opération déjà pointée au même montant : ± 30 jours (± 2 pour une annonce), ramenés à 7 jours quand l'opération
# porte déjà une ligne de la banque ou d'un relevé importé
ALREADY_RECONCILED_DAYS = 30
ALREADY_RECONCILED_COMING_DAYS = 2
ALREADY_RECONCILED_BANK_LINE_DAYS = 7

# ── « Même créancier, montant changé » ──────────────────────────────────────────────────────────────────────────
# Échéance de récurrence à ± 7 jours, au nom proche (texte ≥ 20), au montant entre prévu ÷ 10 et prévu × 10.
# Score : texte + date + montant, le montant valant 40 points s'il est identique, moins 30 × |ln(réel ÷ prévu)|
# (× 3 et ÷ 3 coûtent pareil : +40 % → 30 pts, × 3 → 7, × 5 → -8).
DEVIANT_DAYS = 7
DEVIANT_MIN_TEXT_SCORE = 20
DEVIANT_MAX_FACTOR = 10.0
DEVIANT_AMOUNT_POINTS = 40
DEVIANT_POINTS_PER_LOG_RATIO = 30

# Rattachement d'une opération à une récurrence sur le seul nom du marchand : montant à 25 % près
NAME_MATCH_AMOUNT_TOLERANCE = 0.25

# Une opération du sas non rattachée ne retient une échéance (auto-saut) que si son montant reste dans ce facteur
# (16 € retenu par 8 à 32 €, pas par un achat de 3 €)
SKIP_HOLD_AMOUNT_FACTOR = 2.0

# ── « Doublon possible » : une nouvelle ligne ressemble à une prévision non pointée ─────────────────────────────
# Montant exact : 30 jours avant, 7 jours après. Montant changé : ± 7 jours, entre ÷ 3 et × 3, texte ≥ 20
# (≥ 15 pour une échéance de récurrence)
POSSIBLE_DUPLICATE_DAYS_BEFORE = 30
POSSIBLE_DUPLICATE_DAYS_AFTER = 7
POSSIBLE_DUPLICATE_DEVIANT_DAYS = 7
POSSIBLE_DUPLICATE_AMOUNT_FACTOR = 3.0
POSSIBLE_DUPLICATE_MIN_TEXT_SCORE = 20
POSSIBLE_DUPLICATE_RECURRENCE_MIN_TEXT_SCORE = 15

# ── Candidats proposés en revue ─────────────────────────────────────────────────────────────────────────────────
# 30 jours avant, 15 jours après ; montant « exact » à 5 centimes (20 pour une récurrence) ; sinon écart d'au plus
# 35 % ou 15 € avec un nom proche (texte ≥ 8)
REVIEW_DAYS_BEFORE = 30
REVIEW_DAYS_AFTER = 15
REVIEW_EXACT_AMOUNT_EPSILON = 0.05
REVIEW_RECURRENCE_EXACT_AMOUNT_EPSILON = 0.20
REVIEW_MAX_GAP_RATIO = 0.35
REVIEW_MAX_GAP_EUROS = 15.00
REVIEW_MIN_TEXT_SCORE = 8

# ── « Virement » : les deux côtés d'un virement interne ─────────────────────────────────────────────────────────
# Au plus 15 jours d'écart ; une paire du même relevé à plus de 3 jours est gardée mais à vérifier
TRANSFER_DAYS = 15
TRANSFER_REVIEW_DAYS = 3
LATE_LINE_DAYS = 7  # au-delà, la ligne de l'autre compte ne peut plus arriver
