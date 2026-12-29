import type {JournalPending,PendingBalance} from './PendingOperations';
import {bankPending} from './PendingControls';
import {controllerMethods} from '../controllerMethods';

export interface PendingOperation {
    connection_id?: number; is_mirror_transfer?: boolean; is_orphan_transfer_link?: boolean;
    csv_id?: string; matched_db_id?: number; account_id?: number; account_name?: string;
    date_operation?: string; description?: string; raw_description?: string; db_description?: string; category?: string | null;
    raw_amount?: number | string; amount?: number | string; type?: string;
    is_reconciled?: boolean; already_reconciled?: boolean; is_coming?: boolean; match_unsure?: boolean;
    linked_by_hand?: boolean; chosen_amount?: number;
    is_dismissed?: boolean; is_auto_dismissed?: boolean; _excluded?: boolean; _resolves_diff?: boolean;
    smart_suggested?: boolean; smart_source?: string; smart_confidence?: number; smart_is_manual?: boolean;
    smart_is_multi_category?: boolean; smart_is_fallback?: boolean;
}
export interface PendingAccount {
    connection_id?: number; connection_label?: string; account_id?: number; account_name?: string; name?: string; section_title?: string;
    bank_balance?: number | null; local_reconciled_balance?: number | null; transactions?: PendingOperation[];
}
export interface PendingData {
    _source?: string; connection_id?: number;
    conn_id?: number; discrepancies_by_tx_id?: Record<string,unknown>; accounts?: PendingAccount[]; matches_by_tx_id?: Record<string, PendingOperation>;
    total_matches?: number; total_confirmed_matches?: number; total_coming_matches?: number; total_discrepancies?: number; total_new?: number;
}
interface PendingHost {
    connections: unknown[];
    ghostTransactions: PendingOperation[];
    pendingAccounts: PendingAccount[];
    previewData?: PendingData | null;
    _lastPendingSyncData?: PendingData | null;
    _lastPendingSyncTime?: number;
    pendingMatches: Record<string,PendingOperation>;
    reconcileAllPending():void; commitAllGhosts():void; openPendingReviewModal(trigger:HTMLElement,id?:number):void;
    openBalanceAdjustModal(id:number|null,name:string,bank:number,local:number,delta:number):void;
    validateGhostRow(id:string):void; openLinkGhostModal(id:string):void; editGhostRow(id:string):void; dismissGhostRow(id:string):void;
    clearAllCaches(): Promise<void>;
}

export function signedAmount(tx: PendingOperation) {
    return tx.raw_amount !== undefined ? parseFloat(String(tx.raw_amount)) : parseFloat(String(tx.amount)) || 0;
}

function accountName(id: number | undefined, label: string | undefined, fallback: string) {
    return label || window.app?.accounts?.find(account => account.id === id)?.name
        || (id !== undefined && window.OverviewView?._accountsMap?.[id]?.name) || fallback;
}

function summaryRow(tx: PendingOperation, account: string, matched: boolean) {
    const amount = signedAmount(tx);
    return {date_operation:tx.date_operation, account_name:account, amount,
        description:(matched && tx.db_description) || tx.description || tx.raw_description || '—',
        type:tx.type || (amount >= 0 ? 'income' : 'expense')};
}

function newestFirst(a: PendingOperation, b: PendingOperation) {
    return String(b.date_operation || '').localeCompare(String(a.date_operation || ''));
}

