"""
OmniBank-Local — Service d'orchestration de la synchronisation bancaire.
Intègre l'authentification Woob, le flux 2FA interactif, la prévisualisation
du rapprochement bancaire et l'enregistrement définitif des écritures.
"""

import hashlib
import json
import logging
import time
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable, Dict, List, Optional

from sqlalchemy import func
from sqlalchemy.orm import Session
from woob.core import Woob
from woob.exceptions import (
    AppValidation,
    AppValidationError,
    BrowserIncorrectPassword,
    BrowserQuestion,
    DecoupledValidation,
    ModuleInstallError,
    NeedInteractiveFor2FA,
    OTPQuestion,
    SentOTPQuestion,
)

from app.models import Account, BankConnection, Transaction
from app.schemas.bank_sync_schemas import RemoteAccountOut
from app.services.bank_sync.backend_names import hand_over_backend_state
from app.services.bank_sync.opening_balance import (
    accounts_without_bank_history,
    align_opening_balances,
    settle_old_twins,
    accounts_to_align,
)
from app.services.bank_sync.twofa_manager import (
    _TWOFA_SESSIONS,
    is_2fa_session_cancelled,
)
from app.services.bank_sync.woob_adapter import (
    _clean_str,
    _format_account_type,
    INCORRECT_PASSWORD_MESSAGE,
    clean_error_message,
)
from app.services.bank_sync.woob_adapter import (
    _apply_module_hotfixes as default_apply_hotfixes,
)
from app.services.bank_sync.woob_adapter import (
    get_woob as default_get_woob,
    get_woob_storage as default_get_woob_storage,
    refresh_index_if_due,
)
from app.services.credential_vault import CredentialVault
from app.services.history_service import record_action, snapshot_entity

logger = logging.getLogger(__name__)


def _get_woob() -> Woob:
    """Accès dynamique supportant le monkeypatching de bss.get_woob dans les tests existants."""
    import app.services.bank_sync_service as bss
    if hasattr(bss, "get_woob") and bss.get_woob is not None:
        return bss.get_woob()
    return default_get_woob()


def _get_woob_storage():
    """Accès dynamique supportant le stockage de sessions et cookies 2FA."""
    import app.services.bank_sync_service as bss
    if hasattr(bss, "get_woob_storage") and bss.get_woob_storage is not None:
        return bss.get_woob_storage()
    return default_get_woob_storage()


def _connection_instance_name(db: Session, connection: BankConnection) -> str:
    """Nom de la connexion dans woob, propre au profil : sa session bancaire n'est pas celle d'un autre profil."""
    from app.services.bank_sync.backend_names import backend_instance_name
    return backend_instance_name(_profile_of(db), connection.id, connection.backend)


def _profile_of(db: Session) -> str:
    from app.database import profile_id_for_session
    from app.profile_manager import get_active_profile
    return profile_id_for_session(db) or get_active_profile()["id"]


def _connection_deleted(db: Session, connection_id: int, profile_id: str) -> bool:
    from sqlalchemy.exc import SQLAlchemyError
    from app.profile_manager import get_profile
    if get_profile(profile_id) is None:
        return True
    try:
        return db.query(BankConnection.id).filter(BankConnection.id == connection_id).first() is None
    except SQLAlchemyError:
        return False


def _apply_hotfixes(w: Woob, backend_name: str, backend: Any = None):
    """Accès dynamique supportant le monkeypatching de bss._apply_module_hotfixes."""
    import app.services.bank_sync_service as bss
    if hasattr(bss, "_apply_module_hotfixes") and bss._apply_module_hotfixes is not None:
        return bss._apply_module_hotfixes(w, backend_name, backend=backend)
    return default_apply_hotfixes(w, backend_name, backend=backend)


def module_params(credentials: Dict[str, Any]) -> Dict[str, Any]:
    """Réglages remis au module bancaire : sans valeur vide, et sans les réglages internes de woob (« _… »), qui
    pourraient détourner la connexion à la banque ou en écrire le contenu dans un fichier."""
    return {k: v for k, v in credentials.items() if v is not None and v != "" and not str(k).startswith("_")}


def _safe_unload_backend(w: Any, instance_name: str):
    """Décharge proprement une instance backend dans Woob et sauvegarde l'état sur disque."""
    instances = getattr(w, "backend_instances", None)
    if isinstance(instances, dict) and instance_name in instances:
        try:
            if hasattr(w, "unload_backends"):
                w.unload_backends([instance_name])
            else:
                instances.pop(instance_name, None)
        except Exception as err:
            logger.debug(f"[BankSync] Erreur lors du déchargement de '{instance_name}': {err}")


MAX_CATCH_UP_DAYS = 75
# Premier relevé d'un compte (aucune ligne pointée) : tout l'historique que la banque veut bien donner
FIRST_STATEMENT_DAYS = 3650
CATCH_UP_MARGIN_DAYS = 7


def _catch_up_days(db: Session, account_id: int, base_days: int) -> int:
    """Jours à relever pour ne rien manquer depuis la dernière ligne traitée du compte, avec une marge pour les lignes
    arrivées en retard. Borné : au-delà, on repasserait sur d'anciennes lignes pointées sans empreinte bancaire,
    qui ne se reconnaissent plus et reviendraient en doublon."""
    today = date.today()
    last_line = db.query(func.max(Transaction.date_operation)).filter(
        Transaction.reconciliation_date.isnot(None),
        Transaction.date_operation <= today,
        (Transaction.from_account_id == account_id) | (Transaction.to_account_id == account_id),
    ).scalar()
    if not last_line:
        return base_days
    return max(base_days, min((today - last_line).days + CATCH_UP_MARGIN_DAYS, MAX_CATCH_UP_DAYS))


# Le débit d'un paiement carte porte en pratique la date du paiement, parfois le lendemain
COMING_POSTED_MAX_DAYS = 3
_TRUNCATED_LABEL_MIN = 12


def _same_bank_label(coming_label: str, posted_label: str, places: frozenset) -> bool:
    """La banque coupe et abrège autrement le libellé à venir et le libellé débité
    (« CONFISERIE LA RO VIL » / « CONFISERIE LA ROSE ») : même libellé, l'un est l'autre coupé,
    ou un mot de commerçant en commun (pas un nom de ville)."""
    from app.services.recurrence_detector import label_words
    from app.services.smart_label.places import is_place_token
    a, b = (" ".join((label or "").upper().split()) for label in (coming_label, posted_label))
    if not a or not b:
        return False
    if a == b:
        return True
    short, long_ = sorted((a, b), key=len)
    if len(short) >= _TRUNCATED_LABEL_MIN and long_.startswith(short[:max(_TRUNCATED_LABEL_MIN, len(short) - 3)]):
        return True
    shared = label_words(coming_label) & label_words(posted_label)
    return any(not is_place_token(word, places) for word in shared)


class LineFingerprints:
    """Empreintes des lignes d'un compte dans un relevé : jour, montant et libellé. Deux achats identiques le même jour
    (deux tickets de bus) sont deux lignes : la deuxième a sa propre empreinte, sinon elle ne serait jamais comptée.
    Une ligne que la banque envoie deux fois, avec le même identifiant, n'en fait qu'une (rend None)."""

    def __init__(self, backend: str, remote_id: str):
        self.start = f"{backend}_{remote_id}_"
        self.seen: Dict[str, List[str]] = {}
        self.is_twin = False  # la dernière ligne lue en répète une autre du même jour

    def next(self, tx, day: date, raw_amount: float, label: str) -> Optional[str]:
        text = f"{self.start}{day}_{raw_amount}_{label}"
        bank_id = _clean_str(getattr(tx, "id", None), "")
        ids = self.seen.setdefault(text, [])
        if bank_id and bank_id in ids:
            return None
        ids.append(bank_id)
        self.is_twin = len(ids) > 1
        rank = f"_n{len(ids)}" if self.is_twin else ""
        return hashlib.sha256((text + rank).encode("utf-8")).hexdigest()[:12]


