import {accountMapping} from '../accounts/accountMapping';
import {balanceAdjustment,type AdjustmentValues} from './BalanceAdjustmentDialog';
import {controllerMethods} from '../controllerMethods';
import {errorMessage} from './vault';
import {signedAmount, type PendingAccount, type PendingData, type PendingOperation} from './pendingSummary';
import type {Connection} from './BankSyncScreen';

import {ghostLink} from './GhostLinkDialog';
import type {GhostLinkModel,GhostLinkValues} from './ghostLink';

interface PendingHost {
    connections: Connection[]; ghostTransactions: PendingOperation[]; pendingAccounts: PendingAccount[];
    pendingMatches: Record<string,PendingOperation>; pendingDiscrepancies: Record<string,unknown>; totalDiscrepancies: number;
    _ghostCategoryCache: Record<string,PendingOperation>; _ghostCategorizing: boolean;
    _inFlightPendingSyncPromise?: Promise<PendingData | null> | null;
    _lastPendingSyncData?: PendingData | null; _lastPendingSyncTime?: number; _isOpeningPendingReview?: boolean;
    activeConnId: number | null; previewData: PendingData | null; COOLDOWN_MS: number;
    addForceMatch(connId: number, csvId: string, dbId: number): void;
    ensureModalsExist(): void; isAIEnabled(): boolean;
    renderPendingSyncBox(data: PendingData): void; renderGhostBox(): void;
    showToast(message: string, type: string): void;
    getCachedPreview(id:number): {data: PendingData; timestamp:number} | null;
    saveCachedPreview(id:number, data: PendingData): void;
    openReviewModal(id:number, data:PendingData, accountId?:number | null, options?:object):Promise<void>;
    renderReviewTable(): void; triggerBackgroundSyncNow(): Promise<boolean>;
}

