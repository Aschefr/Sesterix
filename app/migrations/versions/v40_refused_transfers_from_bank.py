"""
Migration v40 : un virement entre profils refusé, mais que la banque a bien apporté, redevient une opération ordinaire.
La ligne du relevé lui avait été rattachée : elle ne comptait plus dans le solde.
"""
from sqlalchemy import text
from sqlalchemy.engine import Connection

VERSION = 40
DESCRIPTION = "Virements refusés confirmés par la banque"


def upgrade(conn: Connection) -> None:
    columns = {row[1] for row in conn.execute(text("PRAGMA table_info(transactions)"))}
    if "cross_profile_status" not in columns:
        return
    conn.execute(text(
        "UPDATE transactions SET cross_profile_status = NULL, cross_profile_link_id = NULL, "
        "cross_profile_id = NULL, cross_profile_label = NULL "
        "WHERE cross_profile_status = 'rejected' AND from_account_id IS NULL AND to_account_id IS NOT NULL "
        "AND (reconciliation_date IS NOT NULL OR (csv_id IS NOT NULL AND substr(csv_id, 1, 12) != 'woob_coming_')) "
        "AND (is_skipped IS NULL OR is_skipped = 0)"
    ))
