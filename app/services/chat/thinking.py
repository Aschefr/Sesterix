"""Le raisonnement du modèle (<think>…</think>) : un seul motif pour le retirer partout (affichage, rejeu,
gardes, titres, résumés)."""
import re

_CLOSE_RE = re.compile(r'</think>\s*', re.IGNORECASE)


class _ClosedThinking:
    """Motif d'un raisonnement refermé. Il n'est cherché que jusqu'à la dernière fermeture : au-delà, chaque <think>
    faisait relire tout le reste du texte, et un message piégé bloquait le serveur."""
    _RE = re.compile(r'<think>[\s\S]*?</think>\s*', re.IGNORECASE)

    @staticmethod
    def _cut(text: str) -> int:
        end = 0
        for m in _CLOSE_RE.finditer(text):
            end = m.end()
        return end

    def sub(self, replacement: str, text: str) -> str:
        end = self._cut(text)
        return self._RE.sub(replacement, text[:end]) + text[end:]

    def split(self, text: str) -> list[str]:
        end = self._cut(text)
        parts = self._RE.split(text[:end])
        parts[-1] += text[end:]
        return parts

    def findall(self, text: str) -> list[str]:
        return self._RE.findall(text[:self._cut(text)])


THINK_RE = _ClosedThinking()
_UNCLOSED_RE = re.compile(r'<think>[\s\S]*$', re.IGNORECASE)
_BLOCK_RE = re.compile(r'(<think>[\s\S]*?(?:</think>|$))', re.IGNORECASE)


def without_thinking(text: str, unclosed: bool = False) -> str:
    """Le texte sans raisonnement ; avec unclosed, un <think> jamais refermé est retiré jusqu'à la fin."""
    text = THINK_RE.sub('', text or '')
    return _UNCLOSED_RE.sub('', text) if unclosed else text


def split_thinking(text: str) -> list[tuple[bool, str]]:
    """Le texte découpé dans l'ordre en (est_un_raisonnement, morceau) ; un raisonnement resté ouvert est refermé."""
    parts = []
    for i, part in enumerate(_BLOCK_RE.split(text or '')):
        part = part.strip()
        if i % 2 and not part.lower().endswith('</think>'):
            part += "\n</think>"
        if part:
            parts.append((bool(i % 2), part))
    return parts
