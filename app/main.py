from app.app_paths import env
import sys
import os
import re as _re
import uuid as _uuid
import multiprocessing
from fastapi import FastAPI, UploadFile, File
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse

from app.database import Base, DATA_DIR
from app.init_data import init_db, init_all_profiles_db
import app.models # Important: load models before create_all

import logging
logger = logging.getLogger(__name__)


def resource_path(relative_path):
    """Get absolute path to bundled resource (PyInstaller-aware)."""
    if getattr(sys, 'frozen', False):
        base_path = sys._MEIPASS
    else:
        base_path = os.path.abspath(".")
    return os.path.join(base_path, relative_path)


from contextlib import asynccontextmanager
from starlette.middleware.gzip import GZipMiddleware
from fastapi.middleware.cors import CORSMiddleware


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Cycle de vie de l'application : initialisation au démarrage et nettoyage à l'arrêt."""
    # ── Startup ──
    from app.profile_manager import clean_folders_set_aside, ensure_profiles_initialized
    ensure_profiles_initialized()
    clean_folders_set_aside()
    init_all_profiles_db()
    from app.routers.auto_backup import start_scheduler
    start_scheduler()
    from app.services.bank_sync_scheduler import start_bank_sync_scheduler
    start_bank_sync_scheduler()
    try:
        from app.services.bank_sync_service import init_known_bank_hotfixes
        init_known_bank_hotfixes()
    except Exception as e:
        logger.debug(f"[Startup] Initialisation des correctifs bancaires notice: {e}")
    
    # Start UDP local discovery beacon
    try:
        from app.services.discovery_service import start_discovery_listener
        start_discovery_listener()
    except Exception as e:
        logger.warning(f"[Discovery] Could not start UDP discovery service: {e}")
    
    # Tâches de démarrage, pour chaque profil : plusieurs personnes peuvent utiliser le serveur
    from app.database import SessionLocal
    from app.profile_manager import load_profiles_data
    from app.request_profile import profile_scope
    startup_pids = [p["id"] for p in load_profiles_data().get("profiles", [])]
    for startup_pid in startup_pids:
        with profile_scope(startup_pid):
            # Automatically generate recurrences on startup
            db = SessionLocal()
            try:
                from app.routers.recurrences import generate_recurrences
                generate_recurrences(db=db)
            except Exception as e:
                logger.error(f"Failed to generate recurrences on startup: {e}")
            finally:
                db.close()

            # Purge old actions on startup
            db = SessionLocal()
            try:
                from datetime import datetime, timedelta, timezone
                from app.models import GlobalConfig, ActionHistory
                retention_days = 90
                cfg = db.query(GlobalConfig).filter(GlobalConfig.key == "history_retention_days").first()
                if cfg and cfg.value.isdigit():
                    retention_days = int(cfg.value)
                cutoff = datetime.now(timezone.utc) - timedelta(days=retention_days)
                db.query(ActionHistory).filter(ActionHistory.timestamp < cutoff).delete()
                db.commit()
            except Exception as e:
                logger.error(f"Failed to purge old action history on startup: {e}")
            finally:
                db.close()

            # Étape 5 Auto-Pilote : Rattrapage des suggestions budgétaires au démarrage
            db = SessionLocal()
            try:
                from app.services.budget_service import evaluate_monthly_budget_suggestions, suggest_new_envelopes_deterministic
                evaluate_monthly_budget_suggestions(db, force=False)
                suggest_new_envelopes_deterministic(db, force=False)
            except Exception as e:
                logger.warning(f"[AutoPilot] Échec rattrapage suggestions budgétaires au démarrage: {e}")
            finally:
                db.close()
        
    # Bilan périodique (mode organisation) au démarrage, en tâche de fond, après 30 s pour libérer le démarrage
    try:
        import threading
        from app.services import home_point_report

        def _delayed_startup_report():
            if home_point_report.shutdown_event.wait(30.0):
                return
            for report_pid in startup_pids:
                if home_point_report.shutdown_event.is_set():
                    return
                with profile_scope(report_pid):
                    home_point_report.generate_task(SessionLocal, False)

        report_thread = threading.Thread(target=_delayed_startup_report, daemon=True)
        report_thread.start()
    except Exception as e:
        report_thread = None
        logger.error(f"Bilan périodique non lancé au démarrage : {e}")

    yield

    # ── Shutdown ──
    # Le bilan en cours s'arrête proprement (10 s au plus)
    from app.services import home_point_report as _report
    _report.shutdown_event.set()
    if report_thread and report_thread.is_alive():
        report_thread.join(timeout=10)
        if report_thread.is_alive():
            logger.warning("[Shutdown] Le bilan périodique ne s'est pas arrêté à temps.")


OPENAPI_TAGS = [
    {
        "name": "transactions",
        "description": "Gestion des opérations financières (dépenses, revenus, virements internes, pointage bancaire et ventilation budgétaire).",
    },
    {
        "name": "accounts",
        "description": "Gestion des comptes bancaires (courants, livrets d'épargne, soldes initiaux et archivage).",
    },
    {
        "name": "categories",
        "description": "Arborescence hiérarchique des catégories et sous-catégories de dépenses et recettes.",
    },
    {
        "name": "budgets",
        "description": "Enveloppes budgétaires mensuelles/annuelles, plafonds, ventilation multi-catégories et suggestions d'économies.",
    },
    {
        "name": "autopilot",
        "description": "Centre de contrôle de l'Auto-Pilote : découverte d'enveloppes, recalibrage prédictif EMA, saut automatique et registre de décisions réversibles.",
    },
    {
        "name": "recurrences",
        "description": "Échéancier financier et modèles d'opérations périodiques (abonnements, loyers, salaires, propagation d'échéances).",
    },
    {
        "name": "bank-sync",
        "description": "Synchronisation bancaire directe locale (Woob) : coffre-fort d'identifiants chiffré AES-256 (Fernet) et sas de validation sécurisé.",
    },
    {
        "name": "smart-labels",
        "description": "Normalisation intelligente des libellés bancaires vers tiers marchands et règles de pré-catégorisation.",
    },
    {
        "name": "chat",
        "description": "Assistant financier IA 100% hors-ligne (Ollama) : RAG local sur données financières, synthèse en langage naturel et Function Calling sécurisé.",
    },
    {
        "name": "ai",
        "description": "Services d'enrichissement et d'assistance prédictive par intelligence artificielle locale.",
    },
    {
        "name": "stats",
        "description": "Moteur analytique : bilans financiers, répartition par catégorie, reste à vivre, tendances temporelles et métriques de trésorerie.",
    },
    {
        "name": "simulator",
        "description": "Simulateur patrimonial et prospectif de trésorerie (1 à 30 ans, multi-scénarios, modélisation de l'inflation et saisonnalité).",
    },
    {
        "name": "history",
        "description": "Journal d'audit complet, traçabilité des modifications, snapshots différentiels (diffs JSON) et moteur Undo/Redo.",
    },
    {
        "name": "profiles",
        "description": "Gestion des profils de travail étanches (Personnel, Professionnel, Association) avec isolation des bases SQLite.",
    },
    {
        "name": "cross-profile",
        "description": "Opérations inter-profils : virements miroirs et équilibrage croisé.",
    },
    {
        "name": "csv",
        "description": "Pipeline d'importation de relevés CSV : détection automatique des dialectes bancaires, vérification des doublons et réconciliation.",
    },
    {
        "name": "backup",
        "description": "Sauvegardes manuelles : création d'archives SQLite, téléchargement et restauration de bases de données.",
    },
    {
        "name": "auto_backup",
        "description": "Sauvegardes automatiques périodiques et gestion des politiques de rétention.",
    },
    {
        "name": "maintenance",
        "description": "Maintenance de la base de données : optimisation SQLite (VACUUM / ANALYZE), vérification de cohérence d'intégrité et recalcul des soldes.",
    },
    {
        "name": "notifications",
        "description": "Centre de notifications et alertes : bilans périodiques, dépassements budgétaires, anomalies détectées et rappels d'échéances.",
    },
    {
        "name": "config",
        "description": "Configuration globale de l'application : devise, langue, endpoint Ollama, seuils planchers et préférences d'affichage.",
    },
    {
        "name": "license",
        "description": "Gestion de la licence Sesterix et activation du Mode Organisation (CSE / Association).",
    },
    {
        "name": "OrgUsers",
        "description": "Gestion des utilisateurs et rôles en Mode Organisation (administrateurs, trésoriers, auditeurs).",
    },
    {
        "name": "setup",
        "description": "Assistant de premier démarrage : initialisation guidée des comptes et paramètres initiaux.",
    },
    {
        "name": "diagnostics",
        "description": "Outils de diagnostic technique : état des services internes, métriques de latence et journal des erreurs backend.",
    },
    {
        "name": "system",
        "description": "Endpoints système : santé du serveur (health check), version de l'application, changelog dynamique et téléversement de fichiers.",
    },
]

APP_DESCRIPTION = """
# 🏦 Sesterix - Spécification OpenAPI & Documentation Swagger

