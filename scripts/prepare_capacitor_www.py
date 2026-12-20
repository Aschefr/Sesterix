"""
prepare_capacitor_www.py — Prépare le dossier `www/` pour Capacitor (Android & iOS)
à partir du dossier `static/` sans modifier les fichiers sources Desktop/Web.

Les applis mobiles sont distribuées gratuitement sur les stores : elles ne parlent ni de licence,
ni de prix, ni d'achat (règles Google Play « Paiements » et Apple §3.3.1). La copie mobile laisse
donc de côté le contrat du Mode Organisation et vide les textes de licence, puis vérifie qu'il n'en
reste rien. Le script échoue si un texte de licence subsiste.
Il ajoute aussi www/demo/snapshot.json, rejoué par le mode démo hors ligne (testeurs des stores).
"""
import json
import os
import re
import shutil
import sys

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC_DIR = os.path.join(ROOT_DIR, "static")
WWW_DIR = os.path.join(ROOT_DIR, "www")

# Fichiers réservés au bureau et à Docker, jamais embarqués dans les applis mobiles
DESKTOP_ONLY = ("LICENSE_ORGANISATION.md",)
LICENSE_VALUE_RE = re.compile(r"\blicen[cs]e", re.IGNORECASE)
JS_STRING = r'(?:"(?:[^"\\\n]|\\.)*"|\'(?:[^\'\\\n]|\\.)*\'|`(?:[^`\\]|\\.)*`)'
TEXT_EXT = (".js", ".json", ".html", ".css", ".md", ".txt")


def license_keys(i18n_dir):
    """Clés de traduction qui parlent de la licence : license_* et tout texte qui la cite."""
    keys, values = set(), set()
    for name in os.listdir(i18n_dir):
        if not name.endswith(".json"):
            continue
        with open(os.path.join(i18n_dir, name), encoding="utf-8-sig") as f:
            data = json.load(f)
        for key, value in data.items():
            if key.startswith("license_") or (isinstance(value, str) and LICENSE_VALUE_RE.search(value)):
                keys.add(key)
                if isinstance(value, str):
                    values.add(value)
    return keys, values


def strip_i18n_json(path, keys):
    with open(path, encoding="utf-8-sig") as f:
        data = json.load(f)
    for key in keys:
        if key in data:
            data[key] = ""
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")


def strip_bundle(path, keys):
    """Vide les textes de licence dans le bundle : clé: "…" (traductions embarquées) et ("clé", "…") (textes de repli)."""
    with open(path, encoding="utf-8") as f:
        js = f.read()
    count = 0
    for key in keys:
        k = re.escape(key)
        pattern = re.compile(rf'(\b{k}\s*:\s*|["\']{k}["\']\s*,\s*){JS_STRING}')
        js, n = pattern.subn(lambda m: m.group(1) + '""', js)
        count += n
    with open(path, "w", encoding="utf-8") as f:
        f.write(js)
    return count


def leftovers(values):
    """Textes de licence encore présents dans www/ (comparés sur leur début, guillemets et échappements mis à part)."""
    probes = {v[:40] for v in values if len(v) >= 12 and '"' not in v[:40] and "\\" not in v[:40] and "\n" not in v[:40]}
    found = []
    for base, _dirs, files in os.walk(WWW_DIR):
        for name in files:
            path = os.path.join(base, name)
            if name in DESKTOP_ONLY:
                found.append((path, name))
                continue
            if not name.endswith(TEXT_EXT) or name == "LICENSES.md":
                continue
            with open(path, encoding="utf-8", errors="ignore") as f:
                text = f.read()
            for probe in probes:
                if probe in text or json.dumps(probe, ensure_ascii=True)[1:-1] in text:
                    found.append((path, probe))
    return found


def main():
    if os.path.exists(WWW_DIR):
        shutil.rmtree(WWW_DIR)

    ignore = shutil.ignore_patterns(*DESKTOP_ONLY)
    # Le moteur OCR (15 Mo) n'est chargé que par son chemin /static/vendor/tesseract : une seule copie, sous www/static
    shutil.copytree(STATIC_DIR, WWW_DIR, ignore=shutil.ignore_patterns(*DESKTOP_ONLY, "tesseract"))

    # Dupliquer i18n et img sous www/static/ pour compatibilité totale des chemins absolus /static/...
    www_static = os.path.join(WWW_DIR, "static")
    os.makedirs(www_static, exist_ok=True)
    for sub in ("i18n", "img", "vendor", "css", "js", "legal"):
        src_sub = os.path.join(STATIC_DIR, sub)
        dst_sub = os.path.join(www_static, sub)
        if os.path.exists(src_sub):
            shutil.copytree(src_sub, dst_sub, ignore=ignore)

    # Réécrire les références /static/ en chemins relatifs dans www/index.html
    index_path = os.path.join(WWW_DIR, "index.html")
    if os.path.exists(index_path):
        with open(index_path, "r", encoding="utf-8") as f:
            html = f.read()
        html = html.replace('href="/static/', 'href="').replace('src="/static/', 'src="')
        html = html.replace("href='/static/", "href='").replace("src='/static/", "src='")
        with open(index_path, "w", encoding="utf-8") as f:
            f.write(html)

    # Mode démo hors ligne : réponses du jeu de démo enregistrées par scripts/record_mobile_demo.cjs
    demo_src = os.path.join(ROOT_DIR, "resources", "mobile-demo", "snapshot.json")
    if not os.path.exists(demo_src):
        print("[Capacitor] ERREUR : resources/mobile-demo/snapshot.json absent (node scripts/record_mobile_demo.cjs)", file=sys.stderr)
        sys.exit(1)
    os.makedirs(os.path.join(WWW_DIR, "demo"), exist_ok=True)
    shutil.copyfile(demo_src, os.path.join(WWW_DIR, "demo", "snapshot.json"))

    # Vider les textes de licence (traductions JSON et bundle React)
    keys, values = license_keys(os.path.join(STATIC_DIR, "i18n"))
    for base in (WWW_DIR, www_static):
        i18n_dir = os.path.join(base, "i18n")
        for name in os.listdir(i18n_dir):
            if name.endswith(".json"):
                strip_i18n_json(os.path.join(i18n_dir, name), keys)
        bundle = os.path.join(base, "js", "react", "sesterix.js")
        if os.path.exists(bundle):
            n = strip_bundle(bundle, keys)
            print(f"[Capacitor] {os.path.relpath(bundle, ROOT_DIR)} : {n} texte(s) de licence vidé(s).")

    found = leftovers(values)
    if found:
        for path, probe in found:
            print(f"[Capacitor] ERREUR : texte de licence restant dans {os.path.relpath(path, ROOT_DIR)} : {probe!r}", file=sys.stderr)
        sys.exit(1)

    print(f"[Capacitor] Dossier www/ généré avec succès ({WWW_DIR}), sans texte de licence ({len(keys)} clés vidées).")


if __name__ == "__main__":
    main()
