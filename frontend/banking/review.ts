import {statementReviewState} from './statementReviewState';
import {ghostLink} from './GhostLinkDialog';
import type {AccountTab, ReviewBalance} from './ReviewSummary';
import {categoryPicker} from '../categories/categoryPicker';
import {controllerMethods} from '../controllerMethods';
import {errorMessage} from './vault';
import type {bankSync} from './controller';
import type {PendingData, PendingAccount, PendingOperation} from './pendingSummary';

import { colon } from '../locale/punctuation';
interface Alerts {all_duplicate?:boolean; is_old_file?:boolean; latest_import_date?:string;latest_db_date?:string;has_gap?:boolean}
export interface ReviewOperation extends Omit<PendingOperation,'matched_db_id' | 'db_description'> {
    csv_id:string; date_operation:string; description:string; amount:number|string; raw_amount?:number;
    matched_db_id?:number | null; attachments?:string | null; check_slip_number?:string | null; db_description?:string | null;
    _ai_analyzing?:boolean; _ai_just_updated?:boolean;
    audit_category?:string; audit_created_id?:number; audit_is_coming?:boolean; audit_matched_id?:number;
    audit_needs_review?:boolean; audit_status?:string; db_category?:string | null;
    match_score?:number; orphan_account_id?:number | null; orphan_account_name?:string | null;
    smart_is_new_category?:boolean; smart_is_provisional?:boolean; smart_mapping_id?:number | null;
}
interface ReviewAccount extends Omit<PendingAccount,'transactions' | 'account_id'> {
    transactions:ReviewOperation[]; account_id?:number | null; alerts?:Alerts;
    is_suspicious_statement?:boolean; _suspicious_dismissed?:boolean; suspicious_fingerprint?:{db_recent_count?:number};
}
interface Preview extends Omit<PendingData,'accounts'> {
    accounts:ReviewAccount[]; _ai_analyzed?:boolean; _fileBalance?:number | null; _csvAlerts?:Alerts;
    auto_committed_count?:number;auto_reconciled_count?:number;pending_count?:number;total_count?:number;updated_at?:string;
}
interface Suggestion {is_provisional?:boolean; description?:string; category?:string; source?:string;confidence?:number; is_manual?:boolean; is_multi_category?:boolean;
    smart_is_fallback?:boolean; smart_is_new_category?:boolean; mapping_id?:number}
type ConnectionId = number | string;
interface Host {
    openBalanceAdjustModal(id:number|null,name:string,bank:number,local:number,delta:number):void;
    ensureModalsExist():void; openPendingReviewModal(trigger:null,account:number|null,connection?:ConnectionId | null):Promise<void>;
    activeConnId:ConnectionId | null; _reviewSource:string; pendingSyncData:Preview | null; statementData:Preview | null; previewData:Preview | null;
    descriptions:Record<string,{category?:string}>; reviewMode:string; currentAccountIndex:number;currentFilter:string; showMatchScores:boolean;
    showToast(message:string,kind:string,duration?:number):void; loadConnections():Promise<void>;loadPendingSync(force?:boolean):Promise<unknown>;
    isAIEnabled():boolean;
}
type Cache = Pick<typeof bankSync,'getRejectedMatches'|'getForceMatches'|'saveCachedPreview'|'clearCachedPreview'|'clearMatchOverrides'|'clearAllCaches'|'addRejectedMatch'|'removeForceMatch'>;

export function ignoredInReview(tx: PendingOperation | ReviewOperation) {
    return Boolean(tx._excluded || tx.is_dismissed || tx.is_auto_dismissed || (tx.is_reconciled && tx.already_reconciled && !tx.is_coming));
}

function visibleInReview(tx:ReviewOperation,filter:string) {
    const isIgnoredOrExcluded = ignoredInReview(tx);
    if (filter === 'pending') {
        // Affiche uniquement les opérations à rapprocher, en attente et nouvelles (exclut les ignorées et déjà en base)
        return !isIgnoredOrExcluded;
    }
    if (filter === 'all') return true;
    if (filter === 'coming') return !!(tx.is_coming || tx.audit_is_coming);
    if (filter === 'ignored') return isIgnoredOrExcluded || tx.audit_status === 'dismissed' || tx.audit_status === 'auto_dismissed';
    if (filter === 'reconcile') return (tx.is_reconciled && !tx.already_reconciled && !tx.is_coming && !tx._excluded && !tx.is_dismissed);
    if (filter === 'add') return (!tx.is_reconciled && !tx.is_coming && !tx._excluded && !tx.is_dismissed && !tx.is_auto_dismissed);
    if (filter === 'auto_reconciled') return tx.audit_status === 'auto_reconciled' || (tx.is_reconciled && !tx.already_reconciled && !tx.is_coming);
    if (filter === 'auto_committed') return tx.audit_status === 'auto_committed';
    if (filter === 'already_in_db') return tx.audit_status === 'already_reconciled' || (tx.is_reconciled && tx.already_reconciled);
    return true;
}

function reviewCounts(transactions:ReviewOperation[]) {
    const counts = {fresh:0,reconciled:0,coming:0,ignored:0,comingAmount:0};
    for (const tx of transactions) {
        if (ignoredInReview(tx)) counts.ignored++;
        else if (tx.is_coming) {
            counts.coming++;
            counts.comingAmount += tx.raw_amount !== undefined ? parseFloat(String(tx.raw_amount)) : parseFloat(String(tx.amount)) || 0;
        } else if (tx.is_reconciled) counts.reconciled++;
        else counts.fresh++;
    }
    return counts;
}

