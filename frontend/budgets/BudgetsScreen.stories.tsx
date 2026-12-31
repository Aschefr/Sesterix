import { useState, type ComponentProps } from 'react';
import {budgetCore} from './budgetCore';
import { budgetModals } from './modals';
import {categoryConflicts} from './conflicts';
import {budgetSuggestions} from './suggestions';
import {suggestionImpact} from './autopilot';
import {envelopeBarFill} from './envelopeTotals';
import { calendarMonth, budgetStatusUrl } from './periods';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, fn, waitFor } from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import { BudgetsScreen, type BudgetActions } from './BudgetsScreen';

import { mountedBudgetEditors, type EnvelopeDraft, type EditorView } from './BudgetEditor';

const newDraft: EnvelopeDraft = {
    id: null, name: '', amount: '', type: 'category', period: 'monthly',
    startDate: '', endDate: '', locked: false, closed: false, icon: '',
};
const sample = { ...newDraft, id: 42, name: 'Transport', amount: '125.75' };

const editorActions: BudgetActions = {
    selectedCategories: [], openBudgetAutomationsModal: fn(), openSuggestions: fn(),
    openDisplayPrefs: fn(), openBulkDelete: fn(), renderCatCheckboxes: fn(),
    invalidateEditorPreview: fn(), cancelEditorRequests: fn(), toggleClose: fn(async () => {}), saveForm: fn(),
    showAddForm() {
        mountedBudgetEditors.get(this)?.show({ mode: 'form', initial: newDraft });
    },
    showEditSection() {
        const editor = mountedBudgetEditors.get(this);
        const view = editor?.view();
        if (view?.mode === 'detail') editor?.show({ mode: 'form', initial: sample, returnTo: view.detail });
    },
};
const translate = (key: string) => (fr as Record<string,string>)[key] ?? key;

export default { title: 'Écrans/Budgets', component: BudgetsScreen, parameters: {privacyExample: 'dl, p'}, args: {
    org: false, t: translate, back: fn(), actions: editorActions,
} } satisfies Meta<typeof BudgetsScreen>;
export const Tools: StoryObj<typeof BudgetsScreen> = {
    play: async ({ canvas, args, userEvent }) => {
        const tools = canvas.getByRole('button', { name: fr.bv_tools });
        await userEvent.click(tools);
        await expect(tools).toHaveAttribute('aria-expanded','true');
        await userEvent.keyboard('{Escape}');
        await expect(canvas.queryByRole('menu')).toBeNull();
        await expect(tools).toHaveFocus();
        await userEvent.click(tools);
        await userEvent.click(canvas.getByRole('heading', { name: fr.budget_title }));
        await expect(canvas.queryByRole('menu')).toBeNull();
        await userEvent.click(tools);
        await userEvent.click(canvas.getByRole('menuitem', { name: fr.bv_prefs_menu }));
        await expect(args.actions.openDisplayPrefs).toHaveBeenCalledOnce();
        await expect(tools).toHaveAttribute('aria-expanded','false');
    },
};