def remember_second_lines(db: Session, lines: List[Dict[str, Any]], matches: list) -> None:
    """Virement déjà pointé par l'autre compte et retrouvé par cette ligne : il la retient. Le relevé suivant le
    reconnaît par sa ligne, au lieu de le deviner encore au montant et à la date."""
    found = {m["id"]: line["csv_id"] for line, m in zip(lines, matches) if m and m.get("is_mirror_transfer") and m.get("already_reconciled")}
    if not found:
        return
    known = Transaction.carried_lines(db, Transaction.carries_line(*found.values()))
    for tx in db.query(Transaction).filter(Transaction.id.in_(found), Transaction.reconciliation_date.isnot(None),
                                           Transaction.is_skipped.isnot(True),
                                           Transaction.from_account_id.isnot(None), Transaction.to_account_id.isnot(None)):
        if found[tx.id] not in known:
            tx.hold_line(found[tx.id])
    db.commit()


def drop_coming_already_posted(history_raw: list, coming_raw: list, acc_label: str = "",
                               places: frozenset = frozenset()) -> list:
    """Retire les opérations à venir que la banque liste encore alors que leur débit figure déjà dans l'historique
    du même relevé (paiement carte entre les deux listes). Débit = même montant, libellé du même commerçant, daté
    du jour de l'opération à venir ou de quelques jours après. Chaque ligne débitée ne sert qu'une fois : deux
    achats identiques dont un seul est débité gardent l'autre à venir."""
    def label(item):
        return item.get("raw_description") or item.get("description") or ""

    # Paires possibles, les plus proches en date d'abord
    pairs = sorted(
        (
            ((h["tx_date_obj"] - c["tx_date_obj"]).days, ci, hi)
            for ci, c in enumerate(coming_raw)
            for hi, h in enumerate(history_raw)
            if round(h["raw_amount"], 2) == round(c["raw_amount"], 2)
            and 0 <= (h["tx_date_obj"] - c["tx_date_obj"]).days <= COMING_POSTED_MAX_DAYS
            and _same_bank_label(label(c), label(h), places)
        ),
        key=lambda pair: pair[0],
    )
    dropped, used_posted = set(), set()
    for _gap, ci, hi in pairs:
        if ci in dropped or hi in used_posted:
            continue
        dropped.add(ci)
        used_posted.add(hi)
        logger.info(
            f"[BankSync] [{acc_label}] Opération à venir du {coming_raw[ci]['date_operation']} ignorée : "
            f"déjà débitée le {history_raw[hi]['date_operation']} dans ce relevé"
        )
    return [c for ci, c in enumerate(coming_raw) if ci not in dropped]


def evaluate_historical_fingerprint(
    db: Session,
    account_id: int,
    incoming_txs: List[Dict[str, Any]],
    cutoff_date: Optional[date] = None,
    min_history_threshold: int = 5
) -> Dict[str, Any]:
    """
    Garde-fou d'intégrité basé sur l'empreinte historique des relevés bancaires.
    Compare les transactions du relevé entrant avec les opérations déjà connues en base.

    Règles :
    - Cold Start : si le compte possède moins de `min_history_threshold` transactions
      récentes en base (ex: compte neuf ou importé), aucun blocage n'est appliqué.
    - Compte Établi (Warm) : si le compte possède >= `min_history_threshold` transactions
      en base dans la fenêtre temporelle et que le relevé entrant contient des opérations (> 0)
      mais qu'AUCUNE ne correspond à l'historique connu (matched_count == 0) :
      -> Déclenche une alerte de relevé suspect (suspicion d'inversion de compte / désynchronisation de curseur distant).
    """
    # Historique = lignes réellement passées par la banque (identifiant bancaire ou rapprochées), pas les prévisions :
    # l'assistant de démarrage crée des salaires prévus sur douze mois, et un profil neuf passait alors pour un
    # compte établi dont le premier relevé, sans aucune correspondance, était bloqué comme suspect.
    recent_query = db.query(Transaction).filter(
        (Transaction.from_account_id == account_id) | (Transaction.to_account_id == account_id),
        (Transaction.csv_id.isnot(None)) | (Transaction.reconciliation_date.isnot(None)),
        Transaction.date_operation <= date.today(),
    )
    if cutoff_date:
        recent_query = recent_query.filter(Transaction.date_operation >= cutoff_date)
    db_recent_count = recent_query.count()

    is_cold_start = db_recent_count < min_history_threshold
    incoming_count = len(incoming_txs) if incoming_txs else 0

    if is_cold_start:
        return {
            "is_suspicious": False,
            "is_cold_start": True,
            "db_recent_count": db_recent_count,
            "matched_count": 0,
            "incoming_count": incoming_count,
            "overlap_ratio": 0.0,
            "reason": None,
            "warning_message": None
        }

    matched_count = 0
    for tx in (incoming_txs or []):
        if tx.get("is_reconciled") or tx.get("already_reconciled") or tx.get("matched_db_id"):
            matched_count += 1
        elif tx.get("csv_id"):
            exists = db.query(Transaction.id).filter(
                Transaction.carries_line(tx["csv_id"]),
                (Transaction.from_account_id == account_id) | (Transaction.to_account_id == account_id)
            ).first()
            if exists:
                matched_count += 1

    overlap_ratio = round(matched_count / incoming_count, 3) if incoming_count > 0 else 0.0

    is_suspicious = False
    reason = None
    warning_message = None

    if incoming_count > 0 and matched_count == 0:
        is_suspicious = True
        reason = "zero_db_overlap"
        warning_message = (
            f"Garde-fou d'intégrité activé : aucune opération de ce relevé ({incoming_count} reçue(s)) "
            f"ne correspond à l'historique connu en base ({db_recent_count} opérations récentes connues). "
            f"Par précaution contre une inversion de compte bancaire, les écritures automatiques ont été suspendues."
        )

    return {
        "is_suspicious": is_suspicious,
        "is_cold_start": False,
        "db_recent_count": db_recent_count,
        "matched_count": matched_count,
        "incoming_count": incoming_count,
        "overlap_ratio": overlap_ratio,
        "reason": reason,
        "warning_message": warning_message
    }


