"""Mouchard : un profil protégé par un PIN est rempli d'un mot secret, puis un autre profil appelle TOUTES les adresses de
l'application en lui désignant le profil protégé partout où c'est possible. Le mot ne doit sortir dans aucune réponse, et
rien ne doit changer dans le profil protégé. Les adresses ajoutées plus tard sont contrôlées d'office.

Lancé dans son propre processus par tests/test_pin_every_route.py : il efface, restaure et réinitialise tout.
    python -m tests.pin_canary <dossier vide>
"""
import hashlib
import io
import json
import os
import re
import socket
import sqlite3
import sys
import threading
import zipfile
from datetime import date, datetime

CANARY = "zqxmouchard"
PIN = "482915"
# Adresses non appelées avec le mouchard, et pourquoi (leur refus sans PIN reste contrôlé par l'autre test)
SKIPPED = {
    "/api/phone-access/": "ouvre le pare-feu de Windows et démarre un second serveur",
}

# Ce qu'un autre profil voit ou change volontairement, pour faire un virement entre profils
VISIBLE = {("GET", "/api/cross-profile/{profile_id}/accounts"): {f"accounts_{c}" for c in ("name", "type", "color", "currency")},
           ("POST", "/api/cross-profile/transfer"): {"accounts_name"}}
CHANGES = {("POST", "/api/cross-profile/transfer"): "dépose un virement à accepter chez l'autre"}


def _no_network(*_args, **_kwargs):
    raise OSError("réseau coupé pendant le contrôle")


_connect = socket.socket.connect


def _connect_inside_only(self, address):
    # Python se parle à lui-même par un port éphémère de la machine ; tout autre service (Ollama compris) est coupé
    if isinstance(address, tuple) and address[0] in ("127.0.0.1", "::1") and address[1] >= 49152:
        return _connect(self, address)
    _no_network()


def routes(app):
    from fastapi.routing import APIRoute
    return [(method, route) for route in app.routes if isinstance(route, APIRoute) for method in sorted(route.methods)]


def example(schema, spec, name, target, optional, depth=0):
    """Valeur plausible pour un champ ; tout ce qui peut désigner un profil désigne le profil protégé."""
    if "$ref" in schema:
        schema = spec["components"]["schemas"][schema["$ref"].rsplit("/", 1)[1]]
    for key in ("anyOf", "oneOf", "allOf"):
        if key in schema:
            return example(next((s for s in schema[key] if s.get("type") != "null"), {}), spec, name, target, optional, depth)
    if "enum" in schema:
        return schema["enum"][0]
    kind = schema.get("type")
    if kind == "object" or "properties" in schema:
        if depth > 4:
            return {}
        fields = schema.get("properties", {})
        wanted = fields if optional else schema.get("required", [])
        return {f: example(fields[f], spec, f, target, optional, depth + 1) for f in wanted if f in fields}
    if kind == "array":
        return [example(schema.get("items", {}), spec, name, target, optional, depth + 1)]
    if kind in ("integer", "number"):
        return max(1, schema.get("minimum", 1))
    if kind == "boolean":
        return True
    if schema.get("format") == "date" or "date" in name:
        return date.today().isoformat()
    return target


def fill(db_path, metadata, uploads):
    """Deux lignes par table, avec le mot secret dans chaque champ de texte."""
    con = sqlite3.connect(db_path)
    con.execute("PRAGMA foreign_keys=OFF")
    for table in metadata.sorted_tables:
        for row in (1, 2):
            values = {}
            for col in table.columns:
                try:
                    kind = col.type.python_type
                except NotImplementedError:
                    kind = bytes
                values[col.name] = (row if kind in (int, float) else False if kind is bool else date.today().isoformat() if kind is date
                                    else datetime.now().isoformat(" ") if kind is datetime else CANARY.encode() if kind is bytes else f"{CANARY}_{table.name}_{col.name}_{row}")
            con.execute(f"INSERT OR IGNORE INTO \"{table.name}\" ({','.join(chr(34) + c + chr(34) for c in values)}) "
                        f"VALUES ({','.join('?' * len(values))})", list(values.values()))
    con.commit()
    con.close()
    os.makedirs(uploads, exist_ok=True)
    with open(os.path.join(uploads, "secret.txt"), "w", encoding="utf-8") as f:
        f.write(CANARY)


def fingerprint(db_path, uploads, profile):
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    dump = "\n".join(con.iterdump())
    con.close()
    files = [(f, open(os.path.join(uploads, f), "rb").read()) for f in sorted(os.listdir(uploads))]
    return hashlib.sha256(repr((dump, files, profile)).encode()).hexdigest()