API REST locale pour **Sesterix**, application financière personnelle et d'association conçue selon le principe de **Souveraineté Totale des Données (Zero Cloud)**.

## 🔒 Principes d'Architecture & Confidentialité
- **Zero-Cloud & 100% Hors-Ligne** : Toutes les données financières sont stockées localement dans une base SQLite chiffrable et isolée par profil. Aucun appel réseau externe n'est émis.
- **IA Locale Découplée (Ollama)** : L'assistant IA s'exécute sur une instance locale Ollama (`http://localhost:11434`) via RAG local et Function Calling sécurisé, sans télémétrie.
- **Réactivité Événementielle (Zero F5)** : L'application communique en temps réel avec le frontend via des flux SSE et des événements personnalisés du DOM.
- **Isolation Multi-Profils** : Support de profils étanches (Personnel, Professionnel, Association) basculés via `POST /api/profiles/{id}/activate` ; un profil protégé par PIN exige une session déverrouillée.

## 📌 En-têtes Utiles
- `X-OmniBank-Session` : jeton de session renvoyé par `/activate`, requis si le profil actif est protégé par PIN.
- `Content-Type: application/json` pour tous les payloads de mutation POST/PUT.
"""

app = FastAPI(
    title="Sesterix - REST API",
    description=APP_DESCRIPTION,
    version="1.23.7",
    openapi_tags=OPENAPI_TAGS,
    docs_url=None,
    redoc_url=None,
    lifespan=lifespan,
)
# DNS Rebinding Protection (SEC-07)
# Protège l'instance locale contre les attaques par rebinding DNS (domaines externes tiers)
# tout en autorisant :
# - La boucle locale (localhost, 127.0.0.1, ::1, testserver, tauri.localhost)
# - Les réseaux locaux privés (192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12, .local, .lan, hostname)
# - Tailscale (plage CGNAT 100.64.0.0/10, ULA IPv6, domaines MagicDNS *.ts.net, *.tailscale.net)
# - Tout hôte supplémentaire configuré via SESTERIX_ALLOWED_HOSTS (ancien nom : OMNIBANK_ALLOWED_HOSTS)
import ipaddress
import socket
from starlette.datastructures import Headers
from starlette.responses import PlainTextResponse

_TAILSCALE_V4_NET = ipaddress.ip_network("100.64.0.0/10")
_STATIC_ALLOWED_HOSTS = {
    "localhost",
    "127.0.0.1",
    "::1",
    "testserver",
    "tauri.localhost",
}
_ALLOWED_HOST_SUFFIXES = (
    ".localhost",
    ".ts.net",
    ".tailscale.net",
    ".local",
    ".lan",
    ".home",
    ".home.arpa",
)

def _get_local_hostname():
    try:
        return socket.gethostname().lower()
    except Exception:
        return ""

# Nom ou adresse, port facultatif : « x? » ou « x/ » dans Host déplacerait le chemin lu dans request.url
_HOST_HEADER_RX = _re.compile(r"(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]+)(:\d{1,5})?")


def _is_allowed_host(host_header: str) -> bool:
    if not host_header or not _HOST_HEADER_RX.fullmatch(host_header):
        return False
    if host_header.startswith("[") and "]" in host_header:
        host = host_header[1:host_header.index("]")].strip().lower()
    else:
        host = host_header.split(":")[0].strip().lower()

    if not host:
        return False

    # 1. Hôtes statiques autorisés
    if host in _STATIC_ALLOWED_HOSTS:
        return True

    # 2. Nom de machine local
    local_hn = _get_local_hostname()
    if local_hn and host == local_hn:
        return True

    # 3. Suffixes reconnus (Tailscale MagicDNS, LAN mDNS)
    if any(host.endswith(sfx) for sfx in _ALLOWED_HOST_SUFFIXES):
        return True

    # 4. Adresses IP privées, loopback, link-local et Tailscale (IPv4/IPv6)
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_loopback or ip.is_private or ip.is_link_local:
            return True
        if ip.version == 4 and ip in _TAILSCALE_V4_NET:
            return True
    except ValueError:
        pass

    # 5. Noms d'hôtes locaux simples sans point (ex: nom de machine LAN/Tailscale comme 'lenovo-ai350')
    if "." not in host:
        return True

    # 6. Hôtes personnalisés déclarés via variable d'environnement
    extra_hosts = env("ALLOWED_HOSTS", "")
    if extra_hosts:
        allowed_extras = {h.strip().lower() for h in extra_hosts.split(",") if h.strip()}
        if host in allowed_extras:
            return True

    return False


class DNSRebindingMiddleware:
    """Rejette immédiatement les requêtes contenant un en-tête Host externe suspect."""
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return

        headers = Headers(scope=scope)
        host_header = headers.get("host", "").strip()

        if not _is_allowed_host(host_header):
            logger.warning(f"[Security] Requête bloquée par protection DNS rebinding (Host rejeté: '{host_header}')")
            response = PlainTextResponse("Invalid Host header (DNS Rebinding Protection)", status_code=400)
            await response(scope, receive, send)
            return

        await self.app(scope, receive, send)

# Origines des applications (téléphone, Windows). L'interface web n'en a pas besoin : elle est servie par ce serveur.
# Jamais de motif « tout le réseau local » ou « *.ts.net » : n'importe quel site publié là lirait les données (SEC-05).
_CORS_ORIGINS = [
    "http://127.0.0.1:8434",
    "http://localhost:8434",
    "http://127.0.0.1:8435",
    "http://localhost:8435",
    "capacitor://localhost",
    "http://localhost",
    "https://localhost",
    "tauri://localhost",
    "https://tauri.localhost",
]

# Écritures venues d'un autre site (CSRF) : une page web visitée peut envoyer un formulaire ou un fichier
# vers 127.0.0.1 ou vers le serveur du réseau local sans que CORS l'en empêche (CORS ne bloque que la
# lecture de la réponse). Sans code PIN, rien ne distinguait ces requêtes de celles de l'application.
# Le navigateur joint toujours l'en-tête Origin à un POST/PUT/PATCH/DELETE : seuls la même adresse que
# le serveur et les origines déjà admises par CORS passent. Les clients hors navigateur (scripts, tests,
# appli Windows côté Rust) n'envoient pas d'Origin et ne sont pas concernés.
from urllib.parse import urlsplit as _urlsplit

_WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


def _hostname(value: str) -> str:
    """Nom d'hôte sans port d'un en-tête Host ou X-Forwarded-Host (IPv6 entre crochets accepté)."""
    value = (value or "").split(",")[0].strip().lower()
    if value.startswith("[") and "]" in value:
        return value[1:value.index("]")]
    return value.split(":")[0]


def _is_allowed_write_origin(origin: str, headers) -> bool:
    if origin in _CORS_ORIGINS:
        return True
    origin_host = (_urlsplit(origin).hostname or "").lower()  # "null" (fichier local, iframe isolée) -> ""
    if not origin_host:
        return False
    # Même site que le serveur. X-Forwarded-Host (proxy inverse) : une page d'un autre site ne peut pas
    # poser cet en-tête sans déclencher un contrôle CORS préalable, qu'elle ne passerait pas.
    if origin_host in (_hostname(headers.get("host", "")), _hostname(headers.get("x-forwarded-host", ""))):
        return True
    extra_hosts = {h.strip().lower() for h in env("ALLOWED_HOSTS", "").split(",") if h.strip()}
    return origin_host in extra_hosts


# Ces lectures lancent une vraie connexion à la banque : gardées comme une écriture
_BANK_STREAM = _re.compile(r"^/api/bank-sync/connections/[^/]+/(?:test|sync)-stream/?$")


def _opened_by_the_app(headers) -> bool:
    """Lecture sans en-tête Origin : le navigateur dit d'où elle part (Sec-Fetch-Site), sauf vers une adresse http
    du réseau local ; là, c'est la page d'origine (Referer) qui doit être la nôtre. Une autre page peut la taire,
    pas la remplacer."""
    if "text/event-stream" not in headers.get("accept", ""):
        return False
    site = headers.get("sec-fetch-site")
    if site is not None:
        return site == "same-origin"
    referer = _urlsplit(headers.get("referer", ""))
    return bool(referer.hostname) and _is_allowed_write_origin(f"{referer.scheme}://{referer.netloc}", headers)


class CrossSiteWriteGuard:
    """Refuse les écritures envoyées par une page d'un autre site (en-tête Origin étranger)."""
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        starts_statement = scope["type"] == "http" and bool(_BANK_STREAM.match(scope.get("path", "")))
        if scope["type"] != "http" or (scope.get("method", "GET") not in _WRITE_METHODS and not starts_statement):
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        origin = headers.get("origin")
        if starts_statement and origin is None and not _opened_by_the_app(headers):
            origin = "null"  # image, lien ou script d'une autre page, pas le flux ouvert par l'appli
        if origin is None or _is_allowed_write_origin(origin.strip(), headers):
            await self.app(scope, receive, send)
            return
        logger.warning(f"[Security] Requête refusée : elle est venue d'un autre site (Origin: '{origin}', chemin {scope.get('path')})")
        response = PlainTextResponse("Cross-site request refused", status_code=403)
        await response(scope, receive, send)