export const DrilldownTools: StoryObj<typeof BudgetsScreen> = {
    args: {actions:{...editorActions,backToView:'analytics'}},
    play: async ({ canvas, args, userEvent }) => {
        await userEvent.click(canvas.getByTitle(fr.btn_back));
        await expect(args.back).toHaveBeenCalledOnce();
        for (const [name, run] of [
            [fr.budget_automations_btn,args.actions.openBudgetAutomationsModal],
            [fr.sg_menu,args.actions.openSuggestions],
            [fr.budget_btn_bulk_delete,args.actions.openBulkDelete],
        ] as const) {
            await userEvent.click(canvas.getByRole('button',{name:fr.bv_tools}));
            await userEvent.click(canvas.getByRole('menuitem',{name}));
            await expect(run).toHaveBeenCalledOnce();
        }
    },
};
export const NewEnvelope: StoryObj<typeof BudgetsScreen> = {
    args: { org: true },
    play: async ({ canvas, canvasElement, userEvent }) => {
        const create = canvasElement.querySelector<HTMLButtonElement>('.bv-btn-new')!;
        const period = canvas.getByLabelText(fr.budget_label_period, { selector: 'select' });
        const start = canvas.getByLabelText(fr.bv_custom_start);
        const end = canvas.getByLabelText(fr.bv_custom_end);

        await userEvent.click(create);
        await expect(canvas.getByRole('dialog', { name: fr.budget_new })).toBeVisible();
        await expect(canvas.getByRole('textbox', { name: fr.budget_label_name })).toHaveFocus();
        await expect(canvas.getByRole('radio', { name: fr.bv_form_type_cat })).toBeChecked();
        await expect(period).toHaveValue('monthly');
        const search=canvas.getByRole('searchbox');
        await userEvent.type(search,'Train');
        await expect(editorActions.renderCatCheckboxes).toHaveBeenCalledWith([],'Train');
        await expect(search).toHaveValue('Train');
        const lock=canvas.getByRole('checkbox',{name:new RegExp(fr.bv_detail_lock)});
        await userEvent.click(lock);
        await expect(lock).toBeChecked();

        await userEvent.selectOptions(period, 'yearly');
        await expect(start).not.toBeVisible();
        await userEvent.selectOptions(period, 'custom');
        await fireEvent.change(start, { target: { value: '2028-02-01' } });
        await fireEvent.change(end, { target: { value: '2028-02-29' } });

        await userEvent.click(canvas.getByText(fr.bv_form_type_project));
        await expect(canvas.getByText(fr.bv_form_type_project_hint)).toBeVisible();
        await expect(canvasElement.querySelector('#budgetCatSection')).not.toBeVisible();
        await userEvent.click(canvas.getByText(fr.bv_form_type_savings));
        await expect(period).toHaveValue('indefinite');
        await expect(period).not.toBeVisible();
        await expect(start).not.toBeVisible();
        await expect(canvas.getByText(fr.bv_form_goal)).toBeVisible();

        await userEvent.click(canvas.getByText(fr.bv_form_type_cat));
        await expect(period).toHaveValue('custom');
        await expect(start).toBeVisible();
        await expect(start).toHaveValue('2028-02-01');
        await expect(end).toHaveValue('2028-02-29');

        await userEvent.click(canvas.getByRole('button', { name: fr.budget_btn_cancel }));
        await expect(canvas.queryByRole('dialog')).toBeNull();
        await userEvent.click(create);
        await expect(period).toHaveValue('monthly');
        await expect(start).toHaveValue('');
        await userEvent.keyboard('{Escape}');
        await expect(canvas.queryByRole('dialog')).toBeNull();
    },
};

export const EditEnvelope: StoryObj<typeof BudgetsScreen> = {
    render: args => {
        const open = (view: EditorView) => mountedBudgetEditors.get(args.actions)?.show(view);
        return <>
            <button onClick={() => open({ mode: 'detail', detail: { id: 42, title: sample.name } })}>Détail</button>
            <button onClick={() => open({ mode: 'form', initial: sample })}>Édition directe</button>
            <button onClick={() => open({ mode: 'form', initial: { ...sample, closed: true } })}>Enveloppe archivée</button>
            <BudgetsScreen {...args} />
        </>;
    },
    play: async ({ canvas, args, userEvent }) => {
        await userEvent.click(canvas.getByRole('button', { name: 'Détail' }));
        await userEvent.click(canvas.getByRole('button', { name: fr.tooltip_edit }));
        const name = canvas.getByRole('textbox', { name: fr.budget_label_name });
        await userEvent.clear(name);
        await userEvent.type(name, 'Brouillon');
        await userEvent.keyboard('{Escape}');
        await expect(canvas.getByRole('dialog', { name: sample.name })).toBeVisible();

        await userEvent.click(canvas.getByRole('button', { name: fr.tooltip_edit }));
        await expect(name).toHaveValue(sample.name);
        await expect(canvas.queryByRole('radio')).toBeNull();
        await userEvent.click(canvas.getByRole('button', { name: fr.budget_btn_cancel }));
        await expect(canvas.getByRole('dialog', { name: sample.name })).toBeVisible();
        await userEvent.keyboard('{Escape}');
        await expect(canvas.queryByRole('dialog')).toBeNull();

        await userEvent.click(canvas.getByRole('button', { name: 'Édition directe' }));
        const editor=mountedBudgetEditors.get(args.actions)!;
        editor.setLoading(true);
        const preview=canvas.getByRole('dialog').querySelector('#budgetFormPreview')!;
        await waitFor(()=>expect(preview).toHaveClass('is-loading'));
        editor.setPreview({title:'Aperçu',help:'Transport 125.75 €'});
        editor.setLoading(false);
        await waitFor(()=>expect(preview).toHaveTextContent('Transport 125.75 €'));
        await expect(preview).not.toHaveClass('is-loading');
        await userEvent.keyboard('{Escape}');
        await expect(canvas.queryByRole('dialog')).toBeNull();

        await userEvent.click(canvas.getByRole('button', { name: 'Édition directe' }));
        await userEvent.click(canvas.getByRole('button', { name: fr.bv_form_archive }));
        await expect(args.actions.toggleClose).toHaveBeenNthCalledWith(1, 42);
        await expect(canvas.queryByRole('dialog')).toBeNull();
        await userEvent.click(canvas.getByRole('button', { name: 'Enveloppe archivée' }));
        await userEvent.click(canvas.getByRole('button', { name: fr.bv_form_reopen }));
        await expect(args.actions.toggleClose).toHaveBeenNthCalledWith(2, 42);
        await expect(canvas.queryByRole('dialog')).toBeNull();
        await expect(args.actions.saveForm).not.toHaveBeenCalled();
    },
};