export const pendingActions = controllerMethods<PendingHost>()({

    async loadPendingSync(force = false): Promise<PendingData | null> {
        if (!force && this._lastPendingSyncData && this._lastPendingSyncTime && (Date.now() - this._lastPendingSyncTime < 10000)) {
            this.renderPendingSyncBox(this._lastPendingSyncData);
            return this._lastPendingSyncData;
        }
        if (this._inFlightPendingSyncPromise) {
            return this._inFlightPendingSyncPromise;
        }

        this._inFlightPendingSyncPromise = (async () => {
            try {
                const data = await API.get<PendingData>('/api/bank-sync/pending');
                this.pendingMatches = data?.matches_by_tx_id || {};
                this.pendingDiscrepancies = data?.discrepancies_by_tx_id || {};
                this.totalDiscrepancies = data?.total_discrepancies || 0;

                // Dédupliquer les comptes défensivement
                const seenAccKeys = new Set();
                const uniquePendingAccs: PendingAccount[] = [];
                (data?.accounts || []).forEach(acc => {
                    const k = acc.account_id ? `id_${acc.account_id}` : `name_${(acc.account_name || acc.name || '').trim().toLowerCase()}`;
                    if (!seenAccKeys.has(k)) {
                        seenAccKeys.add(k);
                        uniquePendingAccs.push(acc);
                    }
                });
                this.pendingAccounts = uniquePendingAccs;

                // Extraire toutes les opérations fantômes (non encore rapprochées)
                this.ghostTransactions = [];
                this._ghostCategoryCache = this._ghostCategoryCache || {};
                const seenGhostKeys = new Set();
                if (this.pendingAccounts && this.pendingAccounts.length > 0) {
                    this.pendingAccounts.forEach(acc => {
                        const connId = acc.connection_id || 0;
                        const connLabel = acc.connection_label || '';
                        const accId = acc.account_id;
                        const accName = acc.account_name || acc.name || `Compte #${accId}`;
                        (acc.transactions || []).forEach(tx => {
                            if (!tx.is_reconciled && !tx.is_dismissed && !tx.is_auto_dismissed && !tx._excluded) {
                                const ghostKey = tx.csv_id || `${accId}_${tx.date_operation}_${tx.raw_amount}_${tx.description}`;
                                if (seenGhostKeys.has(ghostKey)) return;
                                seenGhostKeys.add(ghostKey);

                                const key = tx.raw_description || tx.description || '';
                                const cached = this._ghostCategoryCache[key];
                                const ghost = {
                                    ...tx,
                                    account_id: tx.account_id || accId,
                                    account_name: accName,
                                    connection_id: connId,
                                    connection_label: connLabel
                                };
                                if (cached) {
                                    if (cached.description) ghost.description = cached.description;
                                    if (cached.category && !ghost.category) ghost.category = cached.category;
                                    if (cached.smart_suggested) ghost.smart_suggested = true;
                                    if (cached.smart_source) ghost.smart_source = cached.smart_source;
                                }
                                this.ghostTransactions.push(ghost);
                            }
                        });
                    });
                }

                // Auto-catégorisation Smart Labels (local/instantané) et IA en tâche de fond (non bloquante)
                if (this.ghostTransactions.some(g => !g.category && g.description)) {
                    this.autoCategorizeGhosts().catch(e => console.warn('[BankSync] Erreur auto-catégorisation en arrière-plan:', e));
                }

                this.renderPendingSyncBox(data);
                this._lastPendingSyncData = data;
                this._lastPendingSyncTime = Date.now();
                return data;
            } catch (e) {
                console.warn('[BankSync] Erreur chargement pending sync:', e);
                return null;
            } finally {
                this._inFlightPendingSyncPromise = null;
            }
        })();

        return this._inFlightPendingSyncPromise;
    },

    async autoCategorizeGhosts() {
        if (this._ghostCategorizing) return;
        const toCat = this.ghostTransactions.filter(g => !g.category && g.description);
        if (!toCat.length) return;
        this._ghostCategorizing = true;
        this._ghostCategoryCache = this._ghostCategoryCache || {};

        try {
            // 1. Résolution Smart Label locale instantanée (Règles & Historique)
            const rawLabels = Array.from(new Set(toCat.map(g => g.raw_description || g.description)));
            try {
                const smartRes = await API.post<{results: Record<string,{description: string; source: string; category?: string}>}>('/api/smart-labels/resolve-batch', { labels: rawLabels });
                if (smartRes && smartRes.results) {
                    this.ghostTransactions.forEach(g => {
                        const raw = g.raw_description || g.description || '';
                        const r = smartRes.results[raw];
                        if (r && (r.source === 'rule' || r.source === 'history')) {
                            g.description = r.description;
                            g.smart_suggested = true;
                            g.smart_source = r.source;
                            if (!g.category && r.category) {
                                g.category = r.category;
                            }
                            this._ghostCategoryCache[raw] = {
                                description: g.description,
                                category: g.category,
                                smart_suggested: true,
                                smart_source: r.source
                            };
                        }
                    });
                }
            } catch (errSmart) {
                console.warn('[BankSync] Erreur Smart Label batch:', errSmart);
            }

            // 2. Fallback IA pour les opérations restantes sans catégorie (si activée)
            if (this.isAIEnabled()) {
                const stillUncat = this.ghostTransactions.filter(g => !g.category && g.description);
                if (stillUncat.length > 0) {
                    const descriptions = Array.from(new Set(stillUncat.map(g => g.description)));
                    const res = await API.post<{categories: Record<string,string>}>('/api/ai/categorize_batch', { descriptions });
                    if (res && res.categories) {
                        this.ghostTransactions.forEach(g => {
                            if (!g.category && res.categories[g.description ?? '']) {
                                g.category = res.categories[g.description ?? ''];
                                const raw = g.raw_description || g.description || '';
                                this._ghostCategoryCache[raw] = {
                                    description: g.description,
                                    category: g.category,
                                    smart_suggested: true,
                                    smart_source: 'ai'
                                };
                            }
                        });
                    }
                }
            }

            // Re-render ghost box in current view
            this.renderGhostBox();
            // Re-render unreconciled table in Vue d'ensemble if present
            if (window.OverviewView && typeof window.OverviewView._renderUnreconciled === 'function' && window.OverviewView._transactions) {
                window.OverviewView._renderUnreconciled(window.OverviewView._transactions);
            }
        } catch(e) {
            console.warn('[BankSync] Erreur auto-catégorisation des fantômes:', e);
        } finally {
            this._ghostCategorizing = false;
        }
    },

    async refreshActiveViews(highlightTxId: number | null = null) {
        await this.loadPendingSync(true);
        if (window.app && typeof window.app.refreshActiveView === 'function') {
            await window.app.refreshActiveView({ highlightTxId });
        }
        if (window.app && typeof window.app.refreshSidebar === 'function') {
            await window.app.refreshSidebar();
        }
        window.dispatchEvent(new CustomEvent('budgets:refresh'));
        window.dispatchEvent(new CustomEvent('bank_sync_completed'));
        window.dispatchEvent(new CustomEvent('transactions_updated'));
    },

    async validateGhostRow(csvId: string) {
        const ghost = this.ghostTransactions.find(g => g.csv_id === csvId);
        if (!ghost) return;


        try {
            const res = await API.post<{result?: {created_ids?: number[]; transactions?: {id: number}[]}}>('/api/bank-sync/commit-ghost', {
                connection_id: (typeof ghost.connection_id !== 'undefined' && ghost.connection_id !== null) ? ghost.connection_id : 0,
                transaction: ghost,
                user_name: window.app?.currentUser || null,
                lang: window.i18n?.currentLang || 'fr'
            });
            const createdTxId = res?.result?.created_ids?.[0] || res?.result?.transactions?.[0]?.id;
            if (createdTxId) {
                if (window.TimelineView) window.TimelineView._pendingHighlightTxId = createdTxId;
                if (window.AllOperationsView) window.AllOperationsView._pendingHighlightTxId = createdTxId;
                if (window.OverviewView) window.OverviewView._pendingHighlightTxId = createdTxId;
            }
            this.ghostTransactions = this.ghostTransactions.filter(g => g.csv_id !== csvId);
            this.showToast(window.i18n ? window.i18n.t('ghost_validated') || 'Opération validée' : 'Opération validée', 'success');
            await this.refreshActiveViews(createdTxId);
        } catch (err) {
            this.showToast('Erreur validation : ' + (errorMessage(err)), 'error');
        }
    },

    async dismissGhostRow(csvId: string) {

        try {
            await API.post(`/api/bank-sync/dismiss-ghost/${encodeURIComponent(csvId)}`);
            this.ghostTransactions = this.ghostTransactions.filter(g => g.csv_id !== csvId);
            this.showToast(window.i18n ? window.i18n.t('ghost_dismissed') || 'Opération ignorée' : 'Opération ignorée', 'info');
            await this.refreshActiveViews();
        } catch (err) {
            this.showToast('Erreur : ' + (errorMessage(err)), 'error');
        }
    },

    editGhostRow(csvId: string) {
        const ghost = this.ghostTransactions.find(g => g.csv_id === csvId);
        if (!ghost) return;
        if (window.FormView && typeof window.FormView.openGhost === 'function') {
            window.FormView.openGhost(ghost);
        }
    },

    async commitAllGhosts() {
        const count = this.ghostTransactions.length;
        if (count === 0) {
            this.showToast('Aucune nouvelle opération à valider.', 'info');
            return;
        }
        const confirmMsg = (window.i18n ? window.i18n.t('ghost_commit_all_confirm') || 'Valider {count} nouvelle(s) opération(s) d\'un seul coup ?' : 'Valider {count} nouvelle(s) opération(s) d\'un seul coup ?').replace('{count}', String(count));
        if (typeof showInlineConfirm === 'function') {
            const ok = await showInlineConfirm(window.i18n ? window.i18n.t('title_confirmation') || 'Confirmation' : 'Confirmation', confirmMsg);
            if (!ok) return;
        }
        try {
            const res = await API.post<{created_ids?: number[]; committed_count?: number}>('/api/bank-sync/commit-all-ghosts', {
                user_name: window.app?.currentUser || null,
                lang: window.i18n?.currentLang || 'fr'
            });
            const committed = res?.committed_count || count;
            const firstCreatedId = res?.created_ids?.[0];
            if (firstCreatedId) {
                if (window.TimelineView) window.TimelineView._pendingHighlightTxId = firstCreatedId;
                if (window.AllOperationsView) window.AllOperationsView._pendingHighlightTxId = firstCreatedId;
                if (window.OverviewView) window.OverviewView._pendingHighlightTxId = firstCreatedId;
            }
            const toastMsg = (window.i18n ? window.i18n.t('ghost_committed_success') || '{count} opération(s) validée(s) avec succès' : '{count} opération(s) validée(s) avec succès').replace('{count}', String(committed));
            this.showToast(toastMsg, 'success');
            this.ghostTransactions = [];
            await this.refreshActiveViews(firstCreatedId);
        } catch (err) {
            this.showToast('Erreur validation en lot : ' + (errorMessage(err)), 'error');
        }
    },

    async _firstStatementNeeded(connId: number | null) {
        const conns = await API.get<Connection[]>('/api/bank-sync/connections').catch(() => []);
        const mapped = (conns || []).filter(c => c.is_active
            && (!connId || connId === -1 || c.id === connId)
            && Object.keys(accountMapping(c.account_mapping)).length > 0);
        // Une tentative toute récente sans résultat : cliquer de nouveau ne doit pas rappeler la banque en boucle
        const recent = (c: Connection) => c.last_sync_at && Date.now() - new Date(c.last_sync_at).getTime() < this.COOLDOWN_MS;
        return mapped.length > 0 && !mapped.some(recent);
    },

    async openLastStatementModal(connId: number | null = null) {
        if (this._isOpeningPendingReview) return;
        this._isOpeningPendingReview = true;
        try {
            this.ensureModalsExist();
            const url = (connId && connId !== -1)
                ? `/api/bank-sync/last-statement?conn_id=${connId}`
                : '/api/bank-sync/last-statement';
            const statementData = await API.get<PendingData>(url);
            let pendingData = null;
            try {
                pendingData = await API.get<PendingData>('/api/bank-sync/pending');
            } catch (_) {}

            const hasStmt = statementData && statementData.accounts && statementData.accounts.length > 0;
            const hasPend = pendingData && pendingData.accounts && pendingData.accounts.length > 0;

            if (!hasStmt && !hasPend) {
                // Aucune copie à montrer : le seul cas où consulter justifie un vrai relevé
                if (await this._firstStatementNeeded(connId)) {
                    this.showToast(window.i18n.t('bank_sync_first_statement'), 'info');
                    await this.triggerBackgroundSyncNow();
                    return;
                }
                this.showToast(window.i18n ? window.i18n.t('bank_sync_no_statement_available') || 'Aucun relevé récent enregistré.' : 'Aucun relevé récent enregistré.', 'info');
                return;
            }

            const targetConnId = connId || statementData?.conn_id || (pendingData?.accounts?.[0]?.connection_id) || 1;
            await this.openReviewModal(targetConnId, pendingData || { accounts: [] }, null, {
                initialMode: 'statement',
                statementData: statementData
            });
        } catch (e) {
            console.error('[BankSync] Erreur ouverture dernier relevé:', e);
            this.showToast('Erreur ouverture dernier relevé : ' + (errorMessage(e) || e), 'error');
        } finally {
            this._isOpeningPendingReview = false;
        }
    },

    async openPendingReviewModal(_triggerEl: HTMLElement | null = null, targetAccountId: number | null = null, preferredConnId: number | null = null) {
        if (this._isOpeningPendingReview) return;
        this._isOpeningPendingReview = true;

        try {
            this.ensureModalsExist();
            let data = null;
            try {
                data = await API.get<PendingData>('/api/bank-sync/pending');
            } catch (_) {}

            let statementData = null;
            try {
                const stmtUrl = (preferredConnId && preferredConnId !== -1)
                    ? `/api/bank-sync/last-statement?conn_id=${preferredConnId}`
                    : '/api/bank-sync/last-statement';
                statementData = await API.get<PendingData>(stmtUrl);
            } catch (_) {}

            const hasPendingTxs = (data?.accounts || []).some(acc =>
                (acc.transactions || []).some(tx => !tx._excluded && !tx.is_dismissed && !tx.is_auto_dismissed && (!tx.is_reconciled || !tx.already_reconciled || tx.is_coming))
            );
            const hasStatementTxs = (statementData?.accounts || []).some(acc => (acc.transactions || []).length > 0);

            if (hasPendingTxs || hasStatementTxs) {
                const firstConnId = preferredConnId || (data?.accounts?.[0]?.connection_id != null ? data.accounts[0].connection_id : (statementData?.conn_id != null ? statementData.conn_id : (this.connections?.[0]?.id || 1)));
                const isCsv = firstConnId === -1;
                await this.openReviewModal(firstConnId, {
                    _source: isCsv ? 'csv_import' : 'bank_sync',
                    connection_id: firstConnId,
                    accounts: data?.accounts || []
                }, targetAccountId, {
                    initialMode: hasPendingTxs ? 'pending' : 'statement',
                    statementData: statementData
                });
                return;
            }

            // Fallback : vérifier le cache local des connexions actives
            if (this.connections && this.connections.length > 0) {
                for (const conn of this.connections) {
                    const cached = this.getCachedPreview(conn.id);
                    if (cached && cached.data && cached.data.accounts && cached.data.accounts.length > 0) {
                        await this.openReviewModal(conn.id, cached.data, targetAccountId);
                        return;
                    }
                }
            }

            this.showToast(window.i18n ? window.i18n.t('bank_sync_no_statement_available') || 'Aucun relevé récent enregistré.' : 'Aucun relevé récent enregistré.', 'info');
        } catch (e) {
            console.error('[BankSync] Erreur ouverture des opérations en attente:', e);
            this.showToast('Erreur ouverture des opérations en attente : ' + (errorMessage(e) || e), 'error');
        } finally {
            this._isOpeningPendingReview = false;
        }
    },

    // ── RAPPROCHEMENT EN 1 CLIC (Depuis Dashboard ou Historique) ─────
    async reconcileFast(txId: number) {
        try {
            const res = await API.post(`/api/bank-sync/reconcile-fast/${txId}`);
            this.showToast(window.i18n ? window.i18n.t('bank_sync_reconciled_success') || 'Opération rapprochée avec succès !' : 'Opération rapprochée avec succès !', 'success');

            // Retirer de pendingMatches localement
            if (this.pendingMatches && this.pendingMatches[txId]) {
                delete this.pendingMatches[txId];
            }

            if (window.TimelineView) window.TimelineView._pendingHighlightTxId = txId;
            if (window.AllOperationsView) window.AllOperationsView._pendingHighlightTxId = txId;
            if (window.OverviewView) window.OverviewView._pendingHighlightTxId = txId;

            await this.refreshActiveViews();
        } catch (err) {
            this.showToast('Erreur rapprochement : ' + (errorMessage(err)), 'error');
        }
    },

    async reconcileAllPending() {
        try {
            const res = await API.post<{reconciled_count: number}>('/api/bank-sync/reconcile-all-pending');
            const count = res?.reconciled_count || 0;
            this.showToast(`${count} opération(s) rapprochée(s) avec succès !`, 'success');
            this.pendingMatches = {};

            await this.refreshActiveViews();
        } catch (err) {
            this.showToast('Erreur : ' + (errorMessage(err)), 'error');
        }
    },

    // ── AJUSTEMENT DU SOLDE EN 1 CLIC (Gestion des écarts sans opération) ──
    openBalanceAdjustModal(accountId: number | null, accountName: string, bankBalance: number, localBalance: number, delta: number) {
        this.ensureModalsExist();
        const raw=window.app?.categoriesList ?? [];
        const categories=raw.length ? raw.map(c => typeof c==='string' ? c : c.name).filter(Boolean) : ['Intérêts','Épargne','Frais bancaires','Autre'];
        balanceAdjustment.current?.open({accountId,accountName,bankBalance,localBalance,delta,categories});
    },

    closeBalanceAdjustModal() {balanceAdjustment.current?.close();},

    async saveBalanceAdjustment({accountId:accId,delta,mode,description,category}:AdjustmentValues) {
        const payload={
            mode,delta,transaction_date:new Date().toISOString().split('T')[0],
            transaction_description:description || (delta>=0?'Intérêts annuels':'Régularisation bancaire'),
            transaction_category:category || (delta>=0?'Intérêts':'Frais bancaires'),
        };
        try {
            const res = await API.post<{action_id?: number}>(`/api/accounts/${accId}/reconcile-balance-delta`, payload);
            const successMsg = window.i18n ? window.i18n.t('toast_balance_adjusted_success') || 'Solde du compte ajusté avec succès !' : 'Solde du compte ajusté avec succès !';
            if (typeof showUndoToast === 'function' && res.action_id) {
                showUndoToast(successMsg, res.action_id, () => this.refreshActiveViews());
            } else {
                this.showToast(successMsg, 'success');
            }
            // L’écriture a déjà été enregistrée, même si l’actualisation locale échoue.
            try {await this.refreshActiveViews();}
            catch (error) {console.warn('[BankSync] Actualisation après ajustement indisponible :',error);}
            return true;
        } catch (err) {
            console.error('[BankSync] Erreur ajustement solde:', err);
            this.showToast('Erreur lors de l\'ajustement du solde : ' + (errorMessage(err)), 'error');
            return false;
        }
    },


    // ── LIAISON MANUELLE GHOST -> TRANSACTION DB ─────────────────────
    openLinkGhostModal(csvId:string) {
        const ghost=this.ghostTransactions.find(item => item.csv_id===csvId);
        if (!ghost) return;
        this.ensureModalsExist();
        ghostLink.current?.open({ghost});
    },

    closeLinkGhostModal() {ghostLink.current?.close();},

    async saveGhostLink({ghost,review}:GhostLinkModel,{target,description:finalDesc,amount:finalAmount,category:finalCat,date}:GhostLinkValues) {
        // ── MODE REVIEW : modification en RAM uniquement ──
        if (review) {
            const ctx = review;
            const acc = this.previewData?.accounts?.[ctx.accountIndex];
            const tx = acc?.transactions?.find(t => t.csv_id === ctx.csvId);

            if (!tx || !acc || ctx.connectionId !== this.activeConnId || (acc.account_id ?? undefined) !== ghost.account_id) return false;
            tx.is_reconciled = true;
            tx.already_reconciled = false;
            tx.matched_db_id = target.id;
            tx.db_description = target.description;
            tx.description = finalDesc;
            tx.amount = finalAmount;
            tx.linked_by_hand = true;
            tx.chosen_amount = finalAmount;
            tx.category = finalCat;
            tx.is_mirror_transfer = false;
            tx.is_orphan_transfer_link = false;

            // Persister le lien forcé (survit au F5 et au re-evaluate)
            if (this.activeConnId && this.previewData) {
                this.addForceMatch(this.activeConnId, ctx.csvId, target.id);
                this.saveCachedPreview(this.activeConnId, this.previewData);
            }

            this.renderReviewTable();
            const successMsg = window.i18n ? window.i18n.t('bank_sync_relink_review_success') || 'Opération liée avec succès !' : 'Opération liée avec succès !';
            this.showToast(successMsg, 'success');
            return true;
        }

        const isComing = !!ghost.is_coming;
        const finalReconDate = date || (isComing ? '' : new Date().toISOString().split('T')[0]);

        try {
            const res = await API.post('/api/bank-sync/link-ghost', {
                csv_id: ghost.csv_id,
                target_tx_id: target.id,
                description: finalDesc,
                amount: finalAmount,
                category: finalCat,
                is_coming: isComing,
                reconciliation_date: finalReconDate || null
            });

            this.ghostTransactions = this.ghostTransactions.filter(g => g.csv_id !== ghost.csv_id);

            // Propager le highlight pour la ligne ciblée modifiée/rapprochée
            if (window.TimelineView) window.TimelineView._pendingHighlightTxId = target.id;
            if (window.AllOperationsView) window.AllOperationsView._pendingHighlightTxId = target.id;
            if (window.OverviewView) window.OverviewView._pendingHighlightTxId = target.id;

            const successMsg = isComing
                ? (window.i18n ? window.i18n.t('ghost_link_coming_success') || 'Opération liée avec succès (en attente banque)' : 'Opération liée avec succès (en attente banque)')
                : (window.i18n ? window.i18n.t('ghost_link_success') || 'Opération liée et rapprochée avec succès !' : 'Opération liée et rapprochée avec succès !');
            this.showToast(successMsg, 'success');

            try {await this.refreshActiveViews(target.id);}
            catch (error) {console.warn('[BankSync] Actualisation après liaison indisponible :',error);}
            return true;
        } catch (err) {
            console.error('[BankSync] Erreur liaison ghost:', err);
            this.showToast('Erreur lors de la liaison : ' + (errorMessage(err)), 'error');
            return false;
        }
    }
});