# Protection PIN (SEC-08) : si le profil actif a un PIN, toute donnée exige une session déverrouillée.
# Déclaré avant CORS pour que les réponses 401 portent les en-têtes CORS (app mobile).
import re as _re
from starlette.responses import JSONResponse as _JSONResponse

_PIN_PROTECTED_PREFIXES = ("/api/", "/uploads/", "/data/uploads/")
_PIN_PUBLIC_ROUTES = [
    ("GET", _re.compile(r"^/api/(health|version|changelog|system/discovery)/?$")),
    ("GET", _re.compile(r"^/api/notifications/since/?$")),
    ("GET", _re.compile(r"^/api/profiles/?$")),
    ("GET", _re.compile(r"^/api/profiles/active/?$")),
    ("POST", _re.compile(r"^/api/profiles/lock/?$")),
    ("POST", _re.compile(r"^/api/profiles/[^/]+/activate/?$")),
    ("POST", _re.compile(r"^/api/profiles/[^/]+/pin/recover/?$")),
    ("POST", _re.compile(r"^/api/phone-access/pair/?$")),
]

@app.middleware("http")
async def pin_session_guard(request, call_next):
    """Fixe le profil de la requête (app.request_profile), puis exige la session PIN de ce profil."""
    path = request.scope["path"]  # celui du routeur ; request.url dépend de l'en-tête Host, choisi par le client
    if request.method == "OPTIONS" or not path.startswith(_PIN_PROTECTED_PREFIXES):
        return await call_next(request)
    is_public = any(request.method == m and rx.match(path) for m, rx in _PIN_PUBLIC_ROUTES)

    from app.profile_manager import get_active_profile, has_pin, profile_exists
    from app.request_profile import profile_scope, requested_profile_id
    from app.services import pin_session, profile_presence

    # Profil nommé par le client, sinon le profil par défaut (clients d'avant les profils simultanés).
    pid = requested_profile_id(request)
    if pid and not profile_exists(pid):
        if not is_public:
            return _JSONResponse(
                status_code=409,
                content={"detail": "Ce profil n'existe plus.", "code": "profile_unknown", "profile_id": pid},
            )
        pid = None
    if not is_public:
        # Fixé une fois pour toute la requête : le profil par défaut pouvait changer entre le contrôle du PIN et la lecture
        pid = pid or get_active_profile()["id"]

    with profile_scope(pid):
        if not is_public:
            active = get_active_profile()
            if has_pin(active) and not pin_session.is_valid(pin_session.get_request_token(request), active["id"]):
                return _JSONResponse(
                    status_code=401,
                    content={"detail": "Profil verrouillé : code PIN requis.", "code": "pin_required", "profile_id": active["id"]},
                )
            profile_presence.seen(profile_presence.client_key(request), active["id"])
        return await call_next(request)