function EditorLifecycleFixture(args: ComponentProps<typeof BudgetsScreen>) {
    const [mounted, setMounted] = useState(true);
    const [confirm, setConfirm] = useState(false);
    return <>
        <button onClick={() => setMounted(value => !value)}>Monter ou quitter</button>
        <button onClick={() => setConfirm(value => !value)}>Basculer la confirmation</button>
        {confirm && <div id="inlineConfirm" style={{ display: 'flex' }} />}
        {mounted && <BudgetsScreen {...args} />}
    </>;
}

export const EditorLifecycle: StoryObj<typeof BudgetsScreen> = {
    args: { actions: { ...editorActions, cancelEditorRequests: fn() } },
    render: args => <EditorLifecycleFixture {...args} />,
    play: async ({ canvas, canvasElement, args, userEvent }) => {
        const create = () => canvasElement.querySelector<HTMLButtonElement>('.bv-btn-new')!;
        const toggle = canvas.getByRole('button', { name: 'Monter ou quitter' });
        const confirmation = canvas.getByRole('button', { name: 'Basculer la confirmation' });
        await userEvent.click(create());
        await userEvent.click(confirmation);
        await userEvent.keyboard('{Escape}');
        await expect(canvas.getByRole('dialog')).toBeVisible();

        await userEvent.click(confirmation);
        await userEvent.click(toggle);
        await expect(mountedBudgetEditors.has(args.actions)).toBe(false);
        await expect(args.actions.cancelEditorRequests).toHaveBeenCalledOnce();
        await userEvent.keyboard('{Escape}');
        await expect(args.actions.cancelEditorRequests).toHaveBeenCalledOnce();

        await userEvent.click(toggle);
        await expect(canvas.queryByRole('dialog')).toBeNull();
        await userEvent.click(create());
        await userEvent.keyboard('{Escape}');
        await expect(canvas.queryByRole('dialog')).toBeNull();
    },
};

