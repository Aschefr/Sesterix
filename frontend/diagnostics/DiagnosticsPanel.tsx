import {LineIcon} from '../layout/LineIcon';
import {useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore} from 'react';
import type {diagnosticsPanel} from './panel';

let pendingFocus=0;
let handledFocus=0;
const focusListeners=new Set<()=>void>();
function subscribeFocus(listener:()=>void) {
    focusListeners.add(listener);
    return ()=>{focusListeners.delete(listener);};
}
export function requestDiagnosticsFocus() {
    pendingFocus=Date.now()+3500;
    focusListeners.forEach(listener=>listener());
}

export function DiagnosticsPanel({actions}: {actions: typeof diagnosticsPanel}) {
    const host=useRef<HTMLDivElement>(null);
    const focusRequest=useSyncExternalStore(subscribeFocus,()=>pendingFocus);
    useLayoutEffect(()=>{
        if (!focusRequest || focusRequest<=Date.now() || !host.current) return;
        const panel=host.current;
        let animation:Animation|undefined;
        const frame=requestAnimationFrame(()=>{
            if (pendingFocus!==focusRequest || handledFocus===focusRequest || !panel.offsetParent) return;
            handledFocus=focusRequest;
            const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
            panel.scrollIntoView({behavior:reduced?'instant':'smooth',block:'center'});
            if (!reduced) animation=panel.animate([{},
                {boxShadow:'0 0 0 3px var(--accent),0 0 25px var(--accent-glow,rgba(var(--accent-rgb), .5))',borderColor:'var(--accent)',offset:.15},
                {boxShadow:'0 0 0 3px var(--accent),0 0 20px var(--accent-glow,rgba(var(--accent-rgb), .4))',borderColor:'var(--accent)',offset:.45},{}],
                {duration:3000,easing:'ease-out'});
        });
        return ()=>{cancelAnimationFrame(frame); animation?.cancel();};
    },[focusRequest]);
    const [note,setNote] = useState('');
    const [preview,setPreview] = useState<string | null>(null);
    const request = useRef(0);
    const open = useRef(false);
    const currentNote = useRef('');
    useEffect(() => () => {open.current = false;request.current++;},[]);
    async function refresh() {
        const version = ++request.current;
        setPreview(window.i18n.t('loading'));
        try {
            const report = await actions.refreshPreview(currentNote.current);
            if (version === request.current) setPreview(report);
        } catch (error) {
            if (version === request.current) setPreview(error instanceof Error ? error.message : window.i18n.t('title_error'));
        }
    }
    function toggle() {
        open.current = !open.current;
        if (open.current) void refresh();
        else {request.current++;setPreview(null);}
    }
    async function clear() {
        await actions.clearLogs();
        if (open.current) await refresh();
    }
    return <>
        <div ref={host} id="configDiagSection" className="config-card config-diag-section" style={{marginBottom: '20px', background: 'var(--bg-surface)', padding: '20px', borderRadius: '8px', border: '1px solid var(--border-color)', boxShadow: 'var(--shadow-sm)', transition: 'border-color 0.3s ease'}}>
                <div style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px'}}>
                    <h3 style={{margin: '0'}}><span className="config-h-icon"><svg className="config-svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12" /></svg></span> <span data-i18n="config_diag_title">{window.i18n?.t('config_diag_title') || 'Diagnostics & Rapport d\'Incident'}</span></h3>
                    <span style={{fontSize: '12px', background: 'rgba(var(--accent-rgb),  0.15)', color: 'var(--accent)', padding: '3px 8px', borderRadius: '6px', fontWeight: '600'}}>
                        Zero-Cloud Privacy
                    </span>
                </div>
                <p style={{color: 'var(--text-muted)', fontSize: '13px', lineHeight: '1.5', marginBottom: '16px'}} data-i18n="config_diag_desc">
                    {window.i18n.t('config_diag_desc')}
                </p>
                <div style={{marginBottom: '15px'}}>
                    <label htmlFor="diag_user_note" style={{display: 'block', fontSize: '12px', fontWeight: '600', color: 'var(--text-muted)', marginBottom: '6px'}} data-i18n="config_diag_note_label">
                        {window.i18n?.t('config_diag_note_label') || 'Description du problème constaté (Optionnel) :'}
                    </label>
                    <textarea id="diag_user_note" value={note} onChange={event => { currentNote.current=event.currentTarget.value;setNote(currentNote.current); }} className="inline-input" rows={2} style={{width: '100%', border: '1px solid var(--border-color)', borderRadius: '8px', padding: '10px', fontSize: '13px', resize: 'vertical', boxSizing: 'border-box'}} placeholder={window.i18n?.t('config_diag_note_placeholder') || 'Ex: Le solde prévisionnel ne s\'actualise pas après rapprochement...'}></textarea>
                </div>
                <div style={{display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center', marginBottom: '12px'}}>
                    <button className="btn btn-primary" onClick={() => actions.mailReport(note)} style={{display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: '700', padding: '8px 16px', borderRadius: '8px'}}>
                        <LineIcon name="envelope-simple"/> {window.i18n.t('config_diag_mail_btn')}
                    </button>
                    <button className="btn btn-secondary" onClick={() => actions.copyReport(note)} style={{display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '8px 14px', borderRadius: '8px'}}>
                        <span data-i18n="config_diag_copy_btn">{window.i18n?.t('config_diag_copy_btn') || 'Copier le rapport d\'incident'}</span>
                    </button>
                    <button className="btn btn-secondary" onClick={() => actions.openGitHub(note)} style={{display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '8px 14px', borderRadius: '8px'}}>
                        <span data-i18n="config_diag_github_btn">{window.i18n?.t('config_diag_github_btn') || 'Créer une Issue GitHub'}</span>
                    </button>
                    <button className="btn btn-secondary" onClick={toggle} aria-expanded={preview !== null} aria-controls="diag_preview_container" style={{display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '8px 14px', borderRadius: '8px'}}>
                        <span id="diag_preview_toggle_text">{window.i18n.t(preview === null ? 'config_diag_preview_btn' : 'config_diag_hide_preview')}</span>
                    </button>
                    <button className="btn btn-secondary" onClick={clear} style={{display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '8px 12px', borderRadius: '8px', marginLeft: 'auto', color: 'var(--text-muted)'}}>
                        <span data-i18n="config_diag_clear_btn">{window.i18n?.t('config_diag_clear_btn') || 'Vider les logs'}</span>
                    </button>
                </div>
                <p style={{color: 'var(--text-muted)', fontSize: '12.5px', lineHeight: '1.5', margin: '0 0 12px'}}>
                    {window.i18n.t('config_diag_mail_hint')} <a href={window.i18n.t('config_diag_privacy_url')} target="_blank" rel="noopener noreferrer">{window.i18n.t('config_diag_privacy_link')}</a>
                </p>
                <div id="diag_preview_container" style={{display: preview === null ? 'none' : 'block', marginTop: '15px', background: 'rgba(0,0,0,0.3)', border: '1px solid var(--border-color)', borderRadius: '8px', padding: '14px'}}>
                    <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px'}}>
                        <span style={{fontSize: '12px', fontWeight: '700', color: 'var(--text-muted)'}} data-i18n="config_diag_preview_title">{window.i18n?.t('config_diag_preview_title') || 'Aperçu du Markdown Anonymisé'}</span>
                        <button className="btn btn-sm btn-secondary" onClick={refresh} style={{fontSize: '12px', padding: '2px 8px'}}><LineIcon name="arrows-clockwise"/> <span data-i18n="config_diag_refresh_preview">{window.i18n?.t('config_diag_refresh_preview') || 'Rafraîchir'}</span></button>
                    </div>
                    <pre id="diag_preview_content" style={{maxHeight: '250px', overflowY: 'auto', fontFamily: 'monospace', fontSize: '12px', lineHeight: '1.4', color: '#e2e8f0', margin: '0', whiteSpace: 'pre-wrap', wordBreak: 'break-all'}}>{preview}</pre>
                </div>
            </div>
    </>;
}
