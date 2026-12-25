import type {EditorFields, EditorServices} from './useOperationEditorFields';
import {useCallback, useMemo, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import fr from '../../static/i18n/fr.json';
import {inferOperationType} from './OperationOptions';
import type {Meta, StoryObj} from '@storybook/react-vite';
import {expect, fireEvent, fn, waitFor} from 'storybook/test';
import {OperationDialog} from './OperationDialog';

export default {title: 'Transactions/Operation dialog', component: OperationDialog, parameters: {privacyExample: 'output'}} satisfies Meta<typeof OperationDialog>;
export const ClearReconciliationDate: StoryObj<typeof OperationDialog> = {
    args: {form: {
        autoCategorizeCurrent: fn(),
        close: fn(), createNewCategory: fn(),
        duplicateCurrent: fn(), deleteCurrentTx: fn(async () => {}), undoLastEntry: fn(async () => {}),
        save: fn(),
        findLinkCandidates: fn(async () => []), currentLinkSource: fn(() => ({description: 'Métro', amount: 12.75})), submitLink: fn(async () => {}),
        updateInferredType: fn(),
    }, open: true},
    play: async ({canvasElement, userEvent}) => {
        const input = canvasElement.querySelector<HTMLInputElement>('#op_recon_date')!;
        await fireEvent.change(input, {target:{value:'2026-02-28'}});
        const clear = canvasElement.querySelector<HTMLButtonElement>('[title="Effacer la date"]')!;
        await userEvent.click(clear);
        await expect(input).toHaveValue('');
    },
};

export const MobileActions: StoryObj<typeof OperationDialog> = {
    args: ClearReconciliationDate.args,
    render: function MobileHarness({form}) {
        const bindEditorFields = useCallback((fields: EditorFields | null) => {
            fields?.setReviewSource({id:83},null);
            fields?.setOccurrence(true,false);
        }, []);
        return <div className="story-mobile-operation"><style>{'.story-mobile-operation #operationModal #op_m_more:not([hidden]) {display:inline-flex !important}'}</style>
            <OperationDialog open form={{...form, bindEditorFields,
                editorServices:{t,rates:async()=>[],recipientAccounts:async()=>[],baseCurrency:()=>'EUR',pendingWarning:()=>''}}}/></div>;
    },
    play: async ({canvasElement, args, userEvent}) => {
        const more = canvasElement.querySelector<HTMLButtonElement>('#op_m_more')!;
        const menu = canvasElement.querySelector<HTMLElement>('#op_m_menu')!;
        await userEvent.click(more);
        await expect(more).toHaveAttribute('aria-expanded','true');
        const items = menu.querySelectorAll('button');
        await userEvent.click(items[1]);
        await expect(args.form.duplicateCurrent).toHaveBeenCalledTimes(1);
        await userEvent.click(items[2]);
        await expect(items[2]).toHaveAttribute('aria-pressed','true');
        await expect(canvasElement.querySelector('#op_skip_btn')).toHaveAttribute('aria-pressed','true');
        await userEvent.click(items[3]);
        await expect(items[3]).toHaveTextContent(t('form_confirm_delete_operation').replace(/\s+/g,' '));
        await expect(args.form.deleteCurrentTx).not.toHaveBeenCalled();
        await userEvent.click(items[3]);
        await expect(args.form.deleteCurrentTx).toHaveBeenCalledTimes(1);
        await userEvent.keyboard('{Escape}');
        await expect(more).toHaveAttribute('aria-expanded','false');
        await expect(more).toHaveFocus();
        await userEvent.click(more);
        await userEvent.click(canvasElement.querySelector<HTMLElement>('#op_modal_title')!);
        await expect(more).toHaveAttribute('aria-expanded','false');
    },
};

const t = (key: string) => (fr as Record<string, string>)[key] || key;

export const AutopilotMode: StoryObj<typeof OperationDialog> = {
    args: ClearReconciliationDate.args,
    render: function ReviewHarness({form}) {
        const editor = useRef<EditorFields | null>(null);
        const finish = useRef<((gateway: boolean) => void) | undefined>(undefined);
        const bindEditorFields = useCallback((adapter: EditorFields | null) => {
            editor.current = adapter;
            adapter?.setReviewSource({id: 37, raw: 'PayPal', type: 'expense_var'}, null);
            adapter?.updateAmount('12.75');
        }, []);
        return <>
            <OperationDialog open form={{...form, bindEditorFields,
                editorServices: {t, rates: async () => [], recipientAccounts: async () => [],
                    pendingWarning: () => '', baseCurrency: () => 'EUR',
                    isGateway: () => new Promise(resolve => { finish.current = resolve; })}}}/>
            <button onClick={() => finish.current?.(true)}>Identifier la passerelle</button>
            <button onClick={() => editor.current?.setReviewSource({id: 38}, {isReview: true, txId: 38})}>Opération suivante</button>
        </>;
    },
    play: async ({canvas, canvasElement, userEvent}) => {
        const mode = canvasElement.querySelector<HTMLButtonElement>('#op_autopilot_toggle_btn')!;
        mode.focus();
        await userEvent.keyboard('{Enter}');
        await expect(mode).toHaveAttribute('aria-pressed', 'true');
        await expect(canvas.getByRole('dialog')).toHaveAccessibleName(fr.autopilot_override_modal_title);
        const note = canvasElement.querySelector<HTMLElement>('#op_autopilot_gateway_note')!;
        await expect(note).not.toBeVisible();
        await userEvent.click(canvas.getByRole('button', {name: 'Identifier la passerelle'}));
        await expect(canvas.getByText(fr.gateway_learn_title)).toBeVisible();
        await userEvent.click(mode);
        await expect(mode).toHaveAttribute('aria-pressed', 'false');
        await expect(canvas.getByRole('dialog')).toHaveAccessibleName(fr.form_title);
        await userEvent.click(mode);
        await userEvent.click(canvas.getByRole('button', {name: 'Opération suivante'}));
        await userEvent.click(canvas.getByRole('button', {name: 'Identifier la passerelle'}));
        await expect(note).not.toBeVisible();
        await expect(canvasElement.querySelector('#op_amount')).toHaveValue(12.75);
    },
};

export const DatesAndSalary: StoryObj<typeof OperationDialog> = {
    args: ClearReconciliationDate.args,
    render: function DateHarness({form}) {
        const editor = useRef<EditorFields | null>(null);
        const [saved, setSaved] = useState('');
        const bindEditorFields = useCallback((adapter: EditorFields | null) => {
            editor.current = adapter;
            adapter?.setReviewSource({id: 42}, null);
            adapter?.setType('income', 'Recettes');
            adapter?.setCheckSlipEnabled(true);
        }, []);
        return <><OperationDialog open form={{...form, bindEditorFields, save: async () => {
            const fields = editor.current!.read();
            setSaved([fields.operationDate, fields.reconciliationDate, fields.checkSlip, fields.salary, fields.amount].join('|'));
        }}}/><output aria-label="Données enregistrées">{saved}</output></>;
    },
    play: async ({canvas, canvasElement, userEvent}) => {
        const planned = canvas.getByLabelText('Date prélèvement');
        const reconciled = canvas.getByLabelText('Date rapprochement');
        const today = new Date().toISOString().slice(0, 10);
        for (const field of [planned, reconciled]) {
            await fireEvent.change(field, {target: {value:'2024-02-28'}});
            const forward = field.parentElement!.querySelectorAll<HTMLButtonElement>('button')[1];
            forward.focus();
            await userEvent.keyboard('{Enter}');
            await expect(field).toHaveValue('2024-02-29');
            await userEvent.click(field.parentElement!.querySelector('button')!);
            await expect(field).toHaveValue('2024-02-28');
            await userEvent.click(field.parentElement!.querySelector<HTMLButtonElement>('[data-i18n-title="btn_today"]')!);
            await expect(field).toHaveValue(today);
        }
        await userEvent.click(canvas.getByTitle('Effacer la date'));
        await expect(reconciled).toHaveValue('');
        await fireEvent.change(planned, {target:{value:'2024-02-29'}});
        await userEvent.type(canvasElement.querySelector('#op_check_slip')!, 'BR-042');
        await userEvent.click(canvasElement.querySelector('#op_is_salary')!);
        await userEvent.type(canvasElement.querySelector('#op_amount')!, '1250.75');
        await userEvent.click(canvasElement.querySelector('#op_save_btn')!);
        await expect(canvas.getByLabelText('Données enregistrées')).toHaveTextContent('2024-02-29||BR-042|true|1250.75');
    },
};

const rates = [
    {from_currency: 'USD', to_currency: 'EUR', rate: 0.912345},
    {from_currency: 'GBP', to_currency: 'EUR', rate: 1.125678},
    {from_currency: 'CHF', to_currency: 'GBP', rate: 0.8},
];

function CurrencyEditor({form, open, deferFirst = false}: React.ComponentProps<typeof OperationDialog> & {deferFirst?: boolean}) {
    const [requests, setRequests] = useState(0);
    const finishFirst = useRef<() => void>(undefined);
    const adapter = useRef<EditorFields | null>(null);
    const bindEditorFields = useCallback((fields: EditorFields | null) => {
        adapter.current = fields;
        fields?.setAccounts({accounts: [{id: 2, name: 'Compte CHF', currency: 'CHF'}]});
    }, []);
    const editorServices = useMemo<EditorServices>(() => ({
        rates: async () => {
            setRequests(count => count + 1);
            if (deferFirst && !finishFirst.current) {
                await new Promise<void>(resolve => { finishFirst.current = resolve; });
            }
            return rates;
        },
        recipientAccounts: async () => [], t,
        pendingWarning: () => fr.cross_profile_pending_warning_generic,
        baseCurrency: () => 'EUR',
    }), [deferFirst]);
    return <>
        <OperationDialog open={open} form={{...form, bindEditorFields, editorServices}} />
        <output aria-label="Lectures de taux">{requests}</output>
        <button onClick={() => {
            adapter.current?.updateAmount('72.35');
            adapter.current?.resetCurrency(0, 'NZD');
        }}>Ouvrir une ancienne opération</button>
        <button onClick={() => adapter.current?.reset()}>Réinitialiser l’éditeur</button>
        {deferFirst && <button onClick={() => finishFirst.current?.()}>Terminer la première lecture</button>}
    </>;
}

export const OriginalCurrency: StoryObj<typeof OperationDialog> = {
    args: ClearReconciliationDate.args,
    render: args => <CurrencyEditor {...args} />,
    play: async ({canvas, canvasElement, userEvent}) => {
        const toggle = canvas.getByRole('button', {name: /Devise étrangère/});
        const converted = canvas.getByLabelText('Montant*');
        const original = canvasElement.querySelector<HTMLInputElement>('#op_original_amount')!;
        const currency = canvasElement.querySelector<HTMLSelectElement>('#op_original_currency')!;
        await userEvent.click(toggle);
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
        await userEvent.type(original, '1234.56');
        await expect(converted).toHaveValue(1126.34);
        await userEvent.selectOptions(currency, 'GBP');
        await expect(converted).toHaveValue(1389.72);
        await userEvent.click(canvas.getByRole('button', {name: /Actualiser le taux/}));
        await expect(canvas.getByLabelText('Lectures de taux')).toHaveTextContent('3');
        await userEvent.selectOptions(canvas.getByLabelText('Depuis'), '2');
        await expect(converted).toHaveValue(1543.2);
        await userEvent.click(toggle);
        await expect(original).not.toBeVisible();
        await userEvent.click(toggle);
        await expect(original).toHaveValue(1234.56);
        await expect(converted).toHaveValue(1543.2);
        await userEvent.click(canvas.getByRole('button', {name: 'Ouvrir une ancienne opération'}));
        await expect(original).toHaveValue(0);
        await expect(currency).toHaveValue('NZD');
        await expect(converted).toHaveValue(72.35);
        await userEvent.click(canvas.getByRole('button', {name: /Réinitialiser/}));
        await expect(original).toHaveValue(null);
        await expect(original).not.toBeVisible();
        await expect(currency.querySelector('option[value="NZD"]')).toBeNull();
    },
};

export const StaleRateResponse: StoryObj<typeof OperationDialog> = {
    args: ClearReconciliationDate.args,
    render: args => <CurrencyEditor {...args} deferFirst />,
    play: async ({canvas, canvasElement, userEvent}) => {
        await userEvent.click(canvas.getByRole('button', {name: /Devise étrangère/}));
        const refresh = canvas.getByRole('button', {name: /Actualiser le taux/});
        await expect(refresh).toHaveAttribute('aria-busy', 'true');
        await userEvent.selectOptions(canvasElement.querySelector<HTMLSelectElement>('#op_original_currency')!, 'GBP');
        await userEvent.type(canvasElement.querySelector<HTMLInputElement>('#op_original_amount')!, '1234.56');
        const converted = canvas.getByLabelText('Montant*');
        await expect(converted).toHaveValue(1389.72);
        await userEvent.click(canvas.getByRole('button', {name: 'Terminer la première lecture'}));
        await expect(converted).toHaveValue(1389.72);
        await expect(refresh).not.toHaveAttribute('aria-busy');
    },
};

const transferServices: EditorServices = {
    rates: async () => [], t, baseCurrency: () => 'EUR',
    recipientAccounts: async profile => profile === 'club'
        ? [{id: 9, name: 'Cotisations', type: 'Courant'}]
        : [{id: 10, name: 'Commun', type: 'Courant'}],
    pendingWarning: () => fr.cross_profile_pending_warning_generic,
};

function TransferEditor({form, open}: React.ComponentProps<typeof OperationDialog>) {
    const adapter = useRef<EditorFields | null>(null);
    const bindEditorFields = useCallback((fields: EditorFields | null) => {
        adapter.current = fields;
        fields?.setAccounts({accounts: [{id: 1, name: 'Courant'}, {id: 2, name: 'Épargne'}]});
        fields?.setProfiles([{id: 'club', name: 'Club'}, {id: 'family', name: 'Famille'}]);
    }, []);
    return <OperationDialog open={open} form={{...form, bindEditorFields, editorServices: transferServices, updateInferredType: () => {
        if (!adapter.current) return;
        const {from, to, cross, recipient} = adapter.current.read();
        const type = inferOperationType(from, cross ? '' : to, cross ? recipient?.account ?? '' : '', false, false);
        flushSync(() => adapter.current?.setType(type, type));
    }}} />;
}

export const AccountAndProfileTransfers: StoryObj<typeof OperationDialog> = {
    args: ClearReconciliationDate.args,
    render: args => <TransferEditor {...args} />,
    play: async ({canvas, canvasElement, userEvent}) => {
        const type = canvasElement.querySelector('#op_inferred_type_display');
        await userEvent.selectOptions(canvas.getByLabelText('Vers'), '2');
        await expect(type).toHaveTextContent('income');
        await userEvent.selectOptions(canvas.getByLabelText('Depuis'), '1');
        await expect(type).toHaveTextContent('transfer');
        const clearSource = canvasElement.querySelector<HTMLButtonElement>('[data-i18n="btn_deselect"]:not(#op_deselect_to)')!;
        await userEvent.click(clearSource);
        await expect(canvas.getByLabelText('Depuis')).toHaveValue('');
        await expect(type).toHaveTextContent('income');
        await userEvent.click(canvasElement.querySelector<HTMLButtonElement>('#op_deselect_to')!);
        await expect(canvas.getByLabelText('Vers')).toHaveValue('');
        await expect(type).toHaveTextContent('neutral');
        await userEvent.selectOptions(canvas.getByLabelText('Vers'), '2');
        await userEvent.selectOptions(canvas.getByLabelText('Depuis'), '1');
        const cross = canvas.getByRole('checkbox', {name: /Autre profil/});
        cross.focus();
        await userEvent.keyboard(' ');
        await expect(cross).toBeChecked();
        await expect(canvas.getByLabelText('Vers')).not.toBeVisible();
        await canvas.findByRole('option', {name: 'Cotisations (Courant)'});
        await userEvent.selectOptions(canvas.getByLabelText(fr.cross_profile_target), 'family');
        await canvas.findByRole('option', {name: 'Commun (Courant)'});
        await expect(type).toHaveTextContent('transfer');
        await expect(canvas.getByText(fr.cross_profile_pending_warning_generic)).toBeVisible();
        await userEvent.click(cross);
        await expect(canvas.queryByLabelText(fr.cross_profile_account)).toBeNull();
        await expect(canvas.getByLabelText('Vers')).toHaveValue('2');
    },
};

export const MobileClose: StoryObj<typeof OperationDialog> = {
    args: ClearReconciliationDate.args,
    globals: {viewport: {value: 'mobile1', isRotated: false}},
    parameters: {viewport: {defaultViewport: 'mobile1'}},
    render: args => {
        const adapter = useRef<EditorFields | null>(null);
        const bindEditorFields = useCallback((fields: EditorFields | null) => {
            adapter.current = fields;
            fields?.setOpen(true);
        }, []);
        return <OperationDialog {...args} open={undefined} form={{...args.form, bindEditorFields, close: () => {
            args.form.close();
            adapter.current?.setOpen(false);
        }}} />;
    },
    play: async ({canvas, userEvent, args}) => {
        const close = canvas.getByTitle('Fermer');
        await expect(window.innerWidth).toBeLessThanOrEqual(768);
        await waitFor(() => expect(close).toBeVisible());
        close.focus();
        await userEvent.keyboard('{Enter}');
        await expect(args.form.close).toHaveBeenCalledOnce();
        await expect(canvas.queryByRole('dialog')).toBeNull();
    },
};

export const CategoryDraft: StoryObj<typeof OperationDialog> = {
    args: ClearReconciliationDate.args,
    render: function CategoryHarness({form}) {
        const editor = useRef<EditorFields | null>(null);
        const [visible, setVisible] = useState(true);
        const [loads, setLoads] = useState(0);
        const [saved, setSaved] = useState('');
        const bindEditorFields = useCallback((adapter: EditorFields | null) => {
            editor.current = adapter;
            adapter?.setType('expense_var', 'Variable');
            adapter?.setCategories([
                {id:1, name:'Épicerie', type:'expense_var', is_closed:false},
                {id:2, name:'Marché', type:'expense_var', is_closed:false},
                {id:3, name:'Salaire', type:'income', is_closed:false},
            ]);
        }, []);
        return <><button onClick={() => setVisible(false)}>Fermer la saisie</button>
            {visible && <OperationDialog open form={{...form, bindEditorFields,
                loadCategories: async () => {setLoads(n => n+1);},
                createNewCategory: async () => {
                    const draft = editor.current!;
                    const {newCategoryName, categories} = draft.read();
                    draft.setCategories([...categories,{id:4,name:newCategoryName,type:'expense_var',is_closed:false}]);
                    draft.setCategory(newCategoryName);
                    draft.editCategory(false);
                },
                save: async () => {setSaved(editor.current!.read().category);},
            }}/>}
            <output>Actualisations {loads}</output><output>{saved}</output></>;
    },
    play: async ({canvas,canvasElement,userEvent}) => {
        const search = canvasElement.querySelector<HTMLInputElement>('#op_category_search')!;
        const select = canvasElement.querySelector<HTMLSelectElement>('#op_category')!;
        await userEvent.type(search, 'epic');
        await expect(select.options).toHaveLength(2);
        await userEvent.selectOptions(select,'Épicerie');
        await userEvent.clear(search);
        await expect(select).toHaveValue('Épicerie');
        const create = canvas.getByText('+ Nouvelle');
        await userEvent.click(create);
        const name = canvasElement.querySelector<HTMLInputElement>('#new_cat_name')!;
        await expect(name).toHaveFocus();
        await userEvent.type(name,'Annulé');
        await userEvent.click(canvasElement.querySelector<HTMLButtonElement>('#newCatForm [data-i18n="btn_cancel"]')!);
        await expect(name).not.toBeVisible();
        await userEvent.click(create);
        await expect(name).toHaveValue('');
        await userEvent.type(name,'Équipement');
        await userEvent.click(canvas.getByText('Créer'));
        await expect(select).toHaveValue('Équipement');
        await userEvent.click(canvasElement.querySelector<HTMLButtonElement>('#op_save_btn')!);
        await expect(canvas.getByText('Équipement',{selector:'output'})).toBeVisible();
        window.dispatchEvent(new Event('categoriesUpdated'));
        await expect(await canvas.findByText('Actualisations 1')).toBeVisible();
        await userEvent.click(canvas.getByText('Fermer la saisie'));
        window.dispatchEvent(new Event('categoriesUpdated'));
        await expect(canvas.getByText('Actualisations 1')).toBeVisible();
    },
};

export const RapidEntryPreferences: StoryObj<typeof OperationDialog> = {
    args: ClearReconciliationDate.args,
    render: function PreferencesHarness({form}) {
        const preferences = useRef(new Map<string,boolean>());
        const editor = useRef<EditorFields | null>(null);
        const bindEditorFields = useCallback((fields: EditorFields | null) => {editor.current=fields;}, []);
        const services = useMemo(() => ({t,rates:async()=>[],recipientAccounts:async()=>[],baseCurrency:()=>'EUR',
            pendingWarning:()=>'', savePreference:(key:string, value:boolean) => {preferences.current.set(key,value);}}),[]);
        function reopen() {
            editor.current?.reset();
            editor.current?.loadPreferences(!!preferences.current.get('form_keep_open'),!!preferences.current.get('form_clear_after_save'));
        }
        return <><button onClick={reopen}>Ouvrir une nouvelle saisie</button>
            <OperationDialog open form={{...form,bindEditorFields,editorServices:services,
                save:async () => {editor.current?.setLastSavedId(41);editor.current?.setSaved(true);},
                undoLastEntry:async () => {editor.current?.setLastSavedId(null);},
            }}/></>;
    },
    play: async ({canvas,canvasElement,userEvent}) => {
        const keep = canvasElement.querySelector<HTMLInputElement>('#op_keep_open')!;
        const clear = canvasElement.querySelector<HTMLButtonElement>('#op_clear_after_save_container')!;
        const undo = canvasElement.querySelector<HTMLButtonElement>('#op_undo_last_btn')!;
        await expect(clear).not.toBeVisible();
        keep.focus();
        await userEvent.keyboard(' ');
        await expect(keep).toBeChecked();
        await userEvent.click(clear);
        await expect(clear).toHaveAttribute('aria-pressed','true');
        await userEvent.click(canvasElement.querySelector<HTMLButtonElement>('#op_save_btn')!);
        await expect(undo).toBeVisible();
        await userEvent.click(undo);
        await expect(undo).not.toBeVisible();
        await userEvent.click(canvas.getByText('Ouvrir une nouvelle saisie'));
        await expect(keep).toBeChecked();
        await expect(clear).toHaveAttribute('aria-pressed','true');
        keep.focus();
        await userEvent.keyboard(' ');
        await expect(clear).not.toBeVisible();
    },
};

export const ResponsiveAdvanced: StoryObj<typeof OperationDialog> = {
    args:ClearReconciliationDate.args,
    beforeEach: () => {
        const original=window.matchMedia;
        const query=original.call(window,'(max-width: 768px)');
        let narrow=true;
        Object.defineProperty(query,'matches',{configurable:true,get:()=>narrow});
        window.matchMedia=value=>value===query.media ? query : original.call(window,value);
        const resize=() => {narrow=!narrow;query.dispatchEvent(new Event('change'));};
        window.addEventListener('story-editor-viewport',resize);
        return () => {window.removeEventListener('story-editor-viewport',resize);window.matchMedia=original;};
    },
    play: async ({canvasElement,userEvent}) => {
        const select=canvasElement.querySelector<HTMLSelectElement>('#op_category')!;
        const toggle=canvasElement.querySelector<HTMLButtonElement>('#op_m_adv_toggle')!;
        await expect(select).not.toHaveAttribute('size');
        await userEvent.click(toggle);
        await expect(toggle).toHaveAttribute('aria-expanded','true');
        await expect(canvasElement.querySelector('#operationModal')).toHaveClass('op-m-adv-open');
        await userEvent.click(toggle);
        await expect(toggle).toHaveAttribute('aria-expanded','false');
        window.dispatchEvent(new Event('story-editor-viewport'));
        await waitFor(()=>expect(select).toHaveAttribute('size','5'));
    },
};

export const SupportingRecords: StoryObj<typeof OperationDialog> = {
    args: ClearReconciliationDate.args,
    render:function RecordsHarness({form}) {
        const editor=useRef<EditorFields | null>(null);
        const [saved, setSaved]=useState('');
        const bindEditorFields=useCallback((fields:EditorFields | null) => {
            editor.current=fields;
            fields?.initializeSchedule(undefined,true);
            fields?.setBudgets([{id:8,name:'Voyage',is_project:true},{id:9,name:'Réserve',envelope_type:'savings'}]);
            fields?.setAttachmentsEnabled(true);
            fields?.resetAttachments('archives/reçu.pdf');
            fields?.setDiscrepancy(true);
        },[]);
        return <><OperationDialog open form={{...form,bindEditorFields,editorServices:{
            t,rates:async()=>[],recipientAccounts:async()=>[],baseCurrency:()=>'EUR',pendingWarning:()=>'',
            attachment:{url:path=>path,open:()=>{},upload:async file=>'archives/'+file.name,report:()=>{}},
        },save:async () => {
            const f=editor.current!.read();
            setSaved([f.budget,f.attachments,f.schedule.frequency,f.schedule.limit,f.schedule.firstDay,f.schedule.secondDay].join('|'));
        }}}/><output>{saved}</output></>;
    },
    play:async ({canvas,canvasElement,userEvent}) => {
        const input = (id:string) => canvasElement.querySelector<HTMLInputElement>('#'+id)!;
        await expect(input('op_recon_discrepancy_alert')).toHaveTextContent(t('bank_badge_discrepancy'));
        await userEvent.selectOptions(input('op_budget_id'),'9');
        await userEvent.click(canvas.getByRole('button',{name:t('btn_delete')+' reçu.pdf'}));
        await userEvent.upload(canvas.getByLabelText(t('label_attachments')),new File(['Pièce'], 'facture.pdf'));
        await expect(await canvas.findByRole('link',{name:'facture.pdf'})).toBeVisible();
        await userEvent.click(input('op_is_recurrent'));
        await userEvent.selectOptions(input('op_rec_freq'),'Bi-Monthly');
        await userEvent.type(input('op_rec_limit'),'4');
        await userEvent.type(input('op_rec_day_1'),'10');
        await expect(input('op_rec_day_2')).toHaveValue(25);
        await userEvent.click(input('op_save_btn'));
        await expect(canvas.getByText('9|archives/facture.pdf|Bi-Monthly|4|10|25')).toBeVisible();
    },
};

// Échap ferme la fenêtre comme « Annuler » (comme les autres fenêtres), sauf pendant un enregistrement
const escapeClose = fn();
export const EscapeCloses: StoryObj<typeof OperationDialog> = {
    args: {...ClearReconciliationDate.args, form: {...ClearReconciliationDate.args!.form!, close: escapeClose}},
    play: async ({canvasElement, userEvent}) => {
        canvasElement.querySelector<HTMLInputElement>('#op_amount')!.focus();
        await userEvent.keyboard('{Escape}');
        await expect(escapeClose).toHaveBeenCalledOnce();
    },
};
