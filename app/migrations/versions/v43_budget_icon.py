"""v43 — Une enveloppe peut porter une icône choisie à la main.

Vide, l'icône reste déduite du nom et des catégories de l'enveloppe, comme avant.
"""
from sqlalchemy.engine import Connection

from app.migrations.runner import safe_add_column

VERSION = 43
DESCRIPTION = "Icône choisie à la main sur une enveloppe"


def upgrade(conn: Connection) -> None:
    safe_add_column(conn, "budgets", "icon", "TEXT")
