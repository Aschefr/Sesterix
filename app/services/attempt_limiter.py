"""
app/services/attempt_limiter.py — Limite d'essais progressive (PIN, mot de passe du coffre).

Les FREE_FAILURES premiers échecs sont libres ; ensuite chaque nouvelle série de FREE_FAILURES échecs
bloque plus longtemps : 5 minutes, puis 30 minutes, puis 24 heures à chaque série suivante.
Un PIN de 4 chiffres demanderait alors des années d'essais au lieu de quelques jours.
Le compteur repart de zéro après une réussite, ou 24 h sans échec après la fin du dernier blocage.
L'état est en mémoire : redémarrer le serveur lève un blocage (secours si quelqu'un a bloqué le vrai utilisateur).
"""
import logging
import threading
import time

logger = logging.getLogger(__name__)

FREE_FAILURES = 5
LOCK_STEPS_SECONDS = (5 * 60, 30 * 60, 24 * 3600)
FORGET_AFTER_SECONDS = 24 * 3600


def lock_seconds(failures: int) -> int:
    """Durée du blocage après `failures` échecs consécutifs (0 entre deux paliers)."""
    if failures < FREE_FAILURES or failures % FREE_FAILURES:
        return 0
    step = failures // FREE_FAILURES - 1
    return LOCK_STEPS_SECONDS[min(step, len(LOCK_STEPS_SECONDS) - 1)]


def human_wait(seconds: int) -> str:
    """« 45 secondes », « 5 minutes », « 24 heures » : pour les messages d'erreur."""
    if seconds < 60:
        return f"{seconds} seconde{'s' if seconds > 1 else ''}"
    if seconds < 3600:
        minutes = -(-seconds // 60)
        return f"{minutes} minute{'s' if minutes > 1 else ''}"
    hours = -(-seconds // 3600)
    return f"{hours} heure{'s' if hours > 1 else ''}"


class AttemptLimiter:
    def __init__(self, name: str):
        self.name = name
        self._lock = threading.Lock()
        self._turns: dict = {}
        self._state: dict = {}  # clé -> {"count": int, "last": float, "until": float}

    def _current(self, key: str, now: float):
        state = self._state.get(key)
        if state and now - max(state["last"], state["until"]) > FORGET_AFTER_SECONDS:
            self._state.pop(key, None)
            return None
        return state

    def retry_after_seconds(self, key: str) -> int:
        """Secondes avant un nouvel essai autorisé (0 si autorisé)."""
        now = time.time()
        with self._lock:
            state = self._current(key, now)
            if not state or now >= state["until"]:
                return 0
            return int(state["until"] - now) + 1

    def record_failure(self, key: str):
        now = time.time()
        with self._lock:
            state = self._current(key, now) or {"count": 0, "last": now, "until": 0.0}
            state["count"] += 1
            state["last"] = now
            wait = lock_seconds(state["count"])
            if wait:
                state["until"] = now + wait
                logger.warning(f"[Security] {self.name} : {state['count']} essais incorrects pour « {key} », "
                               f"nouvel essai possible dans {human_wait(wait)}.")
            self._state[key] = state

    def one_at_a_time(self, key: str):
        """Verrou à tenir pendant « contrôle, vérification, compte » : des essais simultanés dépassaient la limite."""
        with self._lock:
            return self._turns.setdefault(key, threading.RLock())

    def clear(self, key: str):
        with self._lock:
            self._state.pop(key, None)

    def reset_all(self):
        with self._lock:
            self._state.clear()