def leaks(content: bytes) -> set:
    """Champs du profil protégé présents dans une réponse (archives comprises)."""
    found = {m.decode() for m in re.findall(CANARY.encode() + rb"_?([a-z_]*?)(?:_\d)?(?![a-z_\d])", content)}
    if content[:2] == b"PK":
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            found = found.union(*(leaks(archive.read(n)) for n in archive.namelist()))
    return found


def main(folder):
    os.environ["OMNIBANK_DATA_DIR"] = folder
    # Aucune sortie vers Internet ni vers le réseau local
    socket.getaddrinfo = socket.create_connection = _no_network
    socket.socket.connect = _connect_inside_only

    from fastapi.testclient import TestClient
    from app import profile_manager
    from app.main import app
    from app.models import Base
    from app.database import get_engine
    from app.init_data import init_db

    profile_manager.ensure_profiles_initialized()
    victim = profile_manager.create_profile(name="Protege")["id"]
    for profile in ("default", victim):
        init_db(target_engine=get_engine(profile))
    db_path, uploads = profile_manager.get_profile_db_path(victim), profile_manager.get_profile_uploads_dir(victim)
    fill(db_path, Base.metadata, uploads)
    profile_manager.set_pin(victim, PIN)
    profile_manager.set_active_profile("default")
    state = lambda: fingerprint(db_path, uploads, {k: v for k, v in (profile_manager.get_profile(victim) or {}).items() if "pin" in k})

    problems, called, answered = [], 0, 0
    client = TestClient(app, raise_server_exceptions=False, headers={"X-OmniBank-Profile": "default", "Origin": "http://testserver"})
    client.post("/api/setup/seed-demo")  # le profil appelant a des données : les adresses répondent pour de vrai
    spec = app.openapi()
    # Lectures d'abord, puis écritures, et ce qui efface tout en dernier
    last = ("reset", "clear", "upload", "restore", "purge", "delete")
    ordered = sorted(routes(app), key=lambda r: (r[0] != "GET", any(w in r[1].path for w in last), r[0] == "DELETE"))
    before = state()
    for method, route in ordered:
        if any(route.path.startswith(p) for p in SKIPPED):
            continue
        operation = spec["paths"].get(route.path, {}).get(method.lower(), {})
        for optional in (True, False):
            path, query = route.path, {}
            for param in operation.get("parameters", []):
                value = example(param.get("schema", {}), spec, param["name"], victim, optional)
                if param["in"] == "path":
                    path = path.replace("{" + param["name"] + "}", str(value))
                elif param["in"] == "query" and (optional or param.get("required")):
                    query[param["name"]] = value
            paths = [path]
            if ":path}" in path:  # fichiers : par un chemin détourné aussi
                base = path.split("{")[0]
                paths = [base + "secret.txt", f"{base}..%2F..%2Fprofiles%2F{victim}%2Fuploads%2Fsecret.txt", f"{base}{victim}/secret.txt"]
            sent = {"params": query}
            body = operation.get("requestBody", {}).get("content", {})
            for kind, content in body.items():
                value = example(content["schema"], spec, "body", victim, optional)
                if kind == "application/json":
                    sent["json"] = value
                else:
                    sent["data"] = {k: v for k, v in value.items() if k not in ("file", "files")}
                    sent["files"] = {k: ("a.txt", b"x") for k in value if k in ("file", "files")} or None
            for url in paths:
                box = []
                worker = threading.Thread(target=lambda: box.append(client.request(method, url, **sent)), daemon=True)
                worker.start()
                worker.join(20)
                called += 1
                if not box:
                    problems.append(f"{method} {route.path} : sans réponse")
                    continue
                answered += box[0].status_code < 400
                shown = leaks(box[0].content) | leaks(str(box[0].headers).encode())
                if shown - VISIBLE.get((method, route.path), set()):
                    problems.append(f"{method} {route.path} : montre {sorted(shown)[:4]} du profil protégé")
                try:
                    after = state()
                except (OSError, sqlite3.Error) as error:
                    after = str(error)
                if after != before:
                    if (method, route.path) not in CHANGES:
                        problems.append(f"{method} {route.path} : change le profil protégé")
                    before = after
    print(json.dumps({"appels": called, "aboutis": answered, "problemes": sorted(set(problems))}, ensure_ascii=False))
    sys.stdout.flush()
    os._exit(0)


if __name__ == "__main__":
    main(sys.argv[1])
