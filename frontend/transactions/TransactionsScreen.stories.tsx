import {useState} from 'react';
import {payPeriodData} from './PayPeriod';
import { historyFilterChoices } from './historyFilterChoices';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, within } from 'storybook/test';
import { transactionTotals } from './TransactionTotals';
import fr from '../../static/i18n/fr.json';
import { GroupHeader, TransactionsScreen } from './TransactionsScreen';
import { transactionColumnSettings } from './TransactionColumns';

const meta = { title: 'Écrans/Opérations', component: TransactionsScreen, args: {
    formatDate: value => value, money: value => value.toFixed(2), totals: transactionTotals([
        { type: 'transfer', amount: 15.66, from_account_id: 2, to_account_id: 1 },
        { type: 'expense_var', amount: 9.99, from_account_id: 1 },
    ], 1), view: 'history', periodOpen: false, drilldown: true, t: key => (fr as Record<string,string>)[key] ?? key,
    config: {}, settings: transactionColumnSettings({}, null), toggle: fn(),
    actions: { navigatePeriod: fn(), skipPeriod: fn(), back: fn(), pending: fn(), period: fn(), importFile: fn(),
        sync: fn(), automations: fn(), add: fn(), filter: fn(), changePeriod: fn(), resetCategories: fn(), unreconciled: fn() },
} } satisfies Meta<typeof TransactionsScreen>;
export default meta;
type Story = StoryObj<typeof TransactionsScreen>;
export const AllOperations: Story = {
    play: async ({ canvas, args, userEvent }) => {
        await expect(canvas.getByText('5.67')).toBeVisible();
        await userEvent.click(canvas.getByRole('button', { name: fr.btn_columns }));
        const dialog = canvas.getByRole('dialog');
        await expect(within(dialog).getByRole('checkbox', { name: fr.col_date_entry })).not.toBeChecked();
        await userEvent.click(within(dialog).getAllByRole('button', { name: fr.btn_close }).at(-1)!);
        await expect(canvas.queryByRole('dialog')).toBeNull();
        await userEvent.type(canvas.getByPlaceholderText(fr.ph_search), 'Train');
        await expect(args.actions.filter).toHaveBeenCalled();
        await userEvent.click(canvas.getByTitle(fr.btn_back));
        await expect(args.actions.back).toHaveBeenCalledOnce();
    },
};
export const Journal: Story = {
    args: { view: 'timeline' },
    play: async ({ canvas, args, userEvent }) => {
        const option = canvas.getByRole('option', { name: fr.filter_period_plus_15 });
        await userEvent.selectOptions(option.closest('select')!, 'plus_15');
        await expect(args.actions.changePeriod).toHaveBeenCalledOnce();
        await userEvent.click(canvas.getByTitle(fr.filter_reset_categories));
        await expect(args.actions.resetCategories).toHaveBeenCalledOnce();
    },
};

export const HistoryFilterOptions: Story = {
    args:{ filterChoices:historyFilterChoices([
        {id:1, name:'Courant'}, {id:2, name:'Projet', type:'Livret A'}, {id:3, name:'Maison', type:'Prêt'},
    ], [{date_operation:'2026-12-10'}, {date_operation:'2025-04-01'}, {date_operation:'2026-12-08'}], 'fr') },
    play: async ({canvas, userEvent, args}) => {
        await expect(canvas.getByRole('group', {name:'2026'})).toBeInTheDocument();
        const month = canvas.getByRole('option', {name:'décembre'}).closest('select')!;
        await userEvent.selectOptions(month, '2026-12');
        await expect(month).toHaveValue('2026-12');
        await userEvent.click(canvas.getByTitle(fr.transaction_prev_month));
        await expect(month).toHaveValue('2025-04');
        await userEvent.click(canvas.getByTitle(fr.transaction_next_month));
        await expect(month).toHaveValue('2026-12');
        const account = canvas.getByRole('option', {name:'🏦 Projet'}).closest('select')!;
        await userEvent.selectOptions(account, '3');
        await expect(account).toHaveDisplayValue('📑 Maison');
        await expect(args.actions.filter).toHaveBeenCalledTimes(4);
    },
};

export const MobileToolbar: Story = {
    args: {filterCount: 2},
    play: async ({canvas, canvasElement, userEvent}) => {
        const filters = canvasElement.querySelector<HTMLButtonElement>('.mobile-filters-toggle')!;
        const menu = canvasElement.querySelector<HTMLButtonElement>('.mobile-actions-toggle')!;
        await userEvent.click(menu);
        await expect(menu).toHaveAttribute('aria-expanded','true');
        await userEvent.click(filters);
        await expect(menu).toHaveAttribute('aria-expanded','false');
        await expect(filters).toHaveAttribute('aria-expanded','true');
        await expect(filters).toHaveTextContent('2');
        await userEvent.click(filters);
        await expect(filters).toHaveAttribute('aria-expanded','false');
        await expect(canvas.getByPlaceholderText(fr.ph_search)).toBeInTheDocument();
    },
};

