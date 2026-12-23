import {IconText} from '../layout/IconText';
import {LineIcon} from '../layout/LineIcon';
import {AutomationSwitch, useAutomationMaster} from '../autopilot/AutomationSwitch';
import {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';

interface Props {
    cfg: Record<string, unknown>;
    close(): void;
    save(create:boolean, assign:boolean): Promise<boolean>;
}

export function SmartLabelAutomations({cfg, close, save}: Props) {
    const closeButton = useRef<HTMLButtonElement>(null);
    const [isCreateCats, setCreateCats] = useState(String(cfg.auto_create_missing_categories) === 'true');
    const [isChameleon, setChameleon] = useState(String(cfg.auto_assign_chameleon_fallback) === 'true');
    const [pending,setPending] = useState(false);
    const master = useAutomationMaster(String(cfg.auto_pilot_enabled) === 'true', close, key=>window.i18n.t(key));
    const isAutopilotActive = master.active;
    useEffect(() => {
        const opener = document.activeElement;
        closeButton.current?.focus();
        return () => {
            if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
        };
    }, []);
    async function submit() {
        if (pending) return;
        setPending(true);
        try { if (await save(isCreateCats,isChameleon)) close(); }
        finally { setPending(false); }
    }
        const isAiEnabled = (cfg.enable_ai === 'true' || cfg.enable_ai === true);

        const isCreateCatsAp = isAutopilotActive && isCreateCats;
        const isChameleonAp = isAutopilotActive && isChameleon;

        const title = window.i18n?.t('smart_label_automations_title') || 'Automatismes de Catégorisation & Apprentissage';
        const desc = window.i18n?.t('smart_label_automations_desc') || 'Configurez l\'auto-apprentissage des commerçants et la création autonome des catégories manquantes.';

    const badge = (<span className="badge" title={window.i18n?.t('autopilot_badge_driven_hint') || 'Cet automatisme est actuellement actif sous le contrôle de l\'Auto-Pilote.'} style={{fontSize: '12px', fontWeight: '700', padding: '2px 7px', borderRadius: '4px', background: 'color-mix(in srgb, var(--success) 15%, transparent)', color: 'var(--success)', border: '1px solid color-mix(in srgb, var(--success) 30%, transparent)', display: 'inline-flex', alignItems: 'center', gap: '4px'}}>
                <LineIcon name="robot"/> {window.i18n?.t('autopilot_badge_driven') || 'Auto-Pilote'}
            </span>);
    return <div id="smartLabelsAutomationsModal" role="dialog" aria-modal="true" aria-label={title} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } }} onClick={event => { if (event.target === event.currentTarget) close(); }} className="modal-overlay" style={{position: 'fixed', inset: '0', zIndex: '10000', background: 'rgba(15, 23, 42, 0.85)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', overflowY: 'auto', padding: 'clamp(12px, 3vh, 24px) clamp(8px, 2vw, 16px)', boxSizing: 'border-box'}}>
