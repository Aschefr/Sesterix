import {Fragment} from 'react';

/** Montants dans un texte libre (notification, message, réponse de l'assistant) : le mode privé ne floute qu'eux, la phrase reste lisible. */
const NUMBER = '(?:\\d{1,3}(?:[\\s.,]\\d{3})+(?!\\d)(?:[.,]\\d+)?|\\d+(?:[.,]\\d+)?)';
const CURRENCY = '(?:\\p{Sc}(?:[A-Z]{2}\\b)?|(?:EUR(?:OS?)?|[Ee]uros?|USD|GBP|CHF|CAD|AUD|JPY|SEK|NOK|DKK|PLN|MAD|TND|DZD|XOF|XAF|F\\s?CFA)\\b)';
const AMOUNTS = new RegExp(`(?<![\\d.,])((?:[-+−±]\\s?)?(?:${NUMBER}\\s?${CURRENCY}|${CURRENCY}\\s?[-+−]?${NUMBER}|(?:\\d{1,3}(?:[\\s.,]\\d{3})+|\\d+)[.,]\\d{2}(?![\\d]|[.,]\\d|\\s*(?:%|[KMGko]B|[KMG]o|s\\b))))`, 'gu');

/** Une case sur deux est un montant : [texte, montant, texte, montant, texte]. */
export const splitAmounts = (text: string) => text.split(AMOUNTS);

export function PrivateText({text}: {text: string | null | undefined}) {
    if (!text) return null;
    const parts = splitAmounts(String(text));
    if (parts.length < 2) return <>{text}</>;
    // Un seul élément autour de la phrase : dans un bouton ou une étiquette en flex, ses morceaux ne doivent pas se séparer.
    return <span>{parts.map((part, i) => i % 2
        ? <span key={i} className="privacy-blur">{part}</span> : <Fragment key={i}>{part}</Fragment>)}</span>;
}

/** Même chose dans du HTML. Le résultat est re-sérialisé : à passer AVANT le nettoyage DOMPurify, jamais après. */
export function blurAmounts(html: string) {
    const template = document.createElement('template');
    template.innerHTML = html;
    const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walker.nextNode()) texts.push(walker.currentNode as Text);
    let changed = false;
    for (const node of texts) {
        const parts = splitAmounts(node.data);
        if (parts.length < 2 || node.parentElement?.closest('style,script,.privacy-blur')) continue;
        node.replaceWith(...parts.map((part, i) => {
            if (i % 2 === 0) return document.createTextNode(part);
            const span = document.createElement('span');
            span.className = 'privacy-blur';
            span.textContent = part;
            return span;
        }));
        changed = true;
    }
    return changed ? template.innerHTML : html;
}
