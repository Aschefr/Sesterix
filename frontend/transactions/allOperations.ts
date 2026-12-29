import {emptyLedgerFilters} from './ledgerFilterValues';
import {ledgerControls} from './ledgerControls';
import {filterTransactions} from './filterTransactions';
import {sortLedger} from './ledgerSort';
import {bulkEdit} from './bulkEdit';
import type {BulkKind} from './ledgerSelection';
import {lastDayBeforePay} from './ledgerPayPeriod';
import {transactionBudgetMaps} from './historyFilterChoices';
import {transactionTotals} from './ledgerTotals';
import {reconciliationActions} from './reconciliation';
import {automationDialog} from './operationAutomationServices';
import type {VirtualTable} from './VirtualTable';
import type {LedgerTransaction} from './TransactionRow';
interface Account {id:number; name:string; type?:string}
interface Drilldown {
    backToView?:string; budgetEnvelopeName?:string; category?:string; monthKey?:string;
    type?:string; accountId?:number; year?:number | string; search?:string;
}
type Highlight = Parameters<VirtualTable<LedgerTransaction>['reveal']>[1];

export const allOperations = {
    ...ledgerControls('history'),
    accountNames: {} as Record<number,string>,
    categoryToBudgetMap: {} as Record<string,string>,
    isDrillDown: false,
    backToView: null as string | null,
    _pendingHighlightTxId: null as number | null,
    _pendingHighlightCssClass: null as Highlight | null,
    transactions: [] as LedgerTransaction[],
    accounts: {} as Record<number,Account>,
    pendingFilter: null as Drilldown | null,  // {category, monthKey} set by AnalyticsView before navigation
    _vt: null as VirtualTable<LedgerTransaction> | null,

    budgetsMap: {}, // added for column matching

    async init() {
        this.applyColSettings();
        // Arrivée depuis la Synthèse, le chat ou un compte : le filtre retenu cacherait une partie de ce qui est demandé
        if (ProfileStorage.get('history_unreconciled') === '1' && !this.pendingFilter) {
            window.app.mountedScreen?.updateLedgerFilters?.({unreconciled:true});
        }
        // Lazily create VirtualTable
        if (!this._vt) {
            this._vt = window.app.mountLedgerTable('all_operations', this);
        }
        if (window.BankSyncView && typeof window.BankSyncView.ensureSyncButtonsVisibility === 'function') {
            window.BankSyncView.ensureSyncButtonsVisibility();
        }

        // SWR : Rendu instantané si des transactions sont déjà en mémoire de session
        if (this.transactions && this.transactions.length > 0) {
            const accList = this.accounts ? Object.values(this.accounts) : (window.app?.accounts || []);
            this.populateFilterDropdowns(accList, this.transactions);
            this.renderTable(false);
        }

        await this.loadData();
    },

    populateFilterDropdowns(accs: Account[], transactions: LedgerTransaction[]) {
        window.app.mountedScreen?.updateHistoryFilters?.(accs || [], transactions || [], window.i18n.lang || 'fr');

        // Populate category multi-select (including uncategorized option if present)
        if (transactions && transactions.length > 0) {
            const hasUncategorized = transactions.some(t => !t.category);
            const categories = [...new Set(transactions.map(t => t.category).filter((c): c is string => !!c))].sort();
            const uncatLabel = (window.i18n && window.i18n.t('uncategorized')) || 'Sans catégorie';
            if (hasUncategorized && !categories.includes(uncatLabel)) {
                categories.unshift(uncatLabel);
            }
            window.app.mountedScreen?.updateCategories?.(categories);
        } else {
            window.app.mountedScreen?.updateCategories?.([]);
        }
    },

    async loadData() {
        try {
            // PERF: Fetch budgets, accounts, and transactions in parallel
            const screen = window.app.mountedScreen;
            const [budgets, accs, allTx] = await Promise.all([
                API.get<Parameters<typeof transactionBudgetMaps>[0]>('/api/budgets/').catch(e => { console.error('Erreur de chargement des enveloppes', e); return []; }),
                API.get<Account[]>('/api/accounts/'),
                API.get<LedgerTransaction[]>('/api/transactions/?limit=10000')
            ]);
            if (!screen || screen !== window.app.mountedScreen || window.app.currentView !== 'all_operations') return;

            // Process budgets map
            Object.assign(this, transactionBudgetMaps(budgets));

            // Process accounts
            this.accounts = {};
            this.accountNames = {};
            accs.forEach(a => { this.accounts[a.id] = a; this.accountNames[a.id] = a.name; });

            // Sort by operation date descending (newest first)
            this.transactions = allTx.sort((a, b) => Date.parse(b.date_operation) - Date.parse(a.date_operation));

            // Populate filter dropdowns
            this.populateFilterDropdowns(accs, this.transactions);

            // Apply pending filter from AnalyticsView / OverviewView drilldown
            if (this.pendingFilter) {
                const pf = this.pendingFilter;
                this.pendingFilter = null;

                if (pf.backToView) {
                    this.isDrillDown = true;
                    this.backToView = pf.backToView;
                } else {
                    this.isDrillDown = false;
                    this.backToView = null;
                }

                // Set category filter or budget envelope categories
                if (pf.budgetEnvelopeName) {
                    const budgetCategories = Object.keys(this.categoryToBudgetMap || {}).filter(
                        cat => this.categoryToBudgetMap[cat] === pf.budgetEnvelopeName
                    );
                    if (budgetCategories.length > 0) {
                        window.app.mountedScreen?.setCategories?.(budgetCategories);
                    } else {
                        window.app.mountedScreen?.setCategories?.([pf.budgetEnvelopeName]);
                    }
                } else if (pf.category) {
                    window.app.mountedScreen?.setCategories?.([pf.category]);
                }
                // Set month filter
                if (pf.monthKey) {
                    window.app.mountedScreen?.updateLedgerFilters?.({month:pf.monthKey});
                }
                // Set type filter
                if (pf.type) {
                    window.app.mountedScreen?.updateLedgerFilters?.({type:pf.type});
                }
                // Set account filter
                if (pf.accountId) {
                    window.app.mountedScreen?.updateLedgerFilters?.({account:String(pf.accountId)});
                }
                // Set year or text in search
                if (pf.year) {
                    window.app.mountedScreen?.updateLedgerFilters?.({query:String(pf.year)});
                }
                if (pf.search) {
                    window.app.mountedScreen?.updateLedgerFilters?.({query:pf.search});
                }
            } else {
                this.isDrillDown = false;
                this.backToView = null;
            }

            window.app.mountedScreen?.setDrilldown?.(!!this.isDrillDown);

            // Check if we need to highlight a specific transaction (e.g. autopilot or overdraft locate)
            if (this._pendingHighlightTxId) {
                const txId = this._pendingHighlightTxId;
                const cssClass = this._pendingHighlightCssClass || 'highlight-flash';
                this._pendingHighlightTxId = null;
                this._pendingHighlightCssClass = null;

                const targetTx = (this.transactions || []).find(t => String(t.id) === String(txId));
                if (targetTx) {
                    const filters = window.app.mountedScreen?.readLedgerFilters?.() ?? emptyLedgerFilters;
                    window.app.mountedScreen?.updateLedgerFilters?.({query:'', type:'',
                        attachments:filters.attachments && !!targetTx.attachments,
                        unreconciled:filters.unreconciled && !targetTx.reconciliation_date});
                    window.app.mountedScreen?.setCategories?.([]);
                    if (filters.month && targetTx.date_operation) {
                        window.app.mountedScreen?.updateLedgerFilters?.({month:targetTx.date_operation.slice(0,7)});
                    }
                    if (filters.account && targetTx.from_account_id !== Number(filters.account) && targetTx.to_account_id !== Number(filters.account)) {
                        window.app.mountedScreen?.updateLedgerFilters?.({account:''});
                    }
                }

                if (targetTx) {
                    this.renderTable(false);
                    this.scrollToAndHighlight(txId, cssClass);
                } else {
                    this.renderTable(false);
                    if (typeof showToast === 'function') {
                        const notFoundMsg = (window.i18n && window.i18n.t('autopilot_target_not_found')) || 'Opération introuvable ou supprimée de la base de données.';
                        showToast(`⚠️ ${notFoundMsg}`, 'warning');
                    }
                }
            } else {
                this.renderTable();
            }
        } catch (e) {
            console.error("Erreur de chargement des opérations", e);
            if (window.app.currentView === 'all_operations') {
                const msg = (window.i18n && (window.i18n.t('error_loading') || window.i18n.t('msg_error_generic'))) || 'Erreur de chargement';
                this._vt?.setError(msg);
            }
        }
    },

    applyFilters() {
        this.renderTable(false); // false means don't auto-scroll
    },

    renderTable(autoScroll = true) {
        if (window.app.currentView !== 'all_operations') return;

        // Read filters
        const {query, account:tAcc, month:tMonth, type:tType, attachments:tAttach, unreconciled:unrecChecked, sort} = window.app.mountedScreen?.readLedgerFilters?.() ?? emptyLedgerFilters;
        const q = window.cleanStringForSearch(query);
        const selectedCats = window.app.mountedScreen?.selectedCategories?.() || [];

        window.app.mountedScreen?.updateFilterCount?.(tType, tAcc, tMonth, selectedCats.length, unrecChecked,
            tAttach && window.app.config.enable_attachments === 'true');
        let filtered = filterTransactions(this.transactions, {
            view: 'history', query: q, type: tType, categories: selectedCats, withAttachments: tAttach,
            accounts: this.accountNames || {}, budgets: this.budgetsMap || {}, match: window.permissiveMatch,
            account: tAcc ? Number(tAcc) : null, uncategorized: window.i18n.t('uncategorized'),
        });
        if (unrecChecked && window.app.nextPayDate) {
            const nextPayDate = new Date(lastDayBeforePay(window.app.nextPayDate));
            const accId = tAcc ? parseInt(tAcc) : null;
            filtered = filtered.filter(tx => {
                if (tx.reconciliation_date) return false;
                const txDate = new Date(tx.date_operation);
                if (txDate > nextPayDate) return false;
                if (accId) {
                    // Pour le compte filtré : sorties nettes (dépenses ou virements émis vers un autre compte)
                    if (tx.from_account_id === accId && tx.to_account_id !== accId) return true;
                    return false;
                }
                // Vue globale tous comptes : dépenses uniquement (sorties du patrimoine)
                if (!tx.from_account_id || tx.to_account_id) return false;
                return true;
            });
        }
        if (tMonth) {
            filtered = filtered.filter(tx => tx.date_operation && tx.date_operation.startsWith(tMonth));
        }

        const today = new Date();
        today.setHours(0,0,0,0);

        window.app.mountedScreen?.updateTotals?.(transactionTotals(filtered, tAcc ? Number(tAcc) : null));

        filtered = sortLedger(filtered, sort, window.i18n.lang || 'fr');
        // Trié autrement que par date, « aujourd'hui » n'est plus un endroit de la liste
        const index = sort ? -1 : filtered.findIndex(tx => {
            const date = new Date(tx.date_operation);
            date.setHours(0, 0, 0, 0);
            return date <= today;
        });
        const anchors = index < 0 ? {} : { [filtered[index].id]: 'current-date-row' };
        this._vt?.setData(filtered, { anchors, scrollToIndex: autoScroll && index >= 0 ? index : undefined });

        // Fix sticky table headers position
    },

    bulkEdit(kind:BulkKind, rows:LedgerTransaction[], anchor:HTMLElement, done:() => void) {
        void bulkEdit(kind, rows, anchor, () => this.loadData(), done);
    },

    async toggleSkip(id:number) {
        try {
            const res = await API.post<{action_id:number}>(`/api/transactions/${id}/toggle_skip`);
            await Promise.all([window.app.refreshSidebar(), this.loadData()]);
            showUndoToast(window.i18n.t('toast_tx_updated') || "Opération modifiée", res.action_id, () => this.loadData());
        } catch (e) {
            console.error(e);
            showToast("Erreur lors de la modification", "error");
        }
    },

    async delete(id:number) {
        if (await showInlineConfirm(window.i18n.t('title_confirmation'), window.i18n.t('confirm_delete_operation'))) {
            try {
                const res = await API.del<{action_id:number}>(`/api/transactions/${id}`);
                // PERF: Refresh sidebar and reload data in parallel
                await Promise.all([window.app.refreshSidebar(), this.loadData()]);
                showUndoToast(window.i18n.t('toast_tx_deleted') || "Opération supprimée", res.action_id, () => this.loadData());
            } catch (e) {
                console.error(e);
            }
        }
    },

    scrollToAndHighlight(txId:number, cssClass:Highlight = 'highlight-flash') {
        if (this._vt && !this._vt.reveal(txId, cssClass)) {
            showToast('⚠️ ' + window.i18n.t('autopilot_target_not_found'), 'warning');
        }
    },

    highlightRow(txId:number, cssClass:Highlight = 'highlight-flash') {
        this.scrollToAndHighlight(txId, cssClass);
    },


    async toggleReconciliation(id:number) {
        await reconciliationActions.toggle(id, {
            refreshView: () => this.loadData()
        });
    },

    openAutomationsModal() {
        return automationDialog.current?.open();
    },
};
