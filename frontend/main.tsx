import {emptyLedgerFilters, type LedgerFilterControl, type LedgerFilterValues} from './transactions/ledgerFilterValues';
import {exportControls} from './analytics/ExportControls';
import {SettingsPage, type SettingsCallbacks} from './settings/SettingsPage';
import {bankReview} from './banking/review';
import {budgetModals} from './budgets/modals';
import {pendingActions} from './banking/pendingActions';
import {pendingSummary} from './banking/pendingSummary';
import {syncController} from './banking/sync';
import {importWizard} from './import/wizard';
import * as commonDialogs from './common/dialogs';
import * as commonToasts from './common/toasts';
import * as commonFormat from './common/format';
import {pilotOverrides} from './autopilot/overrides';
import {pilotFeed} from './autopilot/feed';
import {pilotStatus} from './autopilot/status';
import {budgetSuggestions} from './budgets/suggestions';
import {budgetAutopilot} from './budgets/autopilot';
import {chatStream} from './chat/stream';
import {chatActionControls} from './chat/actionControls';
import {chatActionPreviews} from './chat/actionPreviews';
import {chatScroll,installAutoScrollPreference} from './chat/scrollState';
import {chatMessageControls} from './chat/messageControls';
import {renderHistory} from './chat/history';
import {prepareReply} from './chat/messageContent';
import {chatEntities} from './chat/entities';
import {smartLabels} from './settings/smartLabels';
import {analyticsView} from './analytics/exportController';
import {bankConnections} from './banking/connections';
import {bankDialogs} from './banking/dialogs';
import {renderDynamicFields} from './banking/CredentialFields';
import {chatSessions} from './chat/sessions';
import {maintenanceActions} from './settings/maintenanceActions';
import {backupRestore} from './settings/backupRestore';
import {settingsController} from './settings/controller';
import {profileSettings} from './settings/profiles';
import {backupDownloads} from './settings/backupDownloads';
import {createTimeline} from './transactions/timeline';
import {dataCleanup} from './settings/dataCleanup';
import {bankVault} from './banking/vault';
import {bankSync} from './banking/controller';
export {cockpitFinances} from './overview/cockpitFinances';
export {cockpitGauges} from './overview/cockpitGauges';
import {allOperations} from './transactions/allOperations';
export {ledgerControls} from './transactions/ledgerControls';
import {ServerConfig} from './settings/serverConfig';
import {analyticsCharts} from './analytics/charts';
import {analyticsPrintCharts} from './analytics/printCharts';
import {analyticsTrends} from './analytics/trends';
import {accountsController} from './accounts/controller';
import {categoryPicker} from './categories/categoryPicker';
import {seriesDialogs} from './recurrences/seriesDialogs';
import {annualWizard} from './recurrences/annualWizard';
import {seriesDetails} from './recurrences/details';
import {recurrenceController} from './recurrences/controller';
import {timelineActions} from './recurrences/timelineActions';
import {chatLifecycle} from './chat/lifecycle';
import {budgetRender} from './budgets/render';
import { budgetCore } from './budgets/budgetCore';
import { aiSettings } from './settings/aiSettings';
import { exchangeRates } from './settings/exchangeRates';
export { wizardBank } from './onboarding/wizardBank';
import { modelPicker } from './ai/modelPicker';
import { modelStudy } from './ai/modelStudy';
import { overviewPoint } from './overview/overviewPoint';
import { reconciliationActions, reconciliationStates } from './transactions/reconciliation';
import { organisationSettings } from './settings/organisation';
import { diagnosticsPanel } from './diagnostics/panel';
import { errorReporter } from './diagnostics/errorReporter';
import { containerRoot } from './containerRoot';
import { themeManager } from './layout/themeManager';
import { mobileOpForm } from './layout/mobileHeader';
import { licenseSettings } from './settings/licenseSettings';
import { licenseManager } from './settings/licenseManager';
import { I18nManager } from './locale/I18nManager';
import { iconMarkup } from './icons/iconMarkup';
import { gatewayHint } from './banking/gatewayHint';
import { categoryServices } from './categories/services';
import { historyServices } from './history/services';
export { recurrenceFields, occurrenceLimit } from './transactions/recurrenceFields';
import { TransferDestination, type TransferDestinationProps } from './transactions/TransferDestination';
import { historyFilterChoices } from './transactions/historyFilterChoices';
export { transactionBudgetMaps } from './transactions/historyFilterChoices';
export { inferOperationType } from './transactions/OperationOptions';
import type { VirtualTable } from './transactions/VirtualTable';
import type { LedgerTransaction, RowServices } from './transactions/TransactionRow';
export { filterTransactions } from './transactions/filterTransactions';
export { payPeriodData } from './transactions/PayPeriod';
export { decisionRow } from './autopilot/decisionRowModel';
export { decisionBatches } from './autopilot/BatchCard';
export {mountRestoreOptions} from './autopilot/RestoreOptions';
export { decisionParams } from './autopilot/DecisionFeed';
export { automationCount, automationGroups, automationKeys } from './autopilot/AutomationSettings';
import { mountUpdatingScreen } from './mountUpdatingScreen';
export { SimulatorController } from './simulator/SimulatorController';
export { envelopeTotals, envelopeBarFill } from './budgets/envelopeTotals';
import { SettingsControls, type SettingsProps } from './settings/SettingsControls';
export { settingsTab } from './settings/SettingsControls';
import { BudgetsScreen, type BudgetProps } from './budgets/BudgetsScreen';
export { transactionTotals } from './transactions/TransactionTotals';
import { AnalyticsScreen, type AnalyticsProps } from './analytics/AnalyticsScreen';
import { TransactionsScreen, type TransactionsProps } from './transactions/TransactionsScreen';
export { transactionColumnSettings } from './transactions/TransactionColumns';
export { recurrenceSummary } from './recurrences/recurrenceSummary';
import { RecurrencesScreen, type RecurrencesProps } from './recurrences/RecurrencesScreen';
import type { SidebarState } from './chat/ChatSidebar';
import { createRoot } from 'react-dom/client';
import { createRef, type ReactNode, type Ref } from 'react';
import { flushSync } from 'react-dom';
import { CategoriesScreen } from './categories/CategoriesScreen';
import { HistoryPage, type HistoryServices } from './history/HistoryPage';
import { AccountsScreen, type AccountsProps } from './accounts/AccountsScreen';
import { BankSyncScreen, type ConnectionsProps } from './banking/BankSyncScreen';
import { ChatScreen, type ChatActions } from './chat/ChatScreen';
import type { CategoryServices } from './categories/types';
export { startNavigation } from './router';
export { accountGroup, accountColors } from './accounts/AccountDialog';



