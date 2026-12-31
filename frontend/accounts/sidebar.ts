import {navigationDisplay} from '../layout/NavigationPresentation';
import {sidebarSummary} from './SidebarFinancialSummary';
import {loadQuickPay} from './QuickPaySettings';
import {overdraftAlert, type OverdraftWarning} from './OverdraftAlert';
import {controllerMethods} from '../controllerMethods';
import type {Category} from '../categories/types';
import {renderSidebarBudgets, type SidebarBudgetStats} from './SidebarBudgets';
import {paySettings} from './paySettings';
import type {SidebarAccountsProps} from './SidebarAccounts';
import {mountSidebarAccounts} from './mountSidebarAccounts';
type PayHistory = Window['app']['payHistory'];
export interface Stats extends SidebarBudgetStats {
    liquid_net_worth?:number; loan_total?:number; rest_to_live:number; rest_to_live_with_income?:number;
    next_pay_date?:string; next_pay_amount:number; pay_history?:PayHistory; pay_periods?:Window['app']['payPeriods'];
    is_pay_validated?:boolean; validated_pay_date?:string; is_pay_override?:boolean; unreconciled_income?:number;
    unreconciled_expenses?:number; total_unreconciled_expenses?:number;
    overdraft_warning?:OverdraftWarning;
}
interface Host {
    scrollToBudget(id:number, view:string):void; scrollToBudgetSection(period:string, key:string):void;
    config:Record<string,unknown>; loadView(view:string):void; accounts:SidebarAccountsProps['accounts'];
    dashboardStats:Stats; sidebarAccountsScreen?: ReturnType<typeof mountSidebarAccounts>;
    isPayValidated?:boolean; validatedPayDate?:string; sidebarBudgetItems:{key:string;label:string}[];
}
export const sidebar = controllerMethods<Host>()({
    ...paySettings,
    _sidebarRequest: 0,
    updateNavToggles() {
        const isAiEnabled = Boolean(this.config && (this.config.enable_ai === 'true' || this.config.enable_ai === true));
        const isSimEnabled = !this.config || String(this.config.enable_simulator) !== 'false';
        navigationDisplay.current?.update({chat:isAiEnabled, simulator:isSimEnabled});
    },

    showUnreconciledBeforePay() {
        const payDate = window.app.nextPayDate || window.OverviewView?._stats?.next_pay_date;
        if (window.TimelineView) {
            window.TimelineView.pendingFilter = {
                unreconciledBeforeDate: payDate || true
            };
        }
        this.loadView('dashboard');
    },

    renderSidebarAccounts() {
        const container = document.getElementById('sidebarAccountsCard');
        if (!container) return;
        const props:SidebarAccountsProps = {
            accounts: this.accounts || [], stats: this.dashboardStats || {},
            initialMode: localStorage.getItem('omnibank_sidebar_acc_mode'),
            persist: mode => localStorage.setItem('omnibank_sidebar_acc_mode', mode),
            t: key => window.i18n.t(key), money: formatCurrency,
        };
        if (this.sidebarAccountsScreen) this.sidebarAccountsScreen.update(props);
        else this.sidebarAccountsScreen = mountSidebarAccounts(container, props);
    },

    async refreshSidebar() {
        const request = ++this._sidebarRequest;
        try {
            // PERF: Fetch accounts and dashboard stats in parallel
            const [accounts, stats] = await Promise.all([
                API.get<SidebarAccountsProps['accounts']>('/api/stats/accounts'),
                API.get<Stats>('/api/stats/dashboard')
            ]);
            if (request !== this._sidebarRequest) return;
            this.accounts = accounts;
            this.dashboardStats = stats;

            this.renderSidebarAccounts();

            this.isPayValidated = stats.is_pay_validated;
            this.validatedPayDate = stats.validated_pay_date;

            const configs = window.app.config || await API.get<Record<string,unknown>>('/api/config/');
            if (request !== this._sidebarRequest) return;
            const isOrgMode = String(configs.enable_org_mode) === 'true';
            sidebarSummary.current?.update(stats,isOrgMode);
            if (stats.next_pay_date && !isOrgMode) {
                window.app.nextPayDate = stats.next_pay_date;
                window.app.nextPayAmount = stats.next_pay_amount;
                window.app.payHistory = stats.pay_history || [];
                window.app.payPeriods = stats.pay_periods || [];
            }

            // Enveloppes : épinglées puis totaux par période (mêmes libellés et mêmes règles que la page Budgets)
            const barsContainer = document.getElementById('sidebarBudgetBars');
            if (barsContainer) {
                let labels:Record<string,string> = {};
                try { labels = JSON.parse(String(this.config?.budget_sidebar_labels || '{}')) || {}; } catch {}
                this.sidebarBudgetItems = renderSidebarBudgets(barsContainer, stats, labels, {
                    budget: id => this.scrollToBudget(id, 'budgets'),
                    section: (period, key) => this.scrollToBudgetSection(period, key),
                    // Sur la page Budgets, la fenêtre s'ouvre tout de suite ; ailleurs, à l'arrivée sur la page
                    pin: () => {
                        const view = window.BudgetsView;
                        if (window.app.currentView === 'budgets') view?.openDisplayPrefs?.();
                        else { if (view) view._pendingPrefs = true; this.loadView('budgets'); }
                    },
                    t: (key, fallback) => window.i18n.t(key) || fallback,
                    money: formatCurrency,
                });
            }


            await loadQuickPay(configs);

            overdraftAlert.current?.update(stats.overdraft_warning);
        } catch (e) {
            console.error("Error refreshing sidebar", e);
        }
    },

});
