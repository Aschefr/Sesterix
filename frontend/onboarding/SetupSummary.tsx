import type {ReactNode} from 'react';
import {WizardIcon} from './WizardSteps';

interface SummaryProps {
    accounts:{id:number;name:string;type:string;balance:string}[];
    theme:string;home:string;enabled:boolean;preset:string;active:number;total:number;threshold:number;
    ai:boolean;sync:boolean;linked:boolean;demo:boolean;t(key:string):string;
    launch():void;seedDemo():void;
}
function Section({icon,title,children}:{icon:string;title:string;children:ReactNode}) {
    return <div className="wizard-recap-section"><h4><WizardIcon name={icon} size={16}/> {title}</h4>{children}</div>;
}
function Detail({label,children}:{label:string;children:ReactNode}) {
    return <div className="wizard-recap-item"><span>{label}</span><strong>{children}</strong></div>;
}
export function SetupSummary(props:SummaryProps) {
    const {t} = props;
    return <div className="wizard-step-content wizard-center">
        <div className="wizard-logo-anim wizard-logo-final"><WizardIcon name="rocket-launch" size={56}/></div>
        <h2 className="wizard-step-title">{t('wizard_confirm_title')}</h2>
        <p className="wizard-step-desc">{t('wizard_confirm_desc')}</p>
        <div className="wizard-recap">
            <Section icon="palette" title={t('wizard_theme_title')}>
                <Detail label={t('wizard_recap_theme')}>{props.theme}</Detail>
                <Detail label={t('wizard_recap_home')}>{props.home}</Detail>
            </Section>
            <Section icon="bank" title={t('wizard_recap_accounts')}>
                {props.accounts.length ? props.accounts.map(account => <div className="wizard-recap-item" key={account.id}>
                    <span><WizardIcon name="bank" size={14}/> <strong>{account.name}</strong> <em>({account.type})</em></span><span className="privacy-blur">{account.balance}</span>
                </div>) : <p style={{color:'var(--text-muted)'}}>{t('wizard_no_accounts')}</p>}
            </Section>
            <Section icon="robot" title={t('autopilot_wizard_recap_title')}>
                <Detail label={t('wizard_recap_status')}><WizardIcon name={props.enabled ? 'check-circle' : 'pause-circle'} size={15}/> {t(props.enabled ? 'autopilot_wizard_recap_active' : 'autopilot_wizard_recap_inactive')}</Detail>
                {props.enabled && <>
                    <Detail label={t('autopilot_wizard_recap_preset')}>{props.preset} ({props.active}/{props.total})</Detail>
                    <Detail label={t('autopilot_wizard_recap_threshold')}>{props.threshold}%</Detail>
                </>}
            </Section>
            <Section icon="brain" title={t('wizard_recap_ai')}>
                <p><WizardIcon name={props.ai ? 'check-circle' : 'skip-forward'} size={15}/> {t(props.ai ? 'wizard_recap_ai_on' : 'wizard_recap_ai_off')}</p>
            </Section>
            {props.sync && <Section icon="lightning" title={t('wizard_first_sync_title')}>
                <p style={{fontSize:12.5,color:'var(--text-muted)',lineHeight:1.5,margin:0}}>{t(props.linked ? 'wizard_first_sync_ready' : 'wizard_first_sync_none')}</p>
            </Section>}
        </div>
        <div style={{display:'flex',flexDirection:'column',alignItems:'center',gap:10,width:'100%',maxWidth:440,margin:'0 auto'}}>
            <button className="wizard-btn-launch" style={{width:'100%'}} onClick={props.launch}><WizardIcon name="rocket-launch" size={16}/> {t(props.sync && props.linked ? 'wizard_btn_launch_sync' : 'wizard_btn_launch')}</button>
            {!props.demo && <button className="wizard-btn-demo" onClick={props.seedDemo}><WizardIcon name="flask" size={16}/> {t('wizard_btn_demo')}</button>}
        </div>
    </div>;
}

interface DemoProps {t(key:string):string;reset():void;keep():void}
export function DemoBanner({t,reset,keep}:DemoProps) {
    return <>
        <span className="demo-banner-text"><strong>{t('demo_banner_title')}</strong> — {t('demo_banner_desc')}</span>
        <span className="demo-banner-actions">
            <button id="demoBannerReset" className="demo-banner-btn danger" onClick={reset}>↺ {t('demo_banner_reset')}</button>
            <button id="demoBannerKeep" className="demo-banner-btn" onClick={keep}>{t('demo_banner_keep')}</button>
        </span>
    </>;
}