export const pendingSummary = controllerMethods<PendingHost>()({
    getConfirmedMatchesList(pendingData?: PendingData | null) {
        const list: ReturnType<typeof summaryRow>[] = [];
        const seenIds = new Set();
        if (pendingData && pendingData.accounts) {
            pendingData.accounts.forEach(acc => {
                const accName = accountName(acc.account_id, acc.account_name || acc.name, 'Compte #' + acc.account_id);
                (acc.transactions || []).forEach(tx => {
                    if (tx.is_reconciled && !tx.already_reconciled && !tx.is_coming && !tx.match_unsure && tx.matched_db_id) {
                        if (seenIds.has(tx.matched_db_id)) return;
                        seenIds.add(tx.matched_db_id);
                        list.push(summaryRow(tx, accName, true));
                    }
                });
            });
        }
        if (list.length === 0 && pendingData && pendingData.matches_by_tx_id) {
            Object.entries(pendingData.matches_by_tx_id).forEach(([dbId, tx]) => {
                if (!tx.is_coming) {
                    if (seenIds.has(dbId)) return;
                    seenIds.add(dbId);
                    const accName = accountName(tx.account_id, tx.account_name, '—');
                    list.push(summaryRow(tx, accName, true));
                }
            });
        }
        list.sort(newestFirst);
        return list;
    },

    getGhostTransactionsList(pendingData?: PendingData | null) {
        const list: ReturnType<typeof summaryRow>[] = [];
        const seenKeys = new Set();
        if (this.ghostTransactions && this.ghostTransactions.length > 0) {
            this.ghostTransactions.forEach(g => {
                const k = g.csv_id || `${g.account_id}_${g.date_operation}_${g.raw_amount}_${g.description}`;
                if (seenKeys.has(k)) return;
                seenKeys.add(k);
                const accName = accountName(g.account_id, g.account_name, 'Compte #' + g.account_id);
                list.push(summaryRow(g, accName, false));
            });
        } else if (pendingData && pendingData.accounts) {
            pendingData.accounts.forEach(acc => {
                const accName = accountName(acc.account_id, acc.account_name || acc.name, 'Compte #' + acc.account_id);
                (acc.transactions || []).forEach(tx => {
                    if (!tx.is_reconciled && !tx.is_dismissed && !tx.is_auto_dismissed && !tx._excluded) {
                        const k = tx.csv_id || `${acc.account_id}_${tx.date_operation}_${tx.raw_amount}_${tx.description}`;
                        if (seenKeys.has(k)) return;
                        seenKeys.add(k);
                        list.push(summaryRow(tx, accName, false));
                    }
                });
            });
        }
        list.sort(newestFirst);
        return list;
    },

    pendingControlsActions() {
        return {
            reconcile: () => this.reconcileAllPending(),
            commit: () => this.commitAllGhosts(),
            review: (button:HTMLButtonElement) => this.openPendingReviewModal(button),
        };
    },

    renderPendingSyncBox(data: PendingData) {
        if (!bankPending.current) return;

        const totalMatches = data?.total_matches || 0;
        const totalConfirmedMatches = typeof data?.total_confirmed_matches === 'number'
            ? data.total_confirmed_matches
            : Object.values(data?.matches_by_tx_id || {}).filter(m => !m.is_coming).length;
        const totalComingMatches = typeof data?.total_coming_matches === 'number'
            ? data.total_coming_matches
            : Object.values(data?.matches_by_tx_id || {}).filter(m => m.is_coming).length;
        const totalNew = data?.total_new || 0;
        const totalDiscrepancies = data?.total_discrepancies || 0;
        const hasPendingAccounts = Boolean(data?.accounts && data.accounts.length > 0);
        const hasConnections = (this.connections && this.connections.length > 0) || hasPendingAccounts;

        if (!hasConnections || (totalMatches === 0 && totalNew === 0 && totalDiscrepancies === 0)) {
            bankPending.current.update(null);
            return;
        }

        bankPending.current.update({
            confirmed:totalConfirmedMatches, coming:totalComingMatches, fresh:totalNew, reviewVisible:hasPendingAccounts,
            confirmedItems:this.getConfirmedMatchesList(data), freshItems:this.getGhostTransactionsList(data),
            ...this.pendingControlsActions(), purge:() => this.promptPurgeAllCaches(),
        });
    },

    async promptPurgeAllCaches() {
        const title = window.i18n ? window.i18n.t('title_confirmation') || 'Confirmation' : 'Confirmation';
        const msg = window.i18n ? window.i18n.t('bank_sync_purge_confirm') || 'Vider tout le sas de synchronisation ? Cette action est irréversible.' : 'Vider tout le sas de synchronisation ? Cette action est irréversible.';
        const ok = await showInlineConfirm(title, msg);
        if (ok) {
            await this.clearAllCaches();
        }
    },

    computeAccountBalanceSyncStatus(acc: PendingAccount, ghosts: PendingOperation[] = []) {
        const bankBal = (typeof acc.bank_balance === 'number') ? acc.bank_balance : null;
        const localBal = (typeof acc.local_reconciled_balance === 'number') ? acc.local_reconciled_balance : null;
        if (bankBal === null || localBal === null) {
            return { hasBalances: false as const };
        }

        const delta = Math.round((bankBal - localBal) * 100) / 100;
        if (Math.abs(delta) < 0.005) {
            return {
                hasBalances: true as const,
                delta: 0,
                isSynced: true,
                isResolvedBySync: false,
                isExplainedByComing: false,
                bankBal,
                localBal
            };
        }

        const accGhosts = (ghosts || []).filter(g => String(g.account_id) === String(acc.account_id));
        const allTxs = (acc.transactions && acc.transactions.length > 0)
            ? acc.transactions
            : accGhosts;

        let netSyncImpact = 0.0;
        let hasResolvingTx = false;
        let accComingCount = 0;
        let accComingAmount = 0.0;

        allTxs.forEach(tx => {
            const isIgnored = tx._excluded || tx.is_dismissed || tx.is_auto_dismissed || (tx.is_reconciled && tx.already_reconciled);
            if (!isIgnored) {
                const rawAmt = signedAmount(tx);
                if (tx.is_coming) {
                    accComingCount++;
                    accComingAmount += rawAmt;
                } else {
                    netSyncImpact += rawAmt;
                }
                if (tx._resolves_diff || Math.abs(rawAmt - delta) < 0.005) {
                    hasResolvingTx = true;
                    tx._resolves_diff = true;
                }
            }
        });

        // Si acc.transactions ne contenait pas certains fantômes présents dans ghosts, les incorporer
        if (acc.transactions && acc.transactions.length > 0 && accGhosts.length > 0) {
            const knownCsvIds = new Set(allTxs.map(t => t.csv_id).filter(Boolean));
            accGhosts.forEach(g => {
                if (g.csv_id && knownCsvIds.has(g.csv_id)) return;
                const rawAmt = signedAmount(g);
                if (g.is_coming) {
                    accComingCount++;
                    accComingAmount += rawAmt;
                } else {
                    netSyncImpact += rawAmt;
                }
                if (g._resolves_diff || Math.abs(rawAmt - delta) < 0.005) {
                    hasResolvingTx = true;
                    g._resolves_diff = true;
                }
            });
        }

        netSyncImpact = Math.round(netSyncImpact * 100) / 100;
        const isResolvedBySync = hasResolvingTx || Math.abs(netSyncImpact - delta) < 0.01;
        const isExplainedByComing = !isResolvedBySync && accComingCount > 0 && Math.abs(Math.abs(accComingAmount) - Math.abs(delta)) < 0.01;

        return {
            hasBalances: true as const,
            delta,
            isSynced: false,
            isResolvedBySync,
            isExplainedByComing,
            netSyncImpact,
            accComingCount,
            accComingAmount,
            bankBal,
            localBal
        };
    },

    smartOrigin(g: PendingOperation) {
        if (!g.smart_suggested) return;
        const conf = typeof g.smart_confidence === 'number' ? Math.round(g.smart_confidence * 100) : 85;
        let icon = '💡';
        let tip = window.i18n ? window.i18n.t('smart_label_suggested') || 'Suggéré d’après votre historique' : 'Suggéré d’après votre historique';

        if (g.smart_source === 'ai') {
            icon = '✨';
            tip = (window.i18n && window.i18n.tp)
                ? window.i18n.tp('smart_review_badge_ai_tip', { confidence: conf })
                : `🤖 Nommé et classé par l'IA locale (${conf}%)`;
        } else if (g.smart_is_manual) {
            icon = '🛡️';
            tip = (window.i18n && window.i18n.t('smart_review_badge_manual_tip')) || '🏷️ Règle manuelle sanctuarisée';
        } else if (g.smart_source === 'rule') {
            icon = '🤖';
            tip = (window.i18n && window.i18n.t('smart_review_badge_learned_tip')) || '🤖 Règle auto-apprise';
        } else if (g.smart_source === 'history') {
            icon = '🕒';
            tip = (window.i18n && window.i18n.tp)
                ? window.i18n.tp('smart_review_badge_history_tip', { confidence: conf })
                : `🕒 Déduit de l'historique (${conf}%)`;
        } else if (g.smart_is_multi_category || g.smart_source === 'multi_category') {
            icon = '🔀';
            tip = (window.i18n && window.i18n.t('smart_review_badge_multi_tip')) || '🔀 Marchand multi-catégories';
        } else if (g.smart_is_fallback || g.smart_source === 'fallback') {
            icon = '🛡️';
            tip = (window.i18n && window.i18n.t('smart_review_badge_fallback_cat_tip')) || '🛡️ Catégorie filet de sécurité (Fourre-tout)';
        }

        return {icon,tip};
    },

    renderGhostBox(_host?:HTMLElement|null, accountFilter:string|number|null=null) {
        const update = window.app.mountedScreen?.updateJournalPending;
        if (!update) return;
        let ghosts = this.ghostTransactions || [];
        if (accountFilter) {
            ghosts = ghosts.filter(g => String(g.account_id) === String(accountFilter));
        }

        const hasGhosts = ghosts.length > 0;
        const totalCount = ghosts.length;

        // ── 1. Cohérence des soldes & Guide par Delta ─────────────────────
        let rawRelevantAccounts = (this.pendingAccounts && this.pendingAccounts.length > 0)
            ? this.pendingAccounts
            : (this.previewData?.accounts || []);
        if (accountFilter) {
            rawRelevantAccounts = rawRelevantAccounts.filter(a => String(a.account_id) === String(accountFilter));
        }

        // Dédupliquer les comptes par account_id ou nom pour ne jamais afficher de barre en double
        const seenBarAccKeys = new Set();
        const relevantAccounts: PendingAccount[] = [];
        rawRelevantAccounts.forEach(acc => {
            const k = acc.account_id ? `id_${acc.account_id}` : `name_${(acc.account_name || acc.name || acc.section_title || '').trim().toLowerCase()}`;
            if (!seenBarAccKeys.has(k)) {
                seenBarAccKeys.add(k);
                relevantAccounts.push(acc);
            }
        });

        const accsWithBalance = relevantAccounts.filter(a =>
            typeof a.bank_balance === 'number' && typeof a.local_reconciled_balance === 'number'
        );
        const hasDiscrepancy = accsWithBalance.some(a => {
            const st = this.computeAccountBalanceSyncStatus(a, ghosts);
            return st.hasBalances && !st.isSynced && !st.isResolvedBySync && !st.isExplainedByComing;
        });
        const confirmedMatchCount = Object.values(this.pendingMatches || {}).filter(m => !m.is_coming).length;

        if (!hasGhosts && !hasDiscrepancy && confirmedMatchCount === 0) {
            update(null);
            return;
        }

        // Réinitialiser le flag de résolution delta sur les fantômes
        ghosts.forEach(g => { g._resolves_diff = false; });

        const balances:PendingBalance[] = [];
        const accounts = window.app?.accounts || [];
        for (const account of relevantAccounts) {
            const status = this.computeAccountBalanceSyncStatus(account,ghosts);
            if (!status.hasBalances) continue;
            const name = account.account_name || account.name || '';
            balances.push({
                ...status,name,color:accounts.find(a=>a.id===account.account_id)?.color || '#3366ff',
                review:button=>this.openPendingReviewModal(button,account.account_id),
                adjust:()=>this.openBalanceAdjustModal(account.account_id ?? null,name,status.bankBal,status.localBal,status.delta),
            });
        }

        let difference:string|undefined;
        if (hasDiscrepancy) {
            let total = 0;
            for (const account of accsWithBalance) {
                const delta = account.bank_balance! - account.local_reconciled_balance!;
                if (Math.abs(delta) >= 0.005) total += delta;
            }
            total = Math.round(total * 100) / 100;
            difference = (total > 0 ? '+' : '') + total.toFixed(2) + ' €';
        }

        const pending:JournalPending={
            difference, generation:this._lastPendingSyncTime,
            header:{
                confirmed:confirmedMatchCount, fresh:totalCount, reviewVisible:true,
                confirmedItems:this.getConfirmedMatchesList(this._lastPendingSyncData), freshItems:ghosts,
                ...this.pendingControlsActions(),
            },
            balances,
            rows:ghosts.map(operation=>({
                operation, origin:this.smartOrigin(operation),
                color:accounts.find(a=>a.id===operation.account_id || a.name===operation.account_name)?.color || '#3366ff',
            })),
            actions:{validate:id=>this.validateGhostRow(id),link:id=>this.openLinkGhostModal(id),
                edit:id=>this.editGhostRow(id),dismiss:id=>this.dismissGhostRow(id)},
        };
        update(pending);
    },
});
