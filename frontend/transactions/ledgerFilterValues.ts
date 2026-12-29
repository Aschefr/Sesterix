export interface LedgerFilterValues {
    categories: string[];
    query: string;
    account: string;
    month: string;
    period: string;
    range: string;
    late: boolean;
    periodIndex: number;
    start: string;
    end: string;
    type: string;
    unreconciled: boolean;
    attachments: boolean;
    /** Historique : « colonne:sens », vide pour l'ordre habituel. */
    sort: string;
}
export interface LedgerFilterControl {
    read(): LedgerFilterValues;
    update(patch: Partial<LedgerFilterValues>): void;
}
export const emptyLedgerFilters: LedgerFilterValues = {categories:[], query:'', account:'', month:'', period:'current', range:'month', late:true, periodIndex:0, start:'', end:'', type:'', unreconciled:false, attachments:false, sort:''};
