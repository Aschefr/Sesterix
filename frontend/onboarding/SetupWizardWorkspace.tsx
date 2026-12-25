import {useCallback,useEffect,useImperativeHandle,useReducer,useState} from 'react';
import {createPortal,flushSync} from 'react-dom';
import {setupWizard as wizard} from './setupWizard';
import {classifyPreset,defaultAutomation,presetToggles} from './wizardAutomation';
import {wizardSurface} from './wizardSurface';
import {wizardStyles} from './wizardStyles';
import {WelcomeStep} from './WelcomeStep';
import {ProfileSecurity,PayCycle,OperationGuide} from './WizardSteps';
import {WizardProgress} from './WizardProgress';
import {AccountsStep,type EntryMode} from './AccountsStep';
import {OrganizationMembers} from './OrganizationMembers';
import {organizationMembers} from '../settings/members';
import {AutomationWalkthrough} from './AutomationWalkthrough';
import {AutomationSetup} from './AutomationSetup';
import {DemoBanner,SetupSummary} from './SetupSummary';
import {PrivacySwitch} from '../layout/HeaderDisplayControls';

const t = (key:string) => window.i18n.t(key);
const navigate = (direction:number) => wizard._nav(direction);

function Step({step,automation,mode}:{step:number;mode:EntryMode;automation:ReturnType<typeof defaultAutomation>}) {
    const common = {actions:wizard,t};
    useEffect(() => {
        if (step === 2 && wizard.entryMode === 'sync') void wizard._refreshBankPanel();
    },[step]);
    switch (step) {
        case 0: return <WelcomeStep initialTheme={wizard._selectedTheme} initialOrg={wizard._orgMode}
            initialCurrency={window.appBaseCurrency || 'EUR'} language={window.i18n.lang} t={t}
            setLanguage={lang => wizard._setLang(lang)} applyTheme={id => wizard._applyTheme(id)}
            start={(currency,org) => wizard._saveStepWelcome(currency,org)}/>;
        case 1: return <ProfileSecurity {...common} profileName={wizard._activeProfileName} hasPin={wizard._activeProfileHasPin} autoBackup={wizard._autoBackup}/>;
        case 2: return <AccountsStep {...wizard._accountStepProps(mode)}/>;
        case 3: return wizard._orgMode
            ? <OrganizationMembers members={organizationMembers} t={t} notify={showToast} navigate={navigate}/>
            : <PayCycle {...common} config={window.app?.config || {}}/>;
        case 4: return <OperationGuide {...common}/>;
        case 5: return <AutomationWalkthrough scenes={wizard._automationScenes()} t={t} nav={navigate}/>;
        case 6: return <AutomationSetup {...wizard._automationProps(automation)}/>;
        case 7: return <SetupSummary {...wizard._summaryProps(automation,mode)}/>;
        default: return null;
    }
}

export function SetupWizardWorkspace() {
    const [phase,setPhase] = useState<'closed' | 'opening' | 'open' | 'closing'>('closed');
    const [mode,setMode] = useState<EntryMode>('manual');
    const [automation,setAutomation] = useState(defaultAutomation);
    const [step,setStep] = useState(0);
    const [session,newSession] = useReducer((n:number) => n+1,0);
    const [,refresh] = useReducer((n:number) => n+1,0);
    const [banner,setBanner] = useState(false);
    const dismiss = useCallback(() => setPhase(current => current === 'closed' ? current : 'closing'),[]);
    useImperativeHandle(wizardSurface,() => ({
        step,automation,mode,open:phase !== 'closed',
        changeMode:value => flushSync(() => setMode(value)),
        updateAutomation:patch => flushSync(() => setAutomation(state => ({...state,...patch}))),
        choose:preset => flushSync(() => setAutomation(state => preset === 'custom'
            ? {...state,preset,open:true} : {...state,preset,toggles:presetToggles(preset)})),
        toggle:(key,checked) => flushSync(() => setAutomation(state => {
            const toggles = {...state.toggles,[key]:checked};
            return {...state,toggles,preset:classifyPreset(toggles)};
        })),
        show:initial => flushSync(() => {setAutomation(previous => ({...initial,open:previous.open}));setMode('manual');setStep(0);newSession();setPhase('opening');}),
        go:value => flushSync(() => setStep(Math.min(7,Math.max(0,value)))),
        dismiss,refresh,hideBanner:() => setBanner(false),
    }),[step,phase,dismiss,automation,mode]);

    useEffect(() => {
        if (phase !== 'opening') return;
        const frame = requestAnimationFrame(() => setPhase('open'));
        return () => cancelAnimationFrame(frame);
    },[phase,session]);

    useEffect(() => {
        if (phase !== 'closing') return;
        const timer = window.setTimeout(() => {setPhase('closed');wizard.afterDismiss();},350);
        return () => window.clearTimeout(timer);
    },[phase]);

    useEffect(() => {
        if (phase !== 'closed') return;
        let request = 0;
        async function update() {
            const current = ++request;
            const active = await wizard.demoActive();
            if (current === request) setBanner(active && sessionStorage.getItem('omni_demo_banner_hidden') !== '1');
        }
        const visible = () => {if (!document.hidden) void update();};
        const timer = window.setTimeout(update, session ? 0 : 2000);
        document.addEventListener('visibilitychange',visible);
        window.addEventListener('omnibank:data:mutated',update);
        return () => {
            request++;
            window.clearTimeout(timer);
            document.removeEventListener('visibilitychange',visible);
            window.removeEventListener('omnibank:data:mutated',update);
        };
    },[phase,session]);
    if (phase === 'closed' && !banner) return null;
    return <>
        <style id="wizardExtraStyles">{wizardStyles}</style>
        {phase === 'closed' ? <div className="demo-banner" id="demoModeBanner"><DemoBanner t={t}
            reset={() => void wizard.resetDemo()} keep={() => {sessionStorage.setItem('omni_demo_banner_hidden','1');setBanner(false);}}/></div>
            : createPortal(<div id="setupWizardOverlay" className={'wizard-overlay' + (phase !== 'opening' ? ' wizard-visible' : '') + (phase === 'closing' ? ' wizard-fade-out' : '')}>
                <div className="wizard-top-actions">
                    {window.app?.displayPreferences && <PrivacySwitch preferences={window.app.displayPreferences}/>}
                    <button id="wizardSkipBtn" className="wizard-skip-btn" onClick={dismiss}>✕ <span data-i18n="wizard_skip">{t('wizard_skip')}</span></button>
                </div>
                <div className="wizard-container">
                    <div className="wizard-progress" id="wizardProgress"><WizardProgress step={step} organisation={wizard._orgMode}/></div>
                    <div key={session + '-' + step} className="wizard-body wizard-step-enter" id="wizardBody"><Step step={step} automation={automation} mode={mode}/></div>
                </div>
            </div>,document.body)}
    </>;
}