export const EditorPersistence: StoryObj<typeof BudgetsScreen> = {
    args: { org: true },
    render: args => {
        const actions = {
            ...budgetModals,
            ...args.actions,
            showAddForm: budgetModals.showAddForm,
            invalidateEditorPreview: budgetModals.invalidateEditorPreview,
            cancelEditorRequests: budgetModals.cancelEditorRequests,
            saveForm: budgetModals.saveForm,
            toggleClose: budgetModals.toggleClose,
            accounts: [{id:7,name:'Compte de test'}],
            selectedAccountIds:[] as number[],
            selectedCategories:[] as string[],
            budgets: [
                { id: sample.id, name: sample.name, monthly_amount: Number(sample.amount), is_closed: false },
                { id: 44, name: 'Train', monthly_amount: 33.25, is_closed: true },
            ],
            onAccountChange: budgetCore.onAccountChange,
            loadCategories:fn(async()=>{}),
            loadBudgets: fn(async () => {}),
            loadStatus: fn(async () => {}),
            getSelectedAccounts: budgetCore.getSelectedAccounts,
        };
        return <>
            <button onClick={() => actions.editBudget(sample.id)}>Transport</button>
            <button onClick={() => actions.editBudget(44)}>Train</button>
            <BudgetsScreen {...args} actions={actions} />
        </>;
    },
    play: async ({ canvas, canvasElement, userEvent }) => {
        const put = fn(async () => ({ action_id: 9 }));
        const post = fn(async () => ({ id: 43, action_id: 8 }));
        const confirm = fn(async () => true);
        const refreshSidebar = fn(async () => {});
        const globals = {
            API: { put, post }, i18n: { t: translate, tp: translate },
            app: { config: { enable_org_mode: 'true' }, refreshSidebar },
            showInlineConfirm: confirm, showUndoToast: fn(),
        };
        const previous = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(window, key)]));
        Object.assign(window, globals);
        try {
            await userEvent.click(canvasElement.querySelector<HTMLButtonElement>('.bv-btn-new')!);
            await userEvent.click(canvas.getByText(fr.bv_form_type_project));
            await userEvent.click(canvas.getByRole('checkbox',{name:/Compte de test/}));
            await userEvent.click(canvas.getByRole('checkbox',{name:new RegExp(fr.bv_detail_lock)}));
            await userEvent.type(canvas.getByRole('textbox', { name: fr.budget_label_name }), 'Voyage');
            await userEvent.type(canvas.getByRole('spinbutton', { name: fr.bv_detail_limit }), '125.75');
            await userEvent.selectOptions(canvas.getByRole('combobox', { name: fr.budget_label_period }), 'custom');
            await fireEvent.change(canvas.getByLabelText(fr.bv_custom_start), { target: { value: '2028-02-01' } });
            await fireEvent.change(canvas.getByLabelText(fr.bv_custom_end), { target: { value: '2028-02-29' } });
            // Icône : déduite du nom tant qu'on ne choisit rien, puis celle qu'on choisit, enregistrée avec l'enveloppe
            const iconField = canvasElement.querySelector<HTMLElement>('#budgetIconField')!;
            await expect(iconField.querySelector('.bv-row-ico use')?.getAttribute('href')).toBe('#ni-airplane-tilt');
            await expect(canvas.queryByRole('button', { name: fr.bv_icon_gift })).toBeNull();
            await userEvent.click(canvas.getByRole('button', { name: fr.bv_form_icon_change }));
            await expect(canvas.getByRole('button', { name: fr.bv_form_icon_auto })).toHaveAttribute('aria-pressed', 'true');
            await userEvent.click(canvas.getByRole('button', { name: fr.bv_icon_gift }));
            await expect(canvas.getByRole('button', { name: fr.bv_icon_gift })).toHaveAttribute('aria-pressed', 'true');
            await expect(iconField.querySelector('.bv-row-ico use')?.getAttribute('href')).toBe('#ni-gift');
            await userEvent.click(canvas.getByRole('button', { name: fr.budget_btn_save }));
            await expect(post).toHaveBeenCalledWith('/api/budgets/', {
                name: 'Voyage', monthly_amount: 125.75, is_project: true, period: 'custom',
                categories: [], start_date: '2028-02-01', end_date: '2028-02-29', account_ids: [7],
                envelope_type: 'spending', is_locked: true, icon: 'gift',
            });
            await expect(canvas.queryByRole('dialog')).toBeNull();
            await expect(refreshSidebar).toHaveBeenCalledOnce();

            await userEvent.click(canvas.getByRole('button', { name: sample.name }));
            confirm.mockResolvedValueOnce(false);
            await userEvent.click(canvas.getByRole('button', { name: fr.bv_form_archive }));
            await expect(put).not.toHaveBeenCalled();
            await expect(canvas.queryByRole('dialog')).toBeNull();

            await userEvent.click(canvas.getByRole('button', { name: sample.name }));
            await userEvent.click(canvas.getByRole('button', { name: fr.bv_form_archive }));
            await expect(put).toHaveBeenCalledWith('/api/budgets/42', { is_closed: true });
            await expect(refreshSidebar).toHaveBeenCalledTimes(2);
            await userEvent.click(canvas.getByRole('button', { name: 'Train' }));
            await userEvent.click(canvas.getByRole('button', { name: fr.bv_form_reopen }));
            await expect(put).toHaveBeenCalledWith('/api/budgets/44', { is_closed: false });
            await expect(refreshSidebar).toHaveBeenCalledTimes(3);
        } finally {
            for (const [key, descriptor] of Object.entries(previous)) {
                if (descriptor) Object.defineProperty(window, key, descriptor);
                else Reflect.deleteProperty(window, key);
            }
        }
    },
};

