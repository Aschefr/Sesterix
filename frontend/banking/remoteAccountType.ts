import type {bankAccountTypes} from './AccountMappingRows';

/** Type proposé pour un compte de la banque : ce qu'elle en dit, sinon son nom (« Livret… », « Parts sociales »),
 *  sinon son solde (un « Prêt immobilier » arrive parfois comme un compte ordinaire, en négatif). */
export function remoteAccountType({type, label, balance}: {type?: string | null; label?: string | null; balance?: number | string | null}): keyof typeof bankAccountTypes {
    const kind = type || '', name = label || '';
    if (/pr[eê]t|emprunt|loan|cr[eé]dit/i.test(kind) || /pr[eê]t\b|emprunt/i.test(name)) return 'Prêt / Emprunt';
    if (Number(balance) < 0 && /immobilier|habitat/i.test(name)) return 'Prêt / Emprunt';
    if (/\bpea\b/i.test(kind + ' ' + name)) return 'PEA';
    if (/assurance/i.test(kind)) return 'Assurance Vie';
    if (/\bper(co|p)?\b/i.test(kind)) return 'PER';
    if (/livret|saving|[eé]pargne|ldds?\b|\b(pel|cel|csl|lep)\b|titres/i.test(kind) || /livret|[eé]pargne|\b(ldds?|pel|cel|lep)\b|parts sociales/i.test(name)) return 'Livret';
    return 'Compte courant';
}
