import {EnvelopePreview,type Preview} from './EnvelopeDetail';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { containerRoot, renderContainer } from '../containerRoot';
import { BudgetIcon as Icon } from './BudgetIcon';
import { LineIcon } from '../layout/LineIcon';
import { ENVELOPE_ICONS, SAVINGS_ICON, envelopeIcon } from './envelopeIcon';

export interface BudgetEditorActions {
    showEditSection(): void;
    selectedCategories: string[];
    renderCatCheckboxes(selected: string[],search?:string): void;
    invalidateEditorPreview(): void;
    cancelEditorRequests(): void;
    toggleClose(id: number): Promise<void>;
    saveForm(): Promise<unknown> | void;
}

export interface EnvelopeDraft {
    id: number | null;
    name: string;
    amount: string;
    type: 'category' | 'project' | 'savings';
    period: string;
    startDate: string;
    endDate: string;
    locked: boolean;
    closed: boolean;
    /** Icône choisie à la main ; vide = déduite du nom et des catégories */
    icon: string;
}

export function envelopeDraftPeriod(draft: EnvelopeDraft | null | undefined) {
    return draft?.type === 'savings' ? 'indefinite' : draft?.period ?? 'monthly';
}

type Detail = { id: number; title: string };
export type EditorView =
    | { mode: 'closed' }
    | { mode: 'detail'; detail: Detail }
    | { mode: 'form'; initial: EnvelopeDraft; returnTo?: Detail };

// Cards and other existing controller entry points open the mounted React editor.
export interface PreviewActions {
    setPreview(value:Preview|null):void;
    setLoading(loading:boolean):void;
}
interface EditorHandle extends PreviewActions {
    show(view: EditorView): void;
    view(): EditorView;
    draft(): EnvelopeDraft | null;
    changeAmount(amount: string): void;
}
export const mountedBudgetEditors = new WeakMap<BudgetEditorActions, EditorHandle>();

const editorOutlets = new WeakSet<HTMLElement>();

export function renderEditorOutlet(element: HTMLElement, content: ReactNode) {
    editorOutlets.add(element);
    renderContainer(element, content);
}

interface EditorProps {
    actions: BudgetEditorActions;
    t(key: string): string;
    org: boolean;
}
interface FormProps extends EditorProps {
    preview:Preview|null;
    loading:boolean;
    draft: EnvelopeDraft | null;
    detailId?: number;
    change(changes: Partial<EnvelopeDraft>, refreshPreview?: boolean): void;
    cancel(): void;
    archive(): void;
}
const envelopeTypes = [
    ['category', 'budgetTypeCategory', 'bv_form_type_cat'],
    ['project', 'budgetTypeProject', 'bv_form_type_project'],
    ['savings', 'budgetTypeSavings', 'bv_form_type_savings'],
] as const;
const typeHints = {
    category: 'bv_form_type_cat_hint',
    project: 'bv_form_type_project_hint',
    savings: 'bv_form_type_savings_hint',
};

const iconLabel = (name: string) => 'bv_icon_' + name.replace(/-/g, '_');

