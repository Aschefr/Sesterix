import {useEffect, useRef, useState} from 'react';
import {categoryPicker} from '../categories/categoryPicker';
import type {Category} from '../categories/types';
import {InlineDialog} from '../common/InlineDialog';
import {mountSeriesDialog} from '../recurrences/recurrenceEffects';
import type {BulkKind} from './ledgerSelection';
import type {LedgerTransaction} from './TransactionRow';

type T = (key: string) => string;
export interface BulkPatch {category?: string; description?: string; propagate: boolean}
interface CategoryChoice {name: string; type: string}

const isTransfer = (tx: LedgerTransaction) => tx.type === 'transfer' || !!(tx.from_account_id && tx.to_account_id);
const isExpense = (type: string) => type === 'expense_fixed' || type === 'expense_var';

/** Même règle que le serveur : une catégorie de dépense aux dépenses, de recette aux recettes, jamais aux virements. */
export function suits(tx: LedgerTransaction, category: CategoryChoice) {
    if (isTransfer(tx)) return false;
    if (isExpense(category.type)) return isExpense(tx.type);
    return category.type !== 'income' || tx.type === 'income';
}

// Répartition actuelle, la plus fréquente d'abord : de quoi repérer une opération cochée par erreur
function currentCategories(rows: LedgerTransaction[], t: T) {
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(row.category || t('uncategorized'), (counts.get(row.category || t('uncategorized')) ?? 0) + 1);
    const sorted = [...counts].sort((a, b) => b[1] - a[1]);
    const shown = sorted.slice(0, 4).map(([name, n]) => name + ' (' + n + ')').join(', ');
    return sorted.length > 4 ? shown + '…' : shown;
}

export function BulkDialog({rows, category, t, apply, close}: {
    rows: LedgerTransaction[]; category?: CategoryChoice; t: T; apply(ids: number[], patch: BulkPatch): Promise<boolean>; close(): void;
}) {
    const [name, setName] = useState('');
    const [propagate, setPropagate] = useState(false);
    const [busy, setBusy] = useState(false);
    const input = useRef<HTMLInputElement>(null);
    useEffect(() => input.current?.focus(), []);
    const targets = category ? rows.filter(tx => suits(tx, category)) : rows;
    const left = rows.length - targets.length;
    const ready = !busy && targets.length > 0 && (!!category || !!name.trim());
    async function submit() {
        if (!ready) return;
        setBusy(true);
        try {
            if (await apply(targets.map(tx => tx.id), category ? {category: category.name, propagate} : {description: name.trim(), propagate})) close();
        } finally { setBusy(false); }
    }
    return <InlineDialog open dialog={{
        kind: 'confirm', tone: 'primary', focusOnOpen: true, busy, okDisabled: !ready,
        title: t(targets.length > 1 ? 'bulk_title' : 'bulk_title_one').replace('{n}', String(targets.length)),
        okLabel: t('btn_apply'), cancelLabel: t('btn_cancel'),
        finish: confirmed => { if (busy) return; if (confirmed) void submit(); else close(); },
        message: <div className="ledger-bulk">
            {category ? <>
                <p>{t('bulk_new_category')} <span className="cat-badge">{category.name || t('uncategorized')}</span></p>
                {targets.length > 0 && <p className="ledger-bulk-note">{t('bulk_current_categories').replace('{list}', currentCategories(targets, t))}</p>}
                {left > 0 && <p className="ledger-bulk-note">{t(left > 1 ? 'bulk_left' : 'bulk_left_one').replace('{n}', String(left))}</p>}
            </> : <label>{t('bulk_new_name')}
                <input ref={input} className="inline-input" value={name} maxLength={500} disabled={busy} onChange={event => setName(event.currentTarget.value)}
                    onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void submit(); } }}/>
            </label>}
            {targets.some(tx => tx.recurrence_id) && <label className="ledger-bulk-check">
                <input type="checkbox" checked={propagate} disabled={busy} onChange={event => setPropagate(event.currentTarget.checked)}/>
                <span>{t('bulk_propagate')}</span></label>}
        </div>,
    }}/>;
}

/** Modification groupée de l'Historique ; `done` est appelé une fois les opérations modifiées. */
export async function bulkEdit(kind: BulkKind, rows: LedgerTransaction[], anchor: HTMLElement, reload: () => Promise<unknown>, done: () => void) {
    const t: T = key => window.i18n.t(key);
    const open = (category?: CategoryChoice) => mountSeriesDialog(close => <BulkDialog rows={rows} category={category} t={t} close={close}
        apply={async (ids, patch) => {
            try {
                const {updated, action_id} = await API.post<{updated: number; action_id: number | null}>('/api/transactions/bulk-update',
                    {ids, ...patch, modified_by: window.app.currentUser || null});
                done();
                await Promise.all([reload(), window.app.refreshSidebar()]);
                window.app.updateAutopilotBadge?.();
                showUndoToast(updated ? t(updated > 1 ? 'bulk_done' : 'bulk_done_one').replace('{n}', String(updated)) : t('bulk_nothing'),
                    action_id, () => void reload());
                return true;
            } catch (error) {
                console.error(error);
                showToast(t('msg_save_error'), 'error');
                return false;
            }
        }}/>);
    if (kind === 'name') { open(); return; }
    const movable = rows.filter(tx => !isTransfer(tx));
    if (!movable.length) { showToast(t('bulk_only_transfers'), 'info'); return; }
    const allowedTypes = [...movable.some(tx => tx.type !== 'income') ? ['expense_fixed', 'expense_var'] : [],
        ...movable.some(tx => tx.type === 'income') ? ['income'] : [], 'neutral'];
    // Relue à chaque fois : une catégorie a pu être ajoutée ou renommée depuis
    try { window.app.categoriesList = await API.get<Category[]>('/api/categories/'); }
    catch (error) { console.error(error); showToast(t('error_loading'), 'error'); return; }
    if (!anchor.isConnected) return;
    // Nom vide : « Sans catégorie »
    categoryPicker.open(anchor, {allowedTypes, onChange: (name, category) => { open({name, type: category?.type ?? 'neutral'}); }});
}