export function mountTransactions(container: HTMLElement, props: TransactionsProps, matches: (value: string, query: string) => boolean) {
    const filterControl = createRef<LedgerFilterControl>();
    const tableControl = createRef<VirtualTable<LedgerTransaction>>();
    const screen = mountUpdatingScreen(container, props, state => <TransactionsScreen {...state} filterControl={filterControl} tableControl={tableControl} />);
    const update = (patch: Partial<TransactionsProps>) => { props = { ...props, ...patch }; screen.update(props); };
    const selectedCategories = () => filterControl.current?.read().categories ?? [];
    const setCategories = (values:string[]) => filterControl.current?.update({categories:[...new Set(values)]});
    let basePeriod = props.payPeriod;
    return {
        attachLedger: (rowServices:RowServices):VirtualTable<LedgerTransaction> => {
            update({rowServices});
            return {
                setData:(rows,target) => tableControl.current?.setData(rows,target),
                setError:message => tableControl.current?.setError(message),
                refresh:() => tableControl.current?.refresh(),
                reveal:(id,style) => tableControl.current?.reveal(id,style) ?? false,
            };
        },
        readLedgerFilters: () => filterControl.current?.read() ?? emptyLedgerFilters,
        updateLedgerFilters: (patch:Partial<LedgerFilterValues>) => filterControl.current?.update(patch),
        updatePeriod: (payPeriod: TransactionsProps['payPeriod']) => { basePeriod = payPeriod; update({ payPeriod }); },
        updateCategories: (items:string[]) => {
            setCategories(selectedCategories().filter(value => items.includes(value)));
            update({categoryFilter:{items, selected:selectedCategories(), matches, change:() => props.actions.filter()}});
        },
        selectedCategories, setCategories,
        updateFilterCount: (...active: (boolean | string | number)[]) => {
            const filterCount = active.filter(Boolean).length;
            if (filterCount !== (props.filterCount ?? 0)) update({filterCount});
        },
        updateJournalPending: (pending:TransactionsProps['pending']) => update({pending}),
        setDrilldown: (drilldown:boolean) => update({drilldown}),
        updateHistoryFilters: (...args: Parameters<typeof historyFilterChoices>) => update({ filterChoices:historyFilterChoices(...args) }),
        updatePeriodWindow: (start: string, oldest: string) => {
            if (basePeriod) update({ payPeriod: { ...basePeriod, start: start || basePeriod.start, oldest } });
        },
        updateColumns: (settings: TransactionsProps['settings'], widths?: TransactionsProps['widths']) => update({ settings, widths }),
        updateTotals: (totals: TransactionsProps['totals']) => update({ totals }), unmount: screen.unmount };
}

