"""
Migration v41 : un virement entre deux comptes retient ses deux lignes de la banque, au lieu d'une seule.
"""
from sqlalchemy import text
from sqlalchemy.engine import Connection

VERSION = 41
DESCRIPTION = "Seconde ligne de la banque des virements"


def upgrade(conn: Connection) -> None:
    columns = {row[1] for row in conn.execute(text("PRAGMA table_info(transactions)"))}
    if columns and "mirror_csv_id" not in columns:
        conn.execute(text("ALTER TABLE transactions ADD COLUMN mirror_csv_id VARCHAR"))
    if columns:
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_transactions_mirror_csv_id ON transactions (mirror_csv_id)"))
