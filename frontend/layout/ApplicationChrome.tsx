import {translateUi} from '../locale/translateUi';
import {startupState} from './startupState';
import {useMobileSidebar} from './useMobileSidebar';
import {SessionHeader} from '../settings/SessionHeader';
import {SetupWizardWorkspace} from '../onboarding/SetupWizardWorkspace';
import {NotificationCenter} from '../notifications/NotificationCenter';
import {DesktopThemeMenu,ThemePicker} from './ThemePicker';
import {DesktopLanguageMenu} from '../locale/DesktopLanguageMenu';
import {LanguagePicker} from '../LanguagePicker';
import {HeaderDisplayControls} from './HeaderDisplayControls';
import {ZoomMenu} from './ZoomMenu';
import {windowsZoom} from '../common/windowsZoom';
import {useState, useSyncExternalStore} from 'react';
import {LineIcon} from './LineIcon';
import {DesktopNavigation, MobileRouteTab, RouteButtons, SideNavigation} from './DesktopNavigation';
import {HeaderHistoryControls} from '../history/HeaderHistoryControls';
import {SidebarFinancialSummary} from '../accounts/SidebarFinancialSummary';
import {SidebarOverdraft} from '../accounts/OverdraftAlert';
import type {ShellActions} from '../layout/shellActions';
import {PrivacyPolicyLink} from '../settings/ServerDialog';
import {MorePage} from './MorePage';
import {MobileAddTab} from './MobileAddTab';

export function ApplicationChrome({app, server, theme}: Pick<ShellActions, 'app' | 'server' | 'theme'>) {
    const {revealed}=useSyncExternalStore(startupState.subscribe,startupState.snapshot);
    const locale = window.i18n;
    const {languages, selected, flag} = useSyncExternalStore(locale.subscribe, locale.snapshot);
    const selectedTheme = useSyncExternalStore(theme.subscribe,theme.snapshot);
    const themeProps = {themes:theme.THEMES,selected:selectedTheme,t:(key:string) => locale.t(key),choose:(id:string) => theme.applyTheme(id)};
    const picker = {languages, selected, onSelect: (code: string) => app.setLanguage(code)};
    const [sidebarOpen, setSidebarOpen] = useMobileSidebar();
    const [summaryOpen, setSummaryOpen] = useState(false);
    function navigate(view:string) {
        setSidebarOpen(false);
        app.loadView(view);
    }
    return <>
        <div className="app-container" style={{opacity:revealed ? 1 : 0, transition:'opacity 0.3s ease'}}>
        <SideNavigation navigate={navigate} showChangelog={() => app.showChangelog()}/>
        <header className="app-header">
            <div style={{display: 'flex', alignItems: 'center', gap: '10px'}}>
                <button id="mobileMenuBtn" aria-controls="sidebar" aria-expanded={sidebarOpen} onClick={() => setSidebarOpen(!sidebarOpen)} className="mobile-only-btn" style={{display: 'none', fontSize: '20px', background: 'none', border: 'none', color: 'var(--text-main)', cursor: 'pointer'}}>☰</button>
                <div className="logo" id="headerBrand"></div>
            </div>
            <DesktopNavigation navigate={navigate}/>
            <div className="header-actions">
                <SessionHeader/>
                <HeaderHistoryControls state={app.headerHistory} apply={action => app.applyHeaderHistory(action)} />
                <button type="button" id="sxSummaryToggle" className={'sx-summary-toggle' + (summaryOpen ? ' toggle-active' : '')} aria-controls="sidebar" aria-pressed={summaryOpen}
                    title={locale.t('sx_summary_toggle')} onClick={() => setSummaryOpen(!summaryOpen)}><LineIcon name="bank" size={17}/></button>
                <NotificationCenter app={app} locale={locale}/>
                <HeaderDisplayControls preferences={app.displayPreferences}/>
                <ZoomMenu zoom={windowsZoom} t={key => locale.t(key)}/>
                <DesktopThemeMenu {...themeProps}/>
                <DesktopLanguageMenu {...picker} flag={flag}/>
            </div>
        </header>
        <SetupWizardWorkspace/>
        <div id="sidebarOverlay" className={'sidebar-overlay' + (sidebarOpen ? ' active' : '')} onClick={() => setSidebarOpen(false)}></div>
        <div className="app-body">
            <aside className={'app-sidebar' + (sidebarOpen ? ' mobile-open' : '') + (summaryOpen ? ' sx-summary-open' : '')} id="sidebar">
                <div className="mobile-sidebar-header">
                    <div style={{display: 'flex', alignItems: 'center', gap: '9px'}}>
                        <img src="/static/img/logo.png" alt="Sesterix Logo" className="app-logo-img" style={{width: '24px', height: '24px', borderRadius: '6px'}} />
                        <span style={{fontWeight: '800', fontSize: '14.5px', color: 'var(--text-main)', letterSpacing: '-0.3px'}}>Sesterix</span>
                    </div>
                    <button id="sidebarCloseBtn" className="mobile-sidebar-close" onClick={() => setSidebarOpen(false)} data-i18n-title="mobile_drawer_close" title={translateUi("mobile_drawer_close", "Fermer le menu")}>✕</button>
                </div>
                <nav className="mobile-nav" style={{display: 'none', flexDirection: 'column', gap: '6px', marginBottom: '20px'}}>
                    <MorePage navigate={navigate} close={() => setSidebarOpen(false)} t={key => locale.t(key)}
                        themes={theme.THEMES} theme={selectedTheme} chooseTheme={id => theme.applyTheme(id)}
                        languages={languages} language={selected} chooseLanguage={code => app.setLanguage(code)}
                        preferences={app.displayPreferences} openServer={() => server.openModal()}/>
                    <PrivacyPolicyLink style={{display: 'block', margin: '14px 0 4px', fontSize: '12px'}}/>
                </nav>
                <div className="sidebar-accounts-card" id="sidebarAccountsCard"></div>
                <div className="sidebar-stats">
                    <SidebarFinancialSummary app={app} navigate={navigate} t={key => locale.t(key)}
                        translateIncome={(key,values) => locale.tp(key,values)} money={n => formatCurrency(n)} date={d => formatDate(d)}/>
                    <SidebarOverdraft locate={id => {
                        if (window.AllOperationsView) {
                            window.AllOperationsView._pendingHighlightTxId=id;
                            window.AllOperationsView._pendingHighlightCssClass='overdraft-flash';
                        }
                        app.loadView('all_operations');
                    }}/>
                    <div id="sidebarBudgetBars"></div>
                </div>
            </aside>
            <main className="app-main" id="mainContent">
            </main>
        </div>
        <nav className="mobile-tabbar" aria-label="Navigation">
            {['overview','dashboard'].map(view=><MobileRouteTab key={view} view={view} navigate={navigate}/>)}
            <MobileAddTab t={key => locale.t(key)}/>
            <MobileRouteTab view="autopilot" navigate={navigate}/>
            <button type="button" className="tabbar-btn tabbar-more" aria-controls="sidebar" aria-expanded={sidebarOpen} onClick={() => setSidebarOpen(!sidebarOpen)}>
                <span className="tabbar-pill"><svg className="nav-ico" aria-hidden="true"><use href="#ni-list" /></svg></span>
                <span data-i18n="nav_more">{translateUi("nav_more", "Plus")}</span>
            </button>
        </nav>
    </div>
    </>;
}
