import {IconText} from '../layout/IconText';
import {LineIcon} from '../layout/LineIcon';
import {translateUi} from '../locale/translateUi';
import {PendingTransfers} from './PendingTransfers';
import {OperationSchedule, OperationScheduleDays} from './OperationSchedule';
import {PropagationDialog, SeriesActions} from './SeriesActions';
import {OperationEnvelope} from './OperationEnvelope';
import {OperationAttachments} from './OperationAttachments';
import {OperationDescription} from './OperationDescription';
import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {OperationLinkPanel} from './OperationLinkPanel';
import {OperationOptions, accountOptions} from './OperationOptions';
import {TransferDestination} from './TransferDestination';
import {useOperationEditorFields, type EditorFields, type EditorServices} from './useOperationEditorFields';
import {OperationMenu, type OperationCommand} from './OperationMenu';
import {originalCurrencies} from './operationCurrency';
import type {operationForm} from './formController';
import {inAppSuggestions} from '../common/SuggestInput';
import {openPurchaseCaptures} from '../chat/PurchaseCaptureDialog';
import {KeepCapture} from '../chat/KeepCapture';

const typeColors: Record<string, string> = {
    income: 'var(--success)', transfer: '#3b82f6', expense_var: 'var(--warning)', expense_fixed: 'var(--danger)',
};

interface Props {
    form: Pick<typeof operationForm,
        'autoCategorizeCurrent' | 'close' |
        'createNewCategory' | 'duplicateCurrent' |
        'deleteCurrentTx' | 'undoLastEntry' |
        'save' |
        'findLinkCandidates' | 'submitLink' | 'currentLinkSource' |
        'updateInferredType'> & {closePendingTransfers?:typeof operationForm.closePendingTransfers; validatePendingTransfer?:typeof operationForm.validatePendingTransfer; choosePropagation?: typeof operationForm.choosePropagation; editSeries?: typeof operationForm.editSeries; locateSeries?:typeof operationForm.locateSeries; detachFromRecurrence?:typeof operationForm.detachFromRecurrence; loadCategories?:typeof operationForm.loadCategories; applyDescriptionMatch?: typeof operationForm.applyDescriptionMatch; keepCapture?: typeof operationForm.keepCapture; editorServices?: EditorServices; bindEditorFields?(fields: EditorFields | null): void};
    open?: boolean;
}