@app.middleware("http")
async def client_platform_scope(request, call_next):
    """Plateforme du client (en-tête X-OmniBank-Platform), lue par les fiches de l'assistant IA."""
    from app import client_platform
    token = client_platform.set_from_header(request.headers.get(client_platform.PLATFORM_HEADER, ""))
    try:
        return await call_next(request)
    finally:
        client_platform.reset(token)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)
app.add_middleware(GZipMiddleware, minimum_size=500)
app.add_middleware(DNSRebindingMiddleware)
app.add_middleware(CrossSiteWriteGuard)

# Accès depuis le téléphone (appli Windows) : sans effet tant que le moteur n'écoute que sur 127.0.0.1.
from app.routers.phone_access import PhoneAccessGuard
app.add_middleware(PhoneAccessGuard)

@app.middleware("http")
async def no_cache_api_responses(request, call_next):
    response = await call_next(request)
    if request.scope["path"].startswith("/api/"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
        response.headers["Pragma"] = "no-cache"
    return response


# Le texte venu d'ailleurs (libellés de banque, fichiers importés, réponses de l'IA) est échappé à l'affichage ; si un
# oubli laissait passer un script, cette politique l'empêche de charger du code ou d'envoyer des données hors de
# l'application. Les gestionnaires onclick en ligne imposent 'unsafe-inline'. ipc: et http://ipc.localhost : appels
# de l'app Windows (Tauri) vers son cœur natif (version, mise à jour). 'wasm-unsafe-eval' : le moteur OCR des captures
# d'achats (WebAssembly, livré avec l'application) ; il n'autorise ni eval() ni code venu d'ailleurs.
CONTENT_SECURITY_POLICY = "; ".join([
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' ipc: http://ipc.localhost",
    "media-src 'self' blob:",
    "frame-src 'self' blob: data:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
])
_CSP_EXEMPT = ("/docs", "/redoc", "/openapi.json")


@app.middleware("http")
async def content_security_policy(request, call_next):
    response = await call_next(request)
    if not request.scope["path"].startswith(_CSP_EXEMPT):
        response.headers.setdefault("Content-Security-Policy", CONTENT_SECURITY_POLICY)
    return response

class NoCacheStaticFiles(StaticFiles):
    def file_response(self, *args, **kwargs) -> FileResponse:
        response = super().file_response(*args, **kwargs)
        response.headers["Cache-Control"] = "no-cache, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        return response

# Mount static files from bundled resources
static_dir = resource_path("static")
os.makedirs(static_dir, exist_ok=True)
app.mount("/static", NoCacheStaticFiles(directory=static_dir), name="static")

# Dynamic user uploads serving per active profile
from app.database import get_current_uploads_dir
from fastapi import HTTPException
from fastapi.responses import FileResponse

# Pièces jointes : seuls les images et le PDF s'affichent dans l'application. Les autres fichiers (HTML, SVG...)
# sont téléchargés et isolés : un fichier piégé, importé avec un relevé, ne peut pas exécuter de script ici.
_INLINE_UPLOAD_TYPES = {".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".avif"}


def _upload_response(path: str) -> FileResponse:
    headers = {"X-Content-Type-Options": "nosniff"}
    if os.path.splitext(path)[1].lower() in _INLINE_UPLOAD_TYPES:
        return FileResponse(path, headers=headers)
    headers["Content-Security-Policy"] = "sandbox; default-src 'none'"
    return FileResponse(path, headers=headers, filename=os.path.basename(path))


@app.get("/uploads/{file_path:path}")
async def serve_upload(file_path: str):
    uploads_dir = get_current_uploads_dir()
    full_path = os.path.join(uploads_dir, file_path)
    # Protection path traversal (SEC-02)
    resolved_uploads = os.path.realpath(uploads_dir)
    resolved_full = os.path.realpath(full_path)
    if not (resolved_full == resolved_uploads or resolved_full.startswith(resolved_uploads + os.sep)):
        raise HTTPException(status_code=400, detail="Chemin d'accès invalide.")
    if not os.path.isfile(full_path):
        # Fallback pour rétrocompatibilité : dossier global uploads/ (celui du profil d'origine, sauf s'il a un PIN)
        from app.profile_manager import get_active_profile, get_profile, has_pin
        if get_active_profile()["id"] != "default" and has_pin(get_profile("default")):
            raise HTTPException(status_code=404, detail="Fichier introuvable.")
        fallback_dir = os.path.join(DATA_DIR, "uploads")
        fallback_path = os.path.join(fallback_dir, file_path)
        resolved_fallback = os.path.realpath(fallback_dir)
        resolved_fallback_path = os.path.realpath(fallback_path)
        if not (resolved_fallback_path == resolved_fallback or resolved_fallback_path.startswith(resolved_fallback + os.sep)):
            raise HTTPException(status_code=400, detail="Chemin d'accès invalide.")
        if os.path.isfile(fallback_path):
            return _upload_response(fallback_path)
        raise HTTPException(status_code=404, detail="Fichier introuvable.")
    return _upload_response(full_path)

@app.get("/data/uploads/{file_path:path}")
async def serve_upload_compat(file_path: str):
    return await serve_upload(file_path)

from app.services.diagnostic_service import DiagnosticLogHandler, record_backend_exception

# Attach memory log handler to root logger
root_logger = logging.getLogger()
root_logger.setLevel(logging.INFO)
logging.getLogger("app").setLevel(logging.INFO)

if not any(type(h) is logging.StreamHandler for h in root_logger.handlers):
    console_handler = logging.StreamHandler()
    console_handler.setLevel(logging.INFO)
    console_handler.setFormatter(logging.Formatter("[%(levelname)s] [%(name)s] %(message)s"))
    root_logger.addHandler(console_handler)

diag_handler = DiagnosticLogHandler()
diag_handler.setLevel(logging.INFO)
diag_formatter = logging.Formatter("[%(levelname)s] [%(name)s] %(message)s")
diag_handler.setFormatter(diag_formatter)
root_logger.addHandler(diag_handler)

from app.routers import (
    purchase_captures,
    transactions,
    categories,
    recurrences,
    stats,
    accounts,
    config,
    chat,
    csv_manager,
    ai_helpers,
    budgets,
    backup,
    auto_backup,
    setup,
    maintenance,
    org_users,
    license,
    shared_mode,
    notifications,
    history,
    profiles,
    cross_profile,
    simulator,
    bank_sync,
    bank_sync_vault,
    bank_sync_pending,
    restore_points,
    diagnostics,
    smart_labels,
    autopilot,
    home_point,
    phone_access,
)

app.include_router(transactions.router)
app.include_router(categories.router)
app.include_router(recurrences.router)
app.include_router(stats.router)
app.include_router(accounts.router)
app.include_router(config.router)
app.include_router(chat.router)
app.include_router(purchase_captures.router)
app.include_router(backup.router)
app.include_router(auto_backup.router)
app.include_router(csv_manager.router)
app.include_router(ai_helpers.router)
app.include_router(budgets.router)
app.include_router(setup.router)
app.include_router(maintenance.router)
app.include_router(org_users.router)
app.include_router(license.router)
app.include_router(shared_mode.router)
app.include_router(notifications.router)
app.include_router(history.router)
app.include_router(profiles.router)
app.include_router(cross_profile.router)
app.include_router(simulator.router)
app.include_router(bank_sync.router)
app.include_router(bank_sync_vault.router)
app.include_router(bank_sync_pending.router)
app.include_router(diagnostics.router)
app.include_router(smart_labels.router)
app.include_router(autopilot.router)
app.include_router(restore_points.router)
app.include_router(home_point.router)
app.include_router(phone_access.router)
app.include_router(phone_access.page_router)

from app.services.web_push import register_notification_push_hooks
register_notification_push_hooks()

from starlette.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException
from fastapi.exceptions import RequestValidationError
from fastapi import Request
from app.profile_manager import ProfileNotFoundError

@app.exception_handler(ProfileNotFoundError)
async def profile_not_found_handler(request: Request, exc: ProfileNotFoundError):
    """Profil supprimé pendant la requête : jamais de repli sur un autre profil."""
    return JSONResponse(
        status_code=409,
        content={"detail": "Ce profil n'existe plus.", "code": "profile_unknown", "profile_id": exc.profile_id},
    )


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    if isinstance(exc, (StarletteHTTPException, RequestValidationError)):
        raise exc
    logger.error(f"Uncaught exception on {request.method} {request.scope['path']}: {exc}", exc_info=True)
    from app.request_profile import requested_profile_id
    record_backend_exception(exc, context=f"{request.method} {request.scope['path']}", profile_id=requested_profile_id(request))
    return JSONResponse(
        status_code=500,
        content={"detail": "Erreur interne du serveur."}
    )




# ── Cache-busting: compute a short hash from all local static assets ──────────
import hashlib, re
_asset_hash = None

def _compute_asset_hash():
    """Compute a short hash from the contents of all local JS/CSS files."""
    global _asset_hash
    if _asset_hash:
        return _asset_hash
    h = hashlib.md5()
    for root, dirs, files in os.walk(static_dir):
        for fn in sorted(files):
            if fn.endswith(('.js', '.css')):
                fpath = os.path.join(root, fn)
                try:
                    h.update(open(fpath, 'rb').read())
                except Exception:
                    pass
    # Also mix in the version from package.json for extra safety
    try:
        import json as _json
        pkg = os.path.join(os.path.abspath('.'), "package.json")
        if not os.path.exists(pkg):
            pkg = resource_path("package.json")
        with open(pkg, "r") as f:
            h.update(_json.load(f).get("version", "0").encode())
    except Exception:
        pass
    _asset_hash = h.hexdigest()[:10]
    logger.info(f"[Cache-Bust] Asset hash: {_asset_hash}")
    return _asset_hash

_spa_html_cache = None

def _get_spa_html():
    """Read index.html and inject cache-busting query strings into local asset URLs."""
    global _spa_html_cache
    if _spa_html_cache and getattr(sys, 'frozen', False):
        return _spa_html_cache
    
    index_path = os.path.join(resource_path("static"), "index.html")
    with open(index_path, "r", encoding="utf-8") as f:
        html = f.read()
    
    asset_hash = _compute_asset_hash()
    
    # Replace existing ?v=xxx or add ?v=hash to all local /static/ asset references
    # Matches: src="/static/..." or href="/static/..." with optional existing ?v=...
    def _replace_asset_url(match):
        prefix = match.group(1)  # src=" or href="
        path = match.group(2)    # /static/path/to/file.ext
        suffix = match.group(4)  # closing quote
        return f'{prefix}{path}?v={asset_hash}{suffix}'
    
    html = re.sub(
        r'((?:src|href)=["\'])(/static/[^"\'?]+)(\?[^"\']*)?(["\'])',
        _replace_asset_url,
        html
    )
    
    _spa_html_cache = html
    return html


from fastapi.openapi.docs import (
    get_swagger_ui_html,
    get_swagger_ui_oauth2_redirect_html,
    get_redoc_html,
)

@app.get("/docs", include_in_schema=False)
async def custom_swagger_ui_html():
    swagger_vendor = os.path.join(static_dir, "vendor", "swagger-ui")
    has_local_bundle = os.path.exists(os.path.join(swagger_vendor, "swagger-ui-bundle.js"))
    return get_swagger_ui_html(
        openapi_url="/openapi.json",
        title="Sesterix - Swagger UI",
        swagger_js_url="/static/vendor/swagger-ui/swagger-ui-bundle.js" if has_local_bundle else "https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui-bundle.js",
        swagger_css_url="/static/vendor/swagger-ui/swagger-ui.css" if has_local_bundle else "https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui.css",
        swagger_favicon_url="/static/favicon.ico",
    )

@app.get("/docs/oauth2-redirect", include_in_schema=False)
async def swagger_ui_redirect():
    return get_swagger_ui_oauth2_redirect_html()

@app.get("/redoc", include_in_schema=False)
async def custom_redoc_html():
    swagger_vendor = os.path.join(static_dir, "vendor", "swagger-ui")
    has_local_redoc = os.path.exists(os.path.join(swagger_vendor, "redoc.standalone.js"))
    return get_redoc_html(
        openapi_url="/openapi.json",
        title="Sesterix - ReDoc",
        redoc_js_url="/static/vendor/swagger-ui/redoc.standalone.js" if has_local_redoc else "https://cdn.jsdelivr.net/npm/redoc@next/bundles/redoc.standalone.js",
        redoc_favicon_url="/static/favicon.ico",
    )

@app.get("/")
def serve_spa():
    from fastapi.responses import HTMLResponse
    headers = {
        "Cache-Control": "no-cache, no-store, must-revalidate",
        "Pragma": "no-cache",
        "Expires": "0"
    }
    return HTMLResponse(content=_get_spa_html(), media_type="text/html", headers=headers)


@app.get("/sw.js", include_in_schema=False)
def serve_service_worker():
    sw_path = os.path.join(static_dir, "sw.js")
    if not os.path.isfile(sw_path):
        raise HTTPException(status_code=404, detail="Service Worker introuvable.")
    return FileResponse(
        sw_path,
        media_type="application/javascript",
        headers={
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Pragma": "no-cache",
            "Service-Worker-Allowed": "/",
        },
    )


@app.get("/manifest.webmanifest", include_in_schema=False)
def serve_web_manifest():
    manifest_path = os.path.join(static_dir, "manifest.webmanifest")
    if not os.path.isfile(manifest_path):
        raise HTTPException(status_code=404, detail="Manifest introuvable.")
    return FileResponse(
        manifest_path,
        media_type="application/manifest+json",
        headers={"Cache-Control": "no-cache"},
    )


@app.get("/api/health", tags=["system"], summary="Vérification de santé du serveur")
def health_check():
    return {"status": "ok"}


@app.get("/api/version", tags=["system"], summary="Version courante de l'application")
def get_version():
    """Return the app version from package.json."""
    import json
    try:
        pkg_path = resource_path("package.json")
        if not os.path.exists(pkg_path):
            # Fallback: try parent dir in dev mode
            pkg_path = os.path.join(os.path.abspath('.'), "package.json")
        with open(pkg_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        version = data.get("version", "?")
    except Exception:
        version = "?"
    # Ancienne image Docker aschefr/omnibank-local (docker/Dockerfile.legacy-image) : l'appli affiche comment changer d'image.
    return {"version": version, "legacy_image": bool(os.environ.get("SESTERIX_LEGACY_IMAGE"))}


@app.get("/api/system/discovery", tags=["system"], summary="Métadonnées de découverte réseau (Mobile & LAN)")
def system_discovery():
    """Retourne les informations d'identification du serveur pour l'auto-découverte mobile."""
    ver_info = get_version()
    hn = _get_local_hostname() or "sesterix-server"
    return {
        "app": "OmniBank-Local",
        "name": f"Sesterix ({hn})",
        "hostname": hn,
        "version": ver_info.get("version", "1.2.11"),
        "status": "ok",
    }


# In-memory changelog cache (per file) with mtime check to avoid repeated file reads while remaining dynamic
_changelog_cache = {}

def _find_changelog(filename):
    candidates = [
        resource_path(filename),
        os.path.join(os.path.abspath('.'), filename),
        os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", filename),
    ]
    return next((p for p in candidates if os.path.exists(p)), None)

def parse_changelog(filename="CHANGELOG.md"):
    import re
    changelog_path = _find_changelog(filename)
    if not changelog_path:
        if filename == "CHANGELOG.md":
            logger.warning("[changelog] CHANGELOG.md not found at any known path.")
        return []

    try:
        mtime = os.path.getmtime(changelog_path)
        cached = _changelog_cache.get(filename)
        if cached and cached[0] == mtime:
            return cached[1]

        releases = []
        current_release = None
        release_pattern = re.compile(r'^##\s+\[?([0-9a-zA-Z\.\-]+)\]?(?:\s*-\s*([0-9\-]+))?')

        with open(changelog_path, "r", encoding="utf-8") as f:
            lines = f.readlines()

        for line in lines:
            match = release_pattern.match(line.strip())
            if match:
                if current_release:
                    releases.append(current_release)
                current_release = {
                    "version": match.group(1),
                    "date": match.group(2) or "",
                    "content": []
                }
            elif current_release is not None:
                current_release["content"].append(line)

        if current_release:
            releases.append(current_release)

        # Clean up contents
        for r in releases:
            r["notes"] = "".join(r["content"]).strip()
            del r["content"]

        _changelog_cache[filename] = (mtime, releases)
        return releases
    except Exception as e:
        logger.error(f"[changelog] Error parsing {filename}: {e}")
        return []

def _localized_changelog(lang=None):
    """English changelog is the reference; releases translated in CHANGELOG.<lang>.md replace their notes."""
    releases = parse_changelog()
    code = (lang or "").lower()[:2]
    if not releases or code in ("", "en") or not code.isalpha():
        return releases
    translated = {r["version"]: r["notes"] for r in parse_changelog(f"CHANGELOG.{code}.md")}
    if not translated:
        return releases
    return [{**r, "notes": translated.get(r["version"], r["notes"])} for r in releases]

@app.get("/api/changelog", tags=["system"], summary="Historique des versions et notes de publication")
def get_changelog(version: str = None, lang: str = None):
    """Return parsed release notes from local CHANGELOG.md with full history (translated notes when CHANGELOG.<lang>.md has them)."""
    releases = _localized_changelog(lang)
    if not releases:
        return {"version": version or "?", "notes": "", "pub_date": "", "name": "Sesterix", "history": []}

    # Find requested version or fall back to latest
    target_release = None
    if version:
        for r in releases:
            if r["version"] == version:
                target_release = r
                break

    if not target_release:
        target_release = releases[0]

    return {
        "version": target_release["version"],
        "notes": target_release["notes"],
        "pub_date": target_release["date"],
        "name": f"Sesterix v{target_release['version']}",
        "history": releases
    }


def _safe_filename(raw_name: str) -> str:
    """Sanitise un nom de fichier uploadé : supprime les composants de chemin et caractères dangereux."""
    normalized = raw_name.replace('\\', '/') if raw_name else ""
    base = os.path.basename(normalized) if normalized else ""
    safe = _re.sub(r'[^\w\-.]', '_', base)
    if not safe or safe.startswith('.'):
        safe = f"upload_{_uuid.uuid4().hex[:8]}"
    return safe


MAX_UPLOAD_SIZE = 50 * 1024 * 1024  # 50 Mo limit (SEC-06)

@app.post("/api/upload", tags=["system"], summary="Téléversement sécurisé de fichiers (max 50 Mo)")
async def upload_file(file: UploadFile = File(...)):
    target_dir = get_current_uploads_dir()
    os.makedirs(target_dir, exist_ok=True)
    safe_name = _safe_filename(file.filename)
    file_location = os.path.join(target_dir, safe_name)
    # Double vérification : le chemin résolu doit rester dans target_dir (SEC-02)
    resolved_target = os.path.realpath(target_dir)
    resolved_file = os.path.realpath(file_location)
    if not (resolved_file == resolved_target or resolved_file.startswith(resolved_target + os.sep)):
        raise HTTPException(status_code=400, detail="Nom de fichier invalide.")
    
    total_size = 0
    with open(file_location, "wb+") as file_object:
        while True:
            chunk = await file.read(64 * 1024)
            if not chunk:
                break
            total_size += len(chunk)
            if total_size > MAX_UPLOAD_SIZE:
                file_object.close()
                if os.path.exists(file_location):
                    try:
                        os.remove(file_location)
                    except Exception:
                        pass
                raise HTTPException(status_code=413, detail="Le fichier dépasse la taille maximale autorisée (50 Mo).")
            file_object.write(chunk)
    return {"path": f"/uploads/{safe_name}"}


if __name__ == "__main__":
    multiprocessing.freeze_support()
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8434, log_level="info")

# Hot reload trigger for schema updates
