"""
app/services/incoming_database.py — Base lue dans une sauvegarde, préparée à côté avant de remplacer celle du profil.
"""
import gc
import os
import shutil
import sqlite3
import time
import zipfile
import zlib
from typing import Callable, List, Optional, Tuple

# Appareils et abonnements d'aujourd'hui : une ancienne sauvegarde ne rouvre pas un accès retiré depuis
DEVICE_TABLES = ("push_subscriptions", "notification_poll_tokens")
SIDE_FILES = ("-wal", "-shm", "-journal")
READY, PREVIOUS = ".a_installer", ".avant_restauration"  # copies d'un instant, à côté de la base
UNREADABLE = "La base de cette archive est illisible : rien n'a été remplacé."


class UnreadableDatabase(ValueError):
    pass


class NotEnoughRoom(ValueError):
    pass


class DatabaseInUse(OSError):
    pass


def check_files(archive) -> None:
    """Refuse une archive dont un fichier est abîmé, avant de remplacer quoi que ce soit."""
    try:
        damaged = archive.testzip()
    except (zipfile.BadZipFile, zlib.error, EOFError, RuntimeError, NotImplementedError):
        damaged = True
    if damaged:
        raise UnreadableDatabase("Cette archive est abîmée : rien n'a été remplacé.")


def check_room(archive, folder: str) -> None:
    """Une petite archive peut contenir des fichiers énormes : refusée si, dépliée, elle remplirait le disque."""
    needed = 2 * sum(info.file_size for info in archive.infolist())  # la base est d'abord copiée à côté
    if needed > shutil.disk_usage(folder).free:
        raise NotEnoughRoom("Pas assez de place sur le disque pour restaurer cette archive : rien n'a été remplacé.")


def check_database(path: str) -> None:
    """Refuse une base illisible ou qui n'est pas celle de Sesterix, avant de toucher à celle du profil."""
    try:
        con = sqlite3.connect(path)
        try:
            tables = {row[0] for row in con.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
            valid = {"accounts", "transactions"} <= tables and con.execute("PRAGMA quick_check").fetchone()[0] == "ok"
        finally:
            con.close()
    except sqlite3.DatabaseError:
        valid = False
    if not valid:
        raise UnreadableDatabase(UNREADABLE)


def read_rows(path: str, table: str):
    con = sqlite3.connect(path)
    try:
        cur = con.execute(f"SELECT * FROM {table}")
        return [d[0] for d in cur.description], cur.fetchall()
    except sqlite3.DatabaseError:
        return None, []
    finally:
        con.close()


def write_rows(con: sqlite3.Connection, table: str, columns, rows) -> None:
    """Remplace le contenu d'une table par ces lignes (colonnes communes seulement)."""
    present = [r[1] for r in con.execute(f"PRAGMA table_info({table})")]
    if not present:
        return
    con.execute(f"DELETE FROM {table}")
    shared = [c for c in columns or [] if c in present]
    if not shared:
        return
    idx = [columns.index(c) for c in shared]
    con.executemany(
        f"INSERT INTO {table} ({', '.join(shared)}) VALUES ({', '.join('?' for _ in shared)})",
        [tuple(row[i] for i in idx) for row in rows],
    )


def _vault(path: str) -> list:
    columns, rows = read_rows(path, "global_config")
    if columns is None:
        return []
    key, value = columns.index("key"), columns.index("value")
    return sorted((r[key], r[value]) for r in rows if str(r[key]).startswith("bank_vault_"))


def prepare(incoming: str, current: Optional[str]) -> bool:
    """Contrôle la base reçue et y remet les appareils de la base en place. Retourne True si les identifiants
    bancaires ne sont pas ceux d'aujourd'hui : la session bancaire gardée par le serveur n'est alors plus la leur."""
    check_database(incoming)
    known = bool(current and os.path.isfile(current))
    kept = {table: read_rows(current, table) if known else (None, []) for table in DEVICE_TABLES}
    con = sqlite3.connect(incoming)
    try:
        con.execute("PRAGMA journal_mode=DELETE")
        for table, (columns, rows) in kept.items():
            write_rows(con, table, columns, rows)
        con.commit()
    finally:
        con.close()
    return not known or _vault(incoming) != _vault(current)


def _swap(ready: str, target: str, release: Callable[[], None]) -> None:
    for attempt in range(10):
        release()
        gc.collect()  # une connexion prise pendant la fermeture reste ouverte jusqu'au passage du ramasse-miettes
        try:
            for ext in SIDE_FILES:
                if os.path.exists(target + ext):
                    os.remove(target + ext)
            os.replace(ready, target)
            return
        except OSError:
            if attempt == 9:
                raise DatabaseInUse("La base est encore utilisée : rien n'a été remplacé. Réessayez dans un instant.")
            time.sleep(0.2)


def _remove(*paths: str) -> None:
    for path in paths:
        try:
            os.remove(path)
        except OSError:
            pass  # absent, ou repris au prochain démarrage


def install(databases: List[Tuple[str, str]], release: Callable[[], None]) -> None:
    """Met les bases préparées (source, cible) à la place de celles des profils : toutes ou aucune. Chaque échange est
    d'un seul tenant, un arrêt au milieu laisse l'ancienne base ou la nouvelle. `release` ferme les connexions."""
    done = []
    try:
        release()
        for incoming, target in databases:
            os.makedirs(os.path.dirname(target), exist_ok=True)
            shutil.copyfile(incoming, target + READY)
            if os.path.isfile(target):
                try:
                    con = sqlite3.connect(target)
                    try:
                        con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                    finally:
                        con.close()
                except sqlite3.DatabaseError:
                    pass  # base actuelle abîmée : c'est peut-être pour cela qu'on restaure
                if len(databases) > 1:
                    shutil.copyfile(target, target + PREVIOUS)
        for _incoming, target in databases:
            _swap(target + READY, target, release)
            done.append(target)
    except Exception:
        for target in done:
            if os.path.isfile(target + PREVIOUS):
                _swap(target + PREVIOUS, target, release)
            else:
                _remove(target)
        raise
    finally:
        release()  # sous Linux, une requête arrivée pendant l'échange garderait ouverte la base remplacée
        _remove(*(target + ext for _incoming, target in databases for ext in (READY, PREVIOUS)))
