import {profileColor, DEFAULT_PROFILE_COLOR} from './settings/profileColor';
import {requestDiagnosticsFocus} from './diagnostics/DiagnosticsPanel';
import {startupState} from './layout/startupState';
import {navigationDisplay} from './layout/NavigationPresentation';
import {ApplicationActivityState} from './layout/applicationActivityState';
import {mountUnavailableRoute} from './layout/UnavailableRoute';
import {automationDialog} from './transactions/operationAutomationServices';
import {DisplayPreferences} from './layout/displayPreferences';
import {HeaderHistoryState, type HistoryAction, type HistoryStatus} from './history/headerState';
import {renderQuickReview, type QuickReviewProps, type ReviewTransaction} from './autopilot/QuickReviewDialog';
import type {SettingsCallbacks} from './settings/SettingsPage';
import {mountApplicationShell} from './layout/ApplicationShell';
import {renderHeaderBrand} from './layout/HeaderBrand';
import {requestChangelog} from './layout/changelog';
import {
    capturePendingOpenFromUrl,
    consumePendingOpenNotifications,
    initSystemNotificationsBridge,
    syncSystemNotificationLanguage,
} from './notifications/systemNotifications';
import {openFromNotification} from './notifications/notificationTap';
import {initShareTarget} from './chat/shareTarget';
import {api as API} from './common/api';
import {ProfileStorage} from './common/browserState';
import {isPastUnreconciled, formatHistoryLabel} from './common/format';
import type {ReviewItem} from './autopilot/ReviewQueue';
import type {LedgerTransaction,RowServices} from './transactions/TransactionRow';
import type {Profile} from './settings/profiles';
import {SimulatorController, mountAnalytics, mountAutopilotPage, mountBudgets, mountCategories, mountChat, mountHistory, mountLedgerTable, mountSettings, mountTransactions, startNavigation} from './main';
import {startPullToRefresh} from './layout/pullToRefresh';
import {withWidth} from './transactions/columnWidths';
import {syncWindowsAppLanguage} from './common/windowsApp';

interface ShellBindings {
    LicenseManager: typeof import('./settings/licenseManager').licenseManager;
    ServerConfig: typeof import('./settings/serverConfig').ServerConfig;
    Chart: typeof import('chart.js').Chart;
    FormView: typeof import('./transactions/formController').operationForm;
    ChatView: typeof import('./chat/lifecycle').chatLifecycle & typeof import('./chat/sessions').chatSessions & typeof import('./chat/stream').chatStream & typeof import('./chat/entities').chatEntities & typeof import('./chat/actionControls').chatActionControls & typeof import('./chat/actionPreviews').chatActionPreviews & typeof import('./chat/messageControls').chatMessageControls;
    ConfigView: SettingsCallbacks['actions'];
    RecurrenceView: typeof import('./recurrences/controller').recurrenceController & typeof import('./recurrences/seriesDialogs').seriesDialogs;
    AnalyticsView: typeof import('./analytics/exportController').analyticsView;
    AllOperationsView: typeof import('./transactions/allOperations').allOperations;
    OverviewView: typeof import('./overview/controller').overview & {highlightRow?(id:number):void};
    AutopilotView: typeof import('./autopilot/status').pilotStatus & typeof import('./autopilot/feed').pilotFeed & typeof import('./autopilot/overrides').pilotOverrides;
    BankSyncView: typeof import('./banking/controller').bankSync & typeof import('./banking/review').bankReview & typeof import('./banking/vault').bankVault & typeof import('./banking/connections').bankConnections & typeof import('./banking/sync').syncController & typeof import('./banking/pendingActions').pendingActions;
    BudgetsView: typeof import('./budgets/budgetCore').budgetCore & typeof import('./budgets/render').budgetRender & typeof import('./budgets/modals').budgetModals & typeof import('./budgets/suggestions').budgetSuggestions & typeof import('./budgets/autopilot').budgetAutopilot & {_pendingHighlightPeriod?:string; _pendingHighlightPeriodSub?:string};
    ImportWizard: typeof import('./import/wizard').importWizard;
    ThemeManager: typeof import('./layout/themeManager').themeManager;
    ReconciliationStates: typeof import('./transactions/reconciliation').reconciliationStates;
    categoryServices: typeof import('./categories/services').categoryServices;
    historyServices: typeof import('./history/services').historyServices;
    TimelineView:ReturnType<typeof import('./transactions/timeline').createTimeline> & {isDrillDown?:boolean; backToView?:string | null};
    SimulatorView:SimulatorController; SetupWizard:typeof import('./onboarding/setupWizard').setupWizard;
    navigateToDiagnostics():void; handleReviewClick(id:number,event?:Event):void;
    openQuickReviewModal(id:number):Promise<void>; closeQuickReviewModal():void;
}
const window = globalThis.window as typeof globalThis.window & ShellBindings;

interface Status {review_queue_count?:number;unseen_review_count?:number;is_syncing?:boolean;
    last_bank_sync_at?:string;last_execution_at?:string;next_execution_countdown_seconds:number | null;
    labels_refined_at?:string;background_changed_at?:string;is_enabled?:boolean;bank_auto_sync_enabled?:boolean;vault_unlocked?:boolean}
interface LedgerController {
    accounts:Record<number,{name:string;color?:string}>;budgetsMap?:Record<number,string>;categoryToBudgetMap?:Record<string,string>;
    _openAttachment(value:string):void; toggleReconciliation(id:number):void; edit(id:number):void;duplicate(id:number):void;delete(id:number):void;toggleSkip(id:number):void;
}
type Config = Record<string,string>;
type Mounted = {unmount():void;refresh?():void | Promise<void>;setCategories?(categories:string[]):void};

type Session = typeof import('./settings/sessionProfiles').sessionProfiles;
type Sidebar = typeof import('./accounts/sidebar').sidebar;
type NotificationMethods = typeof import('./notifications/controller').notifications;
export interface App extends Session, Sidebar, NotificationMethods {}

