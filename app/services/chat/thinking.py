"""Le raisonnement du modèle (<think>…</think>) : un seul motif pour le retirer partout (affichage, rejeu,
gardes, titres, résumés)."""
import re

THINK_RE = re.compile(r'<think>[\s\S]*?</think>\s*', re.IGNORECASE)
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