export function OperationDialog({form, open}: Props) {
    const {fields, adapter, services} = useOperationEditorFields(form.editorServices, () => form.updateInferredType());
    const bind = form.bindEditorFields;
    useLayoutEffect(() => {
        bind?.(adapter);
        return () => bind?.(null);
    }, [adapter, bind]);
    const newCategoryInput = useRef<HTMLInputElement>(null);
    useLayoutEffect(() => {
        if (fields.creatingCategory) newCategoryInput.current?.focus();
    }, [fields.creatingCategory]);
    useEffect(() => {
        if (!(open ?? fields.open)) return;
        const onCategoriesUpdated = () => { void form.loadCategories?.(); };
        window.addEventListener('categoriesUpdated', onCategoriesUpdated);
        return () => window.removeEventListener('categoriesUpdated', onCategoriesUpdated);
    }, [fields.open, open, form.loadCategories]);
    // Échap ferme la fenêtre comme « Annuler », à la manière des autres fenêtres. On laisse passer ce qui
    // s'en sert déjà (liste de suggestions, choix de catégorie, « cette fois / toutes », fenêtre posée par-dessus).
    useEffect(() => {
        if (!(open ?? fields.open)) return;
        const escape = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.defaultPrevented) return;
            const {saving, propagation, creatingCategory} = adapter.read();
            if (saving || propagation || creatingCategory) return;
            const modal = document.getElementById('operationModal');
            const focus = document.activeElement;
            if (modal && focus && focus !== document.body && !modal.contains(focus)) return;
            form.close();
        };
        window.addEventListener('keydown', escape);
        return () => window.removeEventListener('keydown', escape);
    }, [fields.open, open, adapter, form]);
    const reviewing = !!fields.reviewContext;
    const title = fields.ghost ? 'ghost_validation_header' : reviewing ? 'autopilot_override_modal_title' : 'form_title';
    const reviewLabel = services.t(reviewing ? 'autopilot_btn_toggle_mode_active' : 'autopilot_btn_toggle_mode');
    const [confirmDelete, setConfirmDelete] = useState(false);
    useEffect(() => {setConfirmDelete(false);}, [fields.reviewSource?.id, fields.open, open]);
    useEffect(() => {
        if (!confirmDelete) return;
        const timer = window.setTimeout(() => setConfirmDelete(false), 3000);
        return () => window.clearTimeout(timer);
    }, [confirmDelete]);
    useEffect(() => {
        if (!fields.saved) return;
        const timer = window.setTimeout(() => adapter.setSaved(false), 700);
        return () => window.clearTimeout(timer);
    }, [adapter, fields.saved]);
    const editing = !!fields.reviewSource;
    const creating = !editing && !reviewing && !fields.ghost;
    // Capture d'écran collée (Ctrl+V) pendant une saisie : elle la remplit
    useEffect(() => {
        if (!(open ?? fields.open) || !creating) return;
        const paste = (event: ClipboardEvent) => {
            const images = [...event.clipboardData?.files ?? []].filter(file => file.type.startsWith('image/'));
            if (!images.length || event.defaultPrevented || document.querySelector('.capture-dialog')) return;
            event.preventDefault();
            openPurchaseCaptures(images, true);
        };
        document.addEventListener('paste', paste);
        return () => document.removeEventListener('paste', paste);
    }, [fields.open, open, creating]);
    const showDelete = !reviewing && (editing || fields.lastSavedId !== null);
    const skipLabel = services.t('form_skip_btn_label') + (fields.skipped ? ' ✔' : '');
    const deleteLabel = editing ? (confirmDelete ? '⚠️ '+services.t('form_confirm_delete_operation') : '🗑️ '+services.t('form_delete_operation'))
        : services.t('form_undo_last');
    function undoOrDelete() {
        if (!editing) {void form.undoLastEntry(); return;}
        if (!confirmDelete) {setConfirmDelete(true); return;}
        setConfirmDelete(false);
        void form.deleteCurrentTx();
    }
    const menuItems: OperationCommand[] = [];
    if (editing) {
        menuItems.push({id:'review', label:'🤖 '+reviewLabel, active:reviewing, run:toggleReview});
        menuItems.push({id:'duplicate', label:'📋 '+services.t('tooltip_duplicate'), run:() => form.duplicateCurrent()});
    }
    if (!reviewing && fields.recurring) menuItems.push({id:'skip',label:'⏭️ '+skipLabel,active:fields.skipped,run:adapter.toggleSkipped});
    if (showDelete) menuItems.push({id:'delete',label:deleteLabel,danger:true,run:undoOrDelete});
    const linkPanel = useRef<HTMLDivElement>(null);
    const revealReview = useRef(false);
    function toggleReview() {
        revealReview.current = !reviewing;
        adapter.toggleReview();
    }
    useLayoutEffect(() => {
        if (reviewing && revealReview.current) linkPanel.current?.scrollIntoView({behavior: 'smooth', block: 'nearest'});
        revealReview.current = false;
    }, [reviewing]);
    const searchLinks = useCallback((query: string) => form.findLinkCandidates(query), [form]);
    const [isMobile, setMobile] = useState(() => matchMedia('(max-width: 768px)').matches);
    useEffect(() => {
        const viewport = matchMedia('(max-width: 768px)');
        const changed = () => setMobile(viewport.matches);
        viewport.addEventListener('change',changed);
        changed();
        return () => viewport.removeEventListener('change',changed);
    }, []);
    const accountRows = (selected: string) => accountOptions(fields.accounts, selected, false, fields.closedSuffix);
    return (
        <><div id="operationModal" className={'modal-overlay' + (fields.advanced ? ' op-m-adv-open' : '')} data-operation-review={reviewing || undefined} style={{display: (open ?? fields.open) ? 'flex' : 'none'}}>
        {reviewing && <style>{'#operationModal[data-operation-review] :is(#op_clear_after_save_container, #op_skip_btn, #op_undo_last_btn) {display:none !important}'}</style>}
        <div className="modal" role="dialog" aria-modal="true" aria-labelledby="op_modal_title" style={{width: 'min(660px, calc(100vw - 24px))', maxWidth: '95vw', maxHeight: '90vh', borderRadius: '9px', boxShadow: '0 25px 60px -12px rgba(0,0,0,0.6)', padding: '0', overflow: 'hidden', display: 'flex', flexDirection: 'column'}}>
            <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 22px', borderBottom: '1px solid var(--border-color)', background: 'var(--bg-surface)', flexShrink: '0', gap: '12px'}}>
                <div style={{display: 'flex', alignItems: 'center', gap: '10px', minWidth: '0', flex: '1', paddingRight: '8px'}}>
                    <div id="op_autopilot_icon" style={{display: reviewing ? 'inline-flex' : 'none', width: '28px', height: '28px', borderRadius: '8px', background: 'rgba(var(--accent-rgb), 0.15)', color: 'var(--accent)', alignItems: 'center', justifyContent: 'center', fontSize: '14px', flexShrink: '0'}}><LineIcon name="lightning"/></div>
                    <div style={{minWidth: '0', overflow: 'hidden'}}>
                        <h3 id="op_modal_title" style={{margin: '0', fontSize: '15px', fontWeight: '700', letterSpacing: '-0.3px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'}}>{services.t(title)}</h3>
                        <p id="op_modal_subtitle" style={{display: reviewing ? 'block' : 'none', margin: '2px 0 0 0', fontSize: '12px', color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'}} data-i18n="autopilot_override_modal_subtitle">{services.t('autopilot_override_modal_subtitle')}</p>
                    </div>
                </div>
                <div style={{display: 'flex', alignItems: 'center', gap: '8px', flexShrink: '0', whiteSpace: 'nowrap'}}>
                    <button type="button" id="op_autopilot_toggle_btn" className={'btn btn-sm '+(reviewing ? 'btn-primary' : 'btn-secondary')} aria-controls="op_link_container" aria-pressed={reviewing} onClick={toggleReview} style={{display: fields.reviewSource ? 'inline-flex' : 'none', background: reviewing ? 'rgba(var(--accent-rgb), 0.2)' : 'transparent', borderColor: reviewing ? 'var(--accent)' : 'var(--border-color)', color: reviewing ? 'var(--accent)' : 'var(--text-muted)', fontSize: '12px', fontWeight: '600', padding: '3px 8px', borderRadius: '6px', whiteSpace: 'nowrap', gap: '4px', alignItems: 'center'}} title="Basculer le mode Auto-Pilote pour lier cette opération ou apprendre une règle"><LineIcon name="robot"/> <span id="op_autopilot_toggle_btn_text">{reviewLabel}</span></button>
                    <div id="op_autopilot_badge" className="badge" style={{display: reviewing ? 'inline-block' : 'none', background: 'rgba(var(--accent-rgb), 0.2)', color: 'var(--accent)', border: '1px solid rgba(var(--accent-rgb), 0.4)', fontSize: '12px', fontWeight: '700', padding: '4px 8px', borderRadius: '6px', whiteSpace: 'nowrap', flexShrink: '0'}}><LineIcon name="robot"/> Auto-Pilote</div>
                    <div id="op_inferred_type_display" className="op-inferred-type-badge" style={{backgroundColor: typeColors[fields.type] ?? 'var(--text-muted)', color: 'white', padding: '4px 12px', borderRadius: '10px', fontSize: '12px', fontWeight: '600', whiteSpace: 'nowrap', flexShrink: '0'}}>{fields.typeLabel}</div>
                    {(open ?? fields.open) && <OperationMenu items={menuItems} />}
                    <button type="button" id="op_m_close" className="btn btn-secondary op-m-only" onClick={() => form.close()} data-i18n-title="btn_close" title={translateUi("btn_close", "Fermer")}><span aria-hidden="true">✕</span></button>
                </div>
            </div>
            <div style={{padding: '20px 24px', overflowY: 'auto', flex: '1'}}>
            <div className="op-modal-grid" style={{display: 'flex', flexDirection: 'column', gap: '16px'}}>
                {creating && <div className="op-capture-fill" style={{display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px 12px'}}>
                    <button type="button" id="op_capture_fill" className="btn btn-secondary" onClick={() => openPurchaseCaptures([], true)} style={{display: 'inline-flex', alignItems: 'center', gap: '6px'}}><LineIcon name="receipt"/> <span>{services.t('capture_fill')}</span></button>
                    {fields.filled && <small role="status" style={{flex: '1 1 220px', fontSize: '12.5px', lineHeight: '1.4', color: 'var(--text-muted)'}}>{services.t(fields.from ? 'capture_filled' : 'capture_filled_account')}</small>}
                    {fields.filled && <KeepCapture t={services.t} onKeep={() => form.keepCapture?.()} />}
                </div>}
                <div className="op-form-grid-2 op-m-main" style={{display: 'grid', gridTemplateColumns: '1fr 140px', gap: '12px'}}>
                    <div>
                        <label className="input-label" style={{display: 'block', fontSize: '12px', fontWeight: '700', marginBottom: '4px', color: 'var(--text-muted)'}} data-i18n="label_description" htmlFor="op_desc">{translateUi("label_description", "Description*")}</label>
                        <div id="operationDescriptionMount">
                            <OperationDescription value={fields.description} onChange={adapter.setDescription}
                                history={fields.history} original={fields.original} placeholder={services.t('ph_description')}
                                customSuggestions={inAppSuggestions()}
                                onMatch={match => form.applyDescriptionMatch?.(match)} />
                        </div>
                    </div>
                    <div>
                        <label className="input-label" style={{display: 'block', fontSize: '12px', fontWeight: '700', marginBottom: '4px', color: 'var(--text-muted)'}} htmlFor="op_amount" data-i18n="label_amount">{translateUi("label_amount", "Montant*")}</label>
                        <div style={{display: 'flex', alignItems: 'center', gap: '6px', background: 'var(--bg-input)', padding: '0 10px 0 0', borderRadius: '6px', border: '1px solid var(--border-color)'}}>
                            <input type="number" id="op_amount" className="inline-input" step="0.01" inputMode="decimal" value={fields.amount} onChange={event => adapter.updateAmount(event.target.value)} style={{flex: '1', fontSize: '15px', fontWeight: '700', border: 'none', background: 'transparent', padding: '8px 10px'}} placeholder="0.00" />
                            <span id="op_amount_curr_symbol" style={{fontSize: '14px', fontWeight: '600', color: 'var(--text-muted)'}}>{fields.symbol}</span>
                        </div>
                        <div style={{marginTop: '4px', textAlign: 'right'}}>
                            <button type="button" id="op_foreign_currency_toggle" aria-controls="op_foreign_currency_box" aria-expanded={fields.foreign} onClick={adapter.toggleCurrency} style={{fontSize: '12px', color: 'var(--primary)', border: 0, background: 'none', padding: 0, cursor: 'pointer'}}><IconText text={translateUi("op_link_foreign_currency", "🌐 Devise étrangère")}/></button>
                        </div>
                    </div>
                </div>
                <div id="op_foreign_currency_box" style={{display: fields.foreign ? 'block' : 'none', background: 'var(--bg-input)', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border-color)', marginTop: '-6px'}}>
                    <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px', fontSize: '12px', color: 'var(--text-muted)'}}>
                        <label htmlFor="op_original_currency" style={{fontWeight: '700'}} data-i18n="op_foreign_currency_title">{translateUi("op_foreign_currency_title", "Saisie en Devise Étrangère")}</label>
                        <span id="op_rate_info_text" role="status">{fields.rateError ? services.t('error_loading') : ''}</span>
                    </div>
                    <div style={{display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center'}}>
                        <input type="number" id="op_original_amount" className="inline-input" step="any" inputMode="decimal" data-i18n-placeholder="field_label_amount" placeholder={translateUi("field_label_amount", "Montant orig.")} style={{flex: '1.2', fontSize: '12px', padding: '6px 8px'}} value={fields.originalAmount} onChange={event => adapter.setOriginalAmount(event.target.value)} />
                        <select id="op_original_currency" className="inline-input" style={{width: '85px', fontSize: '12px', padding: '6px 4px'}} value={fields.originalCurrency} onChange={event => void adapter.setCurrency(event.target.value)}>
                            {Object.entries(originalCurrencies).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                            {!Object.hasOwn(originalCurrencies, fields.originalCurrency) && <option value={fields.originalCurrency}>{fields.originalCurrency}</option>}
                        </select>
                        <div style={{display: 'flex', alignItems: 'center', gap: '4px', background: 'var(--bg-surface)', padding: '3px 8px', borderRadius: '6px', border: '1px solid var(--border-color)', whiteSpace: 'nowrap'}}>
                            <label htmlFor="op_custom_rate" style={{fontSize: '12px', color: 'var(--text-muted)'}} id="op_rate_custom_label">1 {fields.originalCurrency} =</label>
                            <input type="number" id="op_custom_rate" className="inline-input" step="any" placeholder="Taux" style={{width: '75px', fontSize: '12px', fontWeight: '600', padding: '3px 4px', textAlign: 'center', border: '1px solid var(--border-color)'}} value={fields.rateInput} onChange={event => adapter.setRateInput(event.target.value)} />
                            <span style={{fontSize: '12px', color: 'var(--text-muted)'}} id="op_rate_target_label">{fields.rateTarget}</span>
                        </div>
                        <button type="button" className="btn btn-secondary" id="op_rate_refresh_btn" aria-busy={fields.busy || undefined} onClick={() => void adapter.refreshRate()} style={{padding: '5px 8px', fontSize: '12px', borderRadius: '6px', flexShrink: '0'}}><IconText text={translateUi("op_btn_refresh_rate", "🔄 Actualiser le taux")}/></button>
                    </div>
                </div>
                <div className="op-form-grid-2 op-m-accounts" style={{display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px'}}>
                    <div>
                        <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px'}}>
                            <label className="input-label" style={{fontSize: '12px', fontWeight: '700', color: 'var(--text-muted)'}} htmlFor="op_from_account" data-i18n="label_from">{translateUi("label_from", "Depuis")}</label>
                            <button type="button" className="btn btn-secondary" style={{padding: '1px 6px', fontSize: '12px', borderRadius: '10px', lineHeight: '1.4'}} onClick={() => adapter.selectAccount('from', '')} data-i18n="btn_deselect">{translateUi("btn_deselect", "Désélectionner")}</button>
                        </div>
                        <select id="op_from_account" className="inline-input" size={isMobile ? undefined : 4} style={{width: '100%', height: '110px', borderRadius: '6px', padding: '4px', fontSize: '12px', border: '1px solid var(--border-color)', backgroundColor: 'var(--bg-input)', overflowY: 'auto'}} value={fields.from} onChange={event => adapter.selectAccount('from', event.target.value)}>
                            <option value="" hidden={!isMobile}>—</option>
                            <OperationOptions options={accountRows(fields.from)} />
                        </select>
                    </div>
                    <div>
                        <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px'}}>
                            <label className="input-label" style={{fontSize: '12px', fontWeight: '700', color: 'var(--text-muted)'}} htmlFor="op_to_account" data-i18n="label_to">{translateUi("label_to", "Vers")}</label>
                            <div style={{display: 'flex', alignItems: 'center', gap: '6px'}}>
                                <label id="op_cross_profile_toggle_wrapper" style={{display: fields.profiles.length ? 'inline-flex' : 'none', alignItems: 'center', gap: '4px', fontSize: '12px', fontWeight: '600', cursor: 'pointer', padding: '1px 8px', borderRadius: '10px', lineHeight: '1.4', border: '1px solid var(--border-color)', borderColor: fields.cross ? 'rgba(var(--accent-rgb),  0.4)' : undefined, background: fields.cross ? 'rgba(var(--accent-rgb),  0.2)' : 'var(--bg-surface)', color: fields.cross ? 'var(--accent)' : 'var(--text-muted)', transition: 'all 0.2s ease', userSelect: 'none', margin: '0'}}>
                                    <input type="checkbox" id="op_cross_profile_toggle" aria-controls="op_cross_profile_container" checked={fields.cross} onChange={event => adapter.setCross(event.target.checked)} style={{margin: 0, accentColor: 'var(--accent)'}} />
                                    <span><IconText text={translateUi("cross_profile_toggle_btn", "↔ Autre profil")}/></span>
                                </label>
                                <button type="button" id="op_deselect_to" className="btn btn-secondary" style={{padding: '1px 6px', fontSize: '12px', borderRadius: '10px', lineHeight: '1.4'}} disabled={fields.cross} onClick={() => adapter.selectAccount('to', '')} data-i18n="btn_deselect">{translateUi("btn_deselect", "Désélectionner")}</button>
                            </div>
                        </div>
                        <div id="op_standard_to_container" hidden={fields.cross}>
                            <select id="op_to_account" className="inline-input" size={isMobile ? undefined : 4} style={{width: '100%', height: '110px', borderRadius: '6px', padding: '4px', fontSize: '12px', border: '1px solid var(--border-color)', backgroundColor: 'var(--bg-input)', overflowY: 'auto'}} value={fields.to} onChange={event => adapter.selectAccount('to', event.target.value)}>
                                <option value="" hidden={!isMobile}>—</option>
                                <OperationOptions options={accountRows(fields.to)} />
                            </select>
                        </div>
                        <div id="op_cross_profile_container" style={{display: fields.cross ? 'flex' : 'none', flexDirection: 'column', gap: '4px'}}>
                            {fields.cross && <TransferDestination profiles={fields.profiles} accounts={services.recipientAccounts} t={services.t} changed={adapter.setRecipient} />}
                        </div>
                    </div>
                </div>
                <div id="op_cross_profile_warning" style={{display: fields.cross ? 'block' : 'none', fontSize: '12px', color: 'var(--warning)', background: 'color-mix(in srgb, var(--warning) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--warning) 25%, transparent)', padding: '6px 10px', borderRadius: '6px', marginTop: '6px'}}>
                    {services.pendingWarning(fields.recipient?.name ?? '')}
                </div>
                <div id="opScheduleMount" className="op-m-adv" style={{background: 'var(--bg-input)', padding: '10px 14px', borderRadius: '8px', border: '1px solid var(--border-color)', display: 'flex', alignItems: 'center', justifyContent: 'space-between'}}><OperationSchedule value={fields.schedule} bimonthly={fields.bimonthly} t={services.t} change={adapter.changeSchedule} separateDays/></div>
                <div id="op_rec_edit_hint" className="op-m-adv" style={{display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', margin: '-8px 0 0 0', padding: '6px 14px'}}>{fields.seriesId !== undefined && <SeriesActions reconciled={fields.reconciledSeries} t={services.t}
                    edit={() => form.editSeries?.(fields.seriesId!)} locate={() => form.locateSeries?.(fields.seriesId!)}
                    detach={() => form.detachFromRecurrence?.()}/>}</div>
                <div id="op_bimonthly_days_container" className="op-m-adv" style={{background: 'var(--bg-sidebar)', padding: '15px', borderRadius: '8px', marginTop: '-10px'}}><OperationScheduleDays value={fields.schedule} change={adapter.changeSchedule} t={services.t}/></div>
                <div className="op-m-cat">
                    <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px'}}>
                        <label className="input-label" style={{fontSize: '12px', fontWeight: '700', color: 'var(--text-muted)'}} data-i18n="label_category">{translateUi("label_category", "Catégorie")}</label>
                        <div style={{display: 'flex', gap: '5px', alignItems: 'center'}}>
                            <input type="text" id="op_category_search" className="inline-input" data-i18n-placeholder="ph_search" placeholder={translateUi("ph_search", "Rechercher...")} style={{padding: '3px 8px', fontSize: '12px', borderRadius: '10px', width: '90px', border: '1px solid var(--border-color)', background: 'var(--bg-input)'}} value={fields.categorySearch} onChange={event => adapter.setCategorySearch(event.currentTarget.value)} />
                            <button id="op_autocat_btn" className="btn btn-secondary" style={{display: fields.categoryAiEnabled ? 'inline-block' : 'none', padding: '2px 7px', fontSize: '12px', borderRadius: '10px'}} disabled={fields.categoryBusy} onClick={() => form.autoCategorizeCurrent()} data-i18n-title="tooltip_ai_autocat" title={translateUi("tooltip_ai_autocat", "Auto-catégorisation par IA")}>{fields.categoryBusy ? <LineIcon name="hourglass"/> : <><LineIcon name="sparkle"/> IA</>}</button>
                            <button className="btn btn-secondary" style={{padding: '2px 7px', fontSize: '12px', borderRadius: '10px'}} onClick={() => adapter.editCategory(true)} data-i18n="btn_new_category">{translateUi("btn_new_category", "+ Nouvelle")}</button>
                        </div>
                    </div>
                    <select value={fields.category} onChange={event => adapter.setCategory(event.currentTarget.value)} id="op_category" className="inline-input" size={isMobile ? undefined : 5} style={{width: '100%', borderRadius: '6px', padding: '4px', fontSize: '12px', border: '1px solid var(--border-color)', backgroundColor: 'var(--bg-input)', overflowY: 'auto'}}>
                        <OperationOptions options={adapter.categoryOptions()} />
                    </select>
                    <input type="hidden" id="op_tx_type" value={fields.type} />
                </div>
                <div id="newCatForm" style={{display: fields.creatingCategory ? 'flex' : 'none', gap: '8px', background: 'var(--bg-body)', padding: '12px', borderRadius: '8px', border: '1px dashed var(--border-color)'}}>
                    <input type="text" ref={newCategoryInput} value={fields.newCategoryName} onChange={event => adapter.setNewCategoryName(event.currentTarget.value)} id="new_cat_name" className="inline-input" data-i18n-placeholder="ph_category_name" placeholder={translateUi("ph_category_name", "Nom de la catégorie...")} style={{flex: '1', borderRadius: '6px', fontSize: '13px'}} />
                    <button className="btn btn-primary" style={{borderRadius: '6px', fontSize: '12px', padding: '6px 12px'}} onClick={() => form.createNewCategory()} data-i18n="btn_create">{translateUi("btn_create", "Créer")}</button>
                    <button className="btn btn-secondary" style={{borderRadius: '6px', fontSize: '12px', padding: '6px 12px'}} onClick={() => adapter.editCategory(false)} data-i18n="btn_cancel">{translateUi("btn_cancel", "Annuler")}</button>
                </div>
                <div id="op_budget_container" className="op-m-adv">
                    <OperationEnvelope budgets={fields.budgets} value={fields.budget} change={adapter.setBudget} t={services.t}/>
                </div>
                <div id="op_is_salary_container" className="op-m-adv" style={{display: fields.type === 'income' && fields.reviewSource ? 'flex' : 'none', background: 'var(--bg-input)', padding: '10px 14px', borderRadius: '8px', border: '1px solid var(--border-color)', alignItems: 'center', justifyContent: 'space-between'}}>
                    <label style={{display: 'flex', alignItems: 'center', gap: '10px', fontSize: '13px', fontWeight: '600', cursor: 'pointer', margin: '0', color: 'var(--text-main)'}}>
                        <input type="checkbox" id="op_is_salary" checked={fields.salary} onChange={event => adapter.setSalary(event.currentTarget.checked)} style={{width: '16px', height: '16px', accentColor: 'var(--accent)'}} />
                        <span data-i18n="label_is_salary">{translateUi("label_is_salary", "Considérer comme une paye / salaire")}</span>
                    </label>
                </div>
                <div className="op-m-sep" style={{borderTop: '1px solid var(--border-color)', margin: '2px 0'}}></div>
                <div className="op-form-grid-2 op-m-dates" style={{display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px'}}>
                    <div>
                        <label className="input-label" style={{display: 'block', fontSize: '12px', fontWeight: '700', marginBottom: '4px', color: 'var(--text-muted)'}} htmlFor="op_date" data-i18n="label_planned_debit_date">{translateUi("label_planned_debit_date", "Date prélèvement")}</label>
                        <input type="date" id="op_date" value={fields.operationDate} onChange={event => adapter.setDates({operationDate: event.currentTarget.value})} className="inline-input" style={{width: '100%', borderRadius: '6px', padding: '8px 10px', border: '1px solid var(--border-color)', backgroundColor: 'var(--bg-input)'}} />
                        <div style={{display: 'flex', gap: '4px', marginTop: '4px', width: '100%'}}>
                            <button className="btn btn-secondary" style={{flex: '1', borderRadius: '6px', padding: '2px 0', fontWeight: '600', fontSize: '12px'}} onClick={() => adapter.stepDate('operationDate', -1)} type="button"><LineIcon name="caret-left"/></button>
                            <button className="btn btn-secondary" style={{flex: '1', borderRadius: '6px', padding: '2px 0', fontWeight: '600', fontSize: '12px'}} onClick={() => adapter.stepDate('operationDate', 1)} type="button"><LineIcon name="caret-right"/></button>
                            <button className="btn btn-secondary" style={{flex: '1', borderRadius: '6px', padding: '2px 0', fontWeight: '600', fontSize: '12px'}} onClick={() => adapter.setDates({operationDate: new Date().toISOString().split('T')[0]})} type="button" data-i18n-title="btn_today" title={translateUi("btn_today", "Aujourd'hui")}><LineIcon name="calendar-blank"/></button>
                        </div>
                        <input type="hidden" id="op_date_saisie" value={fields.entryDate} />
                    </div>
                    <div className="op-m-adv">
                        <label className="input-label" style={{display: 'block', fontSize: '12px', fontWeight: '700', marginBottom: '4px', color: 'var(--text-muted)'}} htmlFor="op_recon_date" data-i18n="label_reconciliation_date">{translateUi("label_reconciliation_date", "Date rapprochement")}</label>
                        <input type="date" id="op_recon_date" value={fields.reconciliationDate} onChange={event => adapter.setDates({reconciliationDate: event.currentTarget.value})} className="inline-input" style={{width: '100%', borderRadius: '6px', padding: '8px 10px', border: '1px solid var(--border-color)', backgroundColor: 'var(--bg-input)'}} />
                        <div style={{display: 'flex', gap: '4px', marginTop: '4px', width: '100%'}}>
                            <button className="btn btn-secondary" style={{flex: '1', borderRadius: '6px', padding: '2px 0', fontWeight: '600', fontSize: '12px'}} onClick={() => adapter.stepDate('reconciliationDate', -1)} type="button"><LineIcon name="caret-left"/></button>
                            <button className="btn btn-secondary" style={{flex: '1', borderRadius: '6px', padding: '2px 0', fontWeight: '600', fontSize: '12px'}} onClick={() => adapter.stepDate('reconciliationDate', 1)} type="button"><LineIcon name="caret-right"/></button>
                            <button className="btn btn-secondary" style={{flex: '1', borderRadius: '6px', padding: '2px 0', fontWeight: '600', fontSize: '12px'}} onClick={() => adapter.setDates({reconciliationDate: new Date().toISOString().split('T')[0]})} type="button" data-i18n-title="btn_today" title={translateUi("btn_today", "Aujourd'hui")}><LineIcon name="calendar-blank"/></button>
                            <button className="btn btn-secondary" style={{flex: '1', borderRadius: '6px', padding: '2px 0', fontWeight: '600', fontSize: '12px', color: 'var(--color-expense)'}} onClick={() => adapter.setDates({reconciliationDate: ''})} type="button" title="Effacer la date">✕</button>
                            <button className="btn btn-secondary" style={{flex: '1', borderRadius: '6px', padding: '2px 0', fontWeight: '600', fontSize: '12px'}} onClick={() => adapter.setDates({reconciliationDate: new Date().toISOString().split('T')[0]})} data-i18n-title="tooltip_reconcile_today" title={translateUi("tooltip_reconcile_today", "Rapprocher aujourd'hui")}>✓</button>
                        </div>
                        <div id="op_recon_discrepancy_alert" style={{display: fields.discrepancy ? 'block' : 'none', marginTop: '6px', fontSize: '12px', color: '#d97706', background: 'color-mix(in srgb, var(--warning) 12%, transparent)', border: '1px solid color-mix(in srgb, var(--warning) 30%, transparent)', borderRadius: '6px', padding: '6px 8px', lineHeight: '1.3'}}><LineIcon name="warning"/> <strong>{services.t('bank_badge_discrepancy')} :</strong> {services.t('form_reconciled_pending_discrepancy_info')}</div>
                    </div>
                </div>
                <div id="op_optional_container" className="op-form-grid-2 op-m-adv" style={{display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px'}}>
                    <div id="op_check_slip_container" style={{display: fields.checkSlipEnabled ? 'block' : 'none'}}>
                        <label className="input-label" style={{display: 'block', fontSize: '12px', fontWeight: '600', marginBottom: '8px', color: 'var(--text-color)'}} data-i18n="label_check_slip">{translateUi("label_check_slip", "Bordereau de chèque")}</label>
                        <input type="text" id="op_check_slip" value={fields.checkSlip} onChange={event => adapter.setCheckSlip(event.currentTarget.value)} className="inline-input" data-i18n-placeholder="ph_check_slip" placeholder={translateUi("ph_check_slip", "N° de bordereau")} style={{width: '100%', borderRadius: '8px', padding: '10px'}} />
                    </div>
                    <div id="op_attachments_container" style={{display: fields.attachmentsEnabled || fields.attachments ? 'block' : 'none'}}>
                        <input type="hidden" id="op_attachments" readOnly value={fields.attachments} />
                        <div id="opAttachmentsMount">{(open ?? fields.open) && services.attachment && <OperationAttachments
                            key={fields.attachmentRevision} {...services.attachment} t={services.t} initial={fields.attachments} change={adapter.setAttachments}/>}</div>
                    </div>
                </div>
                <button type="button" id="op_m_adv_toggle" className="btn btn-secondary op-m-only" onClick={adapter.toggleAdvanced} aria-expanded={fields.advanced}>
                    <span data-i18n="label_more_options">{translateUi("label_more_options", "Plus d'options")}</span> <span className="op-m-adv-chevron">▾</span>
                </button>
                <div id="op_autopilot_learn_container" style={{display: reviewing ? 'block' : 'none', background: 'rgba(var(--accent-rgb), 0.06)', border: '1px solid rgba(var(--accent-rgb), 0.25)', borderRadius: '8px', padding: '10px 14px'}}>
                    <div id="op_autopilot_gateway_note" className="gw-note" style={{display: fields.gateway ? undefined : 'none'}}><span aria-hidden="true">ⓘ</span><div><div className="gw-note-title">{services.t('gateway_learn_title')}</div><div className="gw-note-text">{services.t('gateway_learn_text')}</div></div></div>
                    <div id="op_autopilot_generalist_note" className="gw-note gw-note-warn" style={{display: fields.generalist && !fields.gateway ? undefined : 'none'}}><LineIcon name="warning"/><div><div className="gw-note-title">{services.t('generalist_learn_title')}</div><div className="gw-note-text">{services.t('generalist_learn_text')}</div></div></div>
                    <label id="op_autopilot_learn_card" style={{display: fields.gateway ? 'none' : 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer', margin: '0', userSelect: 'none'}}>
                        <input type="checkbox" id="op_autopilot_learn_rule" checked={fields.learnRule} onChange={event => adapter.setLearnRule(event.currentTarget.checked)} style={{width: '16px', height: '16px', accentColor: 'var(--accent)', marginTop: '2px'}} />
                        <div style={{flex: '1'}}>
                            <div style={{fontSize: '12.5px', fontWeight: '700', color: 'var(--text-main)'}} data-i18n="autopilot_override_learn_rule">{translateUi("autopilot_override_learn_rule", "Mémoriser cette règle pour les futures opérations similaires")}</div>
                            <div style={{fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px', lineHeight: '1.3'}} data-i18n="autopilot_override_learn_rule_desc">{translateUi("autopilot_override_learn_rule_desc", "Enregistre automatiquement cette correspondance dans l'Atelier pour les prochains relevés bancaires.")}</div>
                        </div>
                    </label>
                </div>
                <div id="op_link_container" ref={linkPanel} style={{display: reviewing ? 'block' : 'none', background: 'var(--bg-surface)', border: '1px solid var(--border-color)', borderRadius: '8px', padding: '12px'}}>
                    {reviewing && <OperationLinkPanel key={fields.reviewRevision} t={services.t} search={searchLinks}
                        current={() => form.currentLinkSource()} save={(id, amount, adjust) => form.submitLink(id, amount, adjust)}/>}
                </div>
            </div>
            </div>
            <div className="op-modal-footer" style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px', rowGap: '10px', padding: '10px 20px', borderTop: '1px solid var(--border-color)', background: 'var(--bg-surface)', flexShrink: '0'}}>
                <div style={{display: 'flex', flexDirection: 'column', gap: '6px', flexShrink: '0'}}>
                    <div style={{display: 'flex', alignItems: 'center', gap: '8px'}}>
                        <label id="keepOpenLabel" style={{display: reviewing ? 'none' : 'flex', alignItems: 'center', gap: '7px', cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap'}} title="Garder la modale ouverte après l'enregistrement pour saisie rapide">
                            <div style={{position: 'relative', width: '32px', height: '18px', flexShrink: '0'}}>
                                <input type="checkbox" id="op_keep_open" checked={fields.keepOpen} onChange={event => adapter.setKeepOpen(event.currentTarget.checked)} style={{opacity: '0', width: '0', height: '0', position: 'absolute'}} />
                                <span className="keep-open-slider" style={{position: 'absolute', cursor: 'pointer', top: '0', left: '0', right: '0', bottom: '0', backgroundColor: 'var(--border-color)', transition: '.3s', borderRadius: '34px'}}></span>
                                <span className="keep-open-knob" style={{position: 'absolute', height: '12px', width: '12px', left: '3px', bottom: '3px', backgroundColor: 'white', transition: '.3s', borderRadius: '50%'}}></span>
                            </div>
                            <span style={{fontSize: '12px', color: 'var(--text-muted)'}} data-i18n="form_keep_open_toggle">{translateUi("form_keep_open_toggle", "Garder ouvert")}</span>
                        </label>
                        <button id="op_clear_after_save_container" type="button" onClick={adapter.toggleClearAfterSave} aria-pressed={fields.clearAfterSave} style={{display: fields.keepOpen && !reviewing ? 'inline-flex' : 'none', height: '22px', padding: '0 9px', borderRadius: '10px', border: '1px solid var(--border-color)', background: 'transparent', fontSize: '12px', color: 'var(--text-muted)', cursor: 'pointer', whiteSpace: 'nowrap', transition: 'all 0.2s', fontWeight: '500'}} title="Vider automatiquement les champs après chaque enregistrement">{(fields.clearAfterSave ? '✓ ' : '✕ ') + services.t('form_clear_after_save')}</button>
                    </div>
                    <button id="op_undo_last_btn" className="btn" style={{display: showDelete ? 'inline-flex' : 'none', height: '26px', padding: '0 10px', fontSize: '12px', borderRadius: '6px', whiteSpace: 'nowrap', color: editing ? 'var(--danger)' : 'var(--warning)', border: editing ? '1px solid color-mix(in srgb, var(--danger) 30%, transparent)' : '1px solid color-mix(in srgb, var(--warning) 35%, transparent)', background: confirmDelete ? 'color-mix(in srgb, var(--danger) 12%, transparent)' : editing ? 'transparent' : 'color-mix(in srgb, var(--warning) 6%, transparent)', alignSelf: 'flex-start'}} onClick={undoOrDelete}><IconText text={deleteLabel}/></button>
                </div>
                <div style={{flex: '1'}}></div>
                <div style={{display: 'flex', gap: '8px', alignItems: 'center', flexShrink: '0'}}>
                    <button id="op_dup_btn" className="btn btn-secondary" style={{display: editing ? 'inline-flex' : 'none', height: '34px', padding: '0 14px', fontSize: '13px', borderRadius: '8px', whiteSpace: 'nowrap'}} onClick={event => { form.duplicateCurrent(); event.preventDefault(); }} type="button">
                        <LineIcon name="clipboard-text"/> <span data-i18n="tooltip_duplicate">{translateUi("tooltip_duplicate", "Dupliquer")}</span>
                    </button>
                    <button id="op_skip_btn" title={services.t('form_skip_label') + '\n(' + services.t('form_skip_hint') + ')'} aria-pressed={fields.skipped} className="btn btn-secondary" style={{display: fields.recurring && !reviewing ? 'inline-flex' : 'none', background: fields.skipped ? 'rgba(var(--accent-rgb), .2)' : undefined, color: fields.skipped ? 'var(--accent)' : undefined, borderColor: fields.skipped ? 'var(--accent)' : undefined, height: '34px', padding: '0 14px', fontSize: '13px', borderRadius: '8px', whiteSpace: 'nowrap'}} onClick={adapter.toggleSkipped} type="button">
                        <LineIcon name="skip-forward"/> <span><IconText text={skipLabel}/></span>
                    </button>
                    <button id="op_cancel_btn" className="btn btn-secondary" style={{height: '34px', padding: '0 18px', borderRadius: '8px', fontWeight: '600', fontSize: '13px', whiteSpace: 'nowrap'}} onClick={() => form.close()}>{services.t(fields.keepOpen ? 'btn_close' : 'btn_cancel')}</button>
                    <button id="op_save_btn" disabled={fields.saving} aria-busy={fields.saving} className={'btn btn-primary'+(fields.saving ? ' is-loading' : '')+(fields.saved ? ' btn-save-confirm' : '')} style={{height: '34px', padding: '0 18px', borderRadius: '8px', fontWeight: '600', fontSize: '13px', whiteSpace: 'nowrap', boxShadow: '0 4px 14px rgba(0,112,243,0.4)'}} onClick={() => form.save()} data-i18n="btn_save_operation">{translateUi("btn_save_operation", "Enregistrer")}</button>
                </div>
            </div>
        </div>
    </div>
    <div id="opPropagationMount">{fields.propagation && <PropagationDialog t={services.t} canStartSeries={!!fields.seriesId}
        choose={choice => form.choosePropagation?.(choice)}/>}</div>
    <div id="pendingCrossMount">{fields.pendingTransfers && services.money && <PendingTransfers items={fields.pendingTransfers}
        t={services.t} money={services.money} close={() => form.closePendingTransfers?.()}
        validate={async (link, choice) => {await form.validatePendingTransfer?.(link, choice);}}/>}</div></>
    );
}