export class App {
    readonly activity = new ApplicationActivityState();
    readonly headerHistory = new HeaderHistoryState();
    readonly displayPreferences = new DisplayPreferences(() => {
        window.TimelineView?._vt?.refresh();
        window.AllOperationsView?._vt?.refresh();
    });
    private historyRequest = 0;
    config:Config = {}; profiles:Profile[] = []; activeProfileId = '';
    accounts:NonNullable<Window['app']['accounts']> = []; currentUser:string | null = null;
    mountedScreen:Mounted | null = null; navigate?:ReturnType<typeof startNavigation>;
    stopPullToRefresh?: () => void;
    _staleSyncButtonChecks = 0; _bootTime = 0;
    _appVersion?:string; _appVersionLoaded = false; _uiInitialized = false; _activeThemeColor?:string;
    currentView = 'dashboard';
    restoreProfileView:boolean;
    constructor() {
        this.restoreProfileView = sessionStorage.getItem('omni_switching_profile') === 'true';
    }

    getTypeLabel(typeKey:string) {
        if (!typeKey) return '';
        if (this.config && this.config['type_label_' + typeKey]) {
            return this.config['type_label_' + typeKey];
        }
        if (window.i18n && window.i18n.t) {
            return window.i18n.t('type_' + typeKey) || typeKey;
        }
        return typeKey;
    }

    updateAiNavBadge(_status?:unknown) {
        // Nav badge disabled to prevent shifting top menu layout
        const badge = document.getElementById('aiGlobalNavBadge');
        if (badge) badge.style.display = 'none';
    }

