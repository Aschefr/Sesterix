"""v42 — Une opération classée par l'Auto-Pilote ne passe plus pour validée par l'utilisateur.

Le score 100 désigne maintenant une opération validée ou corrigée à la main : c'est elle qui nomme la suite. Les
versions précédentes l'écrivaient aussi pour des opérations automatiques. Celles sans aucune trace d'un geste de
l'utilisateur passent à 99. Rien d'autre ne change.
"""
from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.migrations.runner import table_exists

VERSION = 42
DESCRIPTION = "Score 100 réservé aux opérations validées par l'utilisateur"


def upgrade(conn: Connection) -> None:
    if not table_exists(conn, "action_history"):
        return
    conn.execute(text("""
        UPDATE transactions SET confidence_score = 99
        WHERE confidence_score >= 100 AND created_by LIKE 'Automatisme%' AND COALESCE(raw_description, '') != ''
          AND id NOT IN (
            SELECT h.entity_id FROM action_history h
            WHERE h.entity_type = 'transaction' AND h.entity_id IS NOT NULL AND h.action_type = 'UPDATE'
              AND COALESCE(h.is_undone, 0) = 0
              AND (h.user_name IS NULL
                   OR h.user_name IN ('Auto-Pilote (Revue validée)', 'Auto-Pilote (Revue modifiée)',
                                      'Auto-Pilote (Liaison prévision)')
                   OR (h.user_name NOT LIKE 'Automatisme%' AND h.user_name NOT LIKE 'Auto-Pilote%'
                       AND h.user_name NOT LIKE 'Rollback%' AND h.user_name != 'Relevé en ligne')))
    """))