class BankSyncService:
    @staticmethod
    def test_connection_and_list_accounts(
        backend_name: str,
        credentials: Dict[str, Any],
        session_id: Optional[str] = None,
        event_callback: Optional[Callable[[str, Dict[str, Any]], None]] = None,
        connection_instance: Optional[str] = None
    ) -> List[RemoteAccountOut]:
        """
        Teste les identifiants et liste les comptes distants disponibles (courants, livrets, etc.).
        Gère les flux 2FA interactifs si un session_id et event_callback sont fournis.
        connection_instance : nom woob de la connexion testée ; après un test réussi, elle reprend la session
        validée, et le relevé suivant ne redemande pas de validation.
        """
        w = _get_woob()
        # Assurer l'installation du module si nécessaire, depuis un index récent : l'utilisateur
        # ajoute une banque, le contact avec le dépôt est donc attendu
        try:
            refresh_index_if_due(w)
            w.repositories.install(backend_name)
        except ModuleInstallError as e:
            logger.warning(f"[BankSync] Module '{backend_name}' non installé : {e}")
        except Exception as e:
            logger.debug(f"[BankSync] Module install notice: {e}")

        # Appliquer les correctifs si nécessaire
        _apply_hotfixes(w, backend_name)

        # Nettoyage des credentials : suppression des valeurs vides
        clean_creds = module_params(credentials)
        if session_id:
            clean_creds["request_information"] = {}

        backend_instance_name = f"test_{backend_name}_{session_id or int(time.time())}"
        logger.info(f"[BankSync] {backend_name} : test de connexion" + (" (session reprise ensuite par les relevés)" if connection_instance else ""))
        storage = _get_woob_storage()
        _safe_unload_backend(w, backend_instance_name)
        backend = w.load_backend(
            backend_name,
            backend_instance_name,
            params=clean_creds,
            storage=storage
        )

        # Ré-application du hotfix ciblé sur l'instance backend et ses classes chargées
        _apply_hotfixes(w, backend_name, backend=backend)

        if session_id:
            if "request_information" in backend.config:
                backend.config["request_information"].set({})
            if hasattr(backend, "browser"):
                backend.browser.is_interactive = True

        def _do_fetch_accounts():
            raw_accounts = list(backend.iter_accounts())
            result = []
            for acc in raw_accounts:
                label = _clean_str(getattr(acc, "label", None), "Compte sans nom")
                acc_id = _clean_str(getattr(acc, "id", None), "")
                acc_type = _format_account_type(getattr(acc, "type", 1))

                raw_bal = getattr(acc, "balance", 0.0)
                try:
                    balance = float(raw_bal) if _clean_str(raw_bal) is not None else 0.0
                except (ValueError, TypeError):
                    balance = 0.0

                currency = _clean_str(getattr(acc, "currency", None), "EUR")
                iban = _clean_str(getattr(acc, "iban", None), None)

                result.append(RemoteAccountOut(
                    id=acc_id,
                    label=label,
                    type=acc_type,
                    balance=balance,
                    currency=currency,
                    iban=iban
                ))
            return result

        app_val_attempts = 0
        succeeded = False
        try:
            while True:
                try:
                    accounts = _do_fetch_accounts()
                    succeeded = True
                    return accounts
                except NeedInteractiveFor2FA:
                    logger.info(f"[BankSync] {backend_name} : la banque demande une connexion interactive")
                    if not session_id or not event_callback:
                        raise Exception("Authentification interactive 2FA requise par votre banque.")
                    if "request_information" in backend.config:
                        backend.config["request_information"].set({})
                    if hasattr(backend, "browser"):
                        backend.browser.is_interactive = True
                    continue

                except (AppValidation, DecoupledValidation) as av:
                    if not session_id or not event_callback:
                        raise Exception("Authentification mobile requise sur votre application bancaire (SCA).")
                    app_val_attempts += 1
                    logger.info(f"[BankSync] {backend_name} : validation demandée sur l'application bancaire (demande n°{app_val_attempts}, {type(av).__name__})")
                    if app_val_attempts > 5:
                        raise Exception("Délai d'attente de validation mobile dépassé.")
                    # Émettre l'événement 2FA vers l'UI
                    event_callback("2fa_required", {
                        "type": "app_validation",
                        "auto_poll": True,
                        "message": str(av) or getattr(av, "message", None) or "Veuillez valider la notification sur votre application mobile bancaire."
                    })
                    if event_callback:
                        event_callback("progress", {"step": "2fa_checking", "message": "En attente de validation sur votre smartphone (détection automatique)..."})
                    # Déclencher immédiatement la reprise/polling Woob sans bloquer l'utilisateur sur le PC
                    if "resume" in backend.config:
                        backend.config["resume"].set(True)
                    if hasattr(backend, "browser") and hasattr(backend.browser, "check_interactive"):
                        backend.browser.check_interactive()
                    if is_2fa_session_cancelled(session_id):
                        raise Exception("Authentification annulée par l'utilisateur.")
                    continue

                except (BrowserQuestion, OTPQuestion, SentOTPQuestion) as bq:
                    logger.info(f"[BankSync] {backend_name} : code de sécurité demandé ({type(bq).__name__})")
                    if not session_id or not event_callback:
                        raise Exception("Code de sécurité (SMS/Email) requis par votre banque.")
                    msg = getattr(bq, "message", None)
                    if not msg and hasattr(bq, "fields") and bq.fields:
                        msg = getattr(bq.fields[0], "label", None)
                    if not msg:
                        msg = "Veuillez entrer le code de sécurité reçu par SMS ou Email."
                    event_callback("2fa_required", {
                        "type": "otp_code",
                        "message": msg
                    })
                    q = _TWOFA_SESSIONS.get(session_id, {}).get("queue")
                    if not q:
                        raise Exception("Session 2FA expirée.")
                    resp = q.get(timeout=120)
                    if resp.get("response_type") == "cancel":
                        raise Exception("Authentification annulée par l'utilisateur.")
                    otp_val = resp.get("value", "").strip()
                    if not otp_val:
                        raise Exception("Aucun code fourni.")
                    # Injecter le code dans la config du backend
                    field_id = None
                    if hasattr(bq, "fields") and bq.fields:
                        field_id = getattr(bq.fields[0], "id", None)
                    if field_id and field_id in backend.config:
                        backend.config[field_id].set(otp_val)
                    elif "code" in backend.config:
                        backend.config["code"].set(otp_val)
                    elif "otp" in backend.config:
                        backend.config["otp"].set(otp_val)
                    elif "email_code" in backend.config:
                        backend.config["email_code"].set(otp_val)
                    continue

                except BrowserIncorrectPassword:
                    raise Exception(INCORRECT_PASSWORD_MESSAGE)
                except Exception as e:
                    logger.error(f"[BankSync] Erreur lors de l'appel bancaire {backend_name} : {e}")
                    raise Exception(clean_error_message(e))
        finally:
            _safe_unload_backend(w, backend_instance_name)
            try:
                hand_over_backend_state(storage, backend_instance_name, connection_instance if succeeded else None)
            except Exception as e:
                logger.warning(f"[BankSync] Session du test de connexion non reprise : {e}")

    @staticmethod
    def fetch_preview_transactions(
        db: Session,
        connection: BankConnection,
        master_password: str,
        since_days: int = 90,
        event_callback: Optional[Callable[[str, Dict[str, Any]], None]] = None,
        session_id: Optional[str] = None,
        defer_ai: bool = False,
        catch_up: bool = False,
        wait_in_background: bool = False
    ) -> Dict[str, Any]:
        """
        Récupère les transactions distantes sans les enregistrer, et calcule les correspondances
        de rapprochement (déjà rapprochées, à rapprocher, à ajouter) pour prévisualisation dans la modale.
        defer_ai : ne pas attendre l'IA ; les opérations à lui soumettre sont marquées (voir label_refine).
        catch_up : après une absence, remonter chaque compte jusqu'à sa dernière ligne traitée (voir _catch_up_days).
        wait_in_background : relevé sans fenêtre ; si la banque envoie une demande de validation sur le téléphone,
            l'attendre au lieu d'abandonner (sinon le relevé interactif qui suit en envoie une seconde).
        """
        from app.services.reconciliation_engine import match_statement_lines
        from app.services.bank_sync.match_refusals import load_refusals

        if not master_password:
            raise Exception("Coffre-fort verrouillé : veuillez déverrouiller votre coffre pour synchroniser vos comptes.")

        if not CredentialVault.has_credentials(db, connection.id):
            raise Exception("Aucun identifiant configuré pour cette connexion bancaire.")

        creds = CredentialVault.retrieve_credentials(db, connection.id, master_password)
        if not creds:
            raise Exception("Mot de passe maître incorrect : impossible de déchiffrer les identifiants.")

        mapping = {}
        if connection.account_mapping:
            try:
                mapping = json.loads(connection.account_mapping)
            except Exception:
                mapping = {}

        if not mapping:
            raise Exception("Aucun compte n'est encore associé à cette connexion : cliquez sur « Associer » pour choisir les comptes à suivre.")

        w = _get_woob()
        storage = _get_woob_storage()
        backend_name = connection.backend
        backend_instance_name = _connection_instance_name(db, connection)
        connection_id, profile_id = connection.id, _profile_of(db)
        logger.info(f"[BankSync] {backend_name} : début du relevé (connexion n°{connection.id}, {since_days} jours)")

        _apply_hotfixes(w, backend_name)

        clean_creds = module_params(creds)
        if session_id:
            clean_creds["request_information"] = {}

        _safe_unload_backend(w, backend_instance_name)

        backend = w.load_backend(
            backend_name,
            backend_instance_name,
            params=clean_creds,
            storage=storage
        )

        # Ré-application du hotfix ciblé sur l'instance backend et ses classes chargées
        _apply_hotfixes(w, backend_name, backend=backend)

        if session_id:
            if "request_information" in backend.config:
                backend.config["request_information"].set({})
            if hasattr(backend, "browser"):
                backend.browser.is_interactive = True

        if event_callback:
            event_callback("progress", {"step": "auth", "message": "Connexion sécurisée à la banque..."})

        # Gestion 2FA
        app_val_attempts = 0
        def _get_accounts_with_2fa():
            nonlocal app_val_attempts
            while True:
                try:
                    return list(backend.iter_accounts())
                except NeedInteractiveFor2FA:
                    logger.info(f"[BankSync] {backend_name} : la banque demande une connexion interactive")
                    if not session_id or not event_callback:
                        raise Exception("Authentification interactive 2FA requise par votre banque.")
                    if "request_information" in backend.config:
                        backend.config["request_information"].set({})
                    if hasattr(backend, "browser"):
                        backend.browser.is_interactive = True
                    continue
                except (AppValidation, DecoupledValidation) as av:
                    if not session_id and wait_in_background and not app_val_attempts and "resume" in backend.config:
                        # La demande est déjà partie sur le téléphone : la reprise attend sa validation
                        # (woob interroge la banque jusqu'à expiration de la demande).
                        app_val_attempts += 1
                        logger.info(f"[BankSync] {backend_name} : validation demandée sur l'application bancaire pendant un relevé en arrière-plan, attente ({type(av).__name__})")
                        if event_callback:
                            event_callback("progress", {"step": "approval"})
                        backend.config["resume"].set(True)
                        continue
                    if not session_id or not event_callback:
                        raise Exception("Authentification mobile requise sur votre application bancaire (SCA).")
                    app_val_attempts += 1
                    logger.info(f"[BankSync] {backend_name} : validation demandée sur l'application bancaire (demande n°{app_val_attempts}, {type(av).__name__})")
                    if app_val_attempts > 5:
                        raise Exception("Délai d'attente de validation mobile dépassé.")
                    event_callback("2fa_required", {
                        "type": "app_validation",
                        "auto_poll": True,
                        "message": str(av) or getattr(av, "message", None) or "Veuillez valider la connexion sur votre application bancaire mobile."
                    })
                    if event_callback:
                        event_callback("progress", {"step": "2fa_checking", "message": "En attente de confirmation sur votre smartphone (détection automatique)..."})
                    if "resume" in backend.config:
                        backend.config["resume"].set(True)
                    if hasattr(backend, "browser") and hasattr(backend.browser, "check_interactive"):
                        backend.browser.check_interactive()
                    if is_2fa_session_cancelled(session_id):
                        raise Exception("Authentification annulée par l'utilisateur.")
                    continue
                except AppValidationError as ave:
                    if session_id:
                        raise
                    logger.info(f"[BankSync] {backend_name} : demande de validation non aboutie ({type(ave).__name__})")
                    raise Exception("Authentification mobile requise sur votre application bancaire (SCA) : la demande n'a pas été validée.")
                except (BrowserQuestion, OTPQuestion, SentOTPQuestion) as bq:
                    logger.info(f"[BankSync] {backend_name} : code de sécurité demandé ({type(bq).__name__})")
                    if not session_id or not event_callback:
                        raise Exception("Code SMS/Email requis par votre banque.")
                    msg = getattr(bq, "message", None)
                    if not msg and hasattr(bq, "fields") and bq.fields:
                        msg = getattr(bq.fields[0], "label", None)
                    if not msg:
                        msg = "Entrez le code de sécurité reçu."
                    event_callback("2fa_required", {
                        "type": "otp_code",
                        "message": msg
                    })
                    q = _TWOFA_SESSIONS.get(session_id, {}).get("queue")
                    if not q:
                        raise Exception("Session 2FA expirée.")
                    resp = q.get(timeout=120)
                    if resp.get("response_type") == "cancel":
                        raise Exception("Authentification annulée.")
                    otp_val = resp.get("value", "").strip()
                    if not otp_val:
                        raise Exception("Aucun code fourni.")
                    event_callback("code_received", {})
                    field_id = None
                    if hasattr(bq, "fields") and bq.fields:
                        field_id = getattr(bq.fields[0], "id", None)
                    if field_id and field_id in backend.config:
                        backend.config[field_id].set(otp_val)
                    elif "code" in backend.config:
                        backend.config["code"].set(otp_val)
                    elif "otp" in backend.config:
                        backend.config["otp"].set(otp_val)
                    elif "email_code" in backend.config:
                        backend.config["email_code"].set(otp_val)
                    continue

        try:
            _t_start = time.time()
            raw_accounts = _get_accounts_with_2fa()
            logger.info(f"[BankSync] '{connection.label}' : connexion + liste des comptes en {time.time() - _t_start:.1f}s")

            matched_ids_global = set()
            # Prévisions refusées à la main dans le sas pour une ligne : jamais reproposées
            refusals = load_refusals(db)
            accounts_preview = []
            from app.services.finance_engine import calculate_balances
            from app.services.bank_sync.transfer_pairing import merge_announced_transfers
            merge_announced_transfers(db)
            balances_reconciled = calculate_balances(db, only_reconciled=True)

            for acc in raw_accounts:
                remote_id = _clean_str(getattr(acc, "id", None), "")
                if remote_id not in mapping:
                    continue

                local_account_id = mapping[remote_id]
                local_acc = db.query(Account).filter(Account.id == local_account_id).first()
                if not local_acc:
                    continue

                acc_label = _clean_str(getattr(acc, "label", None), remote_id)
                # Les journaux finissent dans le rapport d'incident : le numéro du compte, pas son libellé bancaire
                log_acc = f"compte n°{local_acc.id}"
                # Sans aucune ligne à lui : son solde de départ sera recalé (opening_balance)
                is_first_statement = bool(accounts_without_bank_history(db, [local_acc.id], in_statement=set()))
                if local_acc.id in accounts_without_bank_history(db, [local_acc.id]):
                    window_days = FIRST_STATEMENT_DAYS
                    logger.info(f"[BankSync] [{log_acc}] premier relevé : tout l'historique disponible est demandé")
                else:
                    window_days = _catch_up_days(db, local_acc.id, since_days) if catch_up else since_days
                cutoff_date = date.today() - timedelta(days=window_days)

                raw_bal = getattr(acc, "balance", None)
                try:
                    bank_balance = float(raw_bal) if _clean_str(raw_bal) is not None else None
                except (ValueError, TypeError):
                    bank_balance = None

                local_reconciled_bal = round(balances_reconciled.get(local_acc.id, local_acc.initial_balance or 0.0), 2)

                if event_callback:
                    event_callback("progress", {
                        "step": "sync_account",
                        "account": acc_label,
                        "message": f"Récupération des opérations de [{acc_label}]..."
                    })

                _t_acc = time.time()
                history_raw = []
                history_ids = LineFingerprints(connection.backend, remote_id)
                coming_ids = LineFingerprints(connection.backend, remote_id)
                prev_date = None
                is_descending = True
                consecutive_old_txs = 0
                history_failed = False
                try:
                    for tx in backend.iter_history(acc):
                        tx_date = getattr(tx, "date", None)
                        if hasattr(tx_date, "date"):
                            tx_date = tx_date.date()
                        elif isinstance(tx_date, datetime):
                            tx_date = tx_date.date()
                        elif isinstance(tx_date, str):
                            try:
                                tx_date = datetime.strptime(tx_date[:10], "%Y-%m-%d").date()
                            except Exception:
                                continue

                        if not tx_date:
                            continue

                        # Détecter le sens chronologique du flux : si les dates croissent de plus de 5 jours, le flux est ascendant
                        if prev_date is not None and tx_date > prev_date + timedelta(days=5):
                            is_descending = False

                        prev_date = tx_date

                        if tx_date < cutoff_date:
                            # Pour les flux antichronologiques (standard de 99% des banques dont Crédit Agricole),
                            # interrompre le générateur dès que l'historique dépasse largement la date de coupure.
                            if is_descending and tx_date < cutoff_date - timedelta(days=7):
                                consecutive_old_txs += 1
                                if consecutive_old_txs >= 3:
                                    logger.debug(f"[BankSync] Arrêt anticipé pagination historique [{log_acc}] à {tx_date} (cutoff={cutoff_date})")
                                    break
                            continue

                        consecutive_old_txs = 0

                        raw_amount = float(getattr(tx, "amount", 0.0) or 0.0)
                        amount = abs(raw_amount)
                        tx_label = (getattr(tx, "label", "") or "Opération bancaire").strip()

                        raw_hash = history_ids.next(tx, tx_date, raw_amount, tx_label)
                        if raw_hash is None:
                            continue
                        csv_id = f"woob_{connection.backend}_{remote_id}_{raw_hash}"

                        history_raw.append({
                            "same_day_twin": history_ids.is_twin,
                            "date_operation": tx_date.isoformat(),
                            "tx_date_obj": tx_date,
                            "description": tx_label,
                            "raw_description": tx_label,
                            "amount": amount,
                            "raw_amount": raw_amount,
                            "csv_id": csv_id,
                            "account_id": local_acc.id,
                            "account_name": local_acc.name,
                            "remote_id": remote_id,
                            "is_coming": False
                        })
                    # Relevé lu en entier : une ligne que la banque a renommée ou redatée garde son opération
                    from app.services.bank_sync.renamed_lines import follow_renamed_lines
                    follow_renamed_lines(db, history_raw, local_acc.id, f"woob_{connection.backend}_{remote_id}_", cutoff_date)
                except NotImplementedError:
                    logger.info(f"[BankSync] [{log_acc}] la banque ne donne pas d'historique pour ce compte")
                except Exception as hist_err:
                    history_failed = True
                    logger.warning(f"[BankSync] Erreur lecture historique de {log_acc} après {len(history_raw)} opérations : {type(hist_err).__name__} {hist_err}")
                history_cut = ("partial" if history_raw else "empty") if history_failed else None

                # Lignes non traitées du relevé précédent, plus anciennes que ce que la banque vient de renvoyer :
                # elles ne doivent pas se perdre, même si la banque remonte moins loin que demandé
                from app.services.bank_sync.pending_store import unprocessed_lines_before
                known_csv_ids = {item["csv_id"] for item in history_raw}
                covered_from = min((item["tx_date_obj"] for item in history_raw), default=date.today() + timedelta(days=1))
                read_since = covered_from.isoformat() if history_raw and not history_failed else None
                for line in unprocessed_lines_before(db, connection.id, local_acc.id, covered_from):
                    if line["csv_id"] not in known_csv_ids:
                        history_raw.append({
                            "date_operation": line["date_operation"],
                            "tx_date_obj": date.fromisoformat(line["date_operation"][:10]),
                            "description": line.get("raw_description") or line.get("description"),
                            "raw_description": line.get("raw_description") or line.get("description"),
                            "amount": abs(float(line["raw_amount"])),
                            "raw_amount": float(line["raw_amount"]),
                            "csv_id": line["csv_id"],
                            "account_id": local_acc.id,
                            "account_name": local_acc.name,
                            "remote_id": remote_id,
                            "is_coming": False
                        })

                _t_hist = time.time() - _t_acc
                coming_raw = []
                # Récupération des opérations à venir (cartes à débit immédiat en attente, prélèvements programmés)
                try:
                    for tx in backend.iter_coming(acc):
                        tx_date = getattr(tx, "date", None)
                        if hasattr(tx_date, "date"):
                            tx_date = tx_date.date()
                        elif isinstance(tx_date, datetime):
                            tx_date = tx_date.date()
                        elif isinstance(tx_date, str):
                            try:
                                tx_date = datetime.strptime(tx_date[:10], "%Y-%m-%d").date()
                            except Exception:
                                tx_date = date.today()

                        if not tx_date:
                            tx_date = date.today()

                        raw_amount = float(getattr(tx, "amount", 0.0) or 0.0)
                        amount = abs(raw_amount)
                        tx_label = (getattr(tx, "label", "") or "Opération à venir").strip()

                        raw_hash = coming_ids.next(tx, tx_date, raw_amount, tx_label)
                        if raw_hash is None:
                            continue
                        csv_id = f"woob_coming_{connection.backend}_{remote_id}_{raw_hash}"

                        coming_raw.append({
                            "date_operation": tx_date.isoformat(),
                            "tx_date_obj": tx_date,
                            "description": tx_label,
                            "raw_description": tx_label,
                            "amount": amount,
                            "raw_amount": raw_amount,
                            "csv_id": csv_id,
                            "account_id": local_acc.id,
                            "account_name": local_acc.name,
                            "remote_id": remote_id,
                            "is_coming": True
                        })
                except Exception as coming_err:
                    logger.debug(f"[BankSync] iter_coming non supporté ou ignoré pour {log_acc}: {coming_err}")

                _t_coming = time.time() - _t_acc - _t_hist
                if coming_raw:
                    from app.services.smart_label.places import place_words
                    coming_raw = drop_coming_already_posted(history_raw, coming_raw, log_acc, place_words(db))
                _t_match = time.time()
                parsed_txs = []

                # Tri chronologique strict (du plus ancien au plus récent) pour ingestion ordonnée
                history_raw.sort(key=lambda x: x.get("tx_date_obj") or date.min)
                coming_raw.sort(key=lambda x: x.get("tx_date_obj") or date.min)

                # ── PASSE 1 : Matching des opérations confirmées (historique) en priorité ──
                history_rec = match_statement_lines(db, history_raw, local_acc.id, matched_ids_global,
                                                    excluded_by_csv=refusals,
                                                    announced_csv={c["csv_id"] for c in coming_raw if c.get("csv_id")})
                remember_second_lines(db, history_raw, history_rec)

                for i, item in enumerate(history_raw):
                    raw_amount = item["raw_amount"]
                    rec_info = history_rec[i]

                    is_reconciled = False
                    already_reconciled = False
                    is_mirror = False
                    is_orphan_link = False
                    orphan_acc_id = None
                    orphan_acc_name = None
                    matched_id = None
                    db_desc = None
                    match_score = 0
                    rec_cat = None

                    if rec_info:
                        is_reconciled = True
                        already_reconciled = rec_info.get("already_reconciled", False)
                        is_mirror = rec_info.get("is_mirror_transfer", False)
                        is_orphan_link = rec_info.get("is_orphan_transfer_link", False)
                        orphan_acc_id = rec_info.get("orphan_account_id")
                        orphan_acc_name = rec_info.get("orphan_account_name")
                        matched_id = rec_info.get("id")
                        db_desc = rec_info.get("description")
                        match_score = rec_info.get("match_score", 0)
                        rec_cat = rec_info.get("category")

                    parsed_txs.append({
                        "date_operation": item["date_operation"],
                        "description": item["description"],
                        "raw_description": item["raw_description"],
                        "amount": item["amount"],
                        "raw_amount": raw_amount,
                        "is_reconciled": is_reconciled,
                        "already_reconciled": already_reconciled,
                        "is_mirror_transfer": is_mirror,
                        "is_orphan_transfer_link": is_orphan_link,
                        "orphan_account_id": orphan_acc_id,
                        "orphan_account_name": orphan_acc_name,
                        "matched_db_id": matched_id,
                        "db_description": db_desc,
                        "match_score": match_score,
                        "collision_detected": bool(rec_info and rec_info.get("collision_detected")),
                        "is_amount_deviant": bool(rec_info and rec_info.get("is_amount_deviant")),
                        "original_forecast_amount": rec_info.get("original_forecast_amount") if rec_info else None,
                        "match_rule": rec_info.get("match_rule") if rec_info else None,
                        "score_detail": rec_info.get("score_detail") if rec_info else None,
                        "category": rec_cat,
                        "db_category": rec_cat,
                        "csv_id": item["csv_id"],
                        "same_day_twin": bool(item.get("same_day_twin")),
                        "account_id": local_acc.id,
                        "account_name": local_acc.name,
                        "remote_id": remote_id,
                        "is_coming": False
                    })

                # ── PASSE 2 : Matching des opérations à venir (en attente bancaire) ──
                coming_rec = match_statement_lines(db, coming_raw, local_acc.id, matched_ids_global, is_coming=True,
                                                   excluded_by_csv=refusals)

                for i, item in enumerate(coming_raw):
                    raw_amount = item["raw_amount"]
                    rec_info = coming_rec[i]

                    is_reconciled = False
                    already_reconciled = False
                    is_mirror = False
                    is_orphan_link = False
                    orphan_acc_id = None
                    orphan_acc_name = None
                    matched_id = None
                    db_desc = None
                    match_score = 0
                    rec_cat = None

                    if rec_info:
                        is_reconciled = True
                        already_reconciled = rec_info.get("already_reconciled", False)
                        is_mirror = rec_info.get("is_mirror_transfer", False)
                        is_orphan_link = rec_info.get("is_orphan_transfer_link", False)
                        orphan_acc_id = rec_info.get("orphan_account_id")
                        orphan_acc_name = rec_info.get("orphan_account_name")
                        matched_id = rec_info.get("id")
                        db_desc = rec_info.get("description")
                        match_score = rec_info.get("match_score", 0)
                        rec_cat = rec_info.get("category")

                    parsed_txs.append({
                        "date_operation": item["date_operation"],
                        "description": item["description"],
                        "raw_description": item["raw_description"],
                        "amount": item["amount"],
                        "raw_amount": raw_amount,
                        "is_reconciled": is_reconciled,
                        "already_reconciled": already_reconciled,
                        "is_mirror_transfer": is_mirror,
                        "is_orphan_transfer_link": is_orphan_link,
                        "orphan_account_id": orphan_acc_id,
                        "orphan_account_name": orphan_acc_name,
                        "matched_db_id": matched_id,
                        "db_description": db_desc,
                        "match_score": match_score,
                        "collision_detected": bool(rec_info and rec_info.get("collision_detected")),
                        "is_amount_deviant": bool(rec_info and rec_info.get("is_amount_deviant")),
                        "original_forecast_amount": rec_info.get("original_forecast_amount") if rec_info else None,
                        "match_rule": rec_info.get("match_rule") if rec_info else None,
                        "score_detail": rec_info.get("score_detail") if rec_info else None,
                        "category": rec_cat,
                        "db_category": rec_cat,
                        "csv_id": item["csv_id"],
                        "account_id": local_acc.id,
                        "account_name": local_acc.name,
                        "remote_id": remote_id,
                        "is_coming": True
                    })

                # Tri chronologique décroissant des opérations (les plus récentes en premier)
                parsed_txs.sort(key=lambda x: str(x.get("date_operation") or ""), reverse=True)

                fingerprint = evaluate_historical_fingerprint(
                    db,
                    local_acc.id,
                    parsed_txs,
                    cutoff_date=cutoff_date
                )
                if fingerprint.get("is_suspicious"):
                    logger.warning(
                        f"[BankSync] [GARDE-FOU EMPREINTE] Compte #{local_acc.id} : {fingerprint.get('warning_message')}"
                    )
                    for tx in parsed_txs:
                        tx["is_suspicious"] = True
                        tx["needs_review"] = True
                        tx["_blocked_by_guard"] = True

                logger.info(
                    f"[BankSync] [{log_acc}] historique {_t_hist:.1f}s ({len(history_raw)} ops), "
                    f"à venir {_t_coming:.1f}s ({len(coming_raw)} ops), rapprochement {time.time() - _t_match:.1f}s"
                )
                accounts_preview.append({
                    "remote_id": remote_id,
                    "account_id": local_acc.id,
                    "account_name": local_acc.name,
                    "account_type": local_acc.type,
                    "bank_balance": bank_balance,
                    "first_statement": is_first_statement,
                    "history_cut": history_cut,
                    "read_since": read_since,  # la plus ancienne ligne donnée par la banque dans ce relevé
                    "new_lines": [t["csv_id"] for t in parsed_txs if t.get("csv_id") and not t.get("already_reconciled")],
                    "local_reconciled_balance": local_reconciled_bal,
                    "is_suspicious_statement": fingerprint.get("is_suspicious", False),
                    "suspicious_fingerprint": fingerprint,
                    "transactions": parsed_txs
                })

            # Résolution automatique des libellés et catégories (Smart Label / Règles bancaires / Historique / IA)
            ai_deferred = False
            try:
                from app.services.bank_sync.label_refine import deferred_tag
                from app.services.chat.ollama_client import get_ollama_config
                from app.services.smart_label_service import resolve_smart_labels_batch
                cfg = get_ollama_config(db)
                ai_enabled = bool(cfg and cfg.get("enabled"))
                ai_active = ai_enabled and not defer_ai
                ai_deferred = ai_enabled and defer_ai

                all_raw_labels = []
                tx_types_map = {}
                amounts_map = {}
                for acc in accounts_preview:
                    for tx in acc.get("transactions", []):
                        if not tx.get("is_reconciled"):
                            raw_lbl = tx.get("raw_description") or tx.get("description") or ""
                            if raw_lbl:
                                all_raw_labels.append(raw_lbl)
                                raw_amt = float(tx.get("raw_amount") if tx.get("raw_amount") is not None else (tx.get("amount") or 0.0))
                                tx_types_map[raw_lbl] = "expense_var" if raw_amt < 0 else "income"
                                amounts_map[raw_lbl] = abs(raw_amt)

                if all_raw_labels:
                    resolutions = resolve_smart_labels_batch(
                        db,
                        all_raw_labels,
                        use_ai_fallback=ai_active,
                        tx_types=tx_types_map,
                        amounts=amounts_map,
                        auto_fallback_category=True
                    )
                    for acc in accounts_preview:
                        for tx in acc.get("transactions", []):
                            if not tx.get("is_reconciled"):
                                raw = tx.get("raw_description") or tx.get("description") or ""
                                if raw in resolutions:
                                    res = resolutions[raw]
                                    tag = deferred_tag(res) if ai_deferred else None
                                    if tag:
                                        tx["smart_ai_deferred"] = tag
                                    if res.get("source") in ("rule", "history", "multi_category", "ai", "fallback", "keyword"):
                                        tx["description"] = res["description"]
                                        if res.get("category"):
                                            tx["category"] = res["category"]
                                        tx["smart_suggested"] = True
                                        tx["smart_source"] = res.get("source")
                                        tx["smart_is_manual"] = res.get("is_manual", False)
                                        tx["smart_is_provisional"] = res.get("is_provisional", False)
                                        tx["smart_is_multi_category"] = res.get("is_multi_category", False)
                                        tx["smart_is_fallback"] = res.get("smart_is_fallback", False)
                                        tx["smart_is_new_category"] = res.get("smart_is_new_category", False)
                                        tx["smart_confidence"] = res.get("confidence", 0.0)
                    from app.services.smart_label.gateway import name_gateway_lines
                    name_gateway_lines(db, accounts_preview)
            except Exception as sl_err:
                logger.warning(f"[BankSync] Erreur résolution smart labels: {sl_err}")

            summary = {
                "connection_id": connection.id,
                "connection_label": connection.label,
                "accounts": accounts_preview,
                "ai_deferred": ai_deferred
            }

            try:
                from app.services.bank_sync_scheduler import save_pending_sync_data
                save_pending_sync_data(db, connection.id, summary)
            except Exception as pend_err:
                logger.warning(f"[BankSync] Erreur enregistrement pending data: {pend_err}")

            if event_callback:
                event_callback("preview_ready", summary)

            if _connection_deleted(db, connection_id, profile_id):
                raise Exception("Connexion bancaire supprimée pendant le relevé.")
            return summary
        finally:
            _safe_unload_backend(w, backend_instance_name)
            # Le déchargement réécrit la session bancaire : pas celle d'une connexion supprimée entre-temps
            if _connection_deleted(db, connection_id, profile_id):
                from app.services.bank_sync.backend_names import forget_backend_states
                forget_backend_states(profile_id, connection_id)

    @staticmethod
    def commit_reviewed_transactions(
        db: Session,
        connection_id: int,
        transactions_data: List[Dict[str, Any]],
        user_name: Optional[str] = None,
        lang: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        Enregistre et rapproche en base la liste d'opérations validée par l'utilisateur.
        """
        conn = db.query(BankConnection).filter(BankConnection.id == connection_id).first()
        imported = 0
        reconciled_count = 0
        created_ids = []

        is_manual = (not conn or connection_id == -1)

        from app.models import GlobalConfig
        from app.services.budget_service import is_org_mode as _org_mode_active
        is_org_mode = _org_mode_active(db)

        lang_code = (lang or "fr").lower()[:2]
        if lang_code == "en":
            statement_label = "Manual statement" if is_manual else "Online statement"
        else:
            statement_label = "Relevé de compte manuel" if is_manual else "Relevé en ligne"

        def resolve_creator_name(custom_user: Optional[str] = None) -> str:
            u = (custom_user or user_name or "").strip()
            if is_org_mode and u:
                return f"{u} ({statement_label})"
            return statement_label

        # Indexer les csv_id existants en base pour éviter tout doublon
        existing_csv_ids = Transaction.carried_lines(db)

        # Comptes dont c'est le premier relevé : leur solde de départ sera recalé une fois les opérations écrites
        distinct_account_ids = set(item.get("account_id") for item in transactions_data if item.get("account_id"))
        # (parfois sans ligne à lui dans cet envoi : un virement confirmé par l'autre compte change aussi son solde)
        first_statement_ids = set()
        from app.services.bank_sync.pending_store import get_all_pending_sync, has_first_statement
        from app.services.bank_sync.transfer_pairing import is_other_half_elsewhere
        waiting_accounts = get_all_pending_sync(db).get("accounts") or []
        if has_first_statement(db):
            first_statement_ids = accounts_to_align(db, waiting_accounts, distinct_account_ids)

        for item in transactions_data:
            account_id = item.get("account_id")
            if not account_id:
                continue

            is_rec = item.get("is_reconciled", False)
            already_rec = item.get("already_rec", False) or item.get("already_reconciled", False)
            matched_id = item.get("matched_db_id")
            is_coming = bool(item.get("is_coming", False))

            # 1. Si déjà rapproché : on ignore (doublon)
            if is_rec and already_rec:
                transfer = db.query(Transaction).filter(Transaction.id == matched_id).first() if matched_id else None
                if (transfer and transfer.settled and transfer.from_account_id and transfer.to_account_id
                        and item.get("csv_id") not in existing_csv_ids):
                    transfer.hold_line(item.get("csv_id"))  # retrouvé par l'autre compte : la prochaine fois, par sa ligne
                    existing_csv_ids.add(item.get("csv_id"))
                continue

            # Le serveur le sait sans que la revue le redise (elle ne l'envoie pas) : liée à une opération posée seule sur un
            # autre compte, dans l'autre sens, la ligne est l'autre côté d'un virement. Pointée comme une prévision, elle
            # ne compterait jamais sur son propre compte
            is_orphan_link = bool(item.get("is_orphan_transfer_link"))
            if is_rec and matched_id and not is_orphan_link:
                line_amt = float(item.get("raw_amount") if item.get("raw_amount") is not None else (item.get("amount") or 0.0))
                is_orphan_link = is_other_half_elsewhere(db.get(Transaction, matched_id), account_id, line_amt)
            item_user = item.get("user_name") or item.get("created_by")
            creator_name = resolve_creator_name(item_user)

            # 2. Si liaison de virement orphelin (Auto-linking multi-comptes) :
            if is_rec and matched_id and is_orphan_link:
                existing = db.query(Transaction).filter(Transaction.id == matched_id).first()
                # (portée par cette opération elle-même, elle y a été posée sans faire le virement : il reste à faire)
                if item.get("csv_id") in existing_csv_ids - ({existing.csv_id} if existing else set()):
                    continue  # ligne enregistrée depuis dans une autre opération : la relier la compterait deux fois
                if existing:
                    before_snap = snapshot_entity(existing)
                    existing.seen_by_bank(not is_coming)
                    raw_amt = float(item.get("raw_amount") if item.get("raw_amount") is not None else (item.get("amount") or 0.0))
                    # Si raw_amt < 0, l'opération courante est le débit (from_account = account_id)
                    # et l'écriture existante était le crédit isolé sur l'autre compte
                    if raw_amt < 0:
                        existing.from_account_id = account_id
                    else:
                        # Si raw_amt > 0, l'opération courante est le crédit (to_account = account_id)
                        # et l'écriture existante était le débit isolé sur l'autre compte
                        existing.to_account_id = account_id

                    existing.type = "transfer"
                    if item.get("csv_id") and item["csv_id"] not in existing_csv_ids:
                        existing.hold_line(item["csv_id"])
                        existing_csv_ids.add(item["csv_id"])
                    if not is_coming:
                        existing.reconciliation_date = date.today()
                        reconciled_count += 1
                    if item.get("category"):
                        existing.category = item["category"]
                    record_action(db, "transaction", existing.id, "UPDATE", before_snap, snapshot_entity(existing), user_name=f"{creator_name} (Liaison Virement)")
                continue

            # 2.B Si prédiction existante en attente de pointage classique :
            if is_rec and matched_id:
                existing = db.query(Transaction).filter(Transaction.id == matched_id).first()
                if existing and item.get("csv_id") in existing_csv_ids - {existing.csv_id, existing.mirror_csv_id}:
                    continue  # idem : une autre opération porte déjà cette ligne
                if existing:
                    before_snap = snapshot_entity(existing)
                    existing.seen_by_bank(not is_coming)
                    if not is_coming:
                        existing.reconciliation_date = date.today()
                        reconciled_count += 1
                    if item.get("category"):
                        existing.category = item["category"]
                    raw_amt = float(item.get("raw_amount") if item.get("raw_amount") is not None else (item.get("amount") or 0.0))
                    if item.get("linked_by_hand"):
                        # Lien choisi dans la fenêtre du relevé : le nom et le montant que l'utilisateur y a retenus
                        if str(item.get("description") or "").strip():
                            existing.description = str(item["description"]).strip()
                        if item.get("chosen_amount") is not None:
                            existing.amount = abs(float(item["chosen_amount"]))
                    elif item.get("is_amount_deviant") or (
                            not is_coming and raw_amt and abs(abs(raw_amt) - existing.amount) >= 0.005
                            and not (existing.from_account_id and existing.to_account_id)):
                        # Passée à la banque pour un autre montant que prévu : c'est celui de la banque qui compte, que la
                        # fenêtre du relevé ait répété ou non ce que le rapprochement avait vu (un virement entre deux
                        # comptes garde le sien : chacune de ses deux lignes ne peut pas le fixer)
                        orig_amt = item.get("original_forecast_amount")
                        orig_amt = existing.amount if orig_amt is None else orig_amt
                        existing.amount = abs(raw_amt)
                        if not existing.comment and orig_amt is not None:
                            existing.comment = f"Auto-ajusté : {orig_amt:.2f} € → {existing.amount:.2f} €"
                    csv_id = item.get("csv_id")
                    if csv_id:
                        if existing.from_account_id and existing.to_account_id:
                            existing.hold_line(csv_id)
                        else:
                            existing.csv_id = csv_id
                        existing_csv_ids.add(csv_id)
                    record_action(db, "transaction", existing.id, "UPDATE", before_snap, snapshot_entity(existing), user_name=creator_name)
                continue

            # 3. Nouvelle transaction à ajouter :
            csv_id = item.get("csv_id")
            if csv_id and csv_id in existing_csv_ids:
                continue

            raw_amt = float(item.get("raw_amount") if item.get("raw_amount") is not None else (item.get("amount") or 0.0))
            amt = abs(float(item.get("amount", 0.0) or raw_amt))

            if raw_amt < 0:
                t_type = "expense_var"
                from_acc = account_id
                to_acc = None
            else:
                t_type = "income"
                from_acc = None
                to_acc = account_id

            op_date_str = item.get("date_operation") or item.get("date")
            try:
                op_date = datetime.strptime(str(op_date_str)[:10], "%Y-%m-%d").date()
            except Exception:
                op_date = date.today()

            is_coming = bool(item.get("is_coming", False))
            recon_date_val = None
            if item.get("reconciliation_date"):
                try:
                    recon_date_val = datetime.strptime(str(item["reconciliation_date"])[:10], "%Y-%m-%d").date()
                except Exception:
                    recon_date_val = None
            elif not is_coming:
                recon_date_val = date.today()

            if item.get("category"):
                from app.services.smart_label_service import ensure_category_exists
                ensure_category_exists(db, item["category"], t_type)

            raw_lbl = item.get("raw_description") or item.get("raw_label") or item.get("description")
            clean_lbl = item.get("description")

            new_tx = Transaction(
                csv_id=csv_id,
                date_saisie=date.today(),
                date_operation=op_date,
                description=item.get("description", "Opération bancaire"),
                raw_description=raw_lbl,
                amount=amt,
                type=t_type,
                category=item.get("category"),
                reconciliation_date=recon_date_val,
                from_account_id=from_acc,
                to_account_id=to_acc,
                attachments=item.get("attachments"),
                check_slip_number=item.get("check_slip_number"),
                created_by=creator_name,
                created_at=datetime.now().strftime("%Y-%m-%d %H:%M")
            )
            db.add(new_tx)
            db.flush()
            created_ids.append(new_tx.id)
            if csv_id:
                existing_csv_ids.add(csv_id)

            record_action(db, "transaction", new_tx.id, "CREATE", None, snapshot_entity(new_tx), user_name=creator_name)
            imported += 1

        from app.services.bank_sync.transfer_pairing import join_lone_halves
        join_lone_halves(db, waiting_accounts)
        align_opening_balances(db, waiting_accounts, first_statement_ids)
        settle_old_twins(db, waiting_accounts, first_statement_ids)
        from app.services.finance_engine import adopt_main_account
        adopt_main_account(db, distinct_account_ids)

        if conn:
            conn.last_sync_at = datetime.now(timezone.utc)
            conn.last_sync_status = "success"
            conn.last_sync_count = imported + reconciled_count
            conn.last_error = None
            from app.models import Notification
            db.query(Notification).filter(
                Notification.type == "bank_sync_error",
                Notification.link_data.like(f'%"conn_id": {conn.id}%')
            ).update({"is_read": True, "is_archived": True}, synchronize_session=False)

        db.commit()

        # Étape 4 & 4.5 Auto-Pilote : Détection périodique des récurrences, promotions & cycle de vie
        try:
            from app.services.recurrence_detector import process_recurrence_promotions, process_auto_skipping
            from app.services.first_month_recurrences import propose_first_month_recurrences
            from app.database import profile_id_for_session
            from app.profile_manager import get_active_profile
            active_pid = profile_id_for_session(db) or get_active_profile().get("id", "default")
            batch_identifier = f"sas_commit_{connection_id}"
            promo_accounts = set(distinct_account_ids)
            if not promo_accounts:
                for cid in created_ids:
                    tx_row = db.query(Transaction).filter(Transaction.id == cid).first()
                    if tx_row and tx_row.from_account_id:
                        promo_accounts.add(tx_row.from_account_id)
            for acc_id in promo_accounts:
                process_recurrence_promotions(db, acc_id, profile_id=active_pid, batch_id=batch_identifier)
                propose_first_month_recurrences(db, acc_id, batch_id=batch_identifier, profile_id=active_pid)
                db.commit()
                process_auto_skipping(db, acc_id, profile_id=active_pid, batch_id=batch_identifier)
        except Exception as promo_err:
            logger.warning(f"[BankSync] Erreur lors des promotions de récurrence post-commit: {promo_err}")

        # Étape 5 Auto-Pilote : Découverte et suggestions/auto-création d'enveloppes budgétaires
        try:
            from app.services.budget_service import suggest_new_envelopes
            suggest_new_envelopes(db, profile_id_or_force=active_pid, force=True)
        except Exception as budget_err:
            logger.warning(f"[BankSync] Erreur lors des suggestions budgétaires post-commit: {budget_err}")

        # Invalider le cache et recalculer
        try:
            from app.services.finance_engine import invalidate_cache
            invalidate_cache()
        except Exception:
            pass

        return {
            "imported": imported,
            "reconciled": reconciled_count,
            "total": imported + reconciled_count,
            "created_ids": created_ids
        }

    @staticmethod
    def sync_connection(
        db: Session,
        connection: BankConnection,
        master_password: str,
        since_days: int = 90,
        event_callback: Optional[Callable[[str, Dict[str, Any]], None]] = None,
        session_id: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        Exécute la synchronisation en mode streaming : extrait les données et les prépare pour la vue.
        """
        preview = BankSyncService.fetch_preview_transactions(
            db=db,
            connection=connection,
            master_password=master_password,
            since_days=since_days,
            event_callback=event_callback,
            session_id=session_id
        )

        # Détection des exclusions persistantes et auto-exclusion sur solde conforme
        from app.services.bank_sync_scheduler import get_dismissed_transactions
        dismissed_tx_map = get_dismissed_transactions(db)

        for acc in preview.get("accounts", []):
            bank_balance = acc.get("bank_balance")
            local_reconciled_bal = acc.get("local_reconciled_balance")
            is_balance_conformed = False
            if not acc.get("first_statement") and bank_balance is not None and local_reconciled_bal is not None:
                is_balance_conformed = abs(bank_balance - local_reconciled_bal) < 0.005

            for tx_item in acc.get("transactions", []):
                csv_id = tx_item.get("csv_id")
                is_dismissed = bool(csv_id and csv_id in dismissed_tx_map)
                tx_item["is_dismissed"] = is_dismissed
                tx_item["is_auto_dismissed"] = False

                if is_dismissed:
                    tx_item["_excluded"] = True
                elif is_balance_conformed and not tx_item.get("is_reconciled") and not tx_item.get("is_coming"):
                    tx_date_str = tx_item.get("date_operation")
                    if tx_date_str:
                        try:
                            tx_dt = date.fromisoformat(str(tx_date_str)[:10])
                            if tx_dt < date.today() - timedelta(days=15):
                                tx_item["is_auto_dismissed"] = True
                                tx_item["_excluded"] = True
                        except Exception:
                            pass
        return preview