// L'icône se déduit seule du nom : le choix à la main reste replié tant qu'on ne le demande pas
function IconField({ t, draft, auto, change }: { t(key: string): string; draft: EnvelopeDraft; auto: string; change(changes: Partial<EnvelopeDraft>): void }) {
    const [open, setOpen] = useState(false);
    const chosen = ENVELOPE_ICONS.includes(draft.icon) ? draft.icon : '';
    return <div id="budgetIconField" className="bv-field"><span className="bv-field-label">{t('bv_form_icon')}</span>
        <div className="bv-icon-row"><span className="bv-row-ico" aria-hidden="true"><LineIcon name={chosen || auto} size={18} /></span>
            <span className="bv-icon-state">{chosen ? t(iconLabel(chosen)) : t('bv_form_icon_auto')}</span>
            <button type="button" className="btn btn-secondary bv-btn-compact" aria-expanded={open} aria-controls="budgetIconChoices" onClick={() => setOpen(!open)}>{t(open ? 'bv_form_icon_hide' : 'bv_form_icon_change')}</button></div>
        {open && <div id="budgetIconChoices" role="group" aria-label={t('bv_form_icon')} className="bv-icon-grid">
            <button type="button" className="bv-icon-opt bv-icon-opt--auto" aria-pressed={!chosen} title={t('bv_form_icon_auto_hint')} onClick={() => change({ icon: '' })}><LineIcon name={auto} size={18} /><span>{t('bv_form_icon_auto')}</span></button>
            {ENVELOPE_ICONS.map(name => <button key={name} type="button" className="bv-icon-opt" data-icon={name} aria-pressed={chosen === name} aria-label={t(iconLabel(name))} title={t(iconLabel(name))} onClick={() => change({ icon: name })}><LineIcon name={name} size={18} /></button>)}
        </div>}</div>;
}