<div className="modal smart-labels-automations-modal" style={{width: '96%', maxWidth: '640px', minWidth: '0', maxHeight: 'min(90vh, 90dvh)', display: 'flex', flexDirection: 'column', background: 'var(--bg-surface)', color: 'var(--text-main)', border: '1px solid var(--border-color)', borderRadius: '9px', boxShadow: 'var(--shadow-md)', padding: '0', overflow: 'hidden', animation: 'modalFadeIn 0.3s ease'}}>


                <div className="automations-modal-header">
                    <div style={{display: 'flex', alignItems: 'center', gap: '12px', flex: '1', minWidth: '0'}}>
                        <div className="modal-header-icon-badge">
                            <LineIcon name="gear-six"/>
                        </div>
                        <div className="modal-header-info">
                            <div style={{display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap'}}>
                                <h3 className="modal-header-title">{title}</h3>
                                {isAutopilotActive ? badge : ''}
                            </div>
                            <div className="modal-header-desc">{desc}</div>
                        </div>
                    </div>
                    <button type="button" ref={closeButton} className="modal-close-btn" onClick={close} aria-label={window.i18n?.t('btn_close') || 'Fermer'} title={window.i18n?.t('btn_close') || 'Fermer'}>✕</button>
                </div>


                <form id="smartLabelsAutomationsForm" onSubmit={async event => { event.preventDefault(); void submit(); }} style={{display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: '0', overflow: 'hidden', margin: '0'}}>


                    <div style={{flex: '1 1 auto', minHeight: '0', overflowY: 'auto', padding: 'clamp(14px, 3vw, 20px) clamp(16px, 3.5vw, 24px)', display: 'flex', flexDirection: 'column', gap: '14px', scrollbarWidth: 'thin'}}>
                <AutomationSwitch {...master}/>


                        <div style={{padding: '12px 14px', borderRadius: '10px', border: isCreateCatsAp ? '1.5px solid color-mix(in srgb, var(--success) 45%, transparent)' : '1px solid var(--border-color)', background: isCreateCatsAp ? 'color-mix(in srgb, var(--success) 5%, transparent)' : 'var(--bg-base)', boxShadow: isCreateCatsAp ? '0 0 12px color-mix(in srgb, var(--success) 8%, transparent)' : 'none', transition: 'all 0.2s ease'}}>
                            <label style={{display: 'flex', alignItems: 'flex-start', gap: '12px', cursor: 'pointer', margin: '0'}}>
                                <input type="checkbox" id="cfg_auto_create_missing_categories" checked={isCreateCats} onChange={event => setCreateCats(event.currentTarget.checked)} style={{marginTop: '3px', width: '18px', height: '18px', flexShrink: '0', accentColor: isCreateCatsAp ? 'var(--success)' : 'var(--accent, var(--accent))', cursor: 'pointer'}}/>
                                <div style={{flex: '1', minWidth: '0'}}>
                                    <div style={{fontSize: '13px', fontWeight: '700', color: 'var(--text-main)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px'}}>
                                        <span style={{display: 'flex', alignItems: 'center', gap: '6px'}}><span><LineIcon name="folder-simple"/></span> <span>{window.i18n?.t('autopilot_subtoggle_auto_create_missing_categories') || 'Création automatique des catégories manquantes'}</span></span>
                                        {isCreateCatsAp ? badge : ''}
                                    </div>
                                    <div style={{fontSize: '12px', color: 'var(--text-muted)', marginTop: '3px', lineHeight: '1.4'}}>
                                        {window.i18n?.t('smart_label_auto_create_cats_desc') || 'Crée automatiquement les catégories issues de vos relevés, des règles marchands ou déduites par l\'IA lorsqu\'elles n\'existent pas encore.'}
                                    </div>
                                    <div style={{fontSize: '12px', color: 'var(--text-muted)', marginTop: '8px', padding: '6px 10px', borderRadius: '6px', background: 'var(--bg-surface)', border: '1px dashed var(--border-color)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px'}}>
                                        <span><IconText text={window.i18n?.t('smart_label_engine_deterministic_hint') || '⚙️ Mode Déterministe : 100% hors-ligne (colonnes de relevés et règles marchands).'}/></span>
                                        <span style={{fontSize: '12px', fontWeight: '600', padding: '2px 7px', borderRadius: '4px', background: isAiEnabled ? 'rgba(var(--accent-rgb),  0.15)' : 'rgba(148, 163, 184, 0.15)', color: isAiEnabled ? 'var(--accent, var(--accent))' : 'var(--text-muted)'}}>
                                            <IconText text={isAiEnabled ? (window.i18n?.t('smart_label_engine_ai_active_hint') || '🤖 IA locale active (enrichissement sémantique)') : (window.i18n?.t('smart_label_engine_ai_disabled_hint') || '⚪ IA désactivée (mode 100% déterministe)')}/>
                                        </span>
                                    </div>
                                </div>
                            </label>
                        </div>



                        <div style={{padding: '12px 14px', borderRadius: '10px', border: isChameleonAp ? '1.5px solid color-mix(in srgb, var(--success) 45%, transparent)' : '1px solid var(--border-color)', background: isChameleonAp ? 'color-mix(in srgb, var(--success) 5%, transparent)' : 'var(--bg-base)', boxShadow: isChameleonAp ? '0 0 12px color-mix(in srgb, var(--success) 8%, transparent)' : 'none', transition: 'all 0.2s ease'}}>
                            <label style={{display: 'flex', alignItems: 'flex-start', gap: '12px', cursor: 'pointer', margin: '0'}}>
                                <input type="checkbox" id="cfg_auto_assign_chameleon_fallback" checked={isChameleon} onChange={event => setChameleon(event.currentTarget.checked)} style={{marginTop: '3px', width: '18px', height: '18px', flexShrink: '0', accentColor: isChameleonAp ? 'var(--success)' : 'var(--accent, var(--accent))', cursor: 'pointer'}}/>
                                <div style={{flex: '1', minWidth: '0'}}>
                                    <div style={{fontSize: '13px', fontWeight: '700', color: 'var(--text-main)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px'}}>
                                        <span style={{display: 'flex', alignItems: 'center', gap: '6px'}}><span></span> <span>{window.i18n?.t('autopilot_subtoggle_auto_assign_chameleon_fallback') || 'Affectation automatique des marchands polyvalents'}</span></span>
                                        {isChameleonAp ? badge : ''}
                                    </div>
                                    <div style={{fontSize: '12px', color: 'var(--text-muted)', marginTop: '3px', lineHeight: '1.4'}}>
                                        {window.i18n?.t('smart_label_auto_chameleon_desc') || 'Autorise la validation automatique même pour les commerçants multi-catégories (Amazon, PayPal, etc.) vers la catégorie la plus fréquente.'}
                                    </div>
                                </div>
                            </label>
                        </div>
                    </div>

                    <div className="modal-footer-pinned">
                        <button type="button" className="btn btn-secondary" onClick={close}>
                            {window.i18n?.t('btn_cancel') || 'Annuler'}
                        </button>
                        <button type="submit" disabled={pending} className="btn btn-primary" style={{fontWeight: '600'}}>
                            {window.i18n?.t('btn_save') || 'Enregistrer'}
                        </button>
                    </div>

                </form>
            </div>
    </div>;
}

let closeCurrent: (() => void) | undefined;
export function showSmartLabelAutomations(props: Omit<Props, 'close'>) {
    closeCurrent?.();
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    function close() {
        if (closeCurrent !== close) return;
        closeCurrent = undefined;
        root.unmount();
        host.remove();
    }
    closeCurrent = close;
    root.render(<SmartLabelAutomations {...props} close={close}/>);
}