export const bankReview = controllerMethods<Host & Cache>()({
    accountAssignmentVersion:0,

    async openReviewModal(connId:ConnectionId, previewData:Preview | null, targetAccountId:number | null = null, options:{initialMode?:string;statementData?:Preview} = {}) {
        this.accountAssignmentVersion++;
        this.ensureModalsExist();
        options = options || {};
        if (!previewData) {
            if (this.previewData && this.previewData.accounts && this.previewData.accounts.length > 0) {
                previewData = this.previewData;
            } else if (typeof this.openPendingReviewModal === 'function') {
                return await this.openPendingReviewModal(null, targetAccountId, connId);
            }
        }
        if (!window.app?.categoriesList || window.app.categoriesList.length === 0) {
            try {
                window.app.categoriesList = await API.get('/api/categories/');
            } catch (_) {
                window.app.categoriesList = [];
            }
        }
        this.activeConnId = connId;
        this._reviewSource = previewData?._source || 'bank_sync';
        const isCsvImport = this._reviewSource === 'csv_import';

        // Sauvegarder les opérations à traiter (sas classique)
        this.pendingSyncData = previewData;

        // Charger le snapshot du dernier relevé pour le mode consultation
        if (options.statementData) {
            this.statementData = options.statementData;
        } else {
            try {
                // Relevé importé (« csv_import » ou -1) : pas de connexion, donc le dernier relevé tous comptes
                const url = (typeof connId === 'number' && connId > 0)
                    ? `/api/bank-sync/last-statement?conn_id=${connId}`
                    : '/api/bank-sync/last-statement';
                const st = await API.get<Preview>(url);
                this.statementData = (st && st.accounts && st.accounts.length > 0) ? st : null;
            } catch (err) {
                console.warn('[BankSync] Erreur chargement last-statement:', err);
                this.statementData = null;
            }
        }

        // Calcul des compteurs respectifs
        let pendingCount = 0;
        (this.pendingSyncData?.accounts || []).forEach(acc => {
            (acc.transactions || []).forEach(tx => {
                const isIgnored = ignoredInReview(tx);
                if (!isIgnored) pendingCount++;
            });
        });

        let statementCount = 0;
        (this.statementData?.accounts || []).forEach(acc => {
            statementCount += (acc.transactions || []).length;
        });

        statementReviewState.update({pendingCount,statementCount});

        // Déterminer le mode initial :
        // 1. Si explicitement demandé via options.initialMode ('statement' ou 'pending')
        // 2. Si 0 opérations à traiter et le dernier relevé contient des écritures -> bascule automatique sur 'statement' !
        let targetMode = options.initialMode;
        if (!targetMode) {
            targetMode = (pendingCount === 0 && statementCount > 0) ? 'statement' : 'pending';
        }
        this.reviewMode = targetMode;

        // Charger les descriptions historiques pour l'autocomplétion / saisie assistée
        try {
            this.descriptions = await API.get('/api/transactions/descriptions');
            statementReviewState.update({descriptions:Object.keys(this.descriptions || {})});
        } catch (e) {
            console.warn('[BankSync] Erreur chargement descriptions:', e);
            this.descriptions = {};
        }

        // 0. Re-calcule dynamiquement en direct le rapprochement par rapport à l'état actuel de la base SQLite
        if (previewData && previewData.accounts && previewData.accounts.length > 0) {
            try {
                const payload = {
                    ...previewData,
                    rejected_matches: connId ? this.getRejectedMatches(connId) : [],
                    force_matches: connId ? this.getForceMatches(connId) : []
                };
                const refreshed = await API.post<Preview>('/api/bank-sync/re-evaluate-preview', payload);
                if (refreshed && refreshed.accounts) {
                    previewData = refreshed;
                    this.pendingSyncData = refreshed;
                    if (connId) {
                        this.saveCachedPreview(connId, previewData);
                    }
                }
            } catch (e) {
                console.warn('[BankSync] Erreur re-évaluation temps réel du preview:', e);
            }
        }

        // Dédupliquer les comptes dans previewData.accounts si besoin
        if (previewData && previewData.accounts && previewData.accounts.length > 1) {
            const seenRevAccs = new Set();
            previewData.accounts = previewData.accounts.filter(a => {
                const k = a.account_id ? `id_${a.account_id}` : `name_${(a.account_name || a.name || a.section_title || '').trim().toLowerCase()}`;
                if (seenRevAccs.has(k)) return false;
                seenRevAccs.add(k);
                return true;
            });
        }

        this.previewData = (targetMode === 'statement' && this.statementData) ? this.statementData : previewData;
        let selectedIdx = -1;
        if (targetAccountId != null) {
            selectedIdx = (this.previewData?.accounts || []).findIndex(acc => String(acc.account_id) === String(targetAccountId));
        }
        if (selectedIdx < 0) {
            selectedIdx = (this.previewData?.accounts || []).findIndex(acc => {
                return (acc.transactions || []).some(tx => {
                    const isIgnored = ignoredInReview(tx);
                    return !isIgnored;
                });
            });
        }
        this.currentAccountIndex = selectedIdx >= 0 ? selectedIdx : 0;
        this.currentFilter = (targetMode === 'statement') ? 'all' : 'pending';
        this.showMatchScores = localStorage.getItem('omnibank_review_show_scores') === 'true';



        // 1. Résolution proactive Smart Label pour garantir l'application des règles et la conservation du nom brut
        try {
            const unrecTxs:ReviewOperation[] = [];
            (this.previewData?.accounts || []).forEach(acc => {
                (acc.transactions || []).forEach(t => {
                    const isAlreadyQualified = t.smart_is_manual || t.smart_source === 'ai' || t.smart_source === 'rule' || (t.category && !t.smart_is_fallback);
                    if (!t.is_reconciled && !isAlreadyQualified) {
                        unrecTxs.push(t);
                    }
                });
            });

            if (unrecTxs.length > 0) {
                const rawLabels = Array.from(new Set(unrecTxs.map(t => t.raw_description || t.description)));
                const txTypesMap:Record<string,string> = {};
                unrecTxs.forEach(t => {
                    const raw = t.raw_description || t.description;
                    const rawAmt = typeof t.raw_amount !== 'undefined' ? parseFloat(String(t.raw_amount)) : (parseFloat(String(t.amount)) || 0);
                    txTypesMap[raw] = rawAmt < 0 ? 'expense_var' : 'income';
                });
                const smartRes = await API.post<{results:Record<string,Suggestion>}>('/api/smart-labels/resolve-batch', {
                    labels: rawLabels,
                    use_ai_fallback: false,
                    auto_fallback_category: true,
                    tx_types: txTypesMap
                });
                if (smartRes && smartRes.results) {
                    unrecTxs.forEach(t => {
                        const raw = t.raw_description || t.description;
                        t.raw_description = raw;
                        // Ne JAMAIS écraser une transaction déjà qualifiée par l'IA ou règle manuelle
                        if (t.smart_source === 'ai' || t.smart_source === 'rule' || t.smart_is_manual) {
                            return;
                        }
                        if (smartRes.results[raw]) {
                            const r = smartRes.results[raw];
                            if (r.source === 'fallback') {
                                if (!t.category && r.category) {
                                    t.category = r.category;
                                }
                                if (!t.description || t.description === raw) {
                                    if (r.description) t.description = r.description;
                                }
                                if (!t.smart_source || t.smart_source === 'none') {
                                    t.smart_suggested = true;
                                    t.smart_source = 'fallback';
                                    t.smart_is_fallback = true;
                                    t.smart_confidence = r.confidence ?? 0.5;
                                }
                                return;
                            }
                            if (r.source === 'rule' || r.source === 'history' || r.source === 'multi_category' || r.source === 'ai') {
                                if (r.description) t.description = r.description;
                                if (r.category && !t.category) {
                                    t.category = r.category;
                                }
                                t.smart_suggested = true;
                                t.smart_source = r.source;
                                t.smart_is_manual = !!r.is_manual;
                                t.smart_is_provisional = !!r.is_provisional;
                                t.smart_is_multi_category = !!r.is_multi_category;
                                t.smart_is_fallback = !!r.smart_is_fallback;
                                t.smart_is_new_category = !!r.smart_is_new_category;
                                t.smart_confidence = r.confidence ?? 1.0;
                                t.smart_mapping_id = r.mapping_id || null;
                            }
                        }
                    });
                }
            }
        } catch (e) {
            console.warn('[BankSync] Erreur smart label resolve dans review modal:', e);
        }

        const account=this.previewData?.accounts?.[this.currentAccountIndex];
        statementReviewState.update({
            open:true, csv:isCsvImport, scores:!!this.showMatchScores,
            accountId:String(account?.account_id || ''),
            accounts:window.app?.accounts?.filter(a=>a.id!=null).map(a=>({id:a.id!,name:a.name})) ?? [],
        });
        if (isCsvImport) this._renderCsvAlerts();

        this.renderAccountTabs();
        this.switchReviewMode(targetMode, false);
        this.setReviewFilter(targetMode === 'statement' ? 'all' : 'pending');

        // 2. Consultation asynchrone non-bloquante de l'IA locale (une seule fois à la découverte du sas, puis à la demande)
        const batchSig = this._getBatchSignature(previewData);
        const alreadyAnalyzed = Boolean(
            previewData?._ai_analyzed ||
            (batchSig && this._isBatchAnalyzed(batchSig))
        );

        if (this.isAIEnabled() && !alreadyAnalyzed && targetMode !== 'statement') {
            this.runAsyncAiClassification();
        } else {
            this.hideAiBanner();
        }
    },

    closeReviewModal() {
        this.accountAssignmentVersion++;
        statementReviewState.reset();
        this.previewData = null;
        this.pendingSyncData = null;
        this.statementData = null;
        this.reviewMode = 'pending';
        this._reviewSource = 'bank_sync';
    },

    viewTransactionInApp(txId:number) {
        if (!txId) return;
        this.closeReviewModal();
        if (window.AllOperationsView) window.AllOperationsView._pendingHighlightTxId = txId;
        if (window.TimelineView) window.TimelineView._pendingHighlightTxId = txId;
        if (window.OverviewView) window.OverviewView._pendingHighlightTxId = txId;
        if (window.app && typeof window.app.loadView === 'function') {
            window.app.loadView('all_operations');
        }
    },

    switchReviewMode(mode:string, reRender = true) {
        this.reviewMode = mode;
        const statement=mode==='statement';
        this.previewData=(statement ? this.statementData : this.pendingSyncData) || {accounts:[]};
        const data=statement ? this.statementData : null;
        const date=data?.updated_at ? new Date(data.updated_at) : null;
        statementReviewState.update({
            statement, date:date && Number.isFinite(date.getTime()) ? date.toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}) : '',
            stats:data ? {total:data.total_count ?? 0,reconciled:data.auto_reconciled_count ?? 0,
                committed:data.auto_committed_count ?? 0,pending:data.pending_count ?? 0} : null,
        });

        if (!this.previewData?.accounts || this.currentAccountIndex >= this.previewData.accounts.length) {
            this.currentAccountIndex = 0;
        }

        this.renderAccountTabs();
        if (reRender) {
            this.setReviewFilter(mode === 'statement' ? 'all' : 'pending');
        }
    },

    _getBatchSignature(previewData:Preview | null) {
        if (!previewData || !previewData.accounts) return '';
        const ids:string[] = [];
        previewData.accounts.forEach(acc => {
            (acc.transactions || []).forEach(tx => {
                ids.push(tx.csv_id || `${tx.date_operation}_${tx.amount}_${tx.raw_description || tx.description}`);
            });
        });
        return ids.sort().join('|');
    },

    _isBatchAnalyzed(sig:string) {
        if (!sig) return false;
        try {
            const raw = (window.ProfileSessionStorage ? window.ProfileSessionStorage.getItem('omnibank_ai_analyzed_batches') : sessionStorage.getItem('omnibank_ai_analyzed_batches')) || '[]';
            const set = new Set(JSON.parse(raw));
            return set.has(sig);
        } catch (_) {
            return false;
        }
    },

    _markBatchAnalyzed(sig:string) {
        if (!sig) return;
        try {
            const raw = (window.ProfileSessionStorage ? window.ProfileSessionStorage.getItem('omnibank_ai_analyzed_batches') : sessionStorage.getItem('omnibank_ai_analyzed_batches')) || '[]';
            const set = new Set(JSON.parse(raw));
            set.add(sig);
            const arr = Array.from(set).slice(-30);
            if (window.ProfileSessionStorage) window.ProfileSessionStorage.setItem('omnibank_ai_analyzed_batches', JSON.stringify(arr));
            else sessionStorage.setItem('omnibank_ai_analyzed_batches', JSON.stringify(arr));
        } catch (_) {}
    },

    async persistPendingData() {
        if (!this.previewData || !this.previewData.accounts) return;
        const connId = this.activeConnId || this.previewData.connection_id || 1;
        this.saveCachedPreview(connId, this.previewData);
        try {
            await API.post('/api/bank-sync/update-pending', {
                connection_id: connId,
                accounts: this.previewData.accounts,
                _source: this._reviewSource,
                _ai_analyzed: !!this.previewData._ai_analyzed
            });
        } catch (e) {
            console.debug('[BankSync] Échec persistance sas vers backend:', e);
        }
    },

    showAiBanner(msg = '', isSuccess = false) {
        const banner={text:msg || window.i18n.t(isSuccess ? 'smart_review_ai_banner_idle' : 'smart_review_ai_banner_processing'),complete:isSuccess};
        statementReviewState.update({aiBanner:banner});
        if (isSuccess) setTimeout(() => {
            if (statementReviewState.read().aiBanner===banner) this.hideAiBanner();
        },3500);
    },

    hideAiBanner() {
        statementReviewState.update({aiBanner:null});
    },

    async runAsyncAiClassification() {
        if (!this.previewData || !this.previewData.accounts) return;

        // Identifier les opérations candidates à l'analyse IA (fourre-tout, sans catégorie, ou caméléon non sanctuarisé)
        const candidates:ReviewOperation[] = [];
        (this.previewData.accounts || []).forEach(acc => {
            (acc.transactions || []).forEach(tx => {
                if (!tx.is_reconciled && !tx.is_dismissed && !tx.is_auto_dismissed && !tx._excluded) {
                    const isCandidate = !tx.category || tx.smart_is_fallback || tx.smart_source === 'fallback' || (tx.smart_source === 'multi_category' && !tx.smart_is_manual);
                    if (isCandidate) {
                        candidates.push(tx);
                    }
                }
            });
        });

        if (candidates.length === 0) {
            this.hideAiBanner();
            return;
        }

        // Marquer immédiatement les opérations candidates pour activer l'animation visuelle en ligne
        candidates.forEach(tx => {
            tx._ai_analyzing = true;
        });
        this.renderReviewTable();

        // Afficher immédiatement la bannière animée et désactiver le bouton IA
        this.showAiBanner();
        statementReviewState.update({aiBusy:true});

        try {
            const rawLabels = Array.from(new Set(candidates.map(t => t.raw_description || t.description)));
            const txTypesMap:Record<string,string> = {};
            candidates.forEach(t => {
                const raw = t.raw_description || t.description;
                const rawAmt = typeof t.raw_amount !== 'undefined' ? parseFloat(String(t.raw_amount)) : (parseFloat(String(t.amount)) || 0);
                txTypesMap[raw] = rawAmt < 0 ? 'expense_var' : 'income';
            });

            const res = await API.post<{results:Record<string,Suggestion>}>('/api/smart-labels/resolve-batch', {
                labels: rawLabels,
                use_ai_fallback: true,
                auto_fallback_category: true,
                tx_types: txTypesMap
            });

            if (res && res.results && this.previewData) {
                let updatedCount = 0;
                candidates.forEach(tx => {
                    tx._ai_analyzing = false;
                    const raw = tx.raw_description || tx.description;
                    const match = res.results[raw];
                    if (match && (match.source === 'ai' || match.smart_is_new_category || (match.category && match.category !== tx.category))) {
                        if (match.description && match.description !== raw) {
                            tx.description = match.description;
                        }
                        if (match.category) {
                            tx.category = match.category;
                        }
                        tx.smart_suggested = true;
                        tx.smart_source = match.source;
                        tx.smart_confidence = match.confidence ?? 0.85;
                        tx.smart_is_manual = !!match.is_manual;
                        tx.smart_is_multi_category = !!match.is_multi_category;
                        tx.smart_is_fallback = !!match.smart_is_fallback;
                        tx.smart_is_new_category = !!match.smart_is_new_category;
                        if (match.mapping_id) {
                            tx.smart_mapping_id = match.mapping_id;
                        }
                        tx._ai_just_updated = true;
                        updatedCount++;
                    }
                });

                this.renderReviewTable();
                this.updateReviewSummary();

                if (this.previewData) {
                    this.previewData._ai_analyzed = true;
                }
                const currentSig = this._getBatchSignature(this.previewData);
                if (currentSig) {
                    this._markBatchAnalyzed(currentSig);
                }
                this.persistPendingData();

                // Estomper l'animation de succès après 3.5s
                setTimeout(() => {
                    candidates.forEach(tx => {
                        delete tx._ai_just_updated;
                    });
                    if (statementReviewState.read().open) this.renderReviewTable();
                }, 3500);

                if (updatedCount > 0) {
                    const successMsg = (window.i18n && window.i18n.tp)
                        ? window.i18n.tp('smart_review_ai_banner_success', { count: updatedCount })
                        : `Catégorisation IA terminée : ${updatedCount} opération(s) analysée(s)`;
                    this.showAiBanner(successMsg, true);
                } else {
                    this.hideAiBanner();
                }
            } else {
                candidates.forEach(tx => {
                    tx._ai_analyzing = false;
                });
                if (this.previewData) {
                    this.previewData._ai_analyzed = true;
                }
                const currentSig = this._getBatchSignature(this.previewData);
                if (currentSig) {
                    this._markBatchAnalyzed(currentSig);
                }
                this.persistPendingData();
                this.renderReviewTable();
                this.hideAiBanner();
            }
        } catch (err) {
            console.warn('[BankSync] Échec résolution IA asynchrone dans review modal:', err);
            candidates.forEach(tx => {
                tx._ai_analyzing = false;
            });
            this.renderReviewTable();
            this.hideAiBanner();
        } finally {
            statementReviewState.update({aiBusy:false});
        }
    },

    async purgePendingAndClose() {
        const title = window.i18n ? window.i18n.t('title_confirmation') || 'Confirmation' : 'Confirmation';
        const confirmMsg = window.i18n ? window.i18n.t('bank_sync_purge_confirm') || 'Vider tout le sas de synchronisation ? Cette action est irréversible.' : 'Vider tout le sas de synchronisation ? Cette action est irréversible.';
        const ok = await showInlineConfirm(title, confirmMsg);
        if (!ok) return;
        await this.clearAllCaches();
        this.closeReviewModal();
    },

    // ── Méthodes spécifiques au mode CSV Import ──────────────────────
    _renderCsvAlerts() {
        if (!this.previewData) return;
        const currentAcc = this.previewData.accounts?.[this.currentAccountIndex || 0];
        const alerts = currentAcc?.alerts || this.previewData._csvAlerts || {};
        const warningMsgs = [];
        if (!currentAcc?.account_id) {
            warningMsgs.push(`⚠️ ${window.i18n ? window.i18n.t('import_tab_unassigned_hint') || 'Compte Sesterix non associé. Sélectionnez le compte ci-dessus.' : 'Compte Sesterix non associé. Sélectionnez le compte ci-dessus.'}`);
        }
        if (alerts.all_duplicate) {
            warningMsgs.push(`⚠️ ${window.i18n ? window.i18n.t('import_alert_all_duplicate') || 'Toutes les opérations existent déjà en base.' : 'Toutes les opérations existent déjà en base.'}`);
        }
        if (alerts.is_old_file) {
            let msg = window.i18n ? window.i18n.t('import_alert_old_file') || 'Fichier antérieur à la dernière importation.' : 'Fichier antérieur à la dernière importation.';
            if (alerts.latest_import_date) msg = msg.replace('{date_import}', alerts.latest_import_date);
            if (alerts.latest_db_date) msg = msg.replace('{date_db}', alerts.latest_db_date);
            warningMsgs.push(`⚠️ ${msg}`);
        }
        if (alerts.has_gap) {
            let msg = window.i18n ? window.i18n.t('import_alert_gap') || 'Il y a un écart de dates entre la base et l\'import.' : 'Il y a un écart de dates entre la base et l\'import.';
            warningMsgs.push(`⚠️ ${msg}`);
        }
        statementReviewState.update({warnings:warningMsgs});
    },

    _renderSuspiciousBanner() {
        const account=this.previewData?.accounts?.[this.currentAccountIndex || 0];
        const suspicious=account?.is_suspicious_statement && !account._suspicious_dismissed
            ? window.i18n.tp('bank_sync_guard_suspicious_desc',{count:account.suspicious_fingerprint?.db_recent_count || 0})
            : '';
        statementReviewState.update({suspicious});
    },

    retryAccountSync() {
        const currentAcc = this.previewData?.accounts?.[this.currentAccountIndex || 0];
        const connId = this.activeConnId || currentAcc?.connection_id || this.previewData?.connection_id || 1;
        this.closeReviewModal();
        if (window.BankSyncView && typeof window.BankSyncView.syncConnection === 'function') {
            window.BankSyncView.syncConnection(connId);
        }
    },

    dismissSuspiciousAlert() {
        const currentAcc = this.previewData?.accounts?.[this.currentAccountIndex || 0];
        if (currentAcc) {
            currentAcc._suspicious_dismissed = true;
        }
        statementReviewState.update({suspicious:''});
        this.renderAccountTabs();
        this.renderReviewTable();
    },

    async onCsvAccountChanged(value=statementReviewState.read().accountId) {
        if (this._reviewSource !== 'csv_import' || !this.previewData) return;
        const version=++this.accountAssignmentVersion;
        const newAccId=parseInt(value) || null;
        statementReviewState.update({accountId:value});
        const currentAcc = this.previewData.accounts?.[this.currentAccountIndex || 0];
        if (currentAcc) {
            currentAcc.account_id = newAccId;
            const acc = window.app?.accounts?.find(a => a.id == newAccId);
            if (acc) currentAcc.account_name = acc.name;

            // 1. Ré-évaluation temps réel côté backend contre ce compte SQLite
            if (newAccId) {
                try {
                    const refreshed = await API.post<Preview>('/api/bank-sync/re-evaluate-preview', this.previewData);
                    if (version!==this.accountAssignmentVersion) return;
                    if (refreshed?.accounts) {
                        this.previewData=refreshed;
                        this.pendingSyncData=refreshed;
                    }
                } catch (errRec) {
                    console.warn('[BankSync] Erreur re-évaluation CSV après changement de compte:', errRec);
                }

                if (version!==this.accountAssignmentVersion) return;
                // 2. Mémoriser de façon persistante le mapping pour les prochains imports
                const secTitle = currentAcc.section_title || currentAcc.account_name;
                if (secTitle) {
                    API.post('/api/csv/save_account_mapping', {
                        section_title: secTitle,
                        account_id: newAccId
                    }).then(() => {
                        this.showToast(window.i18n ? window.i18n.t('import_account_mapped_toast') || 'Compte associé et mémorisé avec succès.' : 'Compte associé et mémorisé avec succès.', 'success', 3000);
                    }).catch(errMap => console.warn('[BankSync] Erreur sauvegarde mapping compte:', errMap));
                }
            }
        }
        this._renderCsvAlerts();
        this.renderAccountTabs();
        this.renderReviewTable();
        this.updateReviewSummary();
    },

    renderAccountTabs() {
        if (!this.previewData?.accounts) return;

        const accounts = this.previewData.accounts;
        const label = window.i18n.t('th_account');
        const tabs:AccountTab[] = accounts.map(acc=>({
            name:acc.account_name || (accounts.length>1 && acc.section_title) || label,
            suspicious:Boolean(acc.is_suspicious_statement && !acc._suspicious_dismissed),
            unassigned:!acc.account_id,pending:(acc.transactions || []).filter(tx=>!ignoredInReview(tx)).length,
            color:window.app?.accounts?.find(a=>a.id==acc.account_id)?.color || undefined,
        }));
        if (!tabs.length) tabs.push({name:label,suspicious:false,unassigned:true,pending:0});
        statementReviewState.update({tabs:{tabs,active:this.currentAccountIndex,select:index=>this.switchAccountTab(index)}});
    },

    switchAccountTab(idx:number) {
        this.currentAccountIndex = idx;
        statementReviewState.update({accountId:String(this.previewData?.accounts?.[idx]?.account_id || '')});
        if (this._reviewSource === 'csv_import') {
            this._renderCsvAlerts();
        }
        this._renderSuspiciousBanner();
        this.renderAccountTabs();
        this.renderReviewTable();
    },

    setReviewFilter(filter:string) {
        this.currentFilter = filter;

        statementReviewState.update({filter});
        this.renderReviewTable();
    },

    toggleReviewScores() {
        this.showMatchScores = !this.showMatchScores;
        localStorage.setItem('omnibank_review_show_scores', this.showMatchScores ? 'true' : 'false');
        statementReviewState.update({scores:this.showMatchScores});
        this.renderReviewTable();
    },

    onSmartBadgeClick(csvId:string) {
        const toastMsg = (window.i18n ? window.i18n.t('smart_review_badge_toast_help') : null) ||
            "💡 Suggestion intelligente : Vous pouvez ajuster la catégorie directement ci-contre (l'apprentissage s'adaptera lors de la validation), ou gérer vos règles permanentes dans Paramètres > IA & Automatisation.";
        if (this.showToast) {
            this.showToast(toastMsg, 'info');
        }
    },

    renderReviewTable() {
        if (!this.previewData?.accounts) return;

        const props = {index:this.currentAccountIndex,statement:this.reviewMode==='statement',aiEnabled:this.isAIEnabled(),scores:this.showMatchScores,actions:this,labels:window.i18n,money:formatCurrency};
        this._renderSuspiciousBanner();

        const currentAcc = this.previewData.accounts[this.currentAccountIndex];
        if (!currentAcc || !currentAcc.transactions) {
            statementReviewState.update({table:{rows:[],props,empty:{text:window.i18n.t('bank_sync_no_transactions'),columns:6}}});
            return;
        }

        const bankBal = (typeof currentAcc.bank_balance === 'number') ? currentAcc.bank_balance : null;
        const localBal = (typeof currentAcc.local_reconciled_balance === 'number') ? currentAcc.local_reconciled_balance : null;
        const delta = (bankBal !== null && localBal !== null) ? Math.round((bankBal - localBal) * 100) / 100 : null;

        const txs = currentAcc.transactions;

        // Identifier les opérations qui résolvent l'écart
        txs.forEach(tx => {
            tx._resolves_diff = false;
            if (!tx.is_reconciled && delta !== null && Math.abs(delta) >= 0.005) {
                const rawAmt = typeof tx.raw_amount !== 'undefined' ? parseFloat(String(tx.raw_amount)) : (parseFloat(String(tx.amount)) || 0);
                if (Math.abs(rawAmt - delta) < 0.005) {
                    tx._resolves_diff = true;
                }
            }
        });

        const visibleTxs = txs.filter(tx=>visibleInReview(tx,this.currentFilter));

        // Tri chronologique décroissant (les opérations les plus récentes en haut)
        visibleTxs.sort((a, b) => (b.date_operation || '').localeCompare(a.date_operation || ''));

        if (visibleTxs.length === 0) {
            statementReviewState.update({table:{rows:[],props,empty:{text:window.i18n.t('bank_sync_no_transactions_filter'),columns:7}}});
            this.updateReviewSummary();
            this._updateMasterCheckboxState();
            return;
        }

        statementReviewState.update({table:{rows:visibleTxs,props}});
        this.updateReviewSummary();
        this._updateMasterCheckboxState();
    },

    toggleTxCheck(accIdx:number, csvId:string, isChecked:boolean) {
        const acc = this.previewData?.accounts?.[accIdx];
        const tx = acc?.transactions?.find(t => t.csv_id === csvId);
        if (!tx) return;

        tx._excluded = !isChecked;

        this._updateMasterCheckboxState();
        this.updateReviewSummary();
    },

    toggleCheckAll(isChecked:boolean) {
        if (this.reviewMode === 'statement') return;
        if (!this.previewData || !this.previewData.accounts) return;
        const currentAcc = this.previewData.accounts[this.currentAccountIndex];
        if (!currentAcc || !currentAcc.transactions) return;

        const txs = currentAcc.transactions;
        const visibleTxs = txs.filter(tx=>visibleInReview(tx,this.currentFilter));

        visibleTxs.forEach(tx => {
            tx._excluded = !isChecked;
        });

        this.renderReviewTable();
    },

    _updateMasterCheckboxState() {
        const visible=(this.previewData?.accounts?.[this.currentAccountIndex]?.transactions || [])
            .filter(tx=>visibleInReview(tx,this.currentFilter));
        const selected=visible.filter(tx=>!tx._excluded).length;
        const master=this.reviewMode==='statement' || !selected ? 'none' : selected===visible.length ? 'all' : 'some';
        statementReviewState.update({master});
    },

    unlinkReviewRow(csvId:string) {
        if (!this.previewData || !this.previewData.accounts) return;
        const currentAcc = this.previewData?.accounts[this.currentAccountIndex];
        const tx = currentAcc?.transactions?.find(t => t.csv_id === csvId);
        if (!tx) return;

        // Si la transaction était liée à un id en base, enregistrer l'exclusion pour persister au F5 / re-evaluate
        if (tx.matched_db_id && this.activeConnId) {
            this.addRejectedMatch(this.activeConnId, csvId, tx.matched_db_id);
            this.removeForceMatch(this.activeConnId, csvId);
        }

        // Réinitialiser la transaction en "nouvelle opération" non rapprochée
        tx.is_reconciled = false;
        tx.already_reconciled = false;
        tx.matched_db_id = null;
        tx.linked_by_hand = false;
        tx.chosen_amount = undefined;
        tx.db_description = null;
        tx.is_mirror_transfer = false;
        tx.is_orphan_transfer_link = false;
        tx.orphan_account_id = null;
        tx.orphan_account_name = null;

        this.persistPendingData();

        this.renderReviewTable();
        const msg = window.i18n ? window.i18n.t('bank_sync_unlink_success') || 'Rapprochement annulé — l\'opération est redevenue nouvelle' : 'Rapprochement annulé — l\'opération est redevenue nouvelle';
        this.showToast(msg, 'info');
    },

    async openLinkFromReview(csvId:string) {
        if (!this.previewData || !this.previewData.accounts) return;
        const currentAcc = this.previewData?.accounts[this.currentAccountIndex];
        const tx = currentAcc?.transactions?.find(t => t.csv_id === csvId);
        if (!tx) return;

        // Alimenter un pseudo-ghost avec les données de la ligne de revue
        const ghostLike = {
            csv_id: tx.csv_id,
            description: tx.description,
            raw_description: tx.raw_description,
            amount: tx.amount,
            raw_amount: tx.raw_amount,
            date_operation: tx.date_operation,
            account_id: currentAcc.account_id ?? undefined,
            account_name: currentAcc.account_name,
            category: tx.category
        };

        this.ensureModalsExist();
        ghostLink.current?.open({ghost:ghostLike,review:{accountIndex:this.currentAccountIndex,csvId,connectionId:this.activeConnId}});
    },

    onSyncDescInput(accIdx:number, csvId:string, inputEl:HTMLInputElement) {
        const desc = inputEl.value;
        this.updateTxDesc(accIdx, csvId, desc);

        // Si la description correspond à un élément connu de l'historique : auto-compléter la catégorie
        if (this.descriptions && this.descriptions[desc]) {
            const data = this.descriptions[desc];
            if (data.category) {
                this.updateTxCat(accIdx, csvId, data.category);
                if (categoryPicker) {
                    categoryPicker.setValue(`catSel_${csvId}`, data.category, false);
                }

            }
        }
    },

    updateTxDesc(accIdx:number, csvId:string, newDesc:string) {
        const tx = this.previewData?.accounts[accIdx]?.transactions.find(t => t.csv_id === csvId);
        if (tx) {
            tx.description = newDesc;
            this.persistPendingData();
        }
    },

    updateTxCat(accIdx:number, csvId:string, newCat:string) {
        const tx = this.previewData?.accounts[accIdx]?.transactions.find(t => t.csv_id === csvId);
        if (tx) {
            tx.category = newCat || null;
            tx.smart_is_manual = true;
            this.persistPendingData();
        }
    },

    updateTxDate(accIdx:number, csvId:string, newDate:string) {
        const tx = this.previewData?.accounts[accIdx]?.transactions.find(t => t.csv_id === csvId);
        if (tx) {
            tx.date_operation = newDate;
            this.persistPendingData();
        }
    },

    updateTxAmount(accIdx:number, csvId:string, newAmt:string) {
        const tx = this.previewData?.accounts[accIdx]?.transactions.find(t => t.csv_id === csvId);
        if (tx) {
            const val = parseFloat(newAmt) || 0;
            tx.amount = Math.abs(val);
            tx.raw_amount = Number(tx.raw_amount) < 0 ? -Math.abs(val) : Math.abs(val);
            this.persistPendingData();
        }
    },

    async removeTxRow(csvId:string) {
        if (!this.previewData) return;
        const currentAcc = this.previewData.accounts[this.currentAccountIndex];
        if (currentAcc) {
            const tx = currentAcc.transactions.find(t => t.csv_id === csvId);
            if (tx) {
                tx._excluded = true;
                tx.is_dismissed = true;
            }
            try {
                await API.post(`/api/bank-sync/dismiss-ghost/${encodeURIComponent(csvId)}`);
            } catch (_) {}
            this.renderReviewTable();
            this.showToast(window.i18n ? window.i18n.t('ghost_dismissed') || 'Opération ignorée' : 'Opération ignorée', 'info');
        }
    },

    async restoreReviewRow(csvId:string) {
        if (!this.previewData) return;
        const currentAcc = this.previewData.accounts[this.currentAccountIndex];
        if (currentAcc) {
            const tx = currentAcc.transactions.find(t => t.csv_id === csvId);
            if (tx) {
                tx._excluded = false;
                tx.is_dismissed = false;
                tx.is_auto_dismissed = false;
            }
            try {
                await API.post(`/api/bank-sync/restore-ghost/${encodeURIComponent(csvId)}`);
            } catch (_) {}
            this.renderReviewTable();
            this.showToast(window.i18n ? window.i18n.t('bank_sync_restored_success') || 'Opération réintégrée dans la synchronisation' : 'Opération réintégrée dans la synchronisation', 'success');
        }
    },

    // ── AUTO-CATÉGORISATION & NOMMAGE (Déterministe & IA) ───────────
    async classifyRowWithAI(csvId:string, _button?:HTMLButtonElement | null) {
        const currentAcc = this.previewData?.accounts[this.currentAccountIndex];
        const tx = currentAcc?.transactions.find(t => t.csv_id === csvId);
        if (!tx) return;


        tx._ai_analyzing = true;
        this.renderReviewTable();

        try {
            const rawLabel = tx.raw_description || tx.description;
            const txType = tx.type || (tx.amount && parseFloat(String(tx.amount)) > 0 ? 'income' : 'expense_var');
            const res = await API.post<Suggestion>('/api/smart-labels/simulate', {
                raw_label: rawLabel,
                use_ai_fallback: this.isAIEnabled(),
                tx_type: txType,
                amount: tx.amount ? parseFloat(String(tx.amount)) : null
            });

            tx._ai_analyzing = false;

            if (res) {
                if (res.description) {
                    tx.description = res.description;
                }
                if (res.category) {
                    tx.category = res.category;
                }
                tx.smart_suggested = true;
                tx.smart_source = res.source;
                tx.smart_confidence = res.confidence ?? 0.85;
                tx.smart_is_manual = !!res.is_manual;
                tx.smart_is_multi_category = !!res.is_multi_category;
                tx.smart_is_fallback = !!res.smart_is_fallback;
                tx.smart_is_new_category = !!res.smart_is_new_category;
                if (res.mapping_id) {
                    tx.smart_mapping_id = res.mapping_id;
                }
                tx._ai_just_updated = true;

                this.renderReviewTable();
                this.persistPendingData();

                setTimeout(() => {
                    delete tx._ai_just_updated;
                    if (statementReviewState.read().open) this.renderReviewTable();
                }, 3500);

                const isAi = (res.source === 'ai');
                const catName = res.category || (window.i18n ? window.i18n.t('uncategorized') || 'Non catégorisé' : 'Non catégorisé');
                let toastMsg = '';
                let toastType = 'success';
                if (!res.category) {
                    toastMsg = window.i18n ? (window.i18n.t('smart_label_no_category_found') || 'Aucune catégorie correspondante trouvée') : 'Aucune catégorie correspondante trouvée';
                    toastType = 'info';
                } else if (isAi) {
                    const toastTpl = window.i18n ? window.i18n.t('smart_label_ai_classified_toast') : "✨ Nommé '{name}' et classé dans '{category}'";
                    toastMsg = (toastTpl || "✨ Nommé '{name}' et classé dans '{category}'").replace('{name}', res.description || tx.description).replace('{category}', catName);
                } else {
                    toastMsg = window.i18n ? (window.i18n.t('smart_label_suggested_success') || 'Catégorie suggérée appliquée') : 'Catégorie suggérée appliquée';
                }
                this.showToast(toastMsg, toastType);
            } else {
                this.renderReviewTable();
            }
        } catch (err) {
            tx._ai_analyzing = false;
            this.renderReviewTable();
            this.showToast('Erreur : ' + (err instanceof Error && 'detail' in err && err.detail ? String(err.detail) : errorMessage(err)), 'error');
        }
    },

    categorizeRowAI(csvId:string, btnEl:HTMLButtonElement | null) {
        return this.classifyRowWithAI(csvId, btnEl);
    },

    async categorizeAllNewAI() {
        if (!this.isAIEnabled() || !this.previewData) return;

        const currentAcc = this.previewData.accounts[this.currentAccountIndex];
        if (!currentAcc || !currentAcc.transactions) return;

        const uncatTxs = currentAcc.transactions.filter(t => !t.is_reconciled && (!t.category || t.smart_is_fallback || (t.smart_source === 'multi_category' && !t.smart_is_manual)));
        if (uncatTxs.length === 0) {
            this.showToast('Toutes les nouvelles opérations sont déjà catégorisées.', 'info');
            return;
        }

        // Marquer visuellement les lignes en cours d'analyse
        uncatTxs.forEach(tx => {
            tx._ai_analyzing = true;
        });
        this.renderReviewTable();

        this.showAiBanner();
        statementReviewState.update({aiBusy:true});

        try {
            const rawLabels = Array.from(new Set(uncatTxs.map(t => t.raw_description || t.description)));
            const txTypesMap:Record<string,string> = {};
            uncatTxs.forEach(t => {
                const raw = t.raw_description || t.description;
                const rawAmt = typeof t.raw_amount !== 'undefined' ? parseFloat(String(t.raw_amount)) : (parseFloat(String(t.amount)) || 0);
                txTypesMap[raw] = rawAmt < 0 ? 'expense_var' : 'income';
            });

            const res = await API.post<{results:Record<string,Suggestion>}>('/api/smart-labels/resolve-batch', {
                labels: rawLabels,
                use_ai_fallback: true,
                auto_fallback_category: true,
                tx_types: txTypesMap
            });

            if (res && res.results) {
                let updatedCount = 0;
                uncatTxs.forEach(tx => {
                    tx._ai_analyzing = false;
                    const raw = tx.raw_description || tx.description;
                    const match = res.results[raw];
                    if (match) {
                        if (match.description && match.description !== raw) {
                            tx.description = match.description;
                        }
                        if (match.category) {
                            tx.category = match.category;
                        }
                        tx.smart_suggested = true;
                        tx.smart_source = match.source;
                        tx.smart_confidence = match.confidence ?? 0.85;
                        tx.smart_is_manual = !!match.is_manual;
                        tx.smart_is_multi_category = !!match.is_multi_category;
                        tx.smart_is_fallback = !!match.smart_is_fallback;
                        tx.smart_is_new_category = !!match.smart_is_new_category;
                        if (match.mapping_id) {
                            tx.smart_mapping_id = match.mapping_id;
                        }
                        tx._ai_just_updated = true;
                        updatedCount++;
                    }
                });

                this.renderReviewTable();
                this.updateReviewSummary();

                if (this.previewData) {
                    this.previewData._ai_analyzed = true;
                }
                const currentSig = this._getBatchSignature(this.previewData);
                if (currentSig) {
                    this._markBatchAnalyzed(currentSig);
                }
                this.persistPendingData();

                // Estomper l'animation de succès après 3.5s
                setTimeout(() => {
                    uncatTxs.forEach(tx => {
                        delete tx._ai_just_updated;
                    });
                    if (statementReviewState.read().open) this.renderReviewTable();
                }, 3500);

                if (updatedCount > 0) {
                    const successMsg = (window.i18n && window.i18n.tp)
                        ? window.i18n.tp('smart_review_ai_banner_success', { count: updatedCount })
                        : `Catégorisation IA terminée : ${updatedCount} opération(s) analysée(s)`;
                    this.showAiBanner(successMsg, true);
                    this.showToast(`${updatedCount} opération(s) traitée(s) par le pipeline IA !`, 'success');
                } else {
                    this.hideAiBanner();
                }
            } else {
                uncatTxs.forEach(tx => {
                    tx._ai_analyzing = false;
                });
                this.renderReviewTable();
                this.hideAiBanner();
            }
        } catch (err) {
            uncatTxs.forEach(tx => {
                tx._ai_analyzing = false;
            });
            this.renderReviewTable();
            this.hideAiBanner();
            this.showToast('Erreur IA en lot : ' + (err instanceof Error && 'detail' in err && err.detail ? String(err.detail) : errorMessage(err)), 'error');
        } finally {
            statementReviewState.update({aiBusy:false});
        }
    },

    updateReviewSummary() {
        if (!this.previewData?.accounts) return;

        const currentAcc = this.previewData.accounts[this.currentAccountIndex];
        const currentTxs = currentAcc?.transactions || [];

        // Compteurs pour le compte actuellement affiché
        const counts = this.previewData.accounts.map(account=>reviewCounts(account.transactions || []));
        const {fresh:accNew,reconciled:accReconciled,coming:accComing,ignored:accIgnored,comingAmount:accComingAmount} =
            counts[this.currentAccountIndex] ?? reviewCounts([]);

        statementReviewState.update({filterCounts:{
            pending:accNew+accReconciled+accComing,all:currentTxs.length,add:accNew,
            reconcile:accReconciled,coming:accComing,ignored:accIgnored,
        }});

        // Compteurs globaux pour le résumé
        let totalNew = 0;
        let totalReconciled = 0;
        let totalComing = 0;
        let totalIgnored = 0;

        for (const count of counts) {
            totalNew += count.fresh;
            totalReconciled += count.reconciled;
            totalComing += count.coming;
            totalIgnored += count.ignored;
        }

        const toAddStr = window.i18n.tp('bank_sync_summary_to_add', { count: totalNew });
        const toRecStr = window.i18n.tp('bank_sync_summary_to_reconcile', { count: totalReconciled });
        const comingStr = window.i18n.tp ? window.i18n.tp('bank_sync_summary_coming', { count: totalComing }) : `${totalComing} en attente en ligne`;
        const ignoredStr = (window.i18n.tp ? window.i18n.tp('bank_sync_summary_ignored', { count: totalIgnored }) : `${totalIgnored} déjà en base`).replace(/\(déjà en base\)/i, '(déjà traitées ou exclues)');

        // ── Badge solde fichier CSV ou solde bancaire ──
        const isCsvMode = this._reviewSource === 'csv_import';
        const t = (key:string)=>window.i18n.t(key);
        let balance:ReviewBalance|undefined;

        if (isCsvMode) {
            // Mode Import CSV — badge solde fichier
            const fileBalance = this.previewData?._fileBalance;
            if (fileBalance != null) {
                balance={kind:'file',title:t('import_file_balance_tooltip'),text:'📊 '+t('import_file_balance')+' : '+formatCurrency(Number(fileBalance)),bank:Number(fileBalance)};
            }
        } else if (currentAcc && typeof currentAcc.bank_balance === 'number' && typeof currentAcc.local_reconciled_balance === 'number') {
            const delta = Math.round((currentAcc.bank_balance - currentAcc.local_reconciled_balance) * 100) / 100;
            if (Math.abs(delta) < 0.005) {
                balance={kind:'synced',title:t('bank_sync_balance_tooltip_synced'),text:'🟢 '+t('bank_sync_balance_synced')+' ('+formatCurrency(currentAcc.bank_balance)+')',bank:currentAcc.bank_balance};
            } else {
                const diffFormatted = (delta > 0 ? '+' : '') + formatCurrency(delta);

                // Calculer l'impact net des opérations actives (non exclues) qui vont modifier le solde rapproché
                let netSyncImpact = 0.0;
                let hasResolvingTx = false;
                currentTxs.forEach(tx => {
                    const isIgnored = tx._excluded || tx.is_dismissed || tx.is_auto_dismissed || (tx.is_reconciled && tx.already_reconciled);
                    if (!isIgnored) {
                        const rawAmt = typeof tx.raw_amount !== 'undefined' ? parseFloat(String(tx.raw_amount)) : (parseFloat(String(tx.amount)) || 0);
                        if (!tx.is_coming) {
                            netSyncImpact += rawAmt;
                        }
                        if (tx._resolves_diff) {
                            hasResolvingTx = true;
                        }
                    }
                });

                const isResolvedBySync = hasResolvingTx || Math.abs(Math.round(netSyncImpact * 100) / 100 - delta) < 0.01;
                const isExplainedByComing = !isResolvedBySync && accComing > 0 && Math.abs(Math.abs(accComingAmount) - Math.abs(delta)) < 0.01;

                let explanationText = '';
                let note = '';
                if (isResolvedBySync) {
                    note = window.i18n ? window.i18n.t('bank_sync_delta_resolved_by_sync') || 'Sera résolu par la validation des opérations.' : 'Sera résolu par la validation des opérations.';
                    explanationText = ` • ${note}`;
                } else if (isExplainedByComing) {
                    note = window.i18n ? window.i18n.tp('bank_sync_delta_explained_by_coming', { count: accComing }) : `Correspond aux ${accComing} opération(s) en attente en ligne.`;
                    explanationText = ` • ${note}`;
                }

                const bank=currentAcc.bank_balance, local=currentAcc.local_reconciled_balance;
                balance={
                    kind:isResolvedBySync ? 'resolved' : isExplainedByComing ? 'coming' : 'difference',
                    title:isResolvedBySync ? t('bank_sync_delta_resolved_by_sync_tip') : isExplainedByComing ?
                        window.i18n.tp('bank_sync_delta_explained_by_coming',{count:accComing}) : t('bank_sync_balance_tooltip_diff'),
                    text:`${t('bank_sync_balance_diff')}${colon()}${diffFormatted} (${t('bank_review_bank')}${colon()}${formatCurrency(bank)} • ${t('bank_sync_reconciled_word')}${colon()}${formatCurrency(local)})${explanationText}`,
                    adjust:!isResolvedBySync && !isExplainedByComing ? ()=>this.openBalanceAdjustModal(currentAcc.account_id ?? null,currentAcc.account_name || t('th_account'),bank,local,delta) : undefined,
                    adjustLabel:t('bank_sync_balance_adjust_btn'),adjustTitle:t('bank_sync_balance_adjust_tooltip'),
                    bank,local,delta,note,
                };
            }
        }

        if (this.reviewMode === 'statement') {
            const accTxs = currentAcc?.transactions || [];
            const countAutoRec = accTxs.filter(t => t.audit_status === 'auto_reconciled' || (t.is_reconciled && !t.already_reconciled && !t.is_coming)).length;
            const countAutoCom = accTxs.filter(t => t.audit_status === 'auto_committed').length;
            const countPending = accTxs.filter(t => t.audit_status === 'pending_review' || (!t.audit_status && !t.is_reconciled && !t.is_dismissed && !t.is_auto_dismissed)).length;
            const countAlready = accTxs.filter(t => t.audit_status === 'already_reconciled' || (t.is_reconciled && t.already_reconciled)).length;

            const statementMetrics=[
                {count:accTxs.length,icon:'clipboard-text',key:'bank_review_statement_count',title:t('bank_review_statement_title')},
                {count:countAutoRec,icon:'robot',key:'bank_review_auto_reconciled',color:'var(--success)'},
                {count:countAutoCom,icon:'robot',key:'bank_review_auto_recorded',color:'var(--accent)'},
                {count:countPending,icon:'lightning',key:'bank_review_pending',color:'#d97706'},
                {count:countAlready,icon:'check-circle',key:'bank_review_already',color:'var(--text-muted)'},
            ];
            statementReviewState.update({summary:{metrics:statementMetrics.filter((metric,i)=>i===0 || metric.count>0).map(metric=>({
                ...metric,label:window.i18n.tp(metric.key,{count:metric.count}),
            })),balance}});
            return;
        }

        statementReviewState.update({summary:{metrics:[
            {icon:'plus',label:toAddStr},{icon:'link',label:toRecStr},
            ...(!isCsvMode && totalComing>0 ? [{icon:'hourglass',label:comingStr,color:'#d97706',title:t('bank_review_filter_coming'),click:()=>this.setReviewFilter('coming')}] : []),
            {icon:'eye-slash',label:ignoredStr,color:'var(--text-muted)'},
        ],balance}});
    },

    async commitSync() {
        if (!this.previewData) return;
        const isCsvImport = this._reviewSource === 'csv_import';

        // En mode CSV, vérifier que tous les comptes concernés sont assignés
        if (isCsvImport) {
            const unassignedAcc = this.previewData.accounts?.find(a => !a.account_id && a.transactions && a.transactions.some(t => !t._excluded));
            if (unassignedAcc) {
                this.showToast(window.i18n ? window.i18n.t('msg_select_account') || 'Veuillez sélectionner un compte pour chaque onglet avant de valider.' : 'Veuillez sélectionner un compte pour chaque onglet avant de valider.', 'warning');
                return;
            }
        } else if (!this.activeConnId) {
            return;
        }

        const allTxs:(Partial<Omit<ReviewOperation,'account_id'>> & {account_id?:number | null})[] = [];
        this.previewData.accounts.forEach(acc => {
            (acc.transactions || []).forEach(tx => {
                if (tx._excluded) return; // Ignorer les opérations décochées par l'utilisateur
                allTxs.push({
                    account_id: acc.account_id,
                    date_operation: tx.date_operation,
                    description: tx.description,
                    raw_description: tx.raw_description || tx.description,
                    amount: tx.raw_amount != null ? tx.raw_amount : tx.amount,
                    raw_amount: tx.raw_amount,
                    category: tx.category,
                    csv_id: tx.csv_id,
                    is_reconciled: tx.is_reconciled,
                    already_reconciled: tx.already_reconciled,
                    matched_db_id: tx.matched_db_id,
                    linked_by_hand: tx.linked_by_hand || undefined,
                    chosen_amount: tx.linked_by_hand ? tx.chosen_amount : undefined,
                    is_coming: !!tx.is_coming,
                    attachments: tx.attachments || null,
                    check_slip_number: tx.check_slip_number || null
                });
            });
        });

        if (allTxs.length === 0) {
            this.showToast(window.i18n ? window.i18n.t('bank_sync_no_selected_txs') || 'Aucune opération sélectionnée à valider.' : 'Aucune opération sélectionnée à valider.', 'warning');
            return;
        }

        try {
            const targetConnId = isCsvImport ? -1 : this.activeConnId;
            const res = await API.post<{imported:number;reconciled:number}>(`/api/bank-sync/connections/${targetConnId}/commit`, {
                transactions: allTxs,
                user_name: window.app?.currentUser || null,
                lang: window.i18n?.currentLang || 'fr'
            });

            // Mettre à jour le preview en conservant les opérations non traitées (décochées) et les opérations en attente banque
            const committedCsvSet = new Set(allTxs.filter(t => !t.is_coming).map(t => t.csv_id).filter(Boolean));
            let hasRemaining = false;
            if (this.previewData && this.previewData.accounts) {
                this.previewData.accounts.forEach(acc => {
                    if (acc.transactions) {
                        acc.transactions = acc.transactions.filter(t => !committedCsvSet.has(t.csv_id));
                        if (acc.transactions.length > 0) hasRemaining = true;
                    }
                });
            }

            this.closeReviewModal();

            if (isCsvImport) {
                if (hasRemaining) {
                    this.saveCachedPreview('csv_import', this.previewData);
                    this.saveCachedPreview(-1, this.previewData);
                } else {
                    this.clearCachedPreview('csv_import');
                    this.clearCachedPreview(-1);
                    this.clearMatchOverrides('csv_import');
                    this.clearMatchOverrides(-1);
                }
                const count = res.imported || allTxs.length;
                const recCount = res.reconciled || 0;
                let msg = window.i18n ? window.i18n.tp('msg_import_done', { count }) || `${count} opération(s) importée(s).` : `${count} opération(s) importée(s).`;
                if (recCount > 0) {
                    msg += ` (✔ ${recCount} rapprochée(s))`;
                }
                this.showToast(msg, 'success');
                await this.loadPendingSync(true);
            } else {
                if (this.activeConnId) {
                    if (hasRemaining) {
                        this.saveCachedPreview(this.activeConnId, this.previewData);
                    } else {
                        this.clearCachedPreview(this.activeConnId);
                        this.clearMatchOverrides(this.activeConnId);
                    }
                }
                const comingCount = allTxs.filter(t => t.is_coming).length;
                let toastMsg = (window.i18n && window.i18n.tp)
                    ? window.i18n.tp('bank_sync_commit_toast', { imported: res.imported, reconciled: res.reconciled }) || `Synchronisation validée : +${res.imported} ajoutée(s), ✔ ${res.reconciled} rapprochée(s)`
                    : `Synchronisation validée : +${res.imported} ajoutée(s), ✔ ${res.reconciled} rapprochée(s)`;
                if (comingCount > 0) {
                    const comingSuffix = (window.i18n && window.i18n.tp)
                        ? window.i18n.tp('bank_sync_commit_toast_coming', { count: comingCount }) || `, ⏳ ${comingCount} en attente banque`
                        : `, ⏳ ${comingCount} en attente banque`;
                    toastMsg += comingSuffix;
                }
                this.showToast(toastMsg, 'success');
                await this.loadConnections();
                await this.loadPendingSync(true);
            }

            // Rafraîchir toutes les vues
            if (window.OverviewView && window.OverviewView.init) {
                window.OverviewView.init();
            }
            if (window.AccountsView && window.AccountsView.loadData) {
                window.AccountsView.loadData();
            }
            if (window.TimelineView && window.TimelineView.loadData) {
                window.TimelineView.loadData();
            }
            if (window.AllOperationsView && window.AllOperationsView.loadData) {
                window.AllOperationsView.loadData();
            }
            if (window.BudgetsView && typeof window.BudgetsView.loadBudgets === 'function') {
                Promise.all([
                    window.BudgetsView.loadBudgets(),
                    window.BudgetsView.loadAllStatuses ? window.BudgetsView.loadAllStatuses() : Promise.resolve(),
                    window.BudgetsView.loadAutopilotSuggestions ? window.BudgetsView.loadAutopilotSuggestions() : Promise.resolve()
                ]).then(() => {
                    if (window.app?.currentView === 'budgets' && typeof window.BudgetsView.renderStatus === 'function') {
                        window.BudgetsView.renderStatus();
                    }
                }).catch(() => {});
            }
            if (window.app && window.app.refreshSidebar) {
                window.app.refreshSidebar();
            }
            window.dispatchEvent(new CustomEvent('budgets:refresh'));
        } catch (err) {
            this.showToast('Erreur lors de la validation : ' + (err instanceof Error && 'detail' in err && err.detail ? String(err.detail) : errorMessage(err)), 'error');
        }
    },

});