export const LeapYearBudget: StoryObj<typeof BudgetsScreen> = {
    play: async () => {
        const dates = calendarMonth(new Date(2028, 1, 10));
        await expect(dates).toEqual({firstDay:'2028-02-01', endDay:'2028-02-29'});
        const custom = {enabled:true, start:dates.firstDay, end:dates.endDay};
        await expect(budgetStatusUrl('monthly', custom, -1, 2027)).toBe('/api/budgets/status?period_filter=monthly&date_start=2028-02-01&date_end=2028-02-29');
        await expect(budgetStatusUrl('yearly', custom, -1, 2027)).toBe('/api/budgets/status?period_filter=yearly&year=2027');
    },
};

export const PlannedSpendingBar: StoryObj = {
    render: () => <div className="bv-tone-near"><div className="bv-env-bar" role="img" aria-label="90 %"
        dangerouslySetInnerHTML={{__html: envelopeBarFill(90, 25)}} /></div>,
    play: async ({canvas}) => {
        const bar = canvas.getByRole('img', {name:'90 %'});
        await expect(bar.querySelector<HTMLElement>('.bv-env-fill')?.style.width).toBe('90%');
        const preview = bar.querySelector<HTMLElement>('.bv-env-planned');
        await expect(preview?.style.left).toBe('90%');
        await expect(preview?.style.width).toBe('10%');
    },
};

export const RecommendationImpact: StoryObj = {
    render: () => {
        const impact = suggestionImpact([
            {type:'creation', suggested_amount:24.75},
            {type:'recalibration', current_amount:90, suggested_amount:65.50},
        ]);
        return <dl><dt>Création</dt><dd>{impact.creationsTotal.toFixed(2)} €</dd>
            <dt>Ajustement</dt><dd>{impact.recalibDelta.toFixed(2)} €</dd>
            <dt>Impact net</dt><dd>{impact.netTotalImpact.toFixed(2)} €</dd></dl>;
    },
    play: async ({canvas}) => {
        await expect(canvas.getByText('24.75 €')).toBeVisible();
        await expect(canvas.getByText('-24.50 €')).toBeVisible();
        await expect(canvas.getByText('0.25 €')).toBeVisible();
    },
};

export const AnnualProposal: StoryObj = {
    render: () => {
        const p = budgetSuggestions._sgNormalize({categories:['Voyage'],suggested_period:'yearly',suggested_amount:147.75});
        return <p>{p.name} · {p.amount} € / an · {budgetSuggestions._sgMonthly(p).toFixed(2)} € / mois</p>;
    },
    play: async ({canvas}) => {
        await expect(canvas.getByText('Voyage · 147.75 € / an · 12.31 € / mois')).toBeVisible();
    },
};

export const CategoryOverlap: StoryObj = {
    render: () => {
        const conflicts = categoryConflicts([
            {id:1,name:'Trajets',categories:['Train'],account_ids:[1],period:'custom',start_date:'2026-01-01',end_date:'2026-01-31'},
            {id:2,name:'Autre compte',categories:['Train'],account_ids:[2]},
            {id:3,name:'Ancienne',categories:['Bus'],is_closed:true},
        ], {period:'custom',start:'2026-01-31',end:'2026-02-28',accounts:[1]});
        return <ul>{Object.entries(conflicts).map(([category,owners]) =>
            <li key={category}>{category} · {owners.join(', ')}</li>)}</ul>;
    },
    play: async ({canvas}) => {
        await expect(canvas.getAllByRole('listitem')).toHaveLength(1);
        await expect(canvas.getByText('Train · Trajets')).toBeVisible();
    },
};