export const FilterAndMenuCommands: Story = {
    args:{config:{enable_attachments:'true'}},
    play:async ({canvas, canvasElement, args, userEvent}) => {
        const type=canvas.getByRole('option',{name:fr.type_income}).closest('select')!;
        await userEvent.selectOptions(type,'income');
        await expect(type).toHaveValue('income');
        // Les interrupteurs sont rangés dans le menu « Affichage », qui s'affiche par-dessus la page
        await userEvent.click(canvas.getByRole('button',{name:fr.filter_display}));
        for (const id of ['historyUnreconciledFilter','historyAttachmentFilter']) {
            const toggle=document.querySelector<HTMLInputElement>('#'+id)!;
            await userEvent.click(toggle);
            await expect(toggle).toBeChecked();
        }
        await expect(args.actions.unreconciled).toHaveBeenLastCalledWith(true);
        const trigger=canvasElement.querySelector<HTMLButtonElement>('.mobile-actions-toggle')!;
        await userEvent.click(trigger);
        await userEvent.click(canvasElement.querySelector<HTMLButtonElement>('#btnImportStatement')!);
        await expect(args.actions.importFile).toHaveBeenCalledOnce();
        await userEvent.click(trigger);
        await userEvent.click(canvas.getByTitle(fr.op_automations_title));
        await expect(args.actions.automations).toHaveBeenCalledOnce();
        await expect(trigger).toHaveAttribute('aria-expanded','false');
        await userEvent.click(canvas.getByRole('button',{name:fr.btn_add_operation}));
        await expect(args.actions.add).toHaveBeenCalledOnce();
        await userEvent.click(canvas.getByRole('button',{name:fr.btn_columns}));
        const dialog=canvas.getByRole('dialog');
        await userEvent.click(dialog.parentElement!);
        await expect(canvas.queryByRole('dialog')).toBeNull();
        await userEvent.click(canvas.getByRole('button',{name:fr.btn_columns}));
        await userEvent.click(within(canvas.getByRole('dialog')).getAllByRole('button',{name:fr.btn_close})[0]);
        await expect(canvas.queryByRole('dialog')).toBeNull();
    },
};

