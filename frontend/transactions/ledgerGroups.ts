// Regroupement des opérations par catégorie (Journal et Historique), à la manière d'une boîte mail groupée par expéditeur
export type LedgerItem<T> = { group: string; rows: T[] } | { row: T };

// Ordre de deux groupes, d'après leur nom ou leurs opérations
export type GroupOrder<T> = (a: string, b: string, rows: (key: string) => T[]) => number;

interface Grouped { category?: string | null; type?: string; amount: number }

// L'ordre des opérations reçu est conservé dans chaque groupe (le Journal y met déjà les opérations à rapprocher en tête)
export function groupedItems<T>(rows: T[], of: (row: T) => string, compare: GroupOrder<T>, open: (key: string) => boolean): LedgerItem<T>[] {
    const groups = new Map<string, T[]>();
    for (const row of rows) {
        const key = of(row);
        const list = groups.get(key);
        if (list) list.push(row);
        else groups.set(key, [row]);
    }
    const items: LedgerItem<T>[] = [];
    for (const key of [...groups.keys()].sort((a, b) => compare(a, b, key => groups.get(key)!))) {
        const list = groups.get(key)!;
        items.push({ group: key, rows: list });
        if (open(key)) for (const row of list) items.push({ row });
    }
    return items;
}

export const categoryKey = (row: { category?: string | null }) => row.category || '';

// Ordre alphabétique, « Sans catégorie » (clé vide) en dernier
export function categoryOrder(locale: string) {
    const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true });
    return (a: string, b: string) => (a ? 0 : 1) - (b ? 0 : 1) || collator.compare(a, b);
}

// Plus rien à rapprocher dans le groupe ; une occurrence ignorée n'attend aucun rapprochement
export const groupDone = (rows: { reconciliation_date?: string | null; is_skipped?: boolean }[]) =>
    rows.every(row => row.reconciliation_date || row.is_skipped);

// Les groupes où il reste à rapprocher d'abord, puis l'ordre alphabétique dans chaque partie
export function pendingFirst(alphabetical: (a: string, b: string) => number): GroupOrder<Parameters<typeof groupDone>[0][number]> {
    return (a, b, rows) => Number(groupDone(rows(a))) - Number(groupDone(rows(b))) || alphabetical(a, b);
}

// Total d'un groupe, calculé en centimes pour ne perdre aucun centime
export function groupTotal(rows: Grouped[]): { amount: number; kind: 'expense' | 'income' | 'transfer' | 'net' } {
    let income = 0, expense = 0, other = 0;
    for (const row of rows) {
        const cents = Math.round((row.amount || 0) * 100);
        if (row.type === 'income') income += cents;
        else if (row.type?.startsWith('expense_')) expense += cents;
        else other += cents;
    }
    if (!income && !expense) return { amount: other / 100, kind: 'transfer' };
    if (!income) return { amount: expense / 100, kind: 'expense' };
    if (!expense) return { amount: income / 100, kind: 'income' };
    return { amount: (income - expense) / 100, kind: 'net' };
}