export function mountRecurrences(container: HTMLElement, initial: RecurrencesProps) {
    const screen = mountUpdatingScreen(container, initial, props => <RecurrencesScreen {...props} />);
    return { updateRecurrences: screen.update, unmount: screen.unmount };
}

export function mountAnalytics(container: HTMLElement, initial: AnalyticsProps) {
    const screen = mountUpdatingScreen(container, initial, props => <AnalyticsScreen {...props} />);
    return { updateAnalytics: screen.update, unmount: screen.unmount };
}

export function mountBudgets(container: HTMLElement, props: BudgetProps) {
    return mountUpdatingScreen(container, props, state => <BudgetsScreen {...state} />);
}

export {mountOverview} from './overview/mountOverview';

export function mountSettings(container: HTMLElement, props: SettingsProps, callbacks?: SettingsCallbacks) {
    const screen = mountUpdatingScreen(container, props.active, active => callbacks
        ? <SettingsPage {...callbacks} props={{...props, active}}/>
        : <SettingsControls {...props} active={active}/>);
    return { updateTab: screen.update, unmount: screen.unmount };
}

export function mountAccounts(container: HTMLElement, initial: AccountsProps) {
    return mountUpdatingScreen(container, initial, props => <AccountsScreen {...props} />);
}

export function mountBankSync(container: HTMLElement, initial: ConnectionsProps, syncAll: () => void) {
    return mountUpdatingScreen(container, initial, services => <BankSyncScreen services={services} syncAll={syncAll} />);
}

export function mountChat(container: HTMLElement, actions: ChatActions, t: (key: string) => string) {
    const screen = mountUpdatingScreen<SidebarState | undefined>(container, undefined, sidebar => <ChatScreen actions={actions} t={t} sidebar={sidebar} />);
    return { updateSidebar: screen.update, unmount: screen.unmount };
}

export function mountCategories(container: HTMLElement, services: CategoryServices) {
    return mountScreen(container, ref => <CategoriesScreen services={services} ref={ref} />);
}

export function mountHistory(container: HTMLElement, services: HistoryServices) {
    return mountScreen(container, ref => <HistoryPage services={services} ref={ref} />);
}

function mountScreen(container: HTMLElement, screen: (ref: Ref<{ refresh: () => Promise<void> }>) => ReactNode) {
    container.replaceChildren();
    const root = createRoot(container);
    const ref = createRef<{ refresh: () => Promise<void> }>();
    flushSync(() => root.render(screen(ref)));
    return {
        refresh: () => ref.current?.refresh(),
        unmount: () => root.unmount(),
    };
}

export {mountAutopilotPage} from './autopilot/PilotPage';

export {mountSidebarAccounts} from './accounts/mountSidebarAccounts';

export function mountLedgerTable(s: RowServices): VirtualTable<LedgerTransaction> {
    const screen = window.app.mountedScreen;
    if (!screen?.attachLedger) throw new Error('Table ou zone de défilement introuvable');
    return screen.attachLedger(s);
}





export function mountTransferDestination(container: HTMLElement, props: TransferDestinationProps) {
    return mountUpdatingScreen(container, props, state => <TransferDestination {...state}/>);
}

// Les contrôleurs historiques et les attributs HTML partagent ces points d'entrée.
Object.assign(window, { Icon: iconMarkup, i18n: new I18nManager(), GatewayHint: gatewayHint, categoryServices, historyServices });





Object.assign(window, {LicenseManager: licenseManager});

