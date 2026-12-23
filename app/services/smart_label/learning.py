"""
OmniBank-Local — Smart Label : habitudes de nommage de l'utilisateur, données en exemple à l'IA.
"""

import logging
from typing import List, Set

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models import BankLabelMapping, Transaction

logger = logging.getLogger(__name__)


def get_user_habit_descriptions(db: Session, limit: int = 35) -> List[str]:
    """
    Extrait les descriptions les plus représentatives des habitudes de l'utilisateur
    (combinaison des règles BankLabelMapping et des transactions fréquentes).
    Fournit un contexte few-shot à l'IA pour reproduire le style de nommage de l'utilisateur.
    """
    habits: List[str] = []
    seen: Set[str] = set()

    # 1. Règles utilisateur existantes
    try:
        rules = db.query(BankLabelMapping.clean_description).filter(
            BankLabelMapping.clean_description.isnot(None),
            BankLabelMapping.is_ignored == False
        ).order_by(BankLabelMapping.match_count.desc()).limit(limit).all()
        for (r_desc,) in rules:
            if r_desc and r_desc.strip():
                clean = r_desc.strip()
                if clean.lower() not in seen:
                    seen.add(clean.lower())
                    habits.append(clean)
    except Exception as e:
        logger.debug(f"[SmartLabel] Erreur récupération règles habitudes : {e}")

    # 2. Transactions fréquentes de l'historique
    try:
        remaining = limit - len(habits)
        if remaining > 0:
            top_txs = db.query(
                Transaction.description,
                func.count(Transaction.id).label('cnt')
            ).filter(
                Transaction.description.isnot(None)
            ).group_by(
                Transaction.description
            ).order_by(
                func.count(Transaction.id).desc()
            ).limit(remaining * 2).all()

            for (desc, _) in top_txs:
                if desc and desc.strip():
                    clean = desc.strip()
                    if clean.lower() not in seen and len(clean) >= 3:
                        seen.add(clean.lower())
                        habits.append(clean)
                        if len(habits) >= limit:
                            break
    except Exception as e:
        logger.debug(f"[SmartLabel] Erreur récupération transactions habitudes : {e}")

    return habits