function BudgetForm({ t, actions, org, draft, detailId, change, cancel, archive, preview, loading }: FormProps) {
    const [saving,setSaving]=useState(false);
    async function save() {
        if (saving) return;
        setSaving(true);
        try { await actions.saveForm(); }
        finally { setSaving(false); }
    }
    const savings = draft?.type === 'savings';
    const period = envelopeDraftPeriod(draft);
    return <div id="budgetFormSection" className="bv-form" style={{ display: draft ? 'block' : 'none' }}>
        <div className="bv-form-body"><div className="bv-form-main"><input type="hidden" id="budgetEditId" value={draft?.id ?? detailId ?? ''} />
            <div id="budgetTypeRow" style={{ display: draft?.id ? 'none' : undefined }} className="bv-field"><span className="bv-field-label">{t('bv_form_type')}</span>
                <div className="bv-seg">{envelopeTypes.map(([value,id,label]) => <label key={id} className="bv-seg-opt"><input type="radio" name="budgetType" id={id} value={value} checked={(draft?.type ?? 'category') === value} onChange={() => change({ type: value }, true)} /><span>{t(label)}</span></label>)}</div>
                <p id="budgetTypeHint" className="bv-field-hint">{t(typeHints[draft?.type ?? 'category'])}</p></div>
            <label className="bv-field"><span className="bv-field-label">{t('budget_label_name')}</span><input id="newBudgetName" value={draft?.name ?? ''} onChange={e => change({ name: e.target.value })} type="text" className="inline-input" maxLength={80} placeholder={t('bv_form_name_ph')} /></label>
            {draft && <IconField key={draft.id ?? 'new'} t={t} draft={draft} auto={envelopeIcon(draft.name, draft.type === 'category' ? actions.selectedCategories : [], null, savings ? SAVINGS_ICON : undefined)} change={change} />}
            <div className="bv-field-row"><label className="bv-field"><span className="bv-field-label" id="budgetAmountLabel">{t(savings ? 'bv_form_goal' : 'bv_detail_limit')}</span>
                <span className="bv-input-suffix"><input type="number" id="newBudgetAmount" value={draft?.amount ?? ''} onChange={e => change({ amount: e.target.value })} className="inline-input" placeholder="0,00" min="0" step="0.01" inputMode="decimal" /><span aria-hidden="true">€</span></span></label>
                <label className="bv-field" id="budgetPeriodField" style={{ display: savings ? 'none' : undefined }}><span className="bv-field-label">{t('budget_label_period')}</span><select id="newBudgetPeriod" className="inline-input" value={period} onChange={e => change({ period: e.target.value }, true)}>
                    <option value="monthly">{t('budget_opt_monthly')}</option><option value="yearly">{t('budget_opt_yearly')}</option>
                    <option value="indefinite">{t('bv_form_period_long')}</option>{(org || draft?.period === 'custom') && <option value="custom">{t('budget_opt_custom')}</option>}</select></label></div>
            <div id="budgetCustomDates" className="bv-field" style={{ display: period === 'custom' ? undefined : 'none' }}><span className="bv-field-label">{t('bv_form_dates')}</span><div className="bv-date-range">
                <input type="date" id="newBudgetStartDate" className="inline-input" aria-label={t('bv_custom_start')} value={draft?.startDate ?? ''} onChange={e => change({ startDate: e.target.value }, true)} /><span aria-hidden="true">→</span>
                <input type="date" id="newBudgetEndDate" className="inline-input" aria-label={t('bv_custom_end')} value={draft?.endDate ?? ''} onChange={e => change({ endDate: e.target.value }, true)} /></div></div>
            <div id="budgetAccountSection" className="bv-field" style={{ display: org ? undefined : 'none' }}><span className="bv-field-label">{t('budget_account_filter')}</span><div id="budgetAccountCheckboxes" className="bv-acc-picks" /></div>
            <div id="budgetCatSection" style={{ display: draft && draft.type !== 'category' ? 'none' : undefined }} className="bv-field"><span className="bv-field-label">{t('bv_form_cats')}</span><div id="budgetCatSelected" className="bv-cat-selected" />
                <input key={draft ? draft.id ?? "new" : "closed"} type="search" id="budgetCatSearch" className="inline-input" placeholder={t('bv_form_cat_search')} onInput={event => actions.renderCatCheckboxes(actions.selectedCategories,event.currentTarget.value)} /><div id="budgetCatCheckboxes" className="bv-cat-list" /></div>
            <label id="budgetLockSection" style={{ display: savings ? 'none' : undefined }} className="bv-switch bv-form-lock"><input type="checkbox" id="budgetIsLocked" checked={draft?.locked ?? false} onChange={e => change({ locked: e.target.checked })} /><span>{t('bv_detail_lock')}<span className="bv-field-hint"> · {t('bv_form_lock_hint')}</span></span></label>
        </div><aside id="budgetFormPreview" className={'bv-form-preview'+(loading ? ' is-loading' : '')} aria-live="polite" hidden={!draft}>{preview && <EnvelopePreview {...preview}/>}</aside></div>
        <div className="bv-form-foot"><div id="budgetArchiveSection" style={{ display: draft?.id ? undefined : 'none' }}>
            <button type="button" id="budgetToggleCloseBtn" className="btn btn-secondary bv-btn-compact" onClick={archive}><span id="budgetToggleCloseText">{t(draft?.closed ? 'bv_form_reopen' : 'bv_form_archive')}</span></button></div>
            <div className="bv-form-actions"><button type="button" className="btn btn-secondary" onClick={cancel}>{t('budget_btn_cancel')}</button>
                <button type="button" id="budgetSaveBtn" className={saving ? "btn btn-primary is-loading" : "btn btn-primary"} disabled={saving} aria-busy={saving} onClick={save}>{t('budget_btn_save')}</button></div>
        </div>
    </div>;
}