export const OrganizationDateRange: Story = {
    args:{view:'timeline',config:{enable_org_mode:'true'}},
    play:async ({canvas,canvasElement,args,userEvent}) => {
        const period=canvasElement.querySelector<HTMLSelectElement>('#timelineOrgPeriod')!;
        const range=canvasElement.querySelector<HTMLElement>('#timelineDateRange')!;
        await expect(period).toHaveValue('month');
        await expect(range).not.toBeVisible();
        await userEvent.selectOptions(period,'year');
        await expect(args.actions.changePeriod).toHaveBeenCalledOnce();
        const display=canvas.getByRole('button',{name:fr.filter_display});
        await userEvent.click(display);
        const menu=within(document.body).getByRole('dialog',{name:fr.filter_display});
        const late=within(menu).getByRole('checkbox',{name:fr.filter_late_reconciliations});
        await expect(late).toBeChecked();
        await expect(within(display).queryByText('1')).toBeNull();
        await userEvent.click(late);
        await expect(late).not.toBeChecked();
        // Couper les rapprochements en retard s'écarte du réglage par défaut : la pastille le signale
        await expect(display).toHaveTextContent('1');
        await userEvent.keyboard('{Escape}');
        await expect(within(document.body).queryByRole('dialog',{name:fr.filter_display})).toBeNull();
        // « Dates précises » reprend les bornes de la période choisie juste avant
        await userEvent.selectOptions(period,'custom');
        await expect(range).toBeVisible();
        const start=canvasElement.querySelector<HTMLInputElement>('#timelineStartDate')!;
        const end=canvasElement.querySelector<HTMLInputElement>('#timelineEndDate')!;
        const year=new Date().getFullYear();
        await expect(start).toHaveValue(year+'-01-01');
        await expect(end).toHaveValue(year+'-12-31');
        await userEvent.clear(start);
        await userEvent.clear(end);
        await userEvent.type(start,'2024-02-29');
        await userEvent.type(end,'2024-03-31');
        await expect(start).toHaveValue('2024-02-29');
        await expect(end).toHaveValue('2024-03-31');
        await expect(args.actions.changePeriod).toHaveBeenCalled();
    },
};
export const GroupByCategory: Story = {
    args:{view:'timeline', grouping:{enabled:false, collapsed:false}, actions:{...meta.args.actions, grouping:fn()}},
    play:async ({canvas,args,userEvent}) => {
        await expect(canvas.queryByRole('button',{name:fr.ledger_groups_collapse_all})).toBeNull();
        await userEvent.click(canvas.getByRole('button',{name:fr.filter_display}));
        const menu=within(document.body);
        // L'ordre des groupes n'est proposé qu'une fois le regroupement allumé
        await expect(menu.queryByRole('radiogroup',{name:fr.ledger_group_order})).toBeNull();
        await userEvent.click(menu.getByRole('checkbox',{name:fr.filter_group_by_category}));
        await expect(args.actions.grouping).toHaveBeenLastCalledWith({enabled:true, collapsed:false});
        await expect(menu.getByRole('radio',{name:fr.ledger_group_order_alpha})).toBeChecked();
        await userEvent.click(menu.getByRole('radio',{name:fr.ledger_group_order_pending}));
        await expect(menu.getByRole('radio',{name:fr.ledger_group_order_pending})).toBeChecked();
        await expect(args.actions.grouping).toHaveBeenLastCalledWith({enabled:true, collapsed:false, pendingFirst:true});
        await userEvent.keyboard('{Escape}');
        await userEvent.click(canvas.getByRole('button',{name:fr.ledger_groups_collapse_all}));
        await expect(args.actions.grouping).toHaveBeenLastCalledWith({enabled:true, collapsed:true, pendingFirst:true});
        await expect(canvas.getByRole('button',{name:fr.ledger_groups_expand_all})).toBeVisible();
    },
};
// Un groupe n'est grisé que s'il ne lui reste rien à rapprocher
export const ReconciledGroupsRecede: Story = {
    render:({t,money}) => {
        const done={id:1, date_operation:'2026-12-01', type:'expense_var', amount:12, reconciliation_date:'2026-12-02'};
        const pending={id:2, date_operation:'2026-12-01', type:'expense_var', amount:8};
        const skipped={id:3, date_operation:'2026-12-01', type:'expense_var', amount:5, is_skipped:true};
        const header=(label:string, rows:typeof pending[]) => <GroupHeader label={label} rows={rows} open={false} toggle={() => {}} t={t} money={money}/>;
        return <>{header('Rapproché',[done,done])}{header('En attente',[done,pending])}{header('Ignorée',[done,skipped])}</>;
    },
    play:async ({canvas}) => {
        await expect(canvas.getByRole('button',{name:/^Rapproché/})).toHaveClass('ledger-group-done');
        await expect(canvas.getByRole('button',{name:/^En attente/})).not.toHaveClass('ledger-group-done');
        await expect(canvas.getByRole('button',{name:/^Ignorée/})).toHaveClass('ledger-group-done');
    },
};
export const JournalReviewAndPeriod: Story = {
    args:{view:'timeline',payPeriod:payPeriodData({history:false,skipped:false,bounds:null,previous:true,next:false,nextDate:'2026-12-25',nextAmount:1250.75}),
        pending:{header:{fresh:2,confirmed:0,confirmedItems:[],freshItems:[],reviewVisible:true,reconcile:fn(),commit:fn(),review:fn()},
            balances:[], rows:[], actions:{validate:fn(),link:fn(),edit:fn(),dismiss:fn()}}},
    play:async ({canvasElement,args,userEvent}) => {
        const review=canvasElement.querySelector<HTMLButtonElement>('#btnMobilePendingSync')!;
        await expect(review).toHaveTextContent('2');
        await userEvent.click(review);
        await expect(args.actions.pending).toHaveBeenCalledWith(review);
        const period=canvasElement.querySelector<HTMLButtonElement>('#btnMobilePeriodToggle')!;
        await userEvent.click(period);
        await expect(args.actions.period).toHaveBeenCalledWith(true);
        await expect(period).toHaveAttribute('aria-expanded','true');
    },
};

export const StickyHeaderCleanup:Story = {
    render:function HeaderHarness(args) {
        const [visible,setVisible]=useState(false);
        return <><button onClick={()=>setVisible(!visible)}>Changer de vue</button>{visible && <TransactionsScreen {...args}/>}</>;
    },
    play:async ({canvas,userEvent}) => {
        const Original=window.ResizeObserver;
        const media=window.matchMedia;
        let observed=false;
        let disconnected=false;
        const change=canvas.getByRole('button',{name:'Changer de vue'});
        class TrackingObserver extends Original {
            private header=false;
            observe(target:Element,options?:ResizeObserverOptions) {
                if (target.id==='historyHeader') {this.header=true; observed=true;}
                super.observe(target,options);
            }
            disconnect() {
                if(this.header) disconnected=true;
                super.disconnect();
            }
        }
        try {
            window.ResizeObserver=TrackingObserver;
            window.matchMedia=query=>{
                const result=media.call(window,query);
                if(query==='(min-width: 1025px)') Object.defineProperty(result,'matches',{value:true,configurable:true});
                return result;
            };
            await userEvent.click(change);
            await expect(observed).toBe(true);
            const table=canvas.getByRole('table');
            await expect(table.style.getPropertyValue('--sticky-top')).toMatch(/^\d+px$/);
            await userEvent.click(change);
            await expect(disconnected).toBe(true);
        } finally {
            window.ResizeObserver=Original;
            window.matchMedia=media;
        }
    },
};