Object.assign(window.ConfigView ??= {}, licenseSettings);

Object.assign(window, {MobileOpForm: mobileOpForm});

Object.assign(window, {ThemeManager: themeManager});

Object.assign(window, {ErrorReporter: errorReporter});
errorReporter.init();

Object.assign(window, {ConfigDiagnostics: diagnosticsPanel});

Object.assign(window.ConfigView, organisationSettings);

Object.assign(window, {ReconciliationStates: reconciliationStates, ReconciliationActions: reconciliationActions});

Object.assign(window, {AutopilotView:Object.assign(pilotStatus,pilotFeed,pilotOverrides)});
Object.assign(window, {OverviewPoint: overviewPoint});

Object.assign(window, {AiModelStudy: modelStudy});

Object.assign(window, {AiModelPicker: modelPicker});

Object.assign(window.ConfigView, aiSettings, exchangeRates, settingsController, profileSettings, backupDownloads, backupRestore, maintenanceActions);

Object.assign(window.BudgetsView ??= {}, budgetCore, budgetRender, budgetModals, budgetAutopilot, budgetSuggestions);

Object.assign(window, {ChatView: Object.assign(window.ChatView ?? {}, chatLifecycle, chatSessions, chatEntities, chatMessageControls, chatActionPreviews, chatActionControls, chatStream, {prepareReply, renderHistory})});
installAutoScrollPreference(window.ChatView!,chatScroll);

Object.assign(window.RecurrenceView ??= {}, timelineActions);

Object.assign(window.RecurrenceView, recurrenceController);

Object.assign(window, {RecurrenceManager: window.RecurrenceView});

Object.assign(window.RecurrenceView, seriesDetails);

Object.assign(window.RecurrenceView, annualWizard);

Object.assign(window.RecurrenceView, seriesDialogs);

Object.assign(window, {CategoryPicker: categoryPicker});

Object.assign(window, {AccountsView: accountsController});

Object.assign(window, {AnalyticsTrends: analyticsTrends});

Object.assign(window, {AnalyticsPrintCharts: analyticsPrintCharts});

Object.assign(window, {AnalyticsCharts: analyticsCharts});

Object.assign(window, {ServerConfig});

Object.assign(window, {AllOperationsView: allOperations});

export const bankActions = Object.assign(bankSync, bankVault, bankDialogs, {renderDynamicFields},
    bankConnections, syncController, pendingSummary, pendingActions, bankReview);
Object.assign(window, {BankSyncView: bankActions});

Object.assign(window, {DataCleanupModal:dataCleanup});

export {createTimeline};

export {startSetupWizard} from './onboarding/setupWizard';

export {cockpitTiles} from './overview/cockpitTiles';


export {analyticsReport} from './analytics/report';

export {analyticsTable} from './analytics/table';

Object.assign(window, {AnalyticsView:Object.assign(analyticsView,exportControls)});

export {cockpitAutopilot} from './overview/cockpitAutopilot';
export {sheetCharts} from './overview/sheetCharts';
import {overview} from './overview/controller';
Object.assign(window, {OverviewView: overview});

Object.assign(window, {ConfigSmartLabels:smartLabels});

import {sidebar} from './accounts/sidebar';
Object.assign(window.AppModules ??= {}, {sidebar});

Object.assign(window, {ImportWizard:importWizard}, commonDialogs, commonToasts, commonFormat, {appBaseCurrency:'EUR', appDateFormat:'DD/MM/YYYY'});

import {installBrowserApi} from './common/browserApi';
installBrowserApi();

import {sessionProfiles} from './settings/sessionProfiles';
Object.assign(window.AppModules, {profiles:sessionProfiles});

import {notifications} from './notifications/controller';
Object.assign(window.AppModules, {notifications});

import {operationForm} from './transactions/formController';
Object.assign(window, {FormView:operationForm});


import {startApp} from './app';
import {startSetupWizard} from './onboarding/setupWizard';
import {applyTextScale} from './layout/textScale';
import {windowsZoom} from './common/windowsZoom';

if (document.getElementById('applicationShell')) {
    applyTextScale();
    windowsZoom.start();
    queueMicrotask(() => {
        Object.assign(window, {TimelineView: createTimeline()});
        startSetupWizard();
        startApp();
    });
}