    applyProfileTheme(colorHex:string) {
        // Couleur du profil = accent de l'interface. Les barres et repères gardent la couleur exacte ; les boutons pleins
        // portent du texte blanc sur une version approfondie de la couleur ; la version « texte » de l'accent est
        // éclaircie (thème sombre) ou foncée (thème clair) jusqu'à 4,5:1 sur les surfaces.
        colorHex = profileColor(colorHex);
        if (!/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(colorHex)) colorHex = DEFAULT_PROFILE_COLOR;
        let hex = colorHex.replace('#', '');
        if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
        const base = [0, 2, 4].map(i => parseInt(hex.substring(i, i + 2), 16));
        const luminance = (parts:number[]) => {
            const [lr, lg, lb] = parts.map(c => {
                const v = c / 255;
                return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
        };
        const ratio = (a:number[], b:number[]) => {
            const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
            return (x + 0.05) / (y + 0.05);
        };
        const toHex = (parts:number[]) => `#${parts.map(c => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
        const toward = (parts:number[], target:number, step:number) => parts.map(c => c + (target - c) * step);
        const readable = (surface:number[], target:number) => {
            let step = 0, parts = base;
            while (ratio(parts, surface) < 4.5 && step < 1) { step += 0.04; parts = toward(base, target, step); }
            return parts;
        };
        // Boutons pleins : texte blanc, fond approfondi juste assez pour 4,5:1 (les couleurs claires deviennent plus soutenues)
        const white = [255, 255, 255];
        let deepStep = 0, deep = base;
        while (ratio(deep, white) < 4.5 && deepStep < 1) { deepStep += 0.02; deep = toward(base, 0, deepStep); }
        const ink = '#ffffff';
        const textDark = readable([26, 31, 37], 255), textLight = readable([255, 255, 255], 0);
        const fill = toHex(base), button = toHex(deep), buttonHover = toHex(deep.map(c => c * 0.88));
        const rgb = base.join(', ');
        this._activeThemeColor = colorHex;

        let styleEl = document.getElementById('dynamicProfileThemeStyle');
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'dynamicProfileThemeStyle';
            document.head.appendChild(styleEl);
        }
        const common = `
                --accent-fill: ${fill} !important;
                --accent-button: ${button} !important;
                --accent-button-hover: ${buttonHover} !important;
                --accent-ink: ${ink} !important;
                --accent-rgb: ${rgb} !important;
                --accent-border: rgba(${rgb}, 0.4) !important;`;
        styleEl.textContent = `
            :root, body, body.theme-dark, body.theme-sx.theme-dark {${common}
                --accent: ${toHex(textDark)} !important;
                --accent-hover: ${toHex(toward(textDark, 255, 0.15))} !important;
                --accent-subtle: rgba(${rgb}, 0.15) !important;
                --color-primary: ${toHex(textDark)} !important;
                --color-primary-hover: ${toHex(textDark)} !important;
                --color-primary-light: ${toHex(textDark)} !important;
            }
            body.theme-sx:not(.theme-dark), body.theme-classic-light {${common}
                --accent: ${toHex(textLight)} !important;
                --accent-hover: ${toHex(toward(textLight, 0, 0.15))} !important;
                --accent-subtle: rgba(${rgb}, 0.18) !important;
                --color-primary: ${toHex(textLight)} !important;
                --color-primary-hover: ${toHex(textLight)} !important;
                --color-primary-light: ${toHex(textLight)} !important;
            }
        `;
    }

    showChangelog() {
        requestChangelog(this._appVersion);
    }

    closeChangelog() {
        requestChangelog(null);
    }

    renderHeaderBrand() {
        const element = document.getElementById('headerBrand');
        if (element) renderHeaderBrand(element, {
            version: this._appVersion ? 'v' + this._appVersion : 'v1.1.4',
            goHome: () => this.loadView('overview'),
            showChangelog: () => this.showChangelog(),
        });
    }

    async loadAppVersion() {
        if (this._appVersionLoaded) return;
        try {
            let version = null;
            try {
                if (window.__TAURI_INTERNALS__) {
                    version = await window.__TAURI_INTERNALS__.invoke('get_app_version');
                } else if (window.__TAURI__ && window.__TAURI__.core) {
                    version = await window.__TAURI__.core.invoke('get_app_version');
                }
            } catch (err) {
                console.warn('[version] Tauri IPC failed, trying backend fallback', err);
            }

            if (!version) {
                // Fallback for dev mode without Tauri or if IPC fails
                const vData = await API.get<{version:string}>('/api/version', { silent: true });
                version = vData ? vData.version : null;
            }
            if (version && version !== '?') {
                this._appVersion = version;
                this.renderHeaderBrand();
                window.dispatchEvent(new CustomEvent('sx-app-version', {detail: version}));
                this._appVersionLoaded = true;
                window.LicenseManager?.notifyIfBlocked();
                // Auto-show changelog after update (one-time per version)
                if (window.ProfileStorage) {
                    const lastSeen = window.ProfileStorage.get('omni_last_seen_version');
                    if (lastSeen && lastSeen !== version) {
                        // Version changed (or first time feature is seen) → show changelog after UI loads
                        startupState.requestNotes();
                    }
                    window.ProfileStorage.set('omni_last_seen_version', version);
                }
            }
        } catch (e) {
            console.warn('[version] All version checks failed', e);
        }
    }

    async init() {
        try {
            capturePendingOpenFromUrl();
            // Init i18n
            await window.i18n.init();
            syncWindowsAppLanguage(window.i18n.currentLang);

            // Parallel load of core metadata (version, profiles, global config)
            const [versionRes, pDataRes, configRes] = await Promise.allSettled([
                this.loadAppVersion(),
                API.get<{active_profile_id:string;profiles:Profile[]}>('/api/profiles/'),
                API.get<Config>('/api/config/')
            ]);

            // Init Master Profiles
            if (pDataRes.status === 'fulfilled' && pDataRes.value) {
                const pData = pDataRes.value;
                this.activeProfileId = pData.active_profile_id;
                this.profiles = pData.profiles || [];

                // Profil de ce navigateur : plusieurs personnes peuvent utiliser le serveur en même temps
                const storedProfileId = API.getProfileId();
                if (!storedProfileId || !this.profiles.some(p => p.id === storedProfileId)) {
                    API.setProfileId('');
                    // Jeton unique d'avant les profils simultanés : il valait pour le profil par défaut
                    const legacyToken = API.getSessionToken('');
                    if (legacyToken) {
                        API.setSessionToken(legacyToken, pData.active_profile_id);
                        API.setSessionToken('', '');
                    }
                    if (this.profiles.length > 1) {
                        this.showProfilePicker();
                        return;
                    }
                    API.setProfileId(this.activeProfileId);
                }
                if (window.ProfileStorage) {
                    ProfileStorage.init(this.activeProfileId);
                }
                const activeProf = this.profiles.find(p => p.id === this.activeProfileId);
                if (activeProf && activeProf.color) {
                    this.applyProfileTheme(activeProf.color);
                }
                this._renderProfileSelector();
                this.initAutoLock();
                if (window.FormView && window.FormView.checkPendingCrossTransfers) {
                    window.FormView.checkPendingCrossTransfers();
                }
            } else {
                console.error("Failed to load profiles", (pDataRes.status === 'rejected' ? pDataRes.reason : 'Réponse vide'));
                if (window.ServerConfig && typeof window.ServerConfig.openModal === 'function') {
                    window.hideAppInitLoader();
                    window.ServerConfig.openModal({ autoScan: true });
                }
            }

            // Load Global Config
            if (configRes.status === 'fulfilled' && configRes.value) {
                this.config = configRes.value;
                if (this.config && this.config.base_currency) {
                    window.appBaseCurrency = this.config.base_currency;
                }
            } else {
                console.error("Failed to load global config", (configRes.status === 'rejected' ? configRes.reason : 'Réponse vide'));
                this.config = {};
            }

            // ── Phase 8: Check if first launch / empty DB ──
            if (window.SetupWizard) {
                // L'assistant porte son bouton du mode privé : le réglage doit être lu avant qu'il s'ouvre.
                this.displayPreferences.load();
                const wizardShown = await window.SetupWizard.checkAndShow();
                if (wizardShown) {
                    // Reveal UI behind wizard (for theme consistency)
                    window.hideAppInitLoader();
                    return; // Wizard handles the rest
                }
            }

            // ── Phase 9: Check if org mode needs user selection ──
            if (this.config.enable_org_mode === 'true') {
                const savedUser = (window.ProfileSessionStorage ? window.ProfileSessionStorage.getItem('omni_current_user') : sessionStorage.getItem('omni_current_user'));
                if (!savedUser) {
                    // Ensure default user exists
                    try { await API.post('/api/org_users/ensure_default'); } catch (e) {}
                    window.hideAppInitLoader();
                    await this._showUserPicker();
                    return; // Blocks until user selected
                }
                this.currentUser = savedUser;
            }

            await this._initUI();
        } catch (e) {
            console.error('[App] init() fatal error — forcing UI reveal:', e);
            window.hideAppInitLoader();
        }
    }

    async setLanguage(code: string) {
        await window.i18n.setLang(code);
        await this.refreshSidebar();
        this.loadView(this.currentView);
        this.updateHeaderHistoryState();
        void syncSystemNotificationLanguage(code);
        syncWindowsAppLanguage(code);
    }

    async _initUI() {
        if (this._uiInitialized) return;
        this._uiInitialized = true;
        if (!this._appVersionLoaded) {
            await this.loadAppVersion();
        }
        try {
        // Theme toggle
        // Theme Manager Initialization
        if (window.ThemeManager) {
            window.ThemeManager.init();
        } else {
            const savedTheme = ProfileStorage.get('omni_theme') || 'dark';
            if (savedTheme === 'light') {
                document.body.classList.remove('theme-dark');
            } else {
                document.body.classList.add('theme-dark');
            }
        }

        this.displayPreferences.load();

        // Check running bank sync tasks on app load / F5
        if (window.BankSyncView && typeof window.BankSyncView.checkBackgroundSyncStatus === 'function') {
            window.BankSyncView.checkBackgroundSyncStatus();
        }
        // Feature Toggles Nav Visibility
        this.updateNavToggles();

        // Initial Load (Sidebar accounts, Pending bank sync & Bank connections in parallel)
        await Promise.allSettled([
            this.refreshSidebar(),
            (window.BankSyncView && window.BankSyncView.loadPendingSync)
                ? window.BankSyncView.loadPendingSync().catch(e => console.warn('[BankSync] Initial pending sync load failed:', e))
                : Promise.resolve(),
            (window.BankSyncView && window.BankSyncView.ensureSyncButtonsVisibility)
                ? window.BankSyncView.ensureSyncButtonsVisibility().catch(e => console.warn('[BankSync] Initial sync buttons visibility check failed:', e))
                : Promise.resolve()
        ]);

        // Restore view from ProfileStorage
        // First visit opens the Cockpit
        const savedView = ProfileStorage.get('omni_current_view') || 'overview';
        this.navigate = startNavigation(savedView,
            name => this.resolveView(name), name => this.renderView(name), this.restoreProfileView);
        this.stopPullToRefresh?.();
        this.stopPullToRefresh = startPullToRefresh(() => this.refreshAll(), {skip: () => this.currentView === 'chat'});

        // Horodatage d'initialisation pour éviter les faux rebonds visibilitychange au premier affichage mobile
        this._bootTime = Date.now();
        this._lastActiveViewRefreshAt = Date.now();

        } catch (uiError) {
            console.error('[App] _initUI error:', uiError);
        } finally {
            // Reveal UI after init is complete (prevents FOUC)
            window.hideAppInitLoader();
        }

        // Phase 9: Init user switcher if org mode (après l'assistant de démarrage, aucun utilisateur n'est encore choisi)
        await this._syncOrgUser();

        this.activity.start();
        this.updateHeaderHistoryState();
        this.updateAutopilotBadge();
        void initSystemNotificationsBridge();
        initShareTarget();
        const tapped = consumePendingOpenNotifications();
        if (tapped) void openFromNotification(tapped.kind);
    }

    _historyErrorMessage(e:unknown, key:string) {
        // 409 : une autre opération porte maintenant la ligne de la banque que l'action voudrait remettre
        if (e && typeof e === 'object' && 'status' in e && e.status === 409) return window.i18n.t('history_bank_line_conflict');
        return (window.i18n.t(key) || '{error}').replace('{error}', e && typeof e === 'object' && 'detail' in e ? String(e.detail) : '');
    }

    async updateAutopilotBadge() {
        try {
            const status = await API.get<Status>('/api/autopilot/status', { silent: true });
            const reviewCount = status ? (status.review_queue_count || 0) : 0;
            const unseenReviewCount = status ? (status.unseen_review_count ?? 0) : 0;

            navigationDisplay.current?.update({reviewCount, unseenCount:unseenReviewCount});
        } catch (e) {
            // Silently ignore during initial boot
        }
    }

    _refreshActiveViewInFlight = false;
    _queuedRefreshActiveView = false;
    _lastActiveViewRefreshAt = 0;
    private refreshGeneration = 0;
    disposeActivityRefresh() {
        this.refreshGeneration++;
        this._refreshActiveViewInFlight = false;
        this._queuedRefreshActiveView = false;
    }

    async refreshActiveView(options:{highlightTxId?:number | null; force?:boolean; immediate?:boolean} = {}):Promise<void> {
        const { highlightTxId = null, force = false, immediate = false } = options;

        if (!immediate && this.activity.controls) {
            return this.activity.controls.debounce(() => this.refreshActiveView({highlightTxId,force,immediate:true}));
        }
        const generation = this.refreshGeneration;
        if (this._refreshActiveViewInFlight) {
            this._queuedRefreshActiveView = true;
            return;
        }
        this._refreshActiveViewInFlight = true;
        this._lastActiveViewRefreshAt = Date.now();

        const curView = this.currentView;
        try {
            if (curView === 'overview' && window.OverviewView) {
                await (window.OverviewView.loadData ? window.OverviewView.loadData() : window.OverviewView.init());
                if (highlightTxId && typeof window.OverviewView.highlightRow === 'function') {
                    requestAnimationFrame(() => window.OverviewView.highlightRow?.(highlightTxId));
                }
            } else if ((curView === 'dashboard' || curView === 'timeline') && window.TimelineView) {
                if (typeof window.TimelineView.loadData === 'function') {
                    await window.TimelineView.loadData();
                    if (highlightTxId && typeof window.TimelineView.highlightRow === 'function') {
                        requestAnimationFrame(() => window.TimelineView.highlightRow(highlightTxId));
                    }
                }
            } else if (curView === 'all_operations' && window.AllOperationsView) {
                if (typeof window.AllOperationsView.loadData === 'function') {
                    await window.AllOperationsView.loadData();
                    if (highlightTxId && typeof window.AllOperationsView.highlightRow === 'function') {
                        requestAnimationFrame(() => window.AllOperationsView.highlightRow(highlightTxId));
                    }
                }
            } else if (curView === 'accounts' && window.AccountsView) {
                if (typeof window.AccountsView.loadData === 'function') {
                    await window.AccountsView.loadData();
                }
            } else if (curView === 'budgets' && window.BudgetsView) {
                await Promise.all([
                    typeof window.BudgetsView.loadBudgets === 'function' ? window.BudgetsView.loadBudgets() : Promise.resolve(),
                    typeof window.BudgetsView.loadCategories === 'function' ? window.BudgetsView.loadCategories() : Promise.resolve(),
                    typeof window.BudgetsView.loadAllStatuses === 'function' ? window.BudgetsView.loadAllStatuses() : Promise.resolve(),
                    typeof window.BudgetsView.loadAutopilotSuggestions === 'function' ? window.BudgetsView.loadAutopilotSuggestions() : Promise.resolve()
                ]);
                if (typeof window.BudgetsView.renderStatus === 'function') {
                    window.BudgetsView.renderStatus();
                }
            } else if (curView === 'autopilot' && window.AutopilotView) {
                if (typeof window.AutopilotView.refresh === 'function') {
                    await window.AutopilotView.refresh();
                }
            } else if (curView === 'analytics' && window.AnalyticsView) {
                if (typeof window.AnalyticsView.loadData === 'function') {
                    await window.AnalyticsView.loadData();
                }
            } else if (curView === 'recurrences' && window.RecurrenceView) {
                if (typeof window.RecurrenceView.loadData === 'function') {
                    await window.RecurrenceView.loadData();
                }
            } else if (curView === 'simulator' && window.SimulatorView) {
                if (typeof window.SimulatorView.loadData === 'function') {
                    await window.SimulatorView.loadData();
                }
            } else if (curView === 'categories' || curView === 'history') {
                await this.mountedScreen?.refresh?.();
            }

            this.updateHeaderHistoryState();
            if (window.BankSyncView && typeof window.BankSyncView.ensureSyncButtonsVisibility === 'function') {
                window.BankSyncView.ensureSyncButtonsVisibility();
            }
        } catch (err) {
            console.warn(`[App] Erreur lors du refreshActiveView (${curView}):`, err);
        } finally {
            if (generation !== this.refreshGeneration) return;
            this._refreshActiveViewInFlight = false;
            if (this._queuedRefreshActiveView) {
                this._queuedRefreshActiveView = false;
                this.refreshActiveView({ highlightTxId, force, immediate: true });
            }
        }
    }

    _lastSyncExecutionAt:string | null = null;
    _isSyncRunning = false;
    _serverMarkers:{labels:string|null;budgets:string|null} | null = null;
    _pendingServerRefresh = { labels: false, budgets: false };

    _isUserEditing() {
        const el = document.activeElement;
        if (el && el.matches('input:not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable="true"]')) return true;
        if (document.getElementById('sgPanel')) return true;
        return [...document.querySelectorAll('.modal-overlay')].some(m => m.getClientRects().length > 0);
    }

    // Un changement de fond n'interrompt pas une saisie : il attend le prochain passage de la surveillance
    _applyPendingServerRefresh() {
        const { labels, budgets } = this._pendingServerRefresh;
        if ((!labels && !budgets) || this._isUserEditing()) return;
        this._pendingServerRefresh = { labels: false, budgets: false };
        this.refreshSidebar().catch(e => console.warn('[App] Rafraîchissement de fond :', e));
        this.updateAutopilotBadge();
        if (labels) {
            window.dispatchEvent(new CustomEvent('transactions_updated'));
        } else if (this.currentView === 'overview' && window.OverviewView) {
            // Ni les jauges ni les opérations n'ont changé : pas d'animation rejouée
            window.OverviewView._renderAutopilotWidget().catch(() => {});
        } else if (this.currentView === 'budgets' || this.currentView === 'autopilot') {
            this.refreshActiveView().catch(e => console.warn('[App] Rafraîchissement de fond :', e));
        }
    }

    async pollBankStatus(signal:AbortSignal):Promise<number> {
        const status = await API.get<Status>('/api/autopilot/status', {silent:true,signal}).catch(() => null);
        if (signal.aborted || !status) return 10000;
        const prevIsSyncing = this._isSyncRunning;
        const currentIsSyncing = Boolean(status.is_syncing);
        const currentLastExec = status.last_bank_sync_at || status.last_execution_at || null;
        const remSec = status.next_execution_countdown_seconds;

        this._isSyncRunning = currentIsSyncing;

        // Changements faits côté serveur, sans passer par ce navigateur
        const markers = { labels: status.labels_refined_at || null, budgets: status.background_changed_at || null };
        if (this._serverMarkers) {
            if (markers.labels && markers.labels !== this._serverMarkers.labels) this._pendingServerRefresh.labels = true;
            if (markers.budgets && markers.budgets !== this._serverMarkers.budgets) this._pendingServerRefresh.budgets = true;
        }
        this._serverMarkers = markers;

        const execChanged = (this._lastSyncExecutionAt && currentLastExec && this._lastSyncExecutionAt !== currentLastExec);
        // La date du relevé avance dès son lancement et après chaque banque : tant qu'il tourne, rien n'est terminé
        const syncJustCompleted = !currentIsSyncing && (prevIsSyncing || execChanged);

        if (syncJustCompleted) {
            this._lastSyncExecutionAt = currentLastExec;
            this._pendingServerRefresh = { labels: false, budgets: false };
            console.info('[App] Synchronisation automatique terminée détectée. Actualisation réactive globale (Zero F5)...');

            window.dispatchEvent(new CustomEvent('bank_sync_completed'));
            window.dispatchEvent(new CustomEvent('autopilot_updated'));
            window.dispatchEvent(new CustomEvent('transactions_updated'));

            await Promise.all([
                this.refreshActiveView(),
                this.refreshSidebar()
            ]);
            if (signal.aborted) return 10000;
            this.updateAutopilotBadge();
            if (typeof this.loadNotifications === 'function') {
                this.loadNotifications(true);
            }
            // Relevé lancé depuis ce navigateur : son suivi mène le bouton jusqu'à « Relevé terminé »
            const bankSync = window.BankSyncView;
            if (bankSync && typeof bankSync.setButtonsState === 'function'
                && bankSync._syncState === 'syncing' && !bankSync._syncPollingTimer && !bankSync._syncFinishing) {
                bankSync.setButtonsState('idle');
            }
            if (window.BankSyncView && typeof window.BankSyncView.loadConnections === 'function') {
                window.BankSyncView.loadConnections().catch(() => {});
            }
        } else if (!this._lastSyncExecutionAt && currentLastExec) {
            this._lastSyncExecutionAt = currentLastExec;
        } else if (!currentIsSyncing) {
            this._applyPendingServerRefresh();
        }

        // Filet : bouton resté sur « Relevé en cours » sans relevé côté serveur ni suivi actif.
        // Deux constats de suite, pour ne pas couper un relevé dont la demande vient de partir.
        const bankSyncBtn = window.BankSyncView;
        const staleSyncButton = !currentIsSyncing && bankSyncBtn && bankSyncBtn._syncState === 'syncing'
            && !bankSyncBtn._syncPollingTimer && !bankSyncBtn._syncFinishing;
        this._staleSyncButtonChecks = staleSyncButton ? (this._staleSyncButtonChecks || 0) + 1 : 0;
        if (this._staleSyncButtonChecks >= 2) {
            this._staleSyncButtonChecks = 0;
            bankSyncBtn.setButtonsState('idle');
        }

        if (remSec !== null && remSec <= 0 && status.is_enabled && status.bank_auto_sync_enabled && status.vault_unlocked && !currentIsSyncing) {
            if (this.currentView !== 'autopilot') {
                API.post('/api/bank-sync/trigger-auto-sync', { force: false, trigger_source: 'scheduled' }, { silent: true }).catch(() => {});
            }
        }

        return (currentIsSyncing || (remSec !== null && remSec <= 2)) ? 1500 : 10000;
    }

    _accelerateSyncWatcher() {this.activity.controls?.accelerate();}

    async refreshAll() {
        await Promise.all([
            this.refreshSidebar(),
            this.refreshActiveView(),
            this.updateAutopilotBadge()
        ]);
    }

    mountLedgerTable(view:RowServices['view'], controller:LedgerController) {
        const journal = view === 'timeline';
        return mountLedgerTable({
            view, t: key => window.i18n.t(key), date: formatDate, money: formatCurrency,
            typeLabel: type => this.getTypeLabel(type), overdue: tx => isPastUnreconciled(tx),
            account: id => journal ? this.accounts?.find(a => a.id === id) : controller.accounts[id],
            budget: tx => (tx.budget_id ? controller.budgetsMap?.[tx.budget_id] : undefined) || (tx.category ? controller.categoryToBudgetMap?.[tx.category] : undefined),
            reconciliationState: tx => window.ReconciliationStates.state(tx),
            budgetOpen: name => {
                window.BudgetsView.backToView = view;
                window.BudgetsView._pendingHighlightName = name;
                this.loadView('budgets');
            },
            attachmentsOpen: value => controller._openAttachment(value),
            review: (id, event) => window.handleReviewClick(id, event.nativeEvent),
            fast: id => window.BankSyncView.reconcileFast(id), reconcile: id => controller.toggleReconciliation(id),
            edit: id => controller.edit(id), duplicate: id => controller.duplicate(id),
            remove: id => controller.delete(id), skip: id => controller.toggleSkip(id),
        });
    }

    loadView(viewName:string) {
        if (this.navigate) return this.navigate(viewName);
        return this.renderView(this.resolveView(viewName));
    }

    resolveView(viewName:string) {
        if (viewName === 'accounts_manager') {
            viewName = 'accounts';
        }
        if (viewName === 'bank_sync_pending') {
            viewName = 'dashboard';
            setTimeout(() => {
                if (window.BankSyncView && typeof window.BankSyncView.openPendingReviewModal === 'function') {
                    window.BankSyncView.openPendingReviewModal();
                }
            }, 100);
        }
        if (viewName === 'simulator' && this.config.enable_simulator === 'false') {
            viewName = 'dashboard';
        }
        // The former full dashboard ('overview_full') is retired: saved views and old links open the Cockpit.
        if (viewName === 'overview_full') viewName = 'overview';
        // Tendances a rejoint la Synthèse : vues enregistrées et anciens liens ouvrent la Synthèse en graphiques
        if (viewName === 'trends') {
            viewName = 'analytics';
            ProfileStorage.set('analytics_display_mode', 'charts');
        }
        return viewName;
    }

    renderView(viewName:string) {
        automationDialog.current?.close();
        if (window.TimelineView) window.TimelineView._vt = null;
        if (window.AllOperationsView) window.AllOperationsView._vt = null;
        if (this.mountedScreen) {
            this.mountedScreen.unmount();
            this.mountedScreen = null;
        }
        const navView = viewName;
        this.currentView = viewName;
        document.body.dataset.view = viewName;

        if (window.ErrorReporter && typeof window.ErrorReporter.recordBreadcrumb === 'function') {
            window.ErrorReporter.recordBreadcrumb('NAV', `Navigated to view: ${viewName}`);
        }

        ProfileStorage.set('omni_current_view', navView);
        this.updateHeaderHistoryState();

        navigationDisplay.current?.update({active:navView});

        const main = document.getElementById('mainContent');
        if (!main) return;

        // Abort active chat stream only when switching AWAY from chat
        if (viewName !== 'chat' && window.ChatView && window.ChatView.destroy) {
            window.ChatView.destroy();
        }
        // Destroy overview chart when switching away
        if (viewName !== 'overview' && window.OverviewView && window.OverviewView.destroy) {
            window.OverviewView.destroy();
        }
        // Destroy simulator chart when switching away
        if (viewName !== 'simulator' && window.SimulatorView && window.SimulatorView.destroy) {
            window.SimulatorView.destroy();
        }

        // Fullscreen toggle for overview
        if (viewName === 'overview') {
            document.body.classList.add('overview-fullscreen');
        } else {
            document.body.classList.remove('overview-fullscreen');
        }

        if (main) {
            main.scrollTop = 0;
        }
        window.scrollTo(0, 0);

        if (viewName === 'overview' && window.OverviewView) {
            this.mountedScreen = window.OverviewView.mount(main);
            window.OverviewView.init();
        } else if (viewName === 'dashboard' || viewName === 'all_operations') {
            const journal = viewName === 'dashboard';
            const view = journal ? window.TimelineView : window.AllOperationsView;
            const prefix = journal ? 'timeline' : 'history';
            this.mountedScreen = mountTransactions(main, {
                money: formatCurrency, formatDate, periodOpen: ProfileStorage.get('timeline_mobile_period_open') === '1', drilldown: !!view.isDrillDown,
                grouping: {enabled: ProfileStorage.get(prefix + '_group_category') === '1', collapsed: ProfileStorage.get(prefix + '_groups_collapsed') === '1',
                    pendingFirst: ProfileStorage.get(prefix + '_group_order') === 'pending'},
                actions: {
                    grouping: ({enabled, collapsed, pendingFirst}) => {
                        ProfileStorage.set(prefix + '_group_category', enabled ? '1' : '0');
                        ProfileStorage.set(prefix + '_groups_collapsed', collapsed ? '1' : '0');
                        ProfileStorage.set(prefix + '_group_order', pendingFirst ? 'pending' : 'alpha');
                    },
                    unreconciled: value => ProfileStorage.set(prefix + '_unreconciled', value ? '1' : '0'),
                    back: () => { const dest = view.backToView || 'analytics'; view.backToView = undefined; this.loadView(dest); },
                    pending: anchor => window.BankSyncView?.openPendingReviewModal(anchor),
                    period: open => ProfileStorage.set('timeline_mobile_period_open', open ? '1' : '0'),
                    navigatePeriod: () => window.TimelineView.navigatePeriod(),
                    skipPeriod: () => this.skipPayPeriod(),
                    importFile: () => window.ImportWizard.open(),
                    sync: () => window.BankSyncView ? window.BankSyncView.triggerBackgroundSyncNow() : this.loadView('accounts'),
                    automations: () => view.openAutomationsModal(), add: () => window.TimelineView.showAddRow(),
                    filter: () => view.applyFilters(),
                    ...journal ? {} : {bulkEdit: (...edit: Parameters<typeof window.AllOperationsView.bulkEdit>) => window.AllOperationsView.bulkEdit(...edit)},
                    changePeriod: () => {
                        if (journal) window.TimelineView.savePeriod();
                        view.applyFilters();
                    },
                    resetCategories: () => { this.mountedScreen?.setCategories?.([]); view.applyFilters(); },
                },
                view: prefix, config: this.config || {}, t: key => window.i18n.t(key), settings: view.getColSettings(), widths: view.getLayout().widths,
                toggle: (col, checked) => void view.saveLayout({ ...view.getLayout(), cols: { ...view.getColSettings(), [col]: checked } }),
                resize: (cls, col, px) => void view.saveLayout(withWidth(view.getLayout(), cls, col, px)),
                resetWidths: () => void view.saveLayout({ ...view.getLayout(), widths: {} }),
            }, window.permissiveMatch);
            view.init();
        } else if (viewName === 'recurrences' && window.RecurrenceView) {
            this.mountedScreen = window.RecurrenceView.mount(main);
            window.RecurrenceView.init();
        } else if (viewName === 'categories') {
            this.mountedScreen = mountCategories(main, window.categoryServices);
        } else if (viewName === 'accounts' && window.AccountsView) {
            this.mountedScreen = window.AccountsView.mount(main);
        } else if (viewName === 'config' && window.ConfigView) {
            this.mountedScreen = mountSettings(main, {
                active: window.ConfigView.restoreActiveTab(), t: key => window.i18n.t(key),
                search: query => window.ConfigView.filterSettings(query), select: tab => window.ConfigView.switchTab(tab),
                themes: window.ThemeManager?.getThemes() || [], currentTheme: window.ThemeManager?.currentThemeId || 'dark',
                applyTheme: id => window.ThemeManager?.applyTheme(id),
            }, {
                actions: window.ConfigView,
                openServer: () => window.ServerConfig.openModal(),
                openWizard: () => window.SetupWizard.show(),
                saveLockTimeout: value => {
                    ProfileStorage.set('omni_autolock_minutes', value);
                    this.initAutoLock();
                    showToast(window.i18n.t('profiles_autolock_saved'), 'success');
                },
            });
            window.ConfigView.init();
        } else if (viewName === 'chat' && window.ChatView) {
            this.mountedScreen = mountChat(main, window.ChatView, key => window.i18n.t(key));
            window.ChatView.init();
        } else if (viewName === 'analytics' && window.AnalyticsView) {
            this.mountedScreen = mountAnalytics(main, window.AnalyticsView.screenProps());
            window.AnalyticsView.init();
        } else if (viewName === 'budgets' && window.BudgetsView) {
            this.mountedScreen = mountBudgets(main, {
                actions: window.BudgetsView, org: this.config?.enable_org_mode === 'true', t: key => window.i18n.t(key),
                back: () => { const dest = window.BudgetsView.backToView || 'chat'; window.BudgetsView.backToView = undefined; this.loadView(dest); },
            });
            window.BudgetsView.init();
        } else if (viewName === 'simulator' && window.SimulatorView) {
            window.SimulatorView.render();
            window.SimulatorView.init();
        } else if (viewName === 'history') {
            this.mountedScreen = mountHistory(main, window.historyServices);
        } else if (viewName === 'bank_sync' && window.BankSyncView) {
            this.mountedScreen = window.BankSyncView.mount(main);
        } else if (viewName === 'autopilot' && window.AutopilotView) {
            const pilot = window.AutopilotView;
            this.mountedScreen = mountAutopilotPage(main, pilot, {
                feed: pilot.feedProps(),
                drawer: {
                    preview: value => API.get('/api/autopilot/threshold-preview?threshold=' + value),
                    save: value => pilot.saveThreshold(value), apply: value => pilot.applyThresholdToExisting(value),
                    preset: name => pilot.applyPreset(name),
                },
                review: {
                    money: formatCurrency, date: formatDate,
                    validate: id => pilot.validateReviewItem(id), validateMany: (ids, ask) => pilot.validateReviewItems(ids, ask), edit: id => pilot.openReviewModal(id),
                    link: (id, forecast) => pilot.linkReviewItem(id, forecast),
                    unlink: (decision, manual) => manual ? pilot.unlinkManualForecast(decision) : pilot.rollbackDecision(decision),
                    statement: () => window.BankSyncView?.openLastStatementModal(),
                },
                change: (key, enabled) => pilot.toggleSubtoggle(key, enabled),
                t: key => window.i18n.t(key),
            });
            pilot.init();
            this.updateAutopilotBadge();
        } else {
            this.mountedScreen = mountUnavailableRoute(main,window.i18n.t('nav_' + viewName),window.i18n.t('label_in_construction'));
        }

        // Re-apply import button AI state after view re-render
        if (window.ImportWizard && window.ImportWizard._setImportBtnState) {
            if (window.ImportWizard._pendingAIResult) {
                window.ImportWizard._setImportBtnState('ready');
            } else if (window.ImportWizard._aiAbortController && !window.ImportWizard._aiAborted) {
                window.ImportWizard._setImportBtnState('working');
            }
        }

        // Re-apply bank sync button animation state across views
        if (window.BankSyncView && typeof window.BankSyncView.applySyncButtonsState === 'function') {
            window.BankSyncView.applySyncButtonsState();
        }
    }

    async scrollToBudget(budgetId:number, viewName = 'budgets') {
        if (window.BudgetsView) {
            window.BudgetsView._pendingHighlightId = budgetId;
        }
        if (this.currentView !== viewName) {
            this.loadView(viewName);
        } else if (window.BudgetsView && typeof window.BudgetsView._highlightBudget === 'function') {
            window.BudgetsView._highlightBudget(budgetId, null);
        }
    }

    async scrollToBudgetSection(period:string, accKey = '__global__', viewName = 'budgets') {
        const subKey = `${period}-${accKey}`;
        if (window.BudgetsView) {
            window.BudgetsView._pendingHighlightPeriod = period;
            window.BudgetsView._pendingHighlightPeriodSub = subKey;
        }
        if (this.currentView !== viewName) {
            this.loadView(viewName);
        } else if (window.BudgetsView && typeof window.BudgetsView._highlightSection === 'function') {
            window.BudgetsView._highlightSection(period, subKey);
        }
    }

    navigateToDiagnostics() {
        window.ConfigView.switchTab('advanced');
        requestDiagnosticsFocus();
        if (this.currentView !== 'config') this.loadView('config');
    }

    async updateHeaderHistoryState() {
        const request = ++this.historyRequest;
        try {
            const status = await API.get<HistoryStatus>('/api/history/status', {silent: true});
            if (request !== this.historyRequest) return;
            this.headerHistory.update(status, key => window.i18n.t(key), formatHistoryLabel);
        } catch (error) {
            console.warn("[Historique] Échec de l’actualisation", error);
        }
    }

    async applyHeaderHistory(action: HistoryAction) {
        try {
            const result = await API.post<{ok: boolean; warning?: string}>(`/api/history/${action}_last`);
            if (result.ok) {
                showToast(window.i18n.t(`history_${action}_success`), 'success');
                if (action === 'undo' && result.warning) {
                    const message = window.i18n.t('history_undo_warning_cascade');
                    setTimeout(() => showToast(message, 'info', 6000), 1000);
                }
                this.loadView(this.currentView);
                await this.refreshSidebar();
            }
        } catch (error) {
            showToast(this._historyErrorMessage(error, `history_${action}_fail`), 'error');
        } finally {
            await this.updateHeaderHistoryState();
        }
    }
}


export function startApp() {
    window.hideAppInitLoader = startupState.reveal;

    // ── Assemblage modulaire sur la classe App ──
    if (window.AppModules) {
        Object.values(window.AppModules).forEach(mod => {
            Object.assign(App.prototype, mod);
        });
    }

    const app = new App();
    Object.assign(window, {app});
    const shell = document.getElementById('applicationShell');
    if (shell) mountApplicationShell(shell, {
        app, wizard: window.ImportWizard, settings: window.ConfigView, chat: window.ChatView,
        license: window.LicenseManager, server: window.ServerConfig, theme: window.ThemeManager,
    });
    app.renderHeaderBrand();
    window.SimulatorView = new SimulatorController({app, i18n:window.i18n, ProfileStorage, API, showToast, showInlineConfirm, Chart:window.Chart});
    window.navigateToDiagnostics = () => window.app?.navigateToDiagnostics();
    window.handleReviewClick = function(txId, event) {
        if (event) {
            event.stopPropagation();
            event.preventDefault();
        }
        if (window.app) {
            if (window.app.currentView === 'autopilot' && window.AutopilotView && typeof window.AutopilotView.openReviewModal === 'function') {
                window.AutopilotView.openReviewModal(txId);
            } else {
                window.openQuickReviewModal(txId);
            }
        }
    };

    let reviewRequest = 0;
    window.closeQuickReviewModal = () => {
        const element = document.getElementById('quickReviewMount');
        if (element) renderQuickReview(element, null, ++reviewRequest);
    };
    window.openQuickReviewModal = async txId => {
        const element = document.getElementById('quickReviewMount');
        if (!element) return;
        const request = ++reviewRequest;
        const close = () => { if (request === reviewRequest) window.closeQuickReviewModal(); };
        const post = async (forecastId?: number) => {
            const linking = forecastId !== undefined;
            try {
                if (linking) await API.post(`/api/autopilot/review/${txId}/link`, {
                    target_forecast_id: forecastId,
                });
                else await API.post(`/api/autopilot/review/${txId}/validate?force_keep_current=true`, {});
                close();
                showToast(linking ? window.i18n.t('autopilot_toast_link_success') || 'Opération liée avec succès'
                    : window.i18n.t('autopilot_review_validated') || 'Opération confirmée avec succès', 'success');
                app.updateAutopilotBadge();
                window.dispatchEvent(new CustomEvent('autopilot_updated'));
                window.dispatchEvent(new CustomEvent('transactions_updated'));
            } catch {
                showToast(window.i18n.t(linking ? 'autopilot_toast_link_error' : 'autopilot_toast_validate_error'), 'error');
            }
        };
        const render = (data:QuickReviewProps['data']) => {
            if (request !== reviewRequest) return;
            renderQuickReview(element, { data, close, validate: () => post(), link: post,
                edit: async () => {
                    close();
                    try {
                        const tx = await API.get<ReviewTransaction>(`/api/transactions/${txId}`);
                        if (tx) window.FormView.openEdit(tx);
                    } catch (error) { console.error('Erreur ouverture édition :', error); }
                },
            }, request);
        };
        render({phase:'loading'});
        try {
            const tx = await API.get<ReviewTransaction>(`/api/transactions/${txId}`);
            if (!tx) throw new Error('Transaction introuvable');
            const queue = await API.get<ReviewItem[]>('/api/autopilot/review-queue').catch(() => []);
            render({phase:'ready', tx, review:queue?.find(item => item.id === txId)});
        } catch { render({phase:'error'}); }
    };
}
