import {publishBackgroundSync} from '../banking/BackgroundSyncButton';
import {infoSheet} from './InfoSheet';
import {refreshCompactBadge} from './CompactCards';
import {controllerMethods} from '../controllerMethods';
import {mountOverview} from './mountOverview';
import {overviewPoint} from './overviewPoint';
import {cockpitFinances, type MonthlyAverages} from './cockpitFinances';
import {cockpitTiles, type CockpitTileHost, type Tile} from './cockpitTiles';
import {sheetCharts, type ChartStats} from './sheetCharts';
import {cockpitAutopilot} from './cockpitAutopilot';
import {cockpitGauges} from './cockpitGauges';
import {tracking, type Tracking} from './tracking';
import type {LedgerTransaction} from '../transactions/TransactionRow';

type Stats = ChartStats & NonNullable<CockpitTileHost['_stats']> & {
    overdraft_warning?: {transaction_description:string; transaction_amount:number; projected_balance_with_income?:number};
};
type Forecast = NonNullable<CockpitTileHost['_forecastSummary']>;
type Pending = NonNullable<CockpitTileHost['_pendingData']> & {discrepancies_by_tx_id?: Record<number,unknown>};
type Account = NonNullable<Window['app']['accounts']>[number];

export const overview = controllerMethods<{}>()({
    ...tracking,
    ...cockpitFinances,
    ...cockpitGauges,
    ...cockpitTiles,
    ...sheetCharts,
    _selectedAccountId: '',
    _statsLookback: '6m', // 'all', '12m', '6m', '3m', '1m', '1w' — window of the spending-pace average
    _cachedMonthlyAverages: { income: 0, fixed: 0, variable: 0 } as MonthlyAverages,
    _stats: null as Stats | null,
    _accounts: [] as Account[],
    _transactions: [] as LedgerTransaction[],
    // Opérations plus anciennes que la fenêtre du Cockpit (60 jours), pour les courbes longues des fiches
    _chartHistory: [] as LedgerTransaction[],
    _chartHistoryReq: null as Promise<void> | null,
    _accountsMap: {} as Record<number, Account>,
    ...cockpitAutopilot,
    _apIsPopoverOpen: false,
    _apListenerBound: false,
    _forecastSummary: null as Forecast | null,
    // Compte de la prévision reçue ('' = tous) : la tuile « Fin de cycle » n'affiche pas celle d'un autre compte
    _forecastAccountKey: null as string | null,
    _forecastFailedKey: null as string | null,
    _pendingData: null as Pending | null,
    _currentSheetTileKey: '',
    _cachedCockpitTileData: {} as Record<string,Tile>,

    mount(container: HTMLElement) {
        if (window.ProfileStorage) {
            const savedAcc = window.ProfileStorage.get('overview_account_id');
            if (savedAcc !== null && savedAcc !== undefined) this._selectedAccountId = savedAcc;
            const savedLookback = window.ProfileStorage.get('overview_stats_lookback');
            if (savedLookback) this._statsLookback = savedLookback;
        }
        if (window.app?.config) {
            if ((this._selectedAccountId === '' || this._selectedAccountId === null || this._selectedAccountId === undefined) &&
                window.app.config.overview_account_id !== undefined &&
                (!window.ProfileStorage || window.ProfileStorage.get('overview_account_id') === null)) {
                this._selectedAccountId = String(window.app.config.overview_account_id ?? '');
            }
            if (window.app.config.overview_stats_lookback) this._statsLookback = String(window.app.config.overview_stats_lookback ?? '');
        }

        return mountOverview(container, { actions: this, money:formatCurrency, accounts:{accounts:this._accounts,selected:this._selectedAccountId}, t: key => window.i18n.t(key),
            sync: () => window.BankSyncView ? window.BankSyncView.triggerBackgroundSyncNow() : window.app.loadView('accounts') });
    },

    _initInFlight: false,
    _queuedInit: false,


    _rhythmRequest: 0,
    _forecastRequest: 0,
    _mainScopeIncome: null as { key: string; income: number } | null,
    _mainScopeIncomeReq: '',

    // Sans cycle de paie, la jauge du reste à vivre se mesure aux revenus moyens. Le reste à vivre étant celui du
    // compte principal, ce sont ses revenus qu'il faut, même quand un autre compte est affiché : demandés une fois.
    // null tant qu'aucune réponse n'est arrivée pour ce profil, cette période et ce compte
    _mainAccountIncome(mainId: string): number | null {
        const lookback = this._statsLookback || '6m';
        const key = `${API.getProfileId()}:${lookback}:${mainId}`;
        if (this._mainScopeIncomeReq !== key) {
            this._mainScopeIncomeReq = key;
            API.get<MonthlyAverages>(`/api/stats/rhythm?lookback=${lookback}&account_id=${mainId}`).then(data => {
                if (this._mainScopeIncomeReq !== key) return;
                this._mainScopeIncome = { key, income: data?.income || 0 };
                this._renderCockpit();
            }).catch(e => {
                // Sans réponse, la demande repartira au prochain affichage
                if (this._mainScopeIncomeReq === key) this._mainScopeIncomeReq = '';
                console.warn('[OverviewView] Erreur revenus du compte principal:', e);
            });
        }
        // En attendant la réponse d'un rechargement, le dernier chiffre connu reste affiché
        return this._mainScopeIncome?.key === key ? this._mainScopeIncome.income : null;
    },

    // Une réponse arrivée après un autre changement de compte est ignorée ; sans réponse, la moyenne du compte
    // précédent ne reste pas en place : elle est recalculée sur les opérations chargées du compte choisi
    async _fetchRhythmAverages() {
        const request = ++this._rhythmRequest;
        let data: MonthlyAverages | null = null;
        try {
            const accParam = this._selectedAccountId ? `&account_id=${this._selectedAccountId}` : '';
            const lookback = this._statsLookback || '6m';
            data = await API.get<MonthlyAverages>(`/api/stats/rhythm?lookback=${lookback}${accParam}`);
        } catch (e) {
            console.warn('[OverviewView] Erreur actualisation rhythm averages:', e);
        }
        if (request !== this._rhythmRequest) return;
        if (data) {
            this._cachedMonthlyAverages = { ...data, _serverComputed: true };
        } else {
            this._cachedMonthlyAverages = { income: 0, fixed: 0, variable: 0 };
            this._calculateAverages();
        }
        this._renderCockpit();
    },

    async _fetchForecastSummary(simAccParam = '', pending: Promise<Forecast> | null = null) {
        const request = ++this._forecastRequest;
        try {
            const fs = await (pending || API.get<Forecast>('/api/simulator/forecast-summary' + simAccParam));
            // Deux changements de compte rapprochés : seule la dernière demande compte
            if (request !== this._forecastRequest) return;
            this._forecastFailedKey = null;
            if (fs) {
                this._forecastSummary = fs;
                this._forecastAccountKey = simAccParam.replace('?account_id=', '');
                this._renderCockpitForecast();
                // Une fiche ouverte pendant l'attente (barres « Prévu ») suit l'arrivée de la prévision
                infoSheet.current?.refresh();
                // La tuile « Fin de cycle » lit la prévision : redessinée à son arrivée
                if (this._stats) this._renderCockpit();
            }
        } catch (err) {
            console.warn('[OverviewView] Erreur chargement forecast summary:', err);
            if (request !== this._forecastRequest) return;
            this._forecastFailedKey = simAccParam.replace('?account_id=', '');
            this._renderCockpitForecast();
        }
    },

    _simAccountKey() {
        return this._selectedAccountId ? String(this._selectedAccountId) : '';
    },

    async loadData() {
        return this.init();
    },

    async init() {
        if (this._initInFlight) {
            this._queuedInit = true;
            return;
        }
        this._initInFlight = true;

        try {
            // 1. Résolution synchrone de la configuration serveur (déjà chargée dans window.app.config)
            const config = (window.app && window.app.config)
                ? window.app.config
                : await API.get<Record<string, unknown>>('/api/config/').catch(() => null);

            if (window.app && config && !window.app.config) {
                window.app.config = config;
            }

            // 2. Initialisation des préférences (ProfileStorage prioritaire, repli sur config serveur)
            if (window.ProfileStorage) {
                const savedAcc = window.ProfileStorage.get('overview_account_id');
                if (savedAcc !== null && savedAcc !== undefined) this._selectedAccountId = savedAcc;
                const savedLookback = window.ProfileStorage.get('overview_stats_lookback');
                if (savedLookback) this._statsLookback = savedLookback;
            }

            if (config) {
                const hasExplicitSavedAcc = window.ProfileStorage && window.ProfileStorage.get('overview_account_id') !== null;
                if (!hasExplicitSavedAcc && config.overview_account_id !== undefined) {
                    this._selectedAccountId = String(config.overview_account_id ?? '');
                    if (window.ProfileStorage && this._selectedAccountId) {
                        window.ProfileStorage.set('overview_account_id', this._selectedAccountId);
                    }
                }
                if (config.overview_stats_lookback !== undefined && (!window.ProfileStorage || window.ProfileStorage.get('overview_stats_lookback') === null)) {
                    this._statsLookback = String(config.overview_stats_lookback ?? '');
                }
            }

            // 2b. Rendu instantané SWR (Stale-While-Revalidate) si des données de session sont déjà en mémoire
            if (this._stats && this._accounts && this._accounts.length > 0) {
                this._populateAccountSelect();
                this._renderHealthBadge(this._stats);
                this._renderCockpit();
            }

            // 3. À CE STADE, this._selectedAccountId et this._statsLookback sont résolus AVANT les requêtes
            const lookback = this._statsLookback || '6m';
            const accParam = this._selectedAccountId ? `&account_id=${this._selectedAccountId}` : '';
            const simAccParam = this._selectedAccountId ? `?account_id=${this._selectedAccountId}` : '';
            const accountAtStart = this._selectedAccountId;

            // Non attendu : le widget met à jour sa tuile lui-même dès que le statut arrive
            this._renderAutopilotWidget().catch(e => console.warn('[OverviewView] Erreur widget autopilot:', e));

            // Le point, la prévision et le suivi partent en même temps que le reste, pas après : ce sont les calculs
            // les plus longs, et le point arrivait en dernier en poussant les tuiles vers le bas
            overviewPoint.load();
            const forecastSummaryReq = API.get<Forecast>('/api/simulator/forecast-summary' + simAccParam);
            const forecastTrackingReq = API.get<Tracking>('/api/simulator/forecast-tracking' + simAccParam);
            forecastSummaryReq.catch(() => {});
            forecastTrackingReq.catch(() => {});

            const [stats, accounts, transactions, pendingData, rhythmAverages] = await Promise.all([
                API.get<Stats>('/api/stats/dashboard'),
                API.get<Account[]>('/api/stats/accounts'),
                API.get<LedgerTransaction[]>('/api/transactions/?overview_window=true&limit=2000'),
                API.get<Pending>('/api/bank-sync/pending').catch(err => {
                    console.warn('[OverviewView] Erreur chargement pending sync', err);
                    return null;
                }),
                API.get<MonthlyAverages>(`/api/stats/rhythm?lookback=${lookback}${accParam}`).catch(err => {
                    console.warn('[OverviewView] Erreur chargement rhythm stats', err);
                    return null;
                })
            ]);
            this._pendingData = pendingData;
            if (pendingData?.matches_by_tx_id && window.BankSyncView) {
                window.BankSyncView.pendingMatches = pendingData.matches_by_tx_id;
            }
            if (pendingData?.discrepancies_by_tx_id && window.BankSyncView) {
                window.BankSyncView.pendingDiscrepancies = pendingData.discrepancies_by_tx_id;
            }

            // Compte changé pendant ce chargement : moyenne et prévision demandées ici sont celles de l'ancien compte,
            // le changement de compte a lancé les siennes
            const sameAccount = this._selectedAccountId === accountAtStart;
            if (rhythmAverages && sameAccount) {
                this._cachedMonthlyAverages = { ...rhythmAverages, _serverComputed: true };
            }

            this._stats = stats;
            // Données rechargées : les revenus du compte principal seront redemandés au besoin
            this._mainScopeIncomeReq = '';
            this._accounts = accounts || [];
            this._transactions = transactions || [];
            // Les données ont changé : l'historique des courbes est à reprendre, tout de suite s'il servait déjà
            // (une fiche peut être ouverte, ou une demande partie pendant ce chargement)
            const historyInUse = !!this._chartHistoryReq;
            this._chartHistory = [];
            this._chartHistoryReq = null;
            if (historyInUse) this._loadChartHistory();
            this._accountsMap = {};
            this._accounts.forEach(a => { this._accountsMap[a.id] = a; });
            // Compte choisi clôturé ou supprimé depuis : retour à « Tous les comptes », comme l'annonce le sélecteur
            // (sinon les tuiles restaient filtrées sur un compte qui n'est plus proposé)
            const chosen = this._selectedAccountId ? this._accounts.find(a => String(a.id) === String(this._selectedAccountId)) : null;
            if (this._selectedAccountId && (!chosen || chosen.is_closed)) {
                this._populateAccountSelect();
                this._checkBankConnections().catch(e => console.warn('[OverviewView] Erreur check connections:', e));
                await this.onAccountChange('');
                return;
            }

            this._populateAccountSelect();
            this._renderHealthBadge(stats);
            this._calculateAverages();

            // ── PRIORITÉ RÉACTIVITÉ (Zéro blocage) ──────────────────────────────
            // Dessiner immédiatement les composants sous les yeux de l'utilisateur
            this._renderCockpit();

            // ── CHARGEMENT EN ARRIÈRE-PLAN (Non-bloquant) ──────────────────────
            // Prévision et suivi, déjà demandés : dessinés dès leur arrivée (le suivi a besoin des stats ci-dessus)
            if (sameAccount) {
                this._fetchForecastSummary(simAccParam, forecastSummaryReq).catch(e => console.warn('[OverviewView] Erreur forecast summary:', e));
                this._fetchForecastTracking(simAccParam, forecastTrackingReq);
            }
            this._checkBankConnections().catch(e => console.warn('[OverviewView] Erreur check connections:', e));
        } finally {
            this._initInFlight = false;
            if (this._queuedInit) {
                this._queuedInit = false;
                this.init();
            }
        }
    },

    async saveConfig(updates: Record<string,string>) {
        try {
            if (window.app && window.app.config) {
                Object.assign(window.app.config, updates);
            }
            await API.post('/api/config/', updates);
        } catch (e) {
            console.error('[overview] Erreur sauvegarde config', e);
        }
    },

    selectAccount(accId:string) {
        this.onAccountChange(accId);
        this._populateAccountSelect();
    },

    _populateAccountSelect() {
        window.app.mountedScreen?.updateOverviewAccounts?.({accounts:this._accounts,selected:this._selectedAccountId});
    },

    async onAccountChange(accId: string) {
        this._selectedAccountId = accId || '';
        // Le point lit le compte enregistré sur le serveur : rechargé une fois le choix enregistré
        void this.saveConfig({ overview_account_id: this._selectedAccountId }).then(() => overviewPoint.load());
        if (window.ProfileStorage) {
            window.ProfileStorage.set('overview_account_id', this._selectedAccountId);
        }
        await this._fetchRhythmAverages();
        this._renderCockpit();
        const trackingParam = this._selectedAccountId ? '?account_id=' + this._selectedAccountId : '';
        this._fetchForecastSummary(trackingParam);
        this._fetchForecastTracking(trackingParam);
    },

    async openUserPicker() {
        if (window.app && typeof window.app._showUserPicker === 'function') {
            await window.app._showUserPicker();
            await this.init();
        }
    },

    async _checkBankConnections() {
        if (window.BankSyncView && typeof window.BankSyncView.ensureSyncButtonsVisibility === 'function') {
            await window.BankSyncView.ensureSyncButtonsVisibility();
            return;
        }
        try {
            const connections = await API.get<{is_active:boolean}[]>('/api/bank-sync/connections');
            publishBackgroundSync({available:connections.some(connection => connection.is_active)});
        } catch {
            publishBackgroundSync({available:false});
        }
    },

    // Historique court (premier relevé) : des charges régulières manquent encore, les chiffres sont trop optimistes.
    // Vide quand l'historique suffit ; le serveur ne le signale jamais en mode organisation.
    showAddModal() {
        if (window.FormView) {
            window.FormView.open();
        }
    },

    // ── Cockpit Mode: Simplified View ──────────────────────────────────────

    _cockpitT(key: string, fallback: string) {
        const val = window.i18n.t(key);
        return (val && val !== key) ? val : fallback;
    },

    _refreshCockpitAutopilotTile() {
        refreshCompactBadge(document.getElementById('ovCockpitCards'),this._apStatus);
    },

    _getCockpitUnreconciledCount() {
        const transactions = this._transactions || [];
        const todayISO = this._getTodayISO();
        let count = 0;
        for (const tx of transactions) {
            if (tx.reconciliation_date) continue;
            if (tx.is_skipped) continue;
            if (tx.cross_profile_status === 'pending') continue;
            if (tx.date_operation > todayISO) continue;
            count++;
        }
        return count;
    },

    async showCockpitTileInfo(tileKey: string) {
        if (!this._cachedCockpitTileData) this._cachedCockpitTileData = {};
        let data: Tile | null = this._cachedCockpitTileData[tileKey];

        // Handle hero overdraft card on demand
        if (!data && tileKey === 'hero_overdraft' && this._stats?.overdraft_warning) {
            const od = this._stats.overdraft_warning;
            const isCovered = !!od.covered_by_income;
            const incAmt = od.planned_income_before_risk || od.planned_income_total || 0;
            data = {
                icon: isCovered ? '⏳' : '⚠️',
                title: isCovered ? (window.i18n.t('overview_contingent_cashflow') || 'Vigilance trésorerie') : (window.i18n.t('overview_overdraft_risk') || 'Risque Découvert'),
                value: formatCurrency(od.projected_balance),
                valueClass: isCovered ? 'text-orange' : 'text-red',
                badge: isCovered ? '✅ Couvert' : '⚠️ Découvert',
                badgeClass: isCovered ? 'badge-warning' : 'badge-danger',
                subtitle: `${formatDate(od.date)} (${od.transaction_description})`,
                rows: [
                    { label: 'Date d\'impact estimée', value: formatDate(od.date) },
                    { label: 'Opération déclenchante', value: od.transaction_description },
                    { label: 'Montant de l\'opération', value: `-${formatCurrency(od.transaction_amount)}` },
                    { label: 'Creux théorique sans recettes', value: formatCurrency(od.projected_balance), valueClass: 'text-red' },
                    ...(isCovered ? [
                        { label: 'Recettes prévues absorbant le creux', value: `+${formatCurrency(incAmt)}`, valueClass: 'text-green' },
                        { label: 'Solde minimal avec recettes', value: formatCurrency(od.projected_balance_with_income || 0), valueClass: 'text-green' }
                    ] : [])
                ],
                text: isCovered
                    ? (window.i18n.tp ? window.i18n.tp('overview_health_contingent_tooltip', { date: formatDate(od.date), amount: formatCurrency(od.projected_balance), income: formatCurrency(incAmt) }) : `Creux de trésorerie temporaire absorbé par les rentrées prévues (+${formatCurrency(incAmt)}).`)
                    : `Risque de découvert le ${formatDate(od.date)} suite au débit de cette opération si aucune rentrée n'intervient.`
            };
        }

        // Handle next_month forecast cards on demand
        if (!data && tileKey && tileKey.startsWith('next_month_')) {
            this._renderCockpitForecast();
            data = this._cachedCockpitTileData ? this._cachedCockpitTileData[tileKey] : null;
        }

        if (!data) return;
        this._openInfoSheet(data, tileKey);
    },

    _openInfoSheet(data: Tile, tileKey: string) {
        this._currentSheetTileKey = tileKey;
        const isOrgMode = window.app?.config?.enable_org_mode === 'true' || window.app?.config?.enable_org_mode === true;
        const yearScope = (this as {_cockpitGaugeContext?: Record<string,unknown>})._cockpitGaugeContext?.orgBudgetYearScope;
        infoSheet.current?.show({
            tile:data,
            // « Budget engagé » sans enveloppe mensuelle parle de l'exercice : sa courbe s'ouvre sur l'exercice
            period: isOrgMode && tileKey === 'expenses' && yearScope ? 'year' : undefined,
            chart:(period, context) => this.sheetChart(tileKey, period, context),
        });
        this._loadChartHistory();
    },

    // Le Cockpit ne charge que les 60 derniers jours d'opérations pointées. Les courbes des fiches remontent plus loin
    // (3 mois, trimestre, exercice, 4 mois de barres) : le reste arrive à la première fiche ouverte, puis elle se redessine.
    _loadChartHistory() {
        if (this._chartHistoryReq) return;
        const isOrgMode = window.app?.config?.enable_org_mode === 'true' || window.app?.config?.enable_org_mode === true;
        const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const today = new Date();
        const fourMonths = new Date(today.getFullYear(), today.getMonth() - 4, 1);
        const yearStart = new Date(today.getFullYear(), 0, 1);
        const from = isOrgMode && yearStart < fourMonths ? yearStart : fourMonths;
        // Quelques jours de recouvrement avec la fenêtre du Cockpit : les doublons sont écartés par leur numéro
        const to = new Date(today.getTime() - 55 * 86400000);
        const req: Promise<void> = API.get<LedgerTransaction[]>(`/api/transactions/?date_from=${iso(from)}&date_to=${iso(to)}&limit=20000`, { silent: true })
            .then(rows => {
                if (this._chartHistoryReq !== req) return;
                const known = new Set(this._transactions.map(tx => tx.id));
                this._chartHistory = (rows || []).filter(tx => !known.has(tx.id));
                infoSheet.current?.refresh();
            })
            .catch(err => {
                console.warn('[OverviewView] Erreur chargement historique des courbes', err);
                if (this._chartHistoryReq === req) this._chartHistoryReq = null;
            });
        this._chartHistoryReq = req;
    },

    closeInfoSheet() {
        infoSheet.current?.close();
    },

    openSimulatorInCockpitMode() {
        if (typeof ProfileStorage !== 'undefined') {
            ProfileStorage.set('sim_mode', 'recommended');
            ProfileStorage.set('sim_conservative_weight', '1.0');
            ProfileStorage.set('sim_income_mode', 'auto');
            ProfileStorage.set('sim_var_expense_adj', '0.0');
            ProfileStorage.set('sim_inflation_rate', '0.0');
            ProfileStorage.set('sim_seasonality_mode', 'disabled');
            if (this._selectedAccountId) {
                ProfileStorage.set('sim_account', this._selectedAccountId);
            }
        }
        if (window.app && window.app.loadView) {
            window.app.loadView('simulator');
        }
    },

    async enableAndOpenSimulator() {
        const t = this._cockpitT;
        const title = t('title_confirmation', 'Confirmation');
        const message = t('cockpit_forecast_confirm_enable_sim_msg', 'Le simulateur de scénarios What-If est actuellement désactivé. Voulez-vous l\'activer et y accéder ?');

        const confirmed = await showInlineConfirm(title, message);
        if (!confirmed) return;

        try {
            await this.saveConfig({ enable_simulator: 'true' });
            if (window.app) {
                window.app.config = { ...window.app.config, enable_simulator: 'true' };
                window.app.updateNavToggles?.();
                if (window.app.refreshSidebar) window.app.refreshSidebar();
            }
            if (typeof showToast === 'function') {
                showToast(t('cockpit_forecast_sim_enabled_toast', 'Simulateur activé avec succès'), 'success');
            }
            window.app.loadView('simulator');
        } catch (err) {
            console.error('[OverviewView] Erreur activation simulateur:', err);
            if (typeof showToast === 'function') {
                showToast(t('cockpit_forecast_sim_enable_error', 'Erreur lors de l\'activation du simulateur'), 'error');
            }
        }
    },

    destroy() {
        this.closeInfoSheet();
        overviewPoint.destroy();
    }
});
