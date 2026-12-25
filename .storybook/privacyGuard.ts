/** Mode privé : aucun montant ne doit rester lisible. Chaque story est relue, mode privé activé, à chaque changement d'écran.
 *  Exceptions : la vignette des thèmes (montants fictifs), et ce que la story déclare être du décor de test avec
 *  `parameters: {privacyExample: 'sélecteur CSS'}`. « 0 € » dans une explication ne révèle rien. */
const CURRENCY = '(?:€|\\$|£|CHF|EUR(?:OS?)?|[Ee]uros?|USD|GBP)';
const AMOUNT = new RegExp(`\\d\\s*${CURRENCY}|${CURRENCY}\\s*[-+−]?\\d|(?<![\\d.,])\\d[\\d\\s\\u00a0\\u202f]*[.,]\\d{2}(?![\\d.,]|\\s*(?:%|[GMk]B|Go|Mo|s\\b))`);
const ZERO = /(?<![\d.,])0\s*€|(?<=\sà )0,00\s*€/g;
const AMOUNT_FIELD = /amount|bal|solde|montant|price|salary/i;
const FICTITIOUS = '.theme-mockup-main';

const hidden = (element: Element) => !element.checkVisibility({opacityProperty: true, visibilityProperty: true});
function readable(element: Element, exempt: string) {
    for (let node: Element | null = element; node; node = node.parentElement) {
        if (/blur\([1-9]/.test(getComputedStyle(node).filter)) return false;
    }
    return !element.closest(exempt) && !hidden(element);
}
function where(element: Element) {
    const parts: string[] = [];
    for (let node: Element | null = element; node && parts.length < 3; node = node.parentElement) {
        parts.unshift(node.tagName.toLowerCase() + (node.id ? '#' + node.id : '') + (typeof node.className === 'string' && node.className ? '.' + node.className.trim().split(/\s+/)[0] : ''));
    }
    return parts.join(' > ');
}

function scan(found: Set<string>, exempt: string) {
    const body = document.body, before = body.classList.contains('privacy-mode');
    const still = document.createElement('style');
    still.textContent = '*,*::before,*::after{transition:none!important}';
    document.head.append(still);
    body.classList.add('privacy-mode');
    const texts = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
        const parent = node.parentElement, text = (node.textContent || '').replace(ZERO, '');
        if (!parent || !AMOUNT.test(text) || parent.closest('script,style,option,textarea,.sb-wrapper')) continue;
        if (readable(parent, exempt)) found.add(`${text.trim().slice(0, 80)}   [${where(parent)}]`);
    }
    body.querySelectorAll<HTMLInputElement>('input[type=number]').forEach(input => {
        if (!Number(input.value) || input === document.activeElement || input.matches(':hover')) return;
        if (AMOUNT_FIELD.test([input.id, input.name, input.className].join(' ')) && readable(input, exempt)) found.add(`champ ${input.value}   [${where(input)}]`);
    });
    if (!before) body.classList.remove('privacy-mode');
    void getComputedStyle(body).filter;
    still.remove();
}

export function watchPrivacy(example?: string) {
    const exempt = [FICTITIOUS, example].filter(Boolean).join(', ');
    const found = new Set<string>();
    let frame = 0;
    const later = () => { frame ||= requestAnimationFrame(() => { frame = 0; scan(found, exempt); observer.takeRecords(); }); };
    const observer = new MutationObserver(later);
    observer.observe(document.body, {childList: true, subtree: true, characterData: true, attributeFilter: ['open', 'hidden', 'style']});
    return () => {
        cancelAnimationFrame(frame);
        scan(found, exempt);
        observer.disconnect();
        return [...found];
    };
}
