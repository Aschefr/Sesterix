/** Ce qui ne doit pas partir dans un rapport d'incident : montants, comptes, libellés, adresses, secrets.
 *  Mêmes règles que `sanitize_text` (app/services/diagnostic_service.py) ; tests/report_privacy_cases.json est vérifié
 *  des deux côtés. Pas d'assertion arrière dans les expressions : Safari ne les lit que depuis 2023. */
export function sanitizeReportText(text: unknown): string {
    if (!text || typeof text !== 'string') return '';
    return maskQuoted(maskNote(ownAddress(text))
        // « -1 250,75 € », « 12.50 EUR »
        .replace(/-?\d(?:[\d \u00a0\u202f]{0,30}\d)?(?:[.,]\d+)?[ \u00a0\u202f]?(?:€|EUR\b)/g, '[AMOUNT]')
        // Une réponse illisible est citée dans l'erreur du navigateur
        .replace(/"[^\n]*"(?:\.{3})?(?= is not valid JSON)/g, '"***"'));
}

/** Description tapée par la personne : les montants et les mots entre guillemets sont là exprès, ils restent. */
export function maskNote(text: string): string {
    return text
        .replace(/[A-Za-z]:\\Users\\[^\\]+\\/gi, '~/app/')
        .replace(/[A-Za-z]:\/Users\/[^/]+\//gi, '~/app/')
        .replace(/\/(?:home|Users)\/[^/]+\//g, '~/app/')
        // Du site seulement : le chemin et les paramètres peuvent porter une session ou un compte
        .replace(/\b(https?:\/\/[^\s/?#'"<>]+)[/?#][^\s'"<>)]*/g, '$1/[…]')
        .replace(/[a-zA-Z0-9._%+-]{1,64}@[a-zA-Z0-9.-]{1,255}\.[a-zA-Z]{2,}/g, '[EMAIL]')
        .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[IP]')
        .replace(/\b[A-Z]{2}\d{2}(?:[ \u00a0]?[A-Z0-9]{4}){2,7}(?:[ \u00a0]?[A-Z0-9]{1,4})?\b/g, '[IBAN_ANONYMIZED]')
        .replace(/(^|[^\w.])\d{8,}(?!\w|\.\d)/g, '$1[NUMBER]')
        .replace(/(password|master_password|secret|token|api_key|auth)=[^&\s]+/gi, '$1=***')
        .replace(/"(password|master_password|secret|token|api_key|auth)"\s*:\s*"[^"]+"/gi, '"$1": "***"');
}

/** Les fichiers de Sesterix gardent leur chemin et leur ligne (utiles pour trouver l'erreur), sans adresse ni paramètre. */
function ownAddress(text: string) {
    const origins = [window.location.origin, window.API?.getBaseUrl?.()].filter((o): o is string => !!o && o.startsWith('http'));
    return origins.reduce((s, origin) => s.split(origin + '/').join('app:/'), text)
        .replace(/(app:\/[^\s?'"<>)]*)\?[^\s:'"<>)]*/g, '$1');
}

/** Du premier au dernier guillemet : un libellé peut contenir une apostrophe. Les lignes de pile (en retrait) restent. */
function maskQuoted(text: string) {
    return text.split('\n').map(line => line.startsWith('  ') ? line : line
        .replace(/(^|[^\p{L}\p{N}_])'[^\n]+'(?![\p{L}\p{N}_])/gu, "$1'***'")
        .replace(/«[^\n]+»/g, '«***»')).join('\n');
}
