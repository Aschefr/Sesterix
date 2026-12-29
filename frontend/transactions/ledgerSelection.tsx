import {useEffect, useRef, useSyncExternalStore} from 'react';
import {LineIcon} from '../layout/LineIcon';
import {groupTotal} from './ledgerGroups';
import type {LedgerTransaction} from './TransactionRow';

export type BulkKind = 'category' | 'name';

/** Opérations cochées parmi celles affichées. Un changement de recherche ou de filtre retire celles qui n'y sont plus :
 *  une opération qu'on ne voit pas n'est jamais modifiée. */
export function createLedgerSelection() {
    let rows: LedgerTransaction[] = [];
    let ids: ReadonlySet<number> = new Set();
    const listeners = new Set<() => void>();
    const set = (next: ReadonlySet<number>) => { ids = next; listeners.forEach(listener => listener()); };
    return {
        subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        ids: () => ids,
        rows: () => rows,
        chosen: () => rows.filter(row => ids.has(row.id)),
        setRows(next: LedgerTransaction[]) {
            rows = next;
            set(new Set(next.filter(row => ids.has(row.id)).map(row => row.id)));
        },
        mark(targets: number[], on: boolean) {
            const next = new Set(ids);
            for (const id of targets) if (on) next.add(id); else next.delete(id);
            set(next);
        },
        clear() { set(new Set()); },
    };
}
export type LedgerSelection = ReturnType<typeof createLedgerSelection>;

// Chaque case suit sa seule opération : cocher une ligne ne redessine pas les autres
export function SelectCell({tx, selection, t}: {tx: LedgerTransaction; selection: LedgerSelection; t(key: string): string}) {
    const checked = useSyncExternalStore(selection.subscribe, () => selection.ids().has(tx.id));
    return <td className="col-select"><input type="checkbox" checked={checked}
        aria-label={t('ledger_select_one').replace('{name}', tx.description || '')}
        onChange={() => selection.mark([tx.id], !checked)}/></td>;
}

function SelectMany({rows, selection, label, children}: {rows: LedgerTransaction[]; selection: LedgerSelection; label: string; children?: string}) {
    const ids = useSyncExternalStore(selection.subscribe, selection.ids);
    const box = useRef<HTMLInputElement>(null);
    const count = rows.reduce((n, row) => n + Number(ids.has(row.id)), 0);
    const all = count > 0 && count === rows.length;
    useEffect(() => { if (box.current) box.current.indeterminate = count > 0 && !all; }, [count, all]);
    return <label className="ledger-select-many" title={children ? undefined : label}>
        <input ref={box} type="checkbox" checked={all} disabled={!rows.length} aria-label={children ? undefined : label}
            onChange={() => selection.mark(rows.map(row => row.id), !all)}/>
        {children && <span>{children}</span>}
    </label>;
}

export function SelectGroup({name, ...props}: {name: string; rows: LedgerTransaction[]; selection: LedgerSelection; t(key: string): string}) {
    return <SelectMany rows={props.rows} selection={props.selection} label={props.t('ledger_select_one').replace('{name}', name)}/>;
}

export function SelectAll({selection, t}: {selection: LedgerSelection; t(key: string): string}) {
    useSyncExternalStore(selection.subscribe, selection.ids);
    return <SelectMany rows={selection.rows()} selection={selection} label={t('ledger_select_all').replace('{n}', String(selection.rows().length))}/>;
}

/** Barre du bas pendant la sélection : elle prend la place des totaux. */
export function SelectionBar({selection, t, money, edit, close}: {
    selection: LedgerSelection; t(key: string): string; money(value: number): string;
    edit(kind: BulkKind, anchor: HTMLElement): void; close(): void;
}) {
    const ids = useSyncExternalStore(selection.subscribe, selection.ids);
    const rows = selection.rows();
    const total = groupTotal(selection.chosen());
    return <div className="ledger-selection-bar" role="toolbar" aria-label={t('ledger_select')}>
        <SelectMany rows={rows} selection={selection} label="">{t('ledger_select_all').replace('{n}', String(rows.length))}</SelectMany>
        <span className="ledger-selection-count" aria-live="polite">{ids.size
            ? <>{t(ids.size > 1 ? 'ledger_selected_many' : 'ledger_selected_one').replace('{n}', String(ids.size))}<span className="ledger-selection-dot"> · </span><span className="privacy-blur">{money(total.amount)}</span></>
            : t('ledger_select_hint')}</span>
        <div className="ledger-selection-actions">
            <button type="button" className="btn btn-primary" disabled={!ids.size} aria-expanded="false" onClick={event => edit('category', event.currentTarget)}>
                <LineIcon name="tag"/> <span>{t('bulk_change_category')}</span></button>
            <button type="button" className="btn btn-secondary" disabled={!ids.size} onClick={event => edit('name', event.currentTarget)}>
                <LineIcon name="pencil-simple"/> <span>{t('bulk_rename')}</span></button>
            <button type="button" className="btn btn-secondary ledger-selection-close" data-system-back onClick={close} title={t('ledger_select_stop')}>{t('ledger_select_stop')}</button>
        </div>
    </div>;
}
