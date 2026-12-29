import {useEffect, useRef, useState} from 'react';
import type {Meta, StoryObj} from '@storybook/react-vite';
import {expect, fn, waitFor, within} from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import {BulkDialog, suits} from './bulkEdit';
import {emptyLedgerFilters, type LedgerFilterControl} from './ledgerFilterValues';
import {nextSort, sortLedger} from './ledgerSort';
import {handleSystemBack} from '../layout/systemBack';
import {transactionColumnSettings} from './TransactionColumns';
import type {LedgerTransaction, RowServices} from './TransactionRow';
import {TransactionsScreen, type TransactionsProps} from './TransactionsScreen';
import type {VirtualTable} from './VirtualTable';

const t = (key: string) => (fr as Record<string, string>)[key] ?? key;
const rows: LedgerTransaction[] = [
    {id: 1, amount: 12, type: 'expense_var', date_operation: '2026-11-20', description: 'Boulangerie', category: 'Divers', from_account_id: 1},
    {id: 2, amount: 80, type: 'expense_var', date_operation: '2026-11-12', description: 'Marché', category: 'Divers', from_account_id: 1},
    {id: 3, amount: 9, type: 'expense_fixed', date_operation: '2026-11-08', description: 'Musique', category: 'Abonnement', from_account_id: 1, recurrence_id: 4},
    {id: 4, amount: 300, type: 'transfer', date_operation: '2026-11-02', description: 'Épargne', from_account_id: 1, to_account_id: 2},
];
const bulkEdit = fn();
const edit = fn();
const services = {view: 'all_operations', t, date: (value?: string) => value ?? '', money: (value: number) => value.toFixed(2) + ' €', typeLabel: (value: string) => value,
    overdue: () => false, account: () => undefined, budget: () => undefined, reconciliationState: () => 'unmatched', budgetOpen: fn(), attachmentsOpen: fn(),
    review: fn(), reconcile: fn(), fast: fn(), edit, duplicate: fn(), remove: fn(), skip: fn()} as unknown as RowServices;

// Même rôle que le contrôleur de l'Historique : recherche, tri, puis lignes données au tableau
function History({grouped = false}: {grouped?: boolean}) {
    const filters = useRef<LedgerFilterControl>(null);
    const table = useRef<VirtualTable<LedgerTransaction>>(null);
    const show = () => {
        const {query, sort} = filters.current?.read() ?? emptyLedgerFilters;
        table.current?.setData(sortLedger(rows.filter(row => row.description!.toLowerCase().includes(query.toLowerCase())), sort, 'fr'));
    };
    useEffect(show, []);
    const [props] = useState<TransactionsProps>(() => ({formatDate: value => value, money: value => value.toFixed(2) + ' €', view: 'history', periodOpen: false, drilldown: false, t,
        totals: {count: 4, expense: 101, income: 0, net: -101} as TransactionsProps['totals'], grouping: {enabled: grouped, collapsed: false},
        config: {}, settings: transactionColumnSettings({}, null), toggle: fn(), rowServices: services,
        actions: {navigatePeriod: fn(), skipPeriod: fn(), back: fn(), pending: fn(), period: fn(), importFile: fn(), sync: fn(), automations: fn(), add: fn(),
            filter: show, changePeriod: fn(), resetCategories: fn(), bulkEdit}}));
    return <div className="app-main" style={{height: 600, overflow: 'auto'}}><TransactionsScreen {...props} filterControl={filters} tableControl={table}/></div>;
}
export default {title: 'Opérations/Modification groupée', component: History} satisfies Meta<typeof History>;
type Story = StoryObj<typeof History>;
const bar = (root: HTMLElement) => within(root.querySelector<HTMLElement>('.ledger-selection-bar')!);
const names = (root: HTMLElement) => [...root.querySelectorAll('tr[data-id] .desc-text')].map(cell => cell.textContent);

