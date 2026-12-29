// Tri de l'Historique : « colonne:sens », vide pour l'ordre habituel (la plus récente en premier)
interface Sortable {
    date_operation: string; date_saisie?: string; description?: string; type?: string; category?: string | null; amount: number;
}
const text = {
    desc: (row: Sortable) => row.description || '',
    type: (row: Sortable) => row.type || '',
    cat: (row: Sortable) => row.category || '',
};
const compared = {date: 'desc', dateSaisie: 'desc', amount: 'desc', desc: 'asc', type: 'asc', cat: 'asc'} as const;
export type SortColumn = keyof typeof compared;
export const isSortColumn = (key: string): key is SortColumn => key in compared;

// Choix proposés sur téléphone, où les en-têtes de colonnes ne sont pas affichés
export const sortChoices = ['', 'date:asc', 'amount:desc', 'amount:asc', 'desc:asc', 'cat:asc'];

export function sortDirection(sort: string, column: string): 'ascending' | 'descending' | undefined {
    if (!sort) return column === 'date' ? 'descending' : undefined;
    const [key, way] = sort.split(':');
    return key === column ? way === 'asc' ? 'ascending' : 'descending' : undefined;
}

/** Clic sur un en-tête : premier sens, sens inverse, puis retour à l'ordre habituel. */
export function nextSort(sort: string, column: SortColumn): string {
    if (column === 'date') return sort === 'date:asc' ? '' : 'date:asc';
    const first = compared[column];
    if (sort === column + ':' + first) return column + ':' + (first === 'asc' ? 'desc' : 'asc');
    return sort.startsWith(column + ':') ? '' : column + ':' + first;
}

export function sortLedger<T extends Sortable>(rows: T[], sort: string, locale: string): T[] {
    const [column, way] = sort.split(':');
    if (!isSortColumn(column)) return rows;
    const sign = way === 'asc' ? 1 : -1;
    if (column === 'amount') return [...rows].sort((a, b) => sign * (Math.abs(a.amount) - Math.abs(b.amount)));
    if (column === 'date' || column === 'dateSaisie') {
        const day = (row: Sortable) => (column === 'date' ? row.date_operation : row.date_saisie) || '';
        return [...rows].sort((a, b) => sign * (day(a) < day(b) ? -1 : day(a) > day(b) ? 1 : 0));
    }
    const collator = new Intl.Collator(locale, {sensitivity: 'base', numeric: true});
    const value = text[column];
    // Sans valeur : toujours à la fin, dans les deux sens
    return [...rows].sort((a, b) => Number(!value(a)) - Number(!value(b)) || sign * collator.compare(value(a), value(b)));
}
