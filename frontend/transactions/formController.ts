import {plainMessage} from '../common/plainMessage';
import type {PendingTransfer} from './PendingTransfers';
import type {Propagation} from './SeriesActions';
import {initialSchedule} from './recurrenceFields';
import type {EnvelopeProps} from './OperationEnvelope';
import type {EditorFields, EditorServices} from './useOperationEditorFields';
import type {TransferDestinationProps} from './TransferDestination';
import type {ReviewContext} from './useOperationEditorFields';
import {gatewayHint} from '../banking/gatewayHint';
import {inferOperationType, occurrenceLimit, recurrenceFields} from '../main';
import {controllerMethods} from '../controllerMethods';
import {api as API} from '../common/api';
import {errorMessage} from '../banking/vault';
import type {PendingOperation} from '../banking/pendingSummary';
import type {LedgerTransaction} from './TransactionRow';
import type {Category} from '../categories/types';
type Profile = TransferDestinationProps['profiles'][number];
import type {DescriptionProps} from './OperationDescription';
import type {PurchaseDraft} from '../chat/purchaseCaptures';

interface Entry extends LedgerTransaction {planned_amount?:number; holds_bank_line?:boolean; raw_description?:string; is_salary?:boolean}
interface Decision {has_decision:boolean; decision_id?:number;batch_id?:string;decision_type?:string;action?:string;confidence_score?:number;inferred_type?:string;is_review?:boolean}
interface Saved {message?:string; id:number; action_id?:number; status?:string;action?:string; transaction_id?:number;updated?:number;template_description?:string}
interface Draft {
    date_operation:string;description:string;amount:number;type:string;category:string|null;reconciliation_date:string|null;
    from_account_id:number|null;to_account_id:number|null;check_slip_number:string|null;attachments:string|null;budget_id:number|null;
    is_salary:boolean|null;is_skipped:boolean;original_amount:number|null;original_currency:string|null;modified_by?:string;created_by?:string;
    frequency?:string;day_of_month?:number;max_occurrences?:number|null;recurrence_id?:number;
}
interface FormState {
    _ghostIsComing:boolean; _recentlyCreatedId?:number | null;
    pendingSaveData:Draft; _newRecurrence?:{frequency:string;max_occurrences:number|null;type:string}|null;
    _purchase?:PurchaseDraft | null;
    _ghostRawDesc?:string | null; _pendingTransferRequest:symbol | null;
}

async function refreshAfterDeletion() {
    const refreshPromises = [window.app.refreshSidebar()];
    if (window.app.currentView === 'dashboard' && window.TimelineView?.loadData) refreshPromises.push(window.TimelineView.loadData());
    if (window.app.currentView === 'all_operations' && window.AllOperationsView?.loadData) refreshPromises.push(window.AllOperationsView.loadData());
    if (window.app.currentView === 'overview' && window.OverviewView) refreshPromises.push(window.OverviewView.loadData ? window.OverviewView.loadData() : window.OverviewView.init());
    await Promise.all(refreshPromises);
}

let editorFields: EditorFields | null = null;

const editorServices: EditorServices = {
    attachment: {
        url: path => API.fileUrl(path), open: path => API.openFile(path),
        upload: async (file, signal) => {
            const data = new FormData();
            data.append('file', file);
            const response = await fetch('/api/upload', { method: 'POST', body: data, signal });
            return response.ok ? (await response.json()).path || null : null;
        },
        report: key => showInlineMessage(window.i18n.t('title_error'), window.i18n.t(key)),
    },
    rates: () => API.get('/api/config/exchange-rates'),
    recipientAccounts: id => API.get('/api/cross-profile/' + encodeURIComponent(id) + '/accounts'),
    t: key => window.i18n.t(key),
    pendingWarning: name => name ? window.i18n.tp('cross_profile_pending_warning', {name})
        : window.i18n.t('cross_profile_pending_warning_generic'),
    money: (amount, currency) => formatCurrency(amount, currency),
    savePreference: (key, enabled) => ProfileStorage.set(key, String(enabled)),
    baseCurrency: () => window.appBaseCurrency || 'EUR',
    labelKind: label => gatewayHint.labelKind(label),
};