export const SelectAfterSearch: Story = {
    play: async ({canvas, canvasElement, userEvent}) => {
        bulkEdit.mockClear();
        await userEvent.click(canvasElement.querySelector('.ledger-select-desktop')!);
        const tools = bar(canvasElement);
        await expect(tools.getByRole('button', {name: fr.bulk_change_category})).toBeDisabled();
        await userEvent.click(tools.getByRole('checkbox', {name: 'Tout sélectionner (4)'}));
        await expect(tools.getByText(/4 sélectionnées/)).toBeVisible();
        // Une recherche ne garde cochées que les opérations encore affichées
        await userEvent.type(canvas.getByPlaceholderText(fr.ph_search), 'mar');
        await expect(tools.getByText(/1 sélectionnée/)).toBeVisible();
        await userEvent.click(tools.getByRole('button', {name: fr.bulk_change_category}));
        await expect(bulkEdit).toHaveBeenCalledOnce();
        await expect(bulkEdit.mock.calls[0][0]).toBe('category');
        await expect((bulkEdit.mock.calls[0][1] as LedgerTransaction[]).map(row => row.id)).toEqual([2]);
        // Une fois les opérations modifiées, plus rien n'est coché
        (bulkEdit.mock.calls[0][3] as () => void)();
        await waitFor(() => expect(tools.getByText(fr.ledger_select_hint)).toBeVisible());
        await userEvent.click(tools.getByRole('button', {name: fr.ledger_select_stop}));
        await expect(canvasElement.querySelector('.ledger-selection-bar')).toBeNull();
        await expect(canvasElement.querySelector('.col-select')).toBeNull();
    },
};
export const RowsGroupsAndBack: Story = {
    args: {grouped: true},
    play: async ({canvas, canvasElement, userEvent}) => {
        edit.mockClear();
        await userEvent.click(canvasElement.querySelector('.ledger-select-desktop')!);
        const tools = bar(canvasElement);
        await userEvent.click(canvas.getByRole('checkbox', {name: 'Sélectionner Divers'}));
        await expect(tools.getByText(/2 sélectionnées/)).toBeVisible();
        // Toucher la ligne la coche au lieu d'ouvrir sa fiche
        await userEvent.click(canvas.getByText('Musique'));
        await expect(tools.getByText(/3 sélectionnées/)).toBeVisible();
        await expect(edit).not.toHaveBeenCalled();
        await expect((tools.getByRole('checkbox', {name: 'Tout sélectionner (4)'}) as HTMLInputElement).indeterminate).toBe(true);
        await expect(handleSystemBack()).toBe('overlay');
        await waitFor(() => expect(canvasElement.querySelector('.ledger-selection-bar')).toBeNull());
        await userEvent.click(canvasElement.querySelector('.ledger-select-desktop')!);
        await expect(bar(canvasElement).getByText(fr.ledger_select_hint)).toBeVisible();
        await userEvent.keyboard('{Escape}');
        await waitFor(() => expect(canvasElement.querySelector('.ledger-selection-bar')).toBeNull());
    },
};
export const SortByHeader: Story = {
    play: async ({canvas, canvasElement, userEvent}) => {
        await waitFor(() => expect(names(canvasElement)).toEqual(['Boulangerie', 'Marché', 'Musique', 'Épargne']));
        const amount = canvas.getByRole('columnheader', {name: fr.col_amount, hidden: true});
        const button = within(amount).getByRole('button', {hidden: true});
        await userEvent.click(button);
        await expect(names(canvasElement)).toEqual(['Épargne', 'Marché', 'Boulangerie', 'Musique']);
        await expect(amount).toHaveAttribute('aria-sort', 'descending');
        await userEvent.click(button);
        await expect(names(canvasElement)[0]).toBe('Musique');
        await userEvent.click(button);
        await expect(names(canvasElement)[0]).toBe('Boulangerie');
        await expect(nextSort('', 'date')).toBe('date:asc');
        await expect(nextSort('date:asc', 'date')).toBe('');
        // Sans catégorie : à la fin dans les deux sens
        await expect(sortLedger(rows, 'cat:asc', 'fr').map(row => row.id)).toEqual([3, 1, 2, 4]);
        await expect(sortLedger(rows, 'cat:desc', 'fr').map(row => row.id)).toEqual([1, 2, 3, 4]);
    },
};
const apply = fn(async () => true);
const close = fn();
export const CategoryConfirmation: Story = {
    render: () => <BulkDialog rows={rows} category={{name: 'Courses', type: 'expense_var'}} t={t} apply={apply} close={close}/>,
    play: async ({canvas, userEvent}) => {
        apply.mockClear();
        close.mockClear();
        await expect(canvas.getByRole('dialog', {name: 'Modifier 3 opérations'})).toBeVisible();
        await expect(canvas.getByText(/Divers \(2\), Abonnement \(1\)/)).toBeVisible();
        await expect(canvas.getByText(/1 opération sélectionnée ne changera pas/)).toBeVisible();
        await userEvent.click(canvas.getByRole('checkbox', {name: fr.bulk_propagate}));
        await userEvent.click(canvas.getByRole('button', {name: fr.btn_apply}));
        await expect(apply).toHaveBeenCalledWith([1, 2, 3], {category: 'Courses', propagate: true});
        await waitFor(() => expect(close).toHaveBeenCalledOnce());
        await expect(rows.filter(row => suits(row, {name: 'Prime', type: 'income'}))).toEqual([]);
    },
};
export const RenameConfirmation: Story = {
    render: () => <BulkDialog rows={rows} t={t} apply={apply} close={close}/>,
    play: async ({canvas, userEvent}) => {
        apply.mockClear();
        const input = canvas.getByRole('textbox', {name: fr.bulk_new_name});
        await waitFor(() => expect(input).toHaveFocus());
        await expect(canvas.getByRole('button', {name: fr.btn_apply})).toBeDisabled();
        await userEvent.type(input, ' Vacances {Enter}');
        await expect(apply).toHaveBeenCalledWith([1, 2, 3, 4], {description: 'Vacances', propagate: false});
    },
};
