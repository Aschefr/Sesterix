import {chooseAttachmentFolder} from './AttachmentFolder';
import {uploadAttachments} from './attachments';
import {importDialogState} from './importDialogState';
import {categoryPicker} from '../categories/categoryPicker';
import {errorMessage} from '../banking/vault';

import { colon } from '../locale/punctuation';
export interface ImportRow {
    csv_id?: string;
    date_operation?: string;
    date?: string;
    description?: string;
    raw_description?: string;
    db_description?: string | null;
    amount: string | number;
    category?: string | null;
    is_reconciled?: boolean;
    already_reconciled?: boolean;
    matched_db_id?: string | number | null;
    attachments?: string | null;
    check_slip_number?: string | null;
}

interface ImportAlerts {
    all_duplicate?: boolean;
    is_old_file?: boolean;
    has_gap?: boolean;
    is_old_compared_to_today?: boolean;
    latest_import_date?: string;
    latest_db_date?: string;
    oldest_import_date?: string;
}

interface ImportResult {
    detail?: string;
    transactions?: ImportRow[];
    accounts?: unknown[];
    alerts?: ImportAlerts;
    _csvAlerts?: ImportAlerts;
    _fileBalance?: number | null;
    file_balance?: number | null;
    _autopilot_summary?: {status: string; total: number; pending: number; auto_reconciled: number; auto_committed: number; auto_close_sas?: boolean};
}

function analysisRequest(file: File, section: string | null) {
    const formData = new FormData();
    formData.append('file', file);
    const accountId = importDialogState.read().accountId;
    if (accountId) formData.append('account_id', accountId);
    if (section) formData.append('section_title', section);
    return {formData, accountId};
}