export const operationForm = controllerMethods<FormState>()({
    categories: [] as Category[],
    accounts: [] as (NonNullable<Window['app']['accounts']>[number] & {currency?:string})[],
    descriptions: {} as DescriptionProps['history'],
    currentTxId: null as number | null,
    currentTxBase: null as Entry | null,
    _ghostMode: false,
    _ghostCsvId: null as string | null,
    _ghostConnId: null as number | null,
    _editorRevision: 0,

    editorServices,
    bindEditorFields: (fields: EditorFields | null) => { editorFields = fields; },

    async init() {
        await this.loadAccounts();
        await this.loadCategories();
        await this.loadDescriptions();
        await this.loadProjectBudgets();

        editorFields?.loadPreferences(ProfileStorage.get('form_keep_open') === 'true',
            ProfileStorage.get('form_clear_after_save') === 'true');
    },

    async loadProjectBudgets() {
        try {
            const all = await API.get<EnvelopeProps['budgets']>('/api/budgets/');
            editorFields?.setBudgets(all);
        } catch(e) { /* budgets endpoint not critical */ }
    },

    async open() {
        this._prepareEditorFields();
        this.currentTxId = null;
        this.currentTxBase = null;

        editorFields?.setDescription('');
        editorFields?.updateAmount('');
        editorFields?.setDates({operationDate: new Date().toISOString().split('T')[0], entryDate: new Date().toISOString().split('T')[0], reconciliationDate: ''});

        editorFields?.setAccounts({from: '', to: ''});

        editorFields?.setCheckSlip('');
        editorFields?.resetAttachments();
        editorFields?.setBudget('');

        await this.checkCrossProfileVisibility();

        this.applyConfigVisibility();

        this.updateInferredType();
        editorFields?.editCategory(false);

        // Always reload fresh data (accounts, categories, descriptions)
        await this.init();

        this.renderAccountsDropdowns(null, null);

        this.updateInferredType();
        this.updateCurrencySymbolUI();



        editorFields?.setOpen(true);


    },

    /** Achat lu sur une capture : remplit la saisie en cours, ou en ouvre une. Un compte déjà choisi est gardé. */
    async openFromPurchase(draft:PurchaseDraft) {
        if (!editorFields?.read().open || this.currentTxId || this._ghostMode) await this.open();
        const fields = editorFields?.read();
        this._purchase = draft;
        editorFields?.setDescription(draft.description);
        editorFields?.updateAmount(draft.amount ? draft.amount.toFixed(2) : '');
        editorFields?.setDates({operationDate: draft.date});
        editorFields?.setAccounts({from: fields?.from || String(draft.account ?? '')});
        this.updateInferredType();
        if (draft.category) editorFields?.setCategory(draft.category);
        if (fields?.attachmentsEnabled) this.keepCapture();
        editorFields?.setFilled(true);
    },

    /** Joint la capture lue à l'opération en cours de saisie, avec les documents déjà choisis. */
    keepCapture() {
        const capture = this._purchase?.capture;
        if (!capture) return;
        const paths = (editorFields?.read().attachments || '').split(',').filter(path => path && path !== capture);
        editorFields?.setAttachmentsEnabled(true);
        editorFields?.resetAttachments([...paths, capture].join(','));
    },

    updateCurrencySymbolUI() {
        let symbol = '€';
        if (window.app && window.app.profiles && window.app.activeProfileId) {
            const activeProf = window.app.profiles.find(p => p.id === window.app.activeProfileId);
            if (activeProf && activeProf.currency) {
                const curr = activeProf.currency.toUpperCase();
                if (curr === 'USD') symbol = '$';
                else if (curr === 'GBP') symbol = '£';
                else if (curr === 'JPY') symbol = '¥';
                else if (curr === 'CHF') symbol = 'CHF';
                else symbol = curr;
            }
        }
        editorFields?.updateSymbol(symbol);
    },

    async undoLastEntry() {
        const id = editorFields?.read().lastSavedId;
        if (!id) return;
        try {
            await API.del(`/api/transactions/${id}`);
            if (editorFields?.read().lastSavedId === id) editorFields.setLastSavedId(null);
            // PERF: Refresh sidebar and reload view data in parallel
            await refreshAfterDeletion();
            showToast(window.i18n.t('form_undo_done') || 'Last entry deleted', 'success');
        } catch(e) {
            showInlineMessage(window.i18n.t('title_error'), errorMessage(e));
        }
    },

    async deleteCurrentTx() {
        if (!this.currentTxId) return;
        const idToDelete = this.currentTxId;
        try {
            const res = await API.del<{action_id?:number}>(`/api/transactions/${idToDelete}`);
            this.close();
            await refreshAfterDeletion();
            // Même message que la suppression depuis la ligne : « Annuler » rétablit l'opération
            showUndoToast(window.i18n.t('form_tx_deleted') || 'Opération supprimée', res?.action_id, () => void refreshAfterDeletion());
        } catch(e) {
            showInlineMessage(window.i18n.t('title_error'), errorMessage(e));
        }
    },

    // Helper: fetch the most recently created transaction id for undo support
    async _getLastCreatedId() {
        try {
            const txs = await API.get<Entry[]>('/api/transactions/?limit=1&sort=desc');
            return (txs && txs.length > 0) ? txs[0].id : null;
        } catch(e) { return null; }
    },

    async openEdit(tx:Entry, options:{autopilotContext?:ReviewContext} = {}) {
        this._prepareEditorFields(tx);
        this.currentTxId = tx.id;
        this.currentTxBase = tx;
        const revision = this._editorRevision;
        let context = options.autopilotContext ?? null;

        // Auto-détection automatique si l'opération est issue ou liée à l'Auto-Pilote
        if (!context && tx?.id) {
            try {
                const decInfo = await API.get<Decision>(`/api/autopilot/transaction-decision/${tx.id}`);
                if (decInfo && decInfo.has_decision) {
                    context = {
                        decisionId: decInfo.decision_id,
                        batchId: decInfo.batch_id,
                        decisionType: decInfo.decision_type,
                        action: decInfo.action,
                        confidenceScore: decInfo.confidence_score,
                        inferredType: decInfo.inferred_type,
                        isReview: Boolean(decInfo.is_review)
                    };
                }
            } catch (e) {
                // Non-bloquant
            }
        }

        if (this._editorRevision !== revision) return;
        editorFields?.setDescription(String(tx.description ?? ''));
        editorFields?.updateAmount(String(tx.amount ?? ''));
        this.updateCurrencySymbolUI();
        editorFields?.setDates({operationDate: tx.date_operation, entryDate: tx.date_saisie || new Date().toISOString().split('T')[0], reconciliationDate: tx.reconciliation_date || ''});

        editorFields?.setDiscrepancy(!!window.BankSyncView?.pendingDiscrepancies?.[tx.id]);

        // is_salary flag (checkbox)
        editorFields?.setSalary(tx.is_salary === true);


        await this.init();
        if (this._editorRevision !== revision) return;

        this.renderAccountsDropdowns(tx.from_account_id, tx.to_account_id);


        editorFields?.setCheckSlip(tx.check_slip_number || '');
        editorFields?.resetAttachments(tx.attachments || '');

        if (tx.recurrence_id) {
            try {
                const templates = await API.get<{id:number;max_occurrences?:number|null}[]>('/api/recurrences/');
                if (this._editorRevision !== revision) return;
                const tpl = templates.find(t => t.id === tx.recurrence_id);
                if (tpl?.max_occurrences && this.currentTxBase === tx) {
                    editorFields?.changeSchedule({ limit: String(tpl.max_occurrences) });
                }
            } catch(e) { /* non-critical */ }
        }

        editorFields?.setOccurrence(!!tx.recurrence_id, tx.is_skipped === true);
        editorFields?.resetCurrency(tx.original_amount, tx.original_currency);

        this.applyConfigVisibility();
        this.updateInferredType();
        const reviewItem = window.AutopilotView?._reviewQueue?.find(item => item.id === tx.id);
        this._showBankDescription(tx, reviewItem?.bank_amount);
        editorFields?.editCategory(false);

        // This will update the type listbox and filter categories
        this.updateInferredType();

        if (tx.category) {
            editorFields?.setCategory(tx.category);
        }

        // Pre-fill project budget if assigned
        editorFields?.setBudget(String(tx.budget_id ?? ''));

        editorFields?.setReviewSource({id: tx.id, raw: tx.raw_description, type: tx.type}, context);

        editorFields?.setOpen(true, !!(tx.budget_id || tx.attachments || tx.recurrence_id));

    },

    // Edit modal "Dupliquer": reopen the form as a copy of the operation being edited
    duplicateCurrent() {
        const tx = this.currentTxBase;
        if (!tx) return;
        this.close();
        this.openDuplicate(tx);
    },

    async openDuplicate(tx:Entry) {
        this._prepareEditorFields();
        // Similar to openEdit but resets transaction ID and overrides operation dates to today
        this.currentTxId = null;
        this.currentTxBase = null;

        editorFields?.setDescription(String(tx.description ?? ''));
        editorFields?.updateAmount(String(tx.amount ?? ''));

        const todayStr = new Date().toISOString().split('T')[0];
        editorFields?.setDates({operationDate: todayStr, entryDate: todayStr, reconciliationDate: ''});

        // is_salary flag
        editorFields?.setSalary(tx.is_salary === true);

        // Duplicating disables recurrence copy to prevent duplicate schedules by accident

        await this.init();

        this.renderAccountsDropdowns(tx.from_account_id, tx.to_account_id);


        editorFields?.setCheckSlip('');
        editorFields?.resetAttachments();

        this.applyConfigVisibility();
        this.updateInferredType();
        editorFields?.editCategory(false);

        this.updateInferredType();

        if (tx.category) {
            editorFields?.setCategory(tx.category);
        }

        editorFields?.setBudget(String(tx.budget_id ?? ''));

        editorFields?.setOpen(true, !!(tx.budget_id || tx.attachments || tx.recurrence_id));
    },

    async openGhost(ghostTx:PendingOperation) {
        await this.open();
        this._ghostMode = true;
        this._ghostCsvId = ghostTx.csv_id || null;
        this._ghostConnId = ghostTx.connection_id || null;
        this._ghostRawDesc = ghostTx.raw_description || ghostTx.description || null;

        editorFields?.setDescription(ghostTx.description || '');
        const rawAmt = typeof ghostTx.raw_amount !== 'undefined' ? parseFloat(String(ghostTx.raw_amount)) : (parseFloat(String(ghostTx.amount)) || 0);
        const absAmt = Math.abs(parseFloat(String(ghostTx.amount)) || rawAmt || 0);
        editorFields?.updateAmount(absAmt ? absAmt.toFixed(2) : '');

        const opDate = ghostTx.date_operation ? String(ghostTx.date_operation).substring(0, 10) : new Date().toISOString().split('T')[0];
        editorFields?.setDates({operationDate: opDate});
        this._ghostIsComing = ghostTx.is_coming === true;
        editorFields?.setDates({reconciliationDate: this._ghostIsComing ? '' : new Date().toISOString().split('T')[0]});

        const accId = ghostTx.account_id ? String(ghostTx.account_id) : '';
        if (rawAmt < 0) {
            editorFields?.setAccounts({from: accId, to: ''});
        } else {
            editorFields?.setAccounts({from: '', to: accId});
        }

        this.updateInferredType();

        if (ghostTx.category) {
            editorFields?.setCategory(ghostTx.category);
        }

        this._showBankDescription(ghostTx);

        editorFields?.setGhost();
        editorFields?.setOpen(true);
    },

    close() {
        const purchase = this._purchase;
        this._purchase = null;
        this._editorRevision++;
        editorFields?.reset();
        editorFields?.setOpen(false);
        this.currentTxId = null;
        this.currentTxBase = null;
        this._ghostMode = false;
        this._ghostCsvId = null;
        this._ghostConnId = null;
        this._ghostRawDesc = null;
        this._ghostIsComing = false;
        purchase?.closed?.();

        // Reset delete pending state
    },


    applyConfigVisibility() {
        const cfg = window.app.config || {};

        editorFields?.setCheckSlipEnabled(cfg.enable_check_slips === 'true' || cfg.enable_check_slips === true);

        editorFields?.setAttachmentsEnabled(cfg.enable_attachments === 'true' || cfg.enable_attachments === true);
        editorFields?.setCategoryAiEnabled(cfg.enable_ai === 'true' || cfg.enable_ai === true);
    },

    async loadAccounts() {
        try {
            this.accounts = await API.get('/api/accounts/');
            this.renderAccountsDropdowns(null, null);
        } catch (e) {
            console.error('Failed to load accounts', e);
        }
    },

    renderAccountsDropdowns(currentFrom?:number | string | null, currentTo?:number | string | null) {
        editorFields?.setAccounts({
            accounts: this.accounts,
            closedSuffix: window.i18n.t('acc_closed_suffix') || ' (Fermé)',
            from: String(currentFrom ?? ''), to: String(currentTo ?? ''),
        });
    },

    _showBankDescription(tx:Pick<Entry,"description"|"raw_description">, bankAmount?:number | null) {
        if (tx.raw_description && tx.raw_description !== tx.description) {
            editorFields?.setOriginalDescription({
                description: tx.raw_description,
                bankAmount: bankAmount != null ? formatCurrency(bankAmount) : undefined,
                label: window.i18n.t('smart_label_orig_bank'),
                restore: window.i18n.t('smart_label_restore'),
            });
        }
    },

    applyDescriptionMatch(data:DescriptionProps['history'][string]) {
        editorFields?.setAccounts({from: String(data.from_account_id ?? ''), to: String(data.to_account_id ?? '')});
        this.updateInferredType();
        if (data.category) editorFields?.setCategory(data.category);
    },

    async loadDescriptions() {
        try {
            this.descriptions = await API.get('/api/transactions/descriptions');
            editorFields?.setDescriptionHistory(this.descriptions);
        } catch (e) {
            console.error('Échec du chargement des descriptions', e);
        }
    },

    async loadCategories() {
        try {
            this.categories = await API.get('/api/categories/');
            editorFields?.setCategories(this.categories);
        } catch (e) {
            console.error(e);
        }
    },

    updateInferredType() {
        const {from: fromAcc = '', to: toAcc = '', cross: isCrossProfile, recipient} = editorFields?.read() ?? {};
        const schedule = editorFields?.read().schedule ?? initialSchedule(undefined);
        const isRecurrent = schedule.enabled;
        const isLimited = occurrenceLimit(schedule.limit) !== null;
        const targetAcc = recipient?.account;

        const type = inferOperationType(fromAcc, isCrossProfile ? '' : toAcc, isCrossProfile ? targetAcc ?? '' : '', isRecurrent, isLimited);

        editorFields?.setType(type, window.app.getTypeLabel(type));

    },

    // ── Cross-profile transfer helpers ──────────────────────────────

    async checkCrossProfileVisibility() {
        try {
            const res = await API.get<{active_profile_id:string;profiles:Profile[]}>('/api/profiles/');
            editorFields?.setProfiles(res?.profiles?.filter(profile => profile.id !== res.active_profile_id) ?? []);
        } catch(e) {
            console.error('Échec chargement profils pour cross-profile', e);
        }
    },

    toggleCrossProfile(enabled = !editorFields?.read().cross) { editorFields?.setCross(enabled); },

    async checkPendingCrossTransfers() {
        if (window.app && window.app.loadNotifications) {
            await window.app.loadNotifications?.();
        }
    },

    async openPendingModal() {
        try {
            const request = Symbol();
            this._pendingTransferRequest = request;
            const items = await API.get<PendingTransfer[]>('/api/cross-profile/pending');
            if (this._pendingTransferRequest === request) editorFields?.setPendingTransfers(items || []);
        } catch(e) {
            console.error('Échec ouverture modale virements en attente', e);
        }
    },

    closePendingTransfers() {
        this._pendingTransferRequest = null;
        editorFields?.setPendingTransfers(null);
    },

    async validatePendingTransfer(linkId:string, action:string) {
        try {
            const res = await API.post<Saved>(`/api/cross-profile/validate/${linkId}`, { action });

            if (res && (res.status === 'accepted' || res.action === 'accept') && res.transaction_id) {
                const targetId = res.transaction_id;
                if (window.TimelineView) window.TimelineView._pendingHighlightTxId = targetId;
                if (window.AllOperationsView) window.AllOperationsView._pendingHighlightTxId = targetId;
                if (window.OverviewView) window.OverviewView._pendingHighlightTxId = targetId;
            }

            if (editorFields?.read().pendingTransfers) {
                await this.openPendingModal();
            }
            if (window.app) {
                if (window.app.loadNotifications) {
                    await window.app.loadNotifications?.();
                }
                if (window.BankSyncView && typeof window.BankSyncView.refreshActiveViews === 'function') {
                    await window.BankSyncView.refreshActiveViews();
                } else if (window.app.refreshSidebar) {
                    window.app.refreshSidebar();
                }
            }
            if (typeof showToast === 'function') {
                const toastMsg = action === 'accept'
                    ? (window.i18n.t('cross_profile_accepted_toast') || 'Virement accepté et ajouté')
                    : (window.i18n.t('cross_profile_rejected_toast') || 'Virement refusé');
                showToast(toastMsg, action === 'accept' ? 'success' : 'info');
            }
        } catch(e) {
            if (typeof showInlineMessage === 'function') {
                showInlineMessage('Erreur', errorMessage(e) || 'Impossible de valider le virement');
            }
        }
    },

    // La recherche de catégorie d'une opération précédente ne doit pas filtrer la suivante
    _prepareEditorFields(tx?:Entry) {
        this._purchase = null;
        this._editorRevision++;
        editorFields?.reset();
        const enabled = window.app.config?.enable_bimonthly;
        editorFields?.initializeSchedule(tx, enabled === true || enabled === 'true', !!tx?.reconciliation_date);
    },

    async createNewCategory() {
        const name = editorFields?.read().newCategoryName ?? '';
        const revision = this._editorRevision;
        const type = editorFields?.read().type ?? 'neutral';

        if (!name) return;
        if (!type || type === 'neutral') {
            showInlineMessage(window.i18n.t('title_info'), window.i18n.t('msg_select_accounts_first'));
            return;
        }

        try {
            const newCat = await API.post<Category>('/api/categories/', { name, type });
            await this.loadCategories();
            if (this._editorRevision !== revision) return;
            this.updateInferredType();
            editorFields?.setCategory(newCat.name);
            editorFields?.editCategory(false);
        } catch (e) {
            let isConflict = false;
            let msg = errorMessage(e) || '';
            try {
                const parsed = JSON.parse(errorMessage(e));
                msg = parsed.detail || errorMessage(e);
            } catch(err) {}

            if (msg.includes("already exists") || msg.includes("déjà")) {
                isConflict = true;
            }

            if (isConflict) {
                let suffix = ' (Variables)';
                if (type === 'expense_fixed') {
                    suffix = window.i18n.t('cat_suffix_fixed') || ' (Fixes)';
                } else if (type === 'income') {
                    suffix = window.i18n.t('cat_suffix_income') || ' (Recettes)';
                } else if (type === 'expense_var' || type === 'expense_variable') {
                    suffix = window.i18n.t('cat_suffix_variable') || ' (Variables)';
                }
                const suggestedName = `${name}${suffix}`;
                const suffixPromptMsg = window.i18n.tp('cat_conflict_suffix_prompt', { name: name, suggestedName: suggestedName });

                if (await showInlineConfirm(window.i18n.t('cat_conflict_title') || "Conflit de catégorie", plainMessage(suffixPromptMsg))) {
                    try {
                        const newCat = await API.post<Category>('/api/categories/', { name: suggestedName, type });
                        await this.loadCategories();
                        if (this._editorRevision !== revision) return;
                        this.updateInferredType();
                        editorFields?.setCategory(newCat.name);
                        editorFields?.editCategory(false);
                        return;
                    } catch(errSuffix) {
                        showInlineMessage(window.i18n.t('title_info'), window.i18n.t('msg_category_create_error') || "Erreur lors de la création de la catégorie.");
                        return;
                    }
                }

                // High priority: Option to convert/move existing category if user declined suffix
                const confirmMsg = window.i18n.tp('cat_conflict_confirm', { name: name });
                if (await showInlineConfirm(window.i18n.t('cat_conflict_title') || "Conflit de catégorie", plainMessage(confirmMsg))) {
                    try {
                        const newCat = await API.post<Category>('/api/categories/?force_move=true', { name, type });
                        await this.loadCategories();
                        if (this._editorRevision !== revision) return;
                        this.updateInferredType();
                        editorFields?.setCategory(newCat.name);
                        editorFields?.editCategory(false);
                        return;
                    } catch(err2) {
                        showInlineMessage(window.i18n.t('title_info'), window.i18n.t('cat_move_error') || "Erreur lors du déplacement de la catégorie.");
                        return;
                    }
                }
            } else {
                showInlineMessage(window.i18n.t('title_info'), window.i18n.t('msg_category_create_error'));
            }
        }
    },

    async autoCategorizeCurrent() {
        const desc = editorFields?.read().description ?? '';
        const amount = editorFields?.read().amount ?? '';
        const txType = editorFields?.read().type ?? 'neutral';
        if (!desc) {
            showInlineMessage(window.i18n.t('title_info'), window.i18n.t('msg_enter_desc_first'));
            return;
        }
        const revision = this._editorRevision;
        if (editorFields?.read().categoryBusy) return;
        editorFields?.setCategoryBusy(true);
        try {
            const data = await API.post<{category?:string}>('/api/chat/autocategorize', {
                description: desc,
                amount: parseFloat(amount) || null,
                tx_type: txType
            });
            if (this._editorRevision !== revision) return;
            const cat = data.category;
            if (cat) {
                // Try to select existing
                const match = editorFields?.categoryOptions().find(o => o.value.toLowerCase() === cat.toLowerCase());
                if (match) {
                    editorFields?.setCategory(match.value);
                } else {
                    editorFields?.setCategorySearch(cat);
                    editorFields?.editCategory(true, cat);
                }
            } else {
                showInlineMessage(window.i18n.t('title_info') || 'Information', 'Aucune catégorie compatible suggérée par l\'IA pour cette opération.');
            }
        } catch(e) {
            let errorMsg = errorMessage(e);
            try {
                const parsed = JSON.parse(errorMessage(e));
                errorMsg = parsed.detail || errorMessage(e);
            } catch(err) {}
            showInlineMessage(window.i18n.t('title_info'), window.i18n.tp('msg_autocategorize_error', {error: errorMsg}));
        } finally {
            if (this._editorRevision === revision) editorFields?.setCategoryBusy(false);
        }
    },

    async save() {
        const desc = editorFields?.read().description ?? '';
        const amount = parseFloat(editorFields?.read().amount ?? '') || 0;
        const dateOp = editorFields?.read().operationDate || '';
        const reconDate = editorFields?.read().reconciliationDate || '';

        const type = editorFields?.read().type ?? 'neutral';
        const category = editorFields?.read().category ?? '';

        const fromAcc = editorFields?.read().from ?? '';
        const toAcc = editorFields?.read().to ?? '';

        const schedule = editorFields?.read().schedule ?? initialSchedule(undefined);
        const isRecurrent = schedule.enabled;

        if (!desc || !dateOp) return await showInlineMessage(window.i18n.t('title_info'), window.i18n.t('msg_desc_date_required'));

        this.pendingSaveData = {
            date_operation: dateOp,
            description: desc,
            amount: amount,
            type: type,
            category: category || null,
            reconciliation_date: reconDate || null,
            from_account_id: fromAcc ? parseInt(fromAcc) : null,
            to_account_id: toAcc ? parseInt(toAcc) : null,
            check_slip_number: editorFields?.read().checkSlip || null,
            attachments: editorFields?.read().attachments || null,
            budget_id: Number(editorFields?.read().budget) || null,
            is_salary: type === 'income' && this.currentTxId ? !!editorFields?.read().salary : null,
            is_skipped: editorFields?.read().skipped === true,
            original_amount: null,
            original_currency: null,
            ...editorFields?.originalValues(),
        };

        // Phase 9: Inject org user audit fields
        if (window.app && window.app.currentUser) {
            if (this.currentTxId) {
                this.pendingSaveData.modified_by = window.app.currentUser;
            } else {
                this.pendingSaveData.created_by = window.app.currentUser;
            }
        }

        this._newRecurrence = null;
        if (this.currentTxId) {
            // Edit Mode
            if (isRecurrent && !schedule.locked) {
                // Opération existante rendue récurrente : la série est créée après l'enregistrement
                this._newRecurrence = {
                    frequency: schedule.frequency,
                    max_occurrences: occurrenceLimit(schedule.limit),
                    type: type
                };
                this.executeSave(false);
            } else if (isRecurrent || (this.currentTxBase && this.currentTxBase.recurrence_id)) {
                editorFields?.setPropagation(true);
            } else {
                this.executeSave(false);
            }
        } else {
            // Create Mode
            Object.assign(this.pendingSaveData, recurrenceFields(schedule, dateOp));
            this.executeSave(false);
        }
    },

    /** Crée la série à partir de l'opération modifiée, quand l'utilisateur vient d'activer « Opération récurrente ». */
    async _createRecurrenceFromEdit() {
        const req = this._newRecurrence;
        this._newRecurrence = null;
        if (!req || !this.currentTxId) return;
        await API.post(`/api/recurrences/from-transaction/${this.currentTxId}`, req);
    },

    choosePropagation(choice: Propagation) {
        editorFields?.setPropagation(false);
        if (choice !== 'cancel') return this.executeSave(choice === 'future', {newSeries: choice === 'new-series'});
    },

    editSeries(id:number) {
        this.close();
        window.RecurrenceView?.openEditModal?.(id);
    },

    async locateSeries(id:number) {
        this.close();
        await window.app.loadView('recurrences');
        if (window.app.currentView === 'recurrences') window.RecurrenceView?.scrollToAndHighlightTemplate?.(id);
    },

    async executeSave(propagate:boolean, { newSeries = false } = {}) {
        if (!editorFields || editorFields.read().saving) return;
        const revision = this._editorRevision;
        editorFields.setSaving(true);
        const {schedule} = editorFields.read();
            try {
                let actionId = null;

                const apCtx = editorFields?.read().reviewContext;
                if (apCtx) {
                    const learnRule = editorFields?.read().learnRule ?? true;

                    if (apCtx.isReview && apCtx.txId) {
                        const targetForecastId = apCtx.targetForecastId || null;
                        await API.post(`/api/autopilot/review/${apCtx.txId}/update`, {
                            description: this.pendingSaveData.description,
                            category: this.pendingSaveData.category,
                            amount: this.pendingSaveData.amount,
                            target_forecast_id: targetForecastId,
                            learn_rule: learnRule
                        });
                        showToast(window.i18n ? (window.i18n.t('autopilot_review_updated') || 'Opération corrigée avec succès') : 'Opération corrigée avec succès', 'success');
                    } else if (apCtx.decisionId) {
                        await API.post(`/api/autopilot/decisions/${apCtx.decisionId}/override`, {
                            new_description: this.pendingSaveData.description,
                            new_category: this.pendingSaveData.category,
                            new_amount: this.pendingSaveData.amount,
                            new_from_account_id: this.pendingSaveData.from_account_id,
                            new_to_account_id: this.pendingSaveData.to_account_id,
                            new_date_operation: this.pendingSaveData.date_operation,
                            new_reconciliation_date: this.pendingSaveData.reconciliation_date,
                            learn_rule: learnRule
                        });
                        showToast(window.i18n ? (window.i18n.t('autopilot_override_success') || 'Opération mise à jour et règle apprise') : 'Opération mise à jour et règle apprise', 'success');
                    } else if (this.currentTxId) {
                        await API.put(`/api/transactions/${this.currentTxId}`, this.pendingSaveData);
                        if (learnRule && this.pendingSaveData.description && this.pendingSaveData.category) {
                            try {
                                const rawDesc = this.currentTxBase?.raw_description || this.pendingSaveData.description;
                                await API.post('/api/config/smart-labels', {
                                    raw_pattern: rawDesc,
                                    clean_description: this.pendingSaveData.description,
                                    category: this.pendingSaveData.category,
                                    is_manual: true
                                });
                            } catch(e) {}
                        }
                        showToast(window.i18n ? (window.i18n.t('autopilot_override_success') || 'Opération mise à jour et règle apprise') : 'Opération mise à jour et règle apprise', 'success');
                    }
                    if (newSeries && this.currentTxId) {
                        await API.post(`/api/transactions/${this.currentTxId}/new-series`, {});
                    }
                    await this._createRecurrenceFromEdit();

                    this.close();
                    window.dispatchEvent(new CustomEvent('autopilot_updated'));
                    window.dispatchEvent(new CustomEvent('transactions_updated'));
                    if (window.AutopilotView && typeof window.AutopilotView.refresh === 'function') {
                        await window.AutopilotView.refresh();
                    }
                    if (window.app && typeof window.app.updateAutopilotBadge === 'function') {
                        window.app.updateAutopilotBadge();
                    }
                    if (window.app && window.app.currentView === 'dashboard' && window.TimelineView?.loadData) {
                        window.TimelineView.loadData();
                    }
                    if (window.app && window.app.currentView === 'all_operations' && window.AllOperationsView?.loadData) {
                        window.AllOperationsView.loadData();
                    }
                    if (window.app && window.app.currentView === 'overview' && window.OverviewView?.loadData) {
                        window.OverviewView.loadData();
                    }
                    return;
                }

                if (this._ghostMode === true) {
                // GHOST TRANSACTION COMMIT
                const ghostAccId = this.pendingSaveData.from_account_id || this.pendingSaveData.to_account_id;
                const isIncome = this.pendingSaveData.type === 'income';
                const ghostPayload = {
                    connection_id: this._ghostConnId || 0,
                    user_name: window.app?.currentUser || null,
                    lang: window.i18n?.currentLang || 'fr',
                    transaction: {
                        csv_id: this._ghostCsvId,
                        description: this.pendingSaveData.description,
                        raw_description: this._ghostRawDesc || this.pendingSaveData.description,
                        amount: this.pendingSaveData.amount,
                        raw_amount: isIncome ? this.pendingSaveData.amount : -this.pendingSaveData.amount,
                        date_operation: this.pendingSaveData.date_operation,
                        category: this.pendingSaveData.category || null,
                        account_id: ghostAccId,
                        is_reconciled: false,
                        is_coming: this._ghostIsComing || false,
                        reconciliation_date: this.pendingSaveData.reconciliation_date || null
                    }
                };
                const res = await API.post<{result?:{created_ids?:number[];transactions?:{id:number}[]}}>('/api/bank-sync/commit-ghost', ghostPayload);
                const createdTxId = res?.result?.created_ids?.[0] || res?.result?.transactions?.[0]?.id;
                if (createdTxId) {
                    if (window.TimelineView) window.TimelineView._pendingHighlightTxId = createdTxId;
                    if (window.AllOperationsView) window.AllOperationsView._pendingHighlightTxId = createdTxId;
                    if (window.OverviewView) window.OverviewView._pendingHighlightTxId = createdTxId;
                }
                if (window.BankSyncView && window.BankSyncView.ghostTransactions) {
                    window.BankSyncView.ghostTransactions = window.BankSyncView.ghostTransactions.filter(g => g.csv_id !== this._ghostCsvId);
                }
                this._ghostMode = false;
                this._ghostCsvId = null;
                this._ghostConnId = null;
                this.close();
                if (window.BankSyncView && typeof window.BankSyncView.refreshActiveViews === 'function') {
                    await window.BankSyncView.refreshActiveViews();
                }
                if (typeof showToast === 'function') {
                    showToast(window.i18n ? window.i18n.t('ghost_validated') || 'Opération validée' : 'Opération validée', 'success');
                }
                return;
            }

            if (this.currentTxId) {
                // UPDATE
                const res = await API.put<Saved>(`/api/transactions/${this.currentTxId}?propagate=${propagate}${newSeries ? '&new_series=true' : ''}`, this.pendingSaveData);
                actionId = res.action_id;
                await this._createRecurrenceFromEdit();


                // If propagating and recurrence limit changed, update template and regenerate
                if (propagate && this.currentTxBase && this.currentTxBase.recurrence_id) {
                    const newLimit = occurrenceLimit(schedule.limit);
                    if (newLimit !== null) {
                        // Update template max_occurrences via PATCH-like PUT
                        const templates = await API.get<{id:number;max_occurrences?:number|null}[]>('/api/recurrences/');
                        const tpl = templates.find(t => t.id === this.currentTxBase?.recurrence_id);
                        if (tpl && tpl.max_occurrences !== newLimit) {
                            tpl.max_occurrences = newLimit;
                            await API.put(`/api/recurrences/${tpl.id}`, tpl);
                            await API.post(`/api/recurrences/generate_to_end_of_year?template_id=${tpl.id}`, {});
                        }
                    }
                }
            } else if (editorFields?.read().cross) {
                // CROSS-PROFILE TRANSFER CREATE
                const targetProfId = editorFields.read().recipient?.profile;
                const targetAccId = parseInt(editorFields.read().recipient?.account ?? '');
                const sourceAccId = this.pendingSaveData.from_account_id;

                if (!sourceAccId) {
                    return await showInlineMessage(window.i18n.t('title_info'), "Veuillez sélectionner un compte source (Depuis).");
                }
                if (!targetProfId || !targetAccId || isNaN(targetAccId)) {
                    return await showInlineMessage(window.i18n.t('title_info'), "Veuillez sélectionner le profil et compte destinataires.");
                }

                const payload = {
                    target_profile_id: targetProfId,
                    target_account_id: targetAccId,
                    source_account_id: sourceAccId,
                    amount: this.pendingSaveData.amount,
                    date_operation: this.pendingSaveData.date_operation,
                    description: this.pendingSaveData.description,
                    category: this.pendingSaveData.category || null,
                    created_by: this.pendingSaveData.created_by || null
                };

                const newTx = await API.post<Saved>('/api/cross-profile/transfer', payload);
                actionId = newTx.action_id;
                this._recentlyCreatedId = (newTx && newTx.id) ? newTx.id : null;
            } else {
                if (schedule.enabled) {
                    const tplData = {
                        description: this.pendingSaveData.description,
                        amount: this.pendingSaveData.amount,
                        type: this.pendingSaveData.type,
                        category: this.pendingSaveData.category,
                        frequency: this.pendingSaveData.frequency,
                        day_of_month: this.pendingSaveData.day_of_month,
                        max_occurrences: this.pendingSaveData.max_occurrences,
                        from_account_id: this.pendingSaveData.from_account_id,
                        to_account_id: this.pendingSaveData.to_account_id
                    };

                    let createdTxId = null;
                    const newTpl = await API.post<Saved>('/api/recurrences/', tplData);

                    const txData = { ...this.pendingSaveData, date_saisie: new Date().toISOString().split('T')[0] };
                    delete txData.frequency; delete txData.day_of_month;
                    txData.recurrence_id = newTpl.id;

                    const newTx = await API.post<Saved>('/api/transactions/', txData);
                    actionId = newTx.action_id;
                    if (newTx && newTx.id) createdTxId = newTx.id;
                    await API.post(`/api/recurrences/generate_to_end_of_year?template_id=${newTpl.id}`, {});

                    this._recentlyCreatedId = createdTxId;
                } else {
                    const txData = { ...this.pendingSaveData, date_saisie: new Date().toISOString().split('T')[0] };
                    const newTx = await API.post<Saved>('/api/transactions/', txData);
                    actionId = newTx.action_id;
                    this._recentlyCreatedId = (newTx && newTx.id) ? newTx.id : null;
                }
            }


            // Determine if we should keep modal open
            const isCreate = !this.currentTxId;
            const savedRes = isCreate ? this._recentlyCreatedId : null;

            if (savedRes && this._purchase) {
                this._purchase.created?.(savedRes);
                this._purchase = {...this._purchase, created: undefined};
                editorFields?.setFilled(false);
            }

            const highlightId = this.currentTxId || savedRes;
            if (highlightId) {
                if (window.TimelineView) window.TimelineView._pendingHighlightTxId = highlightId;
                if (window.AllOperationsView) window.AllOperationsView._pendingHighlightTxId = highlightId;
                if (window.OverviewView) window.OverviewView._pendingHighlightTxId = highlightId;
            }

            if (editorFields?.read().keepOpen) {
                editorFields.setSaved(true);
                if (isCreate) {
                    editorFields.setLastSavedId(savedRes ?? null);
                    // Vider les champs si l'option est activée
                    if (editorFields.read().clearAfterSave) {
                        editorFields?.setDescription('');
                        editorFields?.updateAmount('');
                        editorFields?.setCategory('');
                        editorFields?.setCheckSlip('');
                        editorFields?.resetCurrency();
                        editorFields?.resetAttachments();
                        editorFields?.setBudget('');
                    }
                }
            } else {
                this.close();
            }

            // Show Undo Toast
            const toastMsg = this.currentTxId
                ? (window.i18n.t('toast_tx_updated') || 'Transaction mise à jour')
                : (window.i18n.t('toast_tx_created') || 'Transaction enregistrée');
            showUndoToast(toastMsg, actionId);

            // Reload descriptions on save
            this.loadDescriptions();

            // PERF: Refresh en arrière-plan, non-bloquant — le toast et la fermeture du modal
            // sont déjà affichés, l'utilisateur perçoit 0ms de délai
            const refreshPromises = [
                window.app.refreshSidebar(),
                window.app.refreshActiveView ? window.app.refreshActiveView({ highlightTxId: highlightId }) : Promise.resolve()
            ];
            Promise.all(refreshPromises).catch(e => console.error('[Form] Erreur refresh arrière-plan:', e));
            window.dispatchEvent(new CustomEvent('transactions_updated'));


        } catch (e) {
            console.error(e);
            showInlineMessage(window.i18n.t('title_info'), window.i18n.t('msg_save_error_generic'));
        } finally {
            if (revision === this._editorRevision) editorFields?.setSaving(false);
        }
    },

    // Sort l'opération pointée de sa série ; « Annuler » du message la remet dedans
    async detachFromRecurrence() {
        const tx = this.currentTxBase;
        if (!tx || !tx.recurrence_id) return;
        try {
            const res = await API.post<Saved>(`/api/recurrences/transactions/${tx.id}/detach`);
            const msg = (window.i18n.t('form_detach_recurrence_done') || 'Opération retirée de la série « {name} »').replace('{name}', res.template_description || '');
            this.close();
            showUndoToast(msg, res.action_id);
            Promise.all([
                window.app.refreshSidebar(),
                window.app.refreshActiveView ? window.app.refreshActiveView({ highlightTxId: tx.id }) : Promise.resolve()
            ]).catch(e => console.error('[Form] Erreur refresh arrière-plan:', e));
            window.dispatchEvent(new CustomEvent('transactions_updated'));
        } catch (e) {
            showInlineMessage(window.i18n.t('title_error'), errorMessage(e));
        }
    },

    toggleForeignCurrency() { return editorFields?.toggleCurrency(); },

    // L'ancien point d'entrée du bouton relit désormais la table locale.
    fetchRateOnline() { return editorFields?.refreshRate(); },

    onCustomRateInput(value = editorFields?.read().rateInput ?? '') { editorFields?.setRateInput(value); },

    convertForeignAmount(updateRate = false) {
        if (updateRate) return editorFields?.refreshRate();
        const value = editorFields?.read().originalAmount;
        if (value !== undefined) editorFields?.setOriginalAmount(value);
    },

    // ── GESTION CONTEXTUELLE AUTO-PILOTE & LIAISON D'OPÉRATIONS ────────
    currentLinkSource() {
        return {
            description: editorFields?.read().description || this.currentTxBase?.description || 'Écriture courante',
            amount: editorFields?.read().amount || this.currentTxBase?.amount || 0,
        };
    },

    async findLinkCandidates(query:string) {
        const sourceTxId=editorFields?.read().reviewContext?.txId || this.currentTxId;
        const fromAccount=editorFields?.read().from || this.currentTxBase?.from_account_id;
        const params=new URLSearchParams();
        if(!sourceTxId) {
            params.set('limit','100');params.set('unreconciled_only','true');params.set('order','asc');
            if(fromAccount) params.set('account_id',String(fromAccount));
        }
        if(query) params.set('search',query);
        const path=sourceTxId ? '/api/autopilot/link-candidates/'+sourceTxId : '/api/transactions/';
        const rows=await API.get<Entry[]>(path+(params.size?'?'+params:'')) || [];
        return sourceTxId ? rows : rows.filter(tx=>!tx.is_skipped);
    },

    async submitLink(targetId:number,forecastAmount:number,adjustAmount:boolean) {
        const learnRule = editorFields?.read().learnRule ?? true;
        const currentAmt = parseFloat(editorFields?.read().amount ?? '');

        try {
            const context = editorFields?.read().reviewContext;
            const decision=context?.decisionId;
            const review=(context?.isReview && context.txId) || this.currentTxId;
            if(!decision && !review) throw new Error('Opération source introuvable.');
            const path=decision ? '/api/autopilot/decisions/'+decision : '/api/autopilot/review/'+review;
            const res=await API.post<Saved>(path+'/link',{
                target_forecast_id:targetId, adjust_amount:adjustAmount, learn_rule:learnRule,
                amount:adjustAmount ? (isNaN(currentAmt)?null:currentAmt) : forecastAmount,
            });

            const successMsg = res?.message || (window.i18n ? window.i18n.t('autopilot_toast_link_success') : 'Opération liée avec succès');
            showToast(successMsg, 'success');
            this.close();

            window.dispatchEvent(new CustomEvent('autopilot_updated'));
            window.dispatchEvent(new CustomEvent('transactions_updated'));

            if (window.AutopilotView && typeof window.AutopilotView.refresh === 'function') {
                await window.AutopilotView.refresh();
            }
            if (window.app && typeof window.app.updateAutopilotBadge === 'function') {
                window.app.updateAutopilotBadge();
            }
            if (window.app && window.app.currentView === 'dashboard' && window.TimelineView?.loadData) {
                window.TimelineView.loadData();
            }
            if (window.app && window.app.currentView === 'all_operations' && window.AllOperationsView?.loadData) {
                window.AllOperationsView.loadData();
            }
            if (window.app && window.app.currentView === 'overview' && window.OverviewView?.loadData) {
                window.OverviewView.loadData();
            }
        } catch (e) {
            showToast(errorMessage(e) || (window.i18n ? window.i18n.t('autopilot_toast_link_error') : 'Erreur lors de la liaison'), 'error');
        }
    }
});
