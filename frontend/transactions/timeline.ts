import {emptyLedgerFilters} from './ledgerFilterValues';
import {ledgerControls} from './ledgerControls';
import {payPeriodData, fallbackStart, lastDayBeforePay} from './ledgerPayPeriod';
import {reconciliationActions} from './reconciliation';
import {transactionBudgetMaps} from './historyFilterChoices';
import {filterTransactions} from './filterTransactions';
import {isOrgPeriod, orgPeriodRange} from './orgPeriod';
import type {LedgerTransaction} from './TransactionRow';
import type {VirtualTable} from './VirtualTable';

interface Stats {next_pay_date?:string; next_pay_amount?:number; is_pay_validated?:boolean; logical_period?:string}
export const createTimeline = () => ({
    pendingFilter: null as {unreconciledBeforeDate?:string} | null,
    _pendingHighlightTxId: null as number | null,
    ...ledgerControls('timeline'),
    _vt: null as VirtualTable<LedgerTransaction> | null,
    get currentPeriodIndex():number {return window.app.mountedScreen?.readLedgerFilters?.().periodIndex ?? 0;},
    _isFullLoaded: false,

    transactions: [] as LedgerTransaction[],
    budgetsMap: {}, // id -> name, for budget column display
    categoryToBudgetMap: {},
    categories: [] as string[],
    _stats: null as Stats | null,

    _applyPendingFilter() {
        if (this.pendingFilter) {
            const pf = this.pendingFilter;
            this.pendingFilter = null;
            if (pf.unreconciledBeforeDate) {
                window.app.mountedScreen?.updateLedgerFilters?.({unreconciled:true});
            }
        }
    },

    _ensureVT() {
        if (!this._vt) {
            this._vt = window.app.mountLedgerTable('timeline', this);
        }
        return this._vt;
    },

    async init() {
        this.applyColSettings();

        const cfg = window.app && window.app.config ? window.app.config : {};
        const isOrgMode = cfg.enable_org_mode === 'true' || cfg.enable_org_mode === true;

        const storedIndex=Number(ProfileStorage.get('timeline_period_index'));
        window.app.mountedScreen?.updateLedgerFilters?.({periodIndex:Number.isInteger(storedIndex) && storedIndex>0 ? storedIndex : 0});
        if (isOrgMode) {
            const now = new Date();
            const first = new Date(now.getFullYear(), now.getMonth(), 1);
            const storedStart = ProfileStorage.get('timeline_start_date');
            const storedRange = ProfileStorage.get('timeline_org_period');
            window.app.mountedScreen?.updateLedgerFilters?.({
                start:storedStart || [first.getFullYear(), String(first.getMonth()+1).padStart(2,'0'),'01'].join('-'),
                end:ProfileStorage.get('timeline_end_date') || '',
                // Des dates déjà saisies avant l'arrivée des périodes prêtes à l'emploi restent affichées telles quelles
                range:isOrgPeriod(storedRange) ? storedRange : storedStart ? 'custom' : 'month',
                late:ProfileStorage.get('timeline_org_late') !== '0',
            });
        } else {
            const period = ProfileStorage.get('timeline_period_filter') || 'current';
            // Une opération à montrer peut être déjà rapprochée : le filtre retenu ne doit pas la cacher
            const unreconciled = ProfileStorage.get('timeline_unreconciled') === '1' && !this._pendingHighlightTxId;
            window.app.mountedScreen?.updateLedgerFilters?.({period, unreconciled});
        }

        if (window.BankSyncView && typeof window.BankSyncView.ensureSyncButtonsVisibility === 'function') {
            window.BankSyncView.ensureSyncButtonsVisibility();
        }

        // SWR : Rendu instantané si des transactions sont déjà en mémoire de session
        let didSWR = false;
        if (this.transactions && this.transactions.length > 0) {
            this._applyPendingFilter();
            this._ensureVT();
            if (this.categories && this.categories.length > 0) {
                if (window.app.currentView === 'dashboard') window.app.mountedScreen?.updateCategories?.(this.categories);
            }
            if (this._stats) {
                this.renderPaycheckWidget(this._stats);
            }
            this.renderTable(true);
            didSWR = true;
        }

        await this.loadData(false, didSWR);
    },

    renderPaycheckWidget(stats:Stats) {
        const app = window.app;
        const screen = app.mountedScreen;
        if (!screen?.updatePeriod) return;
        if (String(app.config?.enable_org_mode) === 'true' || !stats.next_pay_date) {
            screen.updatePeriod(null);
            return;
        }
        const max = this._maxPeriodIndex();
        if (this.currentPeriodIndex > max) {
            screen.updateLedgerFilters?.({periodIndex:0});
            ProfileStorage.set('timeline_period_index', 0);
        }
        const index = this.currentPeriodIndex;
        screen.updatePeriod(payPeriodData({
            history: index > 0, skipped: !!(app.isPayValidated || stats.is_pay_validated),
            nextDate: app.nextPayDate || stats.next_pay_date, nextAmount: app.nextPayAmount ?? stats.next_pay_amount ?? 0,
            validatedDate: app.validatedPayDate, logicalPeriod: stats.logical_period,
            bounds: this._periodBounds(index), historicalPay: app.payHistory?.[index - 1],
            previous: index < max, next: index > 0,
        }));
    },

    savePeriod() {
        const cfg = window.app && window.app.config ? window.app.config : {};
        const isOrgMode = cfg.enable_org_mode === 'true' || cfg.enable_org_mode === true;

        const filters = window.app.mountedScreen?.readLedgerFilters?.() ?? emptyLedgerFilters;
        if (isOrgMode) {
            ProfileStorage.set('timeline_start_date', filters.start);
            ProfileStorage.set('timeline_end_date', filters.end);
            ProfileStorage.set('timeline_org_period', filters.range);
            ProfileStorage.set('timeline_org_late', filters.late ? '1' : '0');
        } else {
            ProfileStorage.set('timeline_period_filter', filters.period);
        }
        ProfileStorage.set('timeline_period_index', this.currentPeriodIndex);
    },

    // La période du Journal est celle du serveur, comme le Cockpit et les Budgets : du jour de paie à la veille de
    // la suivante (index 0 = en cours). Après une clôture manuelle, la période en cours part du lendemain de la
    // clôture : null, et l'ancien calcul s'applique.
    _periodBounds(index:number) {
        const app = window.app || {};
        const sp = (app.payPeriods || [])[index];
        if (!sp || (index === 0 && app.isPayValidated && app.validatedPayDate)) return null;
        const pay = index > 0 ? (app.payHistory || []).find(h => String(h.date || '').slice(0, 10) === sp.start) || null : null;
        return { start: sp.start, end: sp.end, pay };
    },

    _maxPeriodIndex() {
        const app = window.app || {};
        if (app.payPeriods && app.payPeriods.length) return app.payPeriods.length - 1;
        return app.payHistory ? app.payHistory.length : 0;
    },

    navigatePeriod() {
        this.savePeriod();
        this.renderPaycheckWidget({
            next_pay_date: window.app.nextPayDate,
            next_pay_amount: window.app.nextPayAmount,
            is_pay_validated: window.app.isPayValidated
        });
        this.applyFilters();
    },

    async loadData(forceFull = false, preserveScroll = false) {
        try {
            // Determine if windowed query (timeline_window=true: unreconciled + last 120 days) is sufficient
            const cfg = window.app && window.app.config ? window.app.config : {};
            const isOrgMode = cfg.enable_org_mode === 'true' || cfg.enable_org_mode === true;
            const periodVal = window.app.mountedScreen?.readLedgerFilters?.().period || ProfileStorage.get('timeline_period_filter') || 'current';

            const canUseWindow = !forceFull && !isOrgMode && periodVal !== 'all' && (this.currentPeriodIndex || 0) <= 1;
            const txUrl = canUseWindow
                ? '/api/transactions/?timeline_window=true&limit=2000'
                : '/api/transactions/?limit=10000';
            this._isFullLoaded = !canUseWindow;

            // PERF: Fetch transactions, budgets, dashboard stats, and categories in parallel
            // Pending bank sync is kicked off concurrently without blocking the main table render
            const pendingSyncPromise = (window.BankSyncView && typeof window.BankSyncView.loadPendingSync === 'function')
                ? window.BankSyncView.loadPendingSync().catch(e => { console.warn('Impossible de charger les opérations en attente', e); return null; })
                : Promise.resolve(null);

            const screen = window.app.mountedScreen;
            const [allTransactions, budgets, stats, categoriesList] = await Promise.all([
                API.get<LedgerTransaction[]>(txUrl),
                API.get<Parameters<typeof transactionBudgetMaps>[0]>('/api/budgets/').catch(e => { console.error('Impossible de charger les enveloppes', e); return []; }),
                API.get<Stats>('/api/stats/dashboard').catch(e => { console.error('Impossible de charger la période de paie', e); return null; }),
                API.get<(string | {name:string})[]>('/api/categories/').catch(e => { return []; })
            ]);
            if (!screen || screen !== window.app.mountedScreen || window.app.currentView !== 'dashboard') return;

            // Keep all transactions, filtering will be done in renderTable
            this.transactions = allTransactions;

            // Populate category multi-select (combining configured categories and loaded transactions)
            const categories = [...new Set([
                ...(categoriesList || []).map(c => typeof c === 'string' ? c : c.name),
                ...this.transactions.map(t => t.category)
            ].filter((c):c is string => !!c))].sort();
            this.categories = categories;

            if (window.app.currentView === 'dashboard') window.app.mountedScreen?.updateCategories?.(categories);

            this._applyPendingFilter();

            // Process budgets map for the budget column
            Object.assign(this, transactionBudgetMaps(budgets));

            // Render paycheck widget from dashboard stats
            if (stats) {
                this._stats = stats;
                this.renderPaycheckWidget(stats);
            }

            this.renderTable(!preserveScroll);

            // When pending bank sync completes in background, refresh the ghost box and mobile pending badge
            pendingSyncPromise.then(() => {if (screen === window.app.mountedScreen) window.BankSyncView?.renderGhostBox();});

            if (this._pendingHighlightTxId) {
                const txId = this._pendingHighlightTxId;
                this._pendingHighlightTxId = null;
                // Use rAF to ensure DOM is painted before highlight
                this.highlightRow(txId);
            }
        } catch (e) {
            console.error("Impossible de charger le journal", e);
            if (window.app.currentView === 'dashboard') {
                const msg = (window.i18n && (window.i18n.t('error_loading') || window.i18n.t('msg_error_generic'))) || 'Erreur de chargement';
                this._ensureVT().setError(msg);
            }
        }
    },

    async applyFilters() {
        const periodVal = window.app.mountedScreen?.readLedgerFilters?.().period || 'current';
        const cfg = window.app && window.app.config ? window.app.config : {};
        const isOrgMode = cfg.enable_org_mode === 'true' || cfg.enable_org_mode === true;

        if (!this._isFullLoaded && (isOrgMode || periodVal === 'all' || (this.currentPeriodIndex || 0) > 1)) {
            await this.loadData(true);
            return;
        }
        this.renderTable(false); // false means don't auto-scroll
    },

    renderTable(autoScroll = true) {
        if (window.app.currentView !== 'dashboard') return;

        // Read filters
        const {query, period:periodValue, range, late, start, end, type:tType, attachments:tAttach, unreconciled:unrecChecked} = window.app.mountedScreen?.readLedgerFilters?.() ?? emptyLedgerFilters;
        const q = window.cleanStringForSearch(query);
        const selectedCats = window.app.mountedScreen?.selectedCategories?.() || [];

        // Rendu du bloc d'opérations fantômes bancaires en attente
        window.BankSyncView?.renderGhostBox();

        const accountNames = q ? Object.fromEntries((window.app.accounts || []).map(a => [a.id, a.name])) : {};
        let filtered = filterTransactions(this.transactions, {
            view: 'timeline', query: q, type: tType, categories: selectedCats, withAttachments: tAttach,
            accounts: accountNames, budgets: this.budgetsMap || {}, match: window.permissiveMatch,
        });


        const cfg = window.app && window.app.config ? window.app.config : {};
        const isOrgMode = cfg.enable_org_mode === 'true' || cfg.enable_org_mode === true;

        window.app.mountedScreen?.updateFilterCount?.(tType, selectedCats.length, tAttach && cfg.enable_attachments === 'true',
            !isOrgMode && unrecChecked, !isOrgMode && periodValue !== 'current', isOrgMode && !late);
        let startDateStr = '';
        let endDateStr = '';

        if (isOrgMode) {
            const preset = isOrgPeriod(range) ? orgPeriodRange(range) : null;
            startDateStr = preset ? preset.start : start;
            endDateStr = preset ? preset.end : end;
        } else {
            let baseStartDateStr = '';

            const isHistory = this.currentPeriodIndex > 0;
            const bounds = this._periodBounds(this.currentPeriodIndex);
            if (bounds) {
                baseStartDateStr = bounds.start;
                if (isHistory) endDateStr = bounds.end;
            } else if (isHistory) {
                const hIndex = this.currentPeriodIndex - 1;
                const historyItem = window.app.payHistory[hIndex];
                endDateStr = historyItem.date;

                baseStartDateStr = fallbackStart(historyItem.validated_pay_date, historyItem.logical_period);
            } else {
                if (window.app.isPayValidated && window.app.validatedPayDate) {
                    baseStartDateStr = fallbackStart(window.app.validatedPayDate);
                } else if (window.app.payHistory && window.app.payHistory.length > 0) {
                    const detectedHistory = window.app.payHistory.filter(h => !h.is_override && !h.is_placeholder);
                    const sortedHistory = [...detectedHistory].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
                    if (sortedHistory.length > 0) {
                        baseStartDateStr = fallbackStart(sortedHistory[0].date);
                    }
                }

                if (!baseStartDateStr) {
                    if (window.app.validatedPayDate) {
                        baseStartDateStr = fallbackStart(window.app.validatedPayDate);
                    } else if (window.app.payPeriod) {
                        const parts = window.app.payPeriod.split('-');
                        if (parts.length === 2) {
                            baseStartDateStr = `${parts[0]}-${parts[1]}-01`;
                        }
                    }
                }
            }

            if (!baseStartDateStr) {
                const now = new Date();
                const pad = (n:number) => n < 10 ? '0'+n : n;
                baseStartDateStr = `${now.getFullYear()}-${pad(now.getMonth()+1)}-01`;
            }

            if (periodValue !== 'all') {
                const baseDateObj = new Date(baseStartDateStr);
                if (periodValue === 'plus_5') {
                    baseDateObj.setDate(baseDateObj.getDate() - 5);
                } else if (periodValue === 'plus_15') {
                    baseDateObj.setDate(baseDateObj.getDate() - 15);
                } else if (periodValue === 'plus_30') {
                    baseDateObj.setDate(baseDateObj.getDate() - 30);
                }
                const pad = (n:number) => n < 10 ? '0'+n : n;
                startDateStr = `${baseDateObj.getFullYear()}-${pad(baseDateObj.getMonth()+1)}-${pad(baseDateObj.getDate())}`;
            }
        }

        if (!isOrgMode) {
            let oldest = '';
            if (startDateStr && !this.currentPeriodIndex && window.app.nextPayDate) {
                const limit = new Date(startDateStr);
                const payDate = new Date(window.app.nextPayDate);
                const earliest = filtered.reduce((min, tx) => {
                    if (tx.reconciliation_date) return min;
                    const date = new Date(tx.date_operation);
                    return date < min && date <= payDate ? date : min;
                }, limit);
                if (earliest < limit) {
                    const pad = (n:number) => String(n).padStart(2, '0');
                    oldest = `${earliest.getFullYear()}-${pad(earliest.getMonth()+1)}-${pad(earliest.getDate())}`;
                }
            }
            window.app.mountedScreen?.updatePeriodWindow?.(startDateStr, oldest);
        }

        // « Avant paie » ne concerne que la période en cours : sur une période passée, le filtre retenu viderait le Journal
        if (unrecChecked && !isOrgMode && window.app.nextPayDate && !this.currentPeriodIndex) {
            const nextPayDate = new Date(lastDayBeforePay(window.app.nextPayDate));
            filtered = filtered.filter(tx => {
                if (tx.reconciliation_date) return false;
                const txDate = new Date(tx.date_operation);
                if (txDate > nextPayDate) return false;
                if (!tx.from_account_id || tx.to_account_id) return false; // Basic proxy for expense
                return true;
            });
        }

        // Split into unreconciled and reconciled (skipped operations are resolved and belong to past/reconciled section)
        let unreconciled = filtered.filter(tx => !tx.reconciliation_date && !tx.is_skipped);
        let reconciled = filtered.filter(tx => tx.reconciliation_date || tx.is_skipped);

        // Hide unreconciled transactions strictly AFTER next pay date
        if (!isOrgMode && window.app.nextPayDate) {
            if (this.currentPeriodIndex > 0) {
                unreconciled = []; // Hide all unreconciled if viewing history
            } else {
                const nextPayDate = new Date(window.app.nextPayDate);
                const current = this._periodBounds(0);
                unreconciled = unreconciled.filter(tx => {
                    if (current) return String(tx.date_operation || '').slice(0, 10) <= current.end;
                    const txDate = new Date(tx.date_operation);
                    return txDate <= nextPayDate;
                });
            }
        }

        // Mode Organisation : une opération à rapprocher datée après la période n'y a pas sa place ; celles d'avant
        // restent visibles (rapprochements en retard) sauf si l'option est coupée
        if (isOrgMode) {
            unreconciled = unreconciled.filter(tx => {
                const txDateStr = String(tx.date_operation || '').slice(0, 10);
                if (!txDateStr) return true;
                if (endDateStr && txDateStr > endDateStr) return false;
                return late || !startDateStr || txDateStr >= startDateStr;
            });
        }

        // Filter reconciled transactions based on start and end dates
        reconciled = reconciled.filter(tx => {
            if (!startDateStr && !endDateStr) return true;

            // Lexicographical comparison works for YYYY-MM-DD format
            const txDateStr = tx.date_operation ? tx.date_operation.substring(0, 10) : '';
            if (!txDateStr) return true;

            if (startDateStr && txDateStr < startDateStr) return false;
            if (endDateStr && txDateStr > endDateStr) return false;

            return true;
        });

        // Sort Unreconciled: furthest future to closest (descending date)
        unreconciled.sort((a, b) => Date.parse(b.date_operation) - Date.parse(a.date_operation));

        // Sort Reconciled: most recent to oldest (descending date)
        reconciled.sort((a, b) => Date.parse(b.date_operation) - Date.parse(a.date_operation));

        const rows = [...unreconciled, ...reconciled];
        const anchors: Record<number,string> = {};
        if (unreconciled.length) anchors[unreconciled.at(-1)!.id] = 'oldest-unreconciled';
        if (reconciled.length) anchors[reconciled[0].id] = 'first-reconciled';
        this._ensureVT().setData(rows, { anchors, scrollToIndex: autoScroll ? Math.max(0, unreconciled.length - 1) : undefined });

        // Fix sticky headers
    },

    async toggleSkip(id:number) {
        try {
            const res = await API.post<{action_id:number}>(`/api/transactions/${id}/toggle_skip`);
            this._pendingHighlightTxId = id;
            showUndoToast(window.i18n.t('toast_tx_updated') || "Opération modifiée", res.action_id, () => this.loadData());
            // PERF: Refresh en arrière-plan, non-bloquant
            Promise.all([window.app.refreshSidebar(), this.loadData()]).catch(e => console.error('[Timeline] Erreur refresh arrière-plan:', e));
        } catch (e) {
            console.error(e);
            showToast("Erreur lors de la modification", "error");
        }
    },

    async toggleReconciliation(id:number) {
        this._pendingHighlightTxId = id;
        await reconciliationActions.toggle(id, {
            refreshView: () => this.loadData()
        });
    },

    async delete(id:number) {
        if (await showInlineConfirm(window.i18n.t('title_confirmation'), window.i18n.t('confirm_delete_operation'))) {
            try {
                const res = await API.del<{action_id:number}>(`/api/transactions/${id}`);
                showUndoToast(window.i18n.t('toast_tx_deleted') || "Opération supprimée", res.action_id, () => this.loadData());
                // PERF: Refresh en arrière-plan, non-bloquant
                Promise.all([window.app.refreshSidebar(), this.loadData()]).catch(e => console.error('[Timeline] Erreur refresh arrière-plan:', e));
            } catch (e) {
                console.error(e);
            }
        }
    },


    showAddRow() {
        if (window.FormView) window.FormView.open();
    },

    scrollToAndHighlight(txId:number) {
        // Legacy entry point — just delegates
        this.highlightRow(txId);
    },

    highlightRow(txId:number) {
        this._vt?.reveal(txId, 'timeline');
    },


    openAutomationsModal() {
        if (window.AllOperationsView && typeof window.AllOperationsView.openAutomationsModal === 'function') {
            window.AllOperationsView.openAutomationsModal();
        }
    }
});