export const importWizard = {
    selectedFile: null as File | null,
    importingFile: false,
    targetAccountId: null as number | null,
    _pendingAIResult: null as ImportResult | null,
    _pendingAIAccountId: null as string | null | undefined,
    _aiAbortController: null as AbortController | null,
    _aiAborted: false,
    _aiDismissed: false,
    _bgTimer: undefined as number | undefined,
    detectedSections: [] as string[],
    recommendedSection: null as string | null,
    sectionConfidence: 100,
    currentFilter: 'all',
    _lastAnalyzedAccountId: undefined as string | null | undefined,
    fileBalance: null as number | null,
    descriptions: {} as Record<string,{category?: string}>,

    async loadDescriptions() {
        try {
            this.descriptions = await API.get('/api/transactions/descriptions');
            importDialogState.update({descriptions:Object.keys(this.descriptions)});
        } catch (e) {
            console.error('Échec du chargement des libellés', e);
        }
    },

    onDescriptionInput(input: HTMLInputElement) {
        const desc = input.value;
        if (this.descriptions && this.descriptions[desc]) {
            const data = this.descriptions[desc];
            if (data.category) {
                const tr = input.closest('tr');
                if (tr) {
                    const catSelect = tr.querySelector<HTMLInputElement>('.import-cat');
                    if (catSelect) {
                        categoryPicker.setValue(catSelect.id, data.category);
                    }
                }
            }
        }
    },

    open(targetAccountId: number | string | null = null) {
        if (this.importingFile) return;
        if (this._pendingAIResult) {
            void this._openWithPendingAI().catch(error=>{
                console.error('[ImportWizard] Échec de la réouverture du résultat IA',error);
                this.showImportError('ai',errorMessage(error));
                importDialogState.update({open:true});
            });
            return;
        }
        // If AI analysis is in progress, re-open modal with loading view
        if (this._aiAbortController && !this._aiAborted) {
            this._aiDismissed = false;
            importDialogState.update({open:true});
            return;
        }
        this.targetAccountId = targetAccountId ? parseInt(String(targetAccountId), 10) : null;
        importDialogState.openFilePicker();
    },

    // ── Adaptateur CSV → previewData → Cockpit Unifié ──────────────────
    openReviewFromCSV(result: ImportResult, accountId?: string | null):void|Promise<void> {
        // Jalon 3.9 & 5.5 : Si l'Auto-Pilote / Automatismes a traité 100% des opérations (pending === 0)
        const autoSummary = result._autopilot_summary;
        const shouldAutoClose = autoSummary?.auto_close_sas ?? (window.app?.config?.auto_close_empty_import_sas === 'true');
        if (autoSummary && autoSummary.status === 'completed' && autoSummary.pending === 0 && autoSummary.total > 0 && shouldAutoClose) {
            // Fermer le pré-wizard d'import sans ouvrir de modale de revue vide
            importDialogState.update({open:false});

            // Toast informatif bilingue avec bilan chiffré
            const rawToast = window.i18n?.t('autopilot_import_complete_toast') || '🎉 Importation terminée : {total} opérations importées et traitées avec succès ({reconciled} rapprochées, {committed} enregistrées).';
            const toastMsg = rawToast
                .replace('{total}', String(autoSummary.total))
                .replace('{reconciled}', String(autoSummary.auto_reconciled))
                .replace('{committed}', String(autoSummary.auto_committed));

            if (typeof showToast === 'function') {
                showToast(toastMsg, 'success', 5000);
            }

            // Rafraîchir immédiatement les vues actives pour refléter soldes et écritures
            if (window.BankSyncView && typeof window.BankSyncView.refreshActiveViews === 'function') {
                window.BankSyncView.refreshActiveViews();
            } else if (window.app && typeof window.app.loadView === 'function') {
                window.app.loadView(window.app.currentView || 'operations');
            }
            return;
        }

        let previewData;
        if (result.accounts && Array.isArray(result.accounts)) {
            // Nouveau format multi-comptes direct depuis /import_to_pending
            previewData = {
                _source: 'csv_import',
                _csvAlerts: result._csvAlerts || {},
                _fileBalance: result._fileBalance ?? null,
                accounts: result.accounts
            };
        } else {
            // Ancien format mono-compte (fallback / AI import)
            const txs = result.transactions || [];
            const acc = (window.app?.accounts || []).find(a => a.id === Number(accountId));
            const accName = acc ? acc.name : 'Compte';

            // Transformer chaque ligne CSV en format cockpit
            const cockpitTxs = txs.map((tx, i) => {
                const rawAmt = parseFloat(String(tx.amount || 0));
                return {
                    csv_id: tx.csv_id || `csv_import_${i}`,
                    date_operation: tx.date_operation || tx.date || null,
                    description: tx.description || 'Opération importée',
                    raw_description: tx.raw_description || tx.db_description || tx.description || '',
                    db_description: tx.db_description || null,
                    amount: Math.abs(rawAmt),
                    raw_amount: rawAmt,
                    category: tx.category || null,
                    is_reconciled: !!tx.is_reconciled,
                    already_reconciled: !!tx.already_reconciled,
                    matched_db_id: tx.matched_db_id || null,
                    is_coming: false,
                    attachments: tx.attachments || null,
                    check_slip_number: tx.check_slip_number || null,
                    smart_suggested: false
                };
            });

            previewData = {
                _source: 'csv_import',
                _csvAlerts: result.alerts || {},
                _fileBalance: result.file_balance ?? null,
                accounts: [{
                    account_id: accountId ? parseInt(accountId) : null,
                    account_name: accName,
                    transactions: cockpitTxs,
                    bank_balance: null,
                    local_reconciled_balance: null
                }]
            };
        }

        // Fermer le pré-wizard d'import
        importDialogState.update({open:false});

        // Rafraîchir immédiatement le sas d'attente pour que les opérations fantômes s'affichent
        if (window.BankSyncView && window.BankSyncView.loadPendingSync) {
            window.BankSyncView.loadPendingSync(true);
        }

        // Ouvrir le cockpit unifié avec le preview multi-comptes
        return window.BankSyncView?.openReviewModal?.('csv_import', previewData);
    },

    async onFileSelected(event: Event) {
        if (!(event.target instanceof HTMLInputElement)) return;
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) await this.selectFile(file);
    },

    async selectFile(file: File) {
        if (this.importingFile) return;
        this.selectedFile = file;

        // Réinitialiser les états et masquer les sous-composants préliminaires
        this.fileBalance = null;
        importDialogState.update({preview:false,rows:null,analysis:false,attachments:false,showAccount:false,showSections:false,accountId:'',
            warnings:[],summary:null,balance:null,accountChanged:false});

        // Afficher l'indicateur d'analyse
        this.showImportLoading('direct');
        importDialogState.update({open:true});

        // Ingestion directe multi-comptes dans le Sas d'attente
        const formData = new FormData();
        formData.append("file", file);
        if (this.targetAccountId) {
            formData.append("account_id", String(this.targetAccountId));
            this.targetAccountId = null;
        }

        this.importingFile = true;
        try {
            const res = await fetch('/api/csv/import_to_pending', {
                method: 'POST',
                body: formData
            });
            const result: ImportResult = await res.json();
            if (res.ok) {
                this.fileBalance = result._fileBalance ?? result.file_balance ?? null;
                // Ouvrir immédiatement le cockpit unifié avec tous les comptes et rapprochements
                await this.openReviewFromCSV(result);
            } else {
                importDialogState.update({showAccount:true});
                this.showImportError('direct', result.detail);
            }
        } catch (e) {
            console.error('[ImportWizard] Erreur import_to_pending:', e);
            importDialogState.update({showAccount:true});
            this.showImportError('direct', window.i18n ? window.i18n.t('msg_network_error') : 'Erreur de communication réseau');
        } finally {
            this.importingFile = false;
        }
    },

    showImportLoading(mode: 'ai' | 'direct') {
        importDialogState.update({feedback:{state:'loading',mode},loading:true,canHide:mode==='ai'});
    },

    showImportError(mode: 'ai' | 'direct', detail?: string) {
        const canRetryWithAI=mode==='direct' && window.app?.config.enable_ai==='true';
        importDialogState.update({feedback:{state:'error',mode,detail,canRetryWithAI},analysis:true,loading:false,canHide:false});
    },

    async analyzeHeuristic() {
        if (!this.selectedFile || this.importingFile || this._aiAbortController) return;

        const {formData, accountId} = analysisRequest(this.selectedFile, this.detectedSections.length > 1 ? this.recommendedSection : null);

        this.showImportLoading('direct');

        this.importingFile = true;
        try {
            const res = await fetch('/api/csv/import_to_pending', {
                method: 'POST',
                body: formData
            });
            const result: ImportResult = await res.json();
            if (res.ok) {
                this.fileBalance = result._fileBalance ?? result.file_balance ?? null;
                // Déléguer au cockpit unifié
                await this.openReviewFromCSV(result, accountId);
            } else {
                this.showImportError('direct', result.detail);
            }
        } catch (e) {
            console.error(e);
            this.showImportError('direct', window.i18n.t('msg_network_error'));
        } finally {
            this.importingFile = false;
        }
    },

    async analyzeAI() {
        if (!this.selectedFile || this.importingFile) return;

        const {formData, accountId} = analysisRequest(this.selectedFile, this.detectedSections.length > 1 ? this.recommendedSection : null);

        this.showImportLoading('ai');
        this._aiDismissed = false;
        this._aiAborted = false;
        this._aiAbortController?.abort();
        clearTimeout(this._bgTimer);
        const controller = new AbortController();
        this._aiAbortController = controller;
        this._setImportBtnState('working');

        // Auto-hide modal after 5s if still open
        this._bgTimer = window.setTimeout(() => {
            if (importDialogState.read().open && !this._aiAborted) {
                this.hideImportModal();
            }
        }, 5000);

        try {
            const res = await fetch('/api/ai/import_csv', {
                method: 'POST',
                body: formData,
                signal: controller.signal
            });
            const result: ImportResult = await res.json();

            if (controller.signal.aborted) return;
            if (res.ok) {
                if (this._aiDismissed) {
                    this._pendingAIResult = result;
                    this._pendingAIAccountId = accountId;
                    this._setImportBtnState('ready');
                    showToast(window.i18n.t('msg_ai_ready'), 'success', 8000);
                    if (window.BankSyncView && window.BankSyncView.loadPendingSync) {
                        window.BankSyncView.loadPendingSync(true);
                    }
                } else {
                    this._setImportBtnState('idle');
                    this.fileBalance = result.file_balance ?? null;
                    // Déléguer au cockpit unifié
                    await this.openReviewFromCSV(result, accountId);
                }
            } else {
                this._setImportBtnState('idle');
                if (this._aiDismissed) {
                    showToast(window.i18n.t('msg_ai_error_title') + colon() + (result.detail || ''), 'error', 6000);
                } else {
                    this.showImportError('ai', result.detail);
                }
            }
        } catch (e) {
            if (controller.signal.aborted || (e instanceof Error && e.name === 'AbortError')) {
                // User cancelled — no action needed
                return;
            }
            console.error(e);
            this._setImportBtnState('idle');
            if (this._aiDismissed) {
                showToast(window.i18n.t('msg_ai_error_title'), 'error', 5000);
            } else {
                this.showImportError('ai', window.i18n.t('msg_ai_network_error'));
            }
        } finally {
            if (this._aiAbortController === controller) {
                clearTimeout(this._bgTimer);
                this._aiAbortController = null;
                importDialogState.update({canHide:false,loading:false});
            }
        }
    },

    cancelAI() {
        clearTimeout(this._bgTimer);
        if (this._aiAbortController) {
            this._aiAborted = true;
            this._aiAbortController.abort();
            this._aiAbortController = null;
        }
        this._setImportBtnState('idle');
        this._pendingAIResult = null;
        this._pendingAIAccountId = null;
        importDialogState.update({open:false,canHide:false,loading:false});
    },

    hideImportModal() {
        this._aiDismissed = true;
        importDialogState.update({open:false});
        if (!this._aiAborted) {
            showToast(window.i18n.t('msg_ai_background'), 'info', 5000);
        }
    },

    _setImportBtnState(state: 'idle' | 'ready' | 'working') {
        importDialogState.update({launcher:state});
    },

    async _openWithPendingAI() {
        const result = this._pendingAIResult;
        if (!result) return;
        const accountId = this._pendingAIAccountId || null;
        this._pendingAIResult = null;
        this._pendingAIAccountId = null;
        this._setImportBtnState('idle');

        this.fileBalance = result.file_balance ?? null;
        // Déléguer au cockpit unifié
        await this.openReviewFromCSV(result, accountId);
    },

    async renderImportTable(txs: ImportRow[], alerts: ImportAlerts = {}) {
        if (!window.app.categoriesList || window.app.categoriesList.length === 0) {
            try {
                window.app.categoriesList = await API.get('/api/categories/');
            } catch (e) {
                console.error("Failed to load categories", e);
                window.app.categoriesList = [];
            }
        }
        const ai=window.app.config?.enable_ai==='true';
        this.currentFilter='all';
        importDialogState.update({preview:true,analysis:false,filter:'all',ai,warnings:[],accountChanged:false});

        importDialogState.update({attachments:window.app.config?.enable_attachments==='true' && txs.some(tx=>tx.attachments)});

        importDialogState.update({rows:null});

        // Store account used for these alerts
        const currentAccountId = importDialogState.read().accountId;
        this._lastAnalyzedAccountId = currentAccountId || null;

        {
            const warningMsgs = [];
            if (alerts.all_duplicate) {
                warningMsgs.push(`⚠️ ${window.i18n.t('import_alert_all_duplicate')}`);
            }
            if (alerts.is_old_file) {
                warningMsgs.push(`⚠️ ${window.i18n.t('import_alert_old_file')
                    .replace('{date_import}', formatDate(alerts.latest_import_date))
                    .replace('{date_db}', formatDate(alerts.latest_db_date))}`);
            }
            if (alerts.has_gap) {
                const dbD = new Date(alerts.latest_db_date ?? '');
                const impD = new Date(alerts.oldest_import_date ?? '');
                const diffTime = Math.abs(impD.getTime() - dbD.getTime());
                const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
                warningMsgs.push(`⚠️ ${window.i18n.t('import_alert_gap')
                    .replace('{jours}', String(diffDays))
                    .replace('{date_db}', formatDate(alerts.latest_db_date))
                    .replace('{date_import_debut}', formatDate(alerts.oldest_import_date))}`);
            }
            if (alerts.is_old_compared_to_today && !alerts.is_old_file) {
                warningMsgs.push(`⚠️ ${window.i18n.t('import_alert_obsolete')
                    .replace('{date_import}', formatDate(alerts.latest_import_date))}`);
            }

            importDialogState.update({warnings:warningMsgs});
        }

        // Enrichissement Smart Label sur les opérations importées
        const unrecTxs = txs.filter(t => !t.is_reconciled && t.description);
        if (unrecTxs.length > 0) {
            try {
                const rawList = unrecTxs.map(t => t.raw_description || t.description);
                const smartRes = await API.post<{results: Record<string,{source: string; description: string; category?: string}>}>('/api/smart-labels/resolve-batch', { labels: rawList });
                if (smartRes && smartRes.results) {
                    txs.forEach(t => {
                        const raw = t.raw_description || t.description;
                        if (!t.is_reconciled && raw && smartRes.results[raw]) {
                            const r = smartRes.results[raw];
                            if (r.source === 'rule' || r.source === 'history') {
                                t.raw_description = raw;
                                t.description = r.description;
                                if (!t.category && r.category) {
                                    t.category = r.category;
                                }
                            }
                        }
                    });
                }
            } catch(errSmart) {
                console.warn('[ImportWizard] Erreur smart-labels:', errSmart);
            }
        }

        importDialogState.update({version:importDialogState.read().version+1,rows:{
            rows:txs, ai:window.app.config?.enable_ai === 'true', t:key => window.i18n.t(key),
            description:input => this.onDescriptionInput(input), categorize:button => this.categorizeRow(button),
            changed:() => this.updateImportSummary(),
        }});
    },

    updateImportSummary() {
        const rows = document.querySelectorAll<HTMLTableRowElement>('#importDataBody tr');
        let newCount = 0;
        let recCount = 0;
        let ignoredCount = 0;

        rows.forEach(tr => {
            const isRec = tr.querySelector<HTMLInputElement>('.import-reconciled')!.value === 'true';
            const alreadyRec = tr.querySelector<HTMLInputElement>('.import-already-rec')!.value === 'true';

            if (isRec && alreadyRec) {
                ignoredCount++;
            } else if (isRec) {
                recCount++;
            } else {
                newCount++;
            }
        });

        importDialogState.update({summary:rows.length ? {fresh:newCount,reconciled:recCount,ignored:ignoredCount} : null});

        this.updateBalanceVerification();
    },

    onAccountChanged(accountId: string) {
        importDialogState.update({accountId});
        this.updateBalanceVerification();
    },

    updateBalanceVerification() {

        if (this.selectedFile) {
            this.reinspectFileSections();
        }

        const accountId = importDialogState.read().accountId;

        const accountChanged=this._lastAnalyzedAccountId!==undefined && this._lastAnalyzedAccountId!==(accountId || null);
        importDialogState.update({accountChanged});
        if (!accountId) {
            importDialogState.update({balance:null});
            return;
        }

        const account = window.app.accounts?.find(a => a.id === Number(accountId));
        if (!account) return;

        const rows = document.querySelectorAll<HTMLTableRowElement>('#importDataBody tr');
        let newAmountSum = 0;

        rows.forEach(tr => {
            const alreadyRec = tr.querySelector<HTMLInputElement>('.import-already-rec')!.value === 'true';

            // The `account.balance` only includes transactions that are ALREADY reconciled in the DB.
            // If the user hits Save, any transaction in this list that is NOT `alreadyRec`
            // (meaning it's either a NEW transaction, or a PENDING transaction being reconciled)
            // will now be part of the reconciled balance.
            if (!alreadyRec) {
                const amt = parseFloat(tr.querySelector<HTMLInputElement>('.import-amt')!.value) || 0;
                newAmountSum += amt;
            }
        });

        const finalDbBalance = account.balance + newAmountSum;

        const kind=this.fileBalance===null ? 'info' : Math.abs(finalDbBalance-this.fileBalance)<0.05 ? 'match' : 'mismatch';
        const text=kind==='info' ? window.i18n.tp('msg_balance_info',{balance:formatCurrency(finalDbBalance)})
            : kind==='match' ? window.i18n.tp('msg_balance_ok',{fileBalance:formatCurrency(this.fileBalance!)})
            : window.i18n.tp('msg_balance_diff',{fileBalance:formatCurrency(this.fileBalance!),dbBalance:formatCurrency(finalDbBalance),
                diff:formatCurrency(Math.abs(finalDbBalance-this.fileBalance!))});
        importDialogState.update({balance:{text,kind}});
    },

    async categorizeRow(btn: HTMLButtonElement) {
        const tr = btn.closest('tr');
        if (!tr) return;
        const desc = tr.querySelector<HTMLInputElement>('.import-desc')!.value;
        const catInput = tr.querySelector<HTMLInputElement>('.import-cat');

        if (!desc) return;

        try {
            const res = await API.post<{category?: string}>('/api/ai/categorize', { description: desc });
            if (res.category && catInput) {
                if (catInput.id) categoryPicker.setValue(catInput.id,res.category,true);
            }
        } catch (e) {
            console.error("Erreur IA", e);
        }
    },

    async categorizeAllNew() {
        const rows = Array.from(document.querySelectorAll<HTMLTableRowElement>('#importDataBody tr')).filter(tr => {
            const isRec = tr.querySelector<HTMLInputElement>('.import-reconciled')!.value === 'true';
            const catInput = tr.querySelector<HTMLInputElement>('.import-cat');
            return !isRec && catInput && !catInput.value;
        });

        if (rows.length === 0) {
            showInlineMessage(window.i18n.t('title_info'), window.i18n.t('msg_all_categorized'));
            return;
        }

        importDialogState.update({bulkBusy:true});

        const descriptions = rows.map(tr => tr.querySelector<HTMLInputElement>('.import-desc')!.value);

        try {
            const res = await API.post<{categories?: Record<string,string>}>('/api/ai/categorize_batch', { descriptions });
            const categories = res.categories;
            if (categories) {
                rows.forEach(tr => {
                    const desc = tr.querySelector<HTMLInputElement>('.import-desc')!.value;
                    const cat = categories[desc];
                    if (cat) {
                        const catInput = tr.querySelector<HTMLInputElement>('.import-cat');
                        if (catInput) {
                            if (catInput.id) categoryPicker.setValue(catInput.id,cat,true);
                        }
                    }
                });
            }
        } catch (e) {
            console.error("Erreur IA Batch", e);
            showInlineMessage(window.i18n.t('title_error'), window.i18n.t('msg_ai_failed'));
        } finally {
            importDialogState.update({bulkBusy:false});
        }
    },

    async saveImport() {
        const rows = document.querySelectorAll<HTMLTableRowElement>('#importDataBody tr');
        const txs: ImportRow[] = [];
        rows.forEach(tr => {
            const date = tr.querySelector<HTMLInputElement>('.import-date')!.value;
            const desc = tr.querySelector<HTMLInputElement>('.import-desc')!.value;
            const rawDesc = tr.querySelector<HTMLInputElement>('.import-raw-desc')?.value || desc;
            const amt = parseFloat(tr.querySelector<HTMLInputElement>('.import-amt')!.value);
            const isRec = tr.querySelector<HTMLInputElement>('.import-reconciled')!.value === 'true';
            const matchId = tr.querySelector<HTMLInputElement>('.import-matched-id')!.value;
            const attachments = tr.querySelector<HTMLInputElement>('.import-attachments')!.value;
            const check = tr.querySelector<HTMLInputElement>('.import-check')!.value;
            const catSelect = tr.querySelector<HTMLInputElement>('.import-cat');
            const cat = catSelect ? catSelect.value : null;

            if (date && !isNaN(amt)) {
                txs.push({
                    date_operation: date,
                    description: desc,
                    raw_description: rawDesc,
                    category: cat || null,
                    amount: amt,
                    is_reconciled: isRec,
                    matched_db_id: matchId,
                    attachments: attachments || null,
                    check_slip_number: check || null
                });
            }
        });

        if (txs.length === 0) {
            showInlineMessage(window.i18n.t('title_info'), window.i18n.t('msg_no_transactions'));
            return;
        }

        const accountId = importDialogState.read().accountId || null;
        if (!accountId) {
            showInlineMessage(window.i18n.t('title_error'), window.i18n.t('msg_select_account'));
            return;
        }

        const importAttachments = document.querySelector<HTMLInputElement>('#importAttachmentsCheck')?.checked;
        const txsWithAttachments = txs.filter(t => t.attachments);

        if (importAttachments && txsWithAttachments.length > 0) {
            chooseAttachmentFolder(async files => {
                try {
                    const saved = files?.length && await uploadAttachments(files, txsWithAttachments.map(tx => tx.attachments),
                        () => importDialogState.update({feedback:{state:'uploading'}}));
                    if (saved) {
                        for (const tx of txsWithAttachments) tx.attachments = saved[tx.attachments!] || null;
                    }
                } catch (error) {
                    console.error("Erreur de transfert des pièces jointes", error);
                }
                this.finalizeSave(txs, accountId);
            });
            return;
        }

        this.finalizeSave(txs, accountId);
    },

    populateSectionsDropdown() {
        importDialogState.update({sections:this.detectedSections,section:this.recommendedSection || '',
            showSections:this.detectedSections.length>1 && this.sectionConfidence<50});
    },

    onSectionChanged(value=importDialogState.read().section) {
        this.recommendedSection=value;
        this.fileBalance=null;
        importDialogState.update({section:value,preview:false,rows:null,analysis:true,attachments:false,loading:false,warnings:[],balance:null,summary:null});
    },

    async reinspectFileSections() {
        const file = this.selectedFile;
        if (!file) return;

        const accountId = importDialogState.read().accountId;

        const formData = new FormData();
        formData.append("file", file);
        if (accountId) {
            formData.append("account_id", accountId);
        }

        try {
            const res = await fetch("/api/csv/inspect_file", {
                method: "POST",
                body: formData
            });
            if (res.ok) {
                const data = await res.json();
                if (this.selectedFile !== file || importDialogState.read().accountId !== accountId) return;
                this.detectedSections = data.sections || [];
                this.recommendedSection = data.recommended_section || null;
                this.sectionConfidence = data.confidence ?? 100;

                this.populateSectionsDropdown();

            }
        } catch (e) {
            console.error("Erreur d’analyse des sections du fichier :", e);
        }
    },

    setFilter(type: 'all' | 'add' | 'reconcile') {
        this.currentFilter=type;
        importDialogState.update({filter:type});
    },

    async finalizeSave(txs: ImportRow[], accountId: string) {
        try {
            const res = await API.post<{imported:number}>('/api/csv/save_batch', {
                transactions: txs,
                account_id: accountId,
                user_name: window.app?.currentUser || null,
                lang: window.i18n?.currentLang || 'fr'
            });
            showInlineMessage(window.i18n.t('title_info'), window.i18n.tp('msg_import_done', {count: res.imported}));
            importDialogState.update({open:false});
            if (window.BankSyncView && typeof window.BankSyncView.refreshActiveViews === 'function') {
                await window.BankSyncView.refreshActiveViews();
            } else if (window.app && typeof window.app.loadView === 'function') {
                window.app.loadView(window.app.currentView || 'timeline');
            }
        } catch (e) {
            console.error(e);
            showInlineMessage(window.i18n.t('title_info'), window.i18n.t('msg_save_error'));
        }
    }
};
