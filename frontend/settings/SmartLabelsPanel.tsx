import {LabelExceptions} from './LabelExceptions';
import {SmartLabelSandbox} from './SmartLabelSandbox';
import {useSyncExternalStore} from 'react';
import type {smartLabels} from './smartLabels';

function subscribe(refresh: () => void) {
    window.addEventListener('smart-label-mappings-changed', refresh);
    return () => window.removeEventListener('smart-label-mappings-changed', refresh);
}

export function SmartLabelsPanel({actions}: {actions: typeof smartLabels}) {
    const exceptions = useSyncExternalStore(subscribe, () => actions.exceptions);
    const status = useSyncExternalStore(subscribe, () => actions.state);
    const t = (key: string) => window.i18n.t(key);
    return <div id="configSmartLabelsCard" className="config-card" style={{marginBottom: '20px', background: 'var(--bg-surface)', padding: '20px', borderRadius: '8px', border: '1px solid var(--border-color)', boxShadow: 'var(--shadow-sm)'}}>
        <div style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px'}}>
            <h3 style={{margin: '0'}}><span className="config-h-icon"><svg className="config-svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" /><line x1="7" y1="7" x2="7.01" y2="7" /></svg></span> <span data-i18n="smart_label_section_title">{t('smart_label_section_title')}</span></h3>
            <button id="btnSmartLabelsAutomations" className="btn btn-secondary" style={{padding: '4px 10px', fontSize: '12px', borderRadius: '6px', fontWeight: '600', display: 'inline-flex', alignItems: 'center', gap: '6px'}} onClick={() => actions.openAutomationsModal()} title={t('smart_label_automations_title')}>
                <span data-i18n="smart_label_automations_btn">{t('smart_label_automations_btn')}</span>
            </button>
        </div>
        <p style={{color: 'var(--text-muted)', fontSize: '12px', marginBottom: '15px', lineHeight: '1.4'}} data-i18n="smart_label_section_desc">{t('smart_label_section_desc')}</p>
        <SmartLabelSandbox actions={actions} t={t}/>
        <LabelExceptions items={exceptions} status={status} t={t}
            add={(...args) => actions.addException(...args)} remove={item => actions.removeException(item)}/>
    </div>;
}