export function BudgetEditor({ actions, t, org }: EditorProps) {
    const [preview,setPreview]=useState<Preview|null>(null);
    const [loading,setLoading]=useState(false);
    const [view, setView] = useState<EditorView>({ mode: 'closed' });
    const [draft, setDraft] = useState<EnvelopeDraft | null>(null);
    const modal = useRef<HTMLDivElement>(null);
    const current = useRef({ view, draft });
    useLayoutEffect(() => { current.current = { view, draft }; }, [view, draft]);

    const show = useCallback((next: EditorView) => {
        if (next.mode === 'closed') actions.cancelEditorRequests();
        else actions.invalidateEditorPreview();
        flushSync(() => {
            setPreview(null);
            setLoading(false);
            setView(next);
            setDraft(next.mode === 'form' ? next.initial : null);
        });
        if (next.mode === 'form' && modal.current) {
            modal.current.scrollTop = 0;
            if (!next.initial.id) modal.current.querySelector<HTMLInputElement>('#newBudgetName')?.focus();
        }
    }, [actions]);

    useLayoutEffect(() => {
        const dialog = modal.current;
        mountedBudgetEditors.set(actions, {
            show, setPreview, setLoading,
            view: () => current.current.view,
            draft: () => current.current.draft,
            changeAmount: amount => {
                setDraft(previous => previous && { ...previous, amount });
                modal.current?.querySelector<HTMLInputElement>('#newBudgetAmount')?.focus();
            },
        });
        return () => {
            mountedBudgetEditors.delete(actions);
            actions.cancelEditorRequests();
            // The controller's nested detail roots are nested inside the dialog.
            queueMicrotask(() => {
                if (!dialog || dialog.isConnected) return;
                for (const element of dialog.querySelectorAll<HTMLElement>('[id]')) {
                    if (editorOutlets.delete(element)) containerRoot(element).unmount();
                }
            });
        };
    }, [actions, show]);

    const close = useCallback(() => show({ mode: 'closed' }), [show]);
    const returnTo = view.mode === 'form' ? view.returnTo : undefined;
    const cancel = useCallback(() => {
        if (!returnTo) return close();
        show({ mode: 'detail', detail: returnTo });
        modal.current?.querySelector<HTMLButtonElement>('#budgetUnifiedEditBtn')?.focus();
    }, [returnTo, show, close]);

    useEffect(() => {
        if (view.mode === 'closed') return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.defaultPrevented ||
                document.getElementById('inlineConfirm')?.style.display === 'flex') return;
            if (view.mode === 'form') cancel();
            else close();
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [view, cancel, close]);

    const change: FormProps['change'] = (changes, refreshPreview) => {
        const update = () => setDraft(previous => previous && { ...previous, ...changes });
        if (refreshPreview) {
            actions.invalidateEditorPreview();
            flushSync(update);
            actions.renderCatCheckboxes(actions.selectedCategories);
        } else update();
    };

    const archive = () => {
        if (!draft?.id) return;
        close();
        void actions.toggleClose(draft.id);
    };

    const title = view.mode === 'detail' ? view.detail.title
        : view.mode === 'form' ? t(view.initial.id ? 'budget_edit_envelope' : 'budget_new')
        : t('budget_modal_title');

    return <div ref={modal} id="budgetUnifiedModal" className="modal-overlay"
        style={{ display: view.mode === 'closed' ? 'none' : 'flex' }}
        onClick={event => { if (event.target === event.currentTarget) close(); }}>
        <div className={'modal budget-unified-panel' + (view.mode === 'form' ? ' is-split' : '')}
            role="dialog" aria-modal="true" aria-labelledby="budgetUnifiedTitle">
            <div className="modal-header bv-unified-head"><div className="modal-header-info"><h3 id="budgetUnifiedTitle" className="modal-header-title">{title}</h3></div>
                <div className="bv-unified-head-actions">
                    <button type="button" id="budgetUnifiedEditBtn" className="btn btn-secondary bv-btn-compact"
                        hidden={view.mode !== 'detail'} onClick={() => actions.showEditSection()}>
                        <Icon name="pencil" size={14} /><span>{t('tooltip_edit')}</span></button>
                </div>
                <button type="button" className="modal-close-btn" onClick={close} aria-label={t('btn_close')} title={t('btn_close')}>
                    <Icon name="close" size={18} /></button>
            </div>
            <div id="budgetDetailSection" style={{ display: view.mode === 'detail' ? 'block' : 'none' }}>
                <div id="budgetDetailGraph" /><div id="budgetDetailList" />
            </div>
            <BudgetForm preview={preview} loading={loading} actions={actions} t={t} org={org} draft={draft} detailId={view.mode === 'detail' ? view.detail.id : undefined} change={change} cancel={cancel} archive={archive} />
        </div>
    </div>;
}
