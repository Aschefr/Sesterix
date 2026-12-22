import { describePreset, presets } from './presets';
import { AutoSyncSchedule, useAutoSyncConnected } from '../banking/AutoSyncSchedule';
import { useEffect, useRef, useState } from 'react';
import { automationCount, AutomationSettings, Icon, type AutomationProps } from './AutomationSettings';

import { colon } from '../locale/punctuation';
type Preset = 'balanced' | 'full';
type Impact = { becoming_reliable_count: number; becoming_review_count: number };
export interface DrawerActions {
    preview(value: number): Promise<Impact>;
    save(value: number): Promise<void>;
    apply(value: number): Promise<void>;
    preset(name: Preset): Promise<void>;
}
interface Props extends AutomationProps, DrawerActions {
    open: boolean;
    close(): void;
}
function Threshold({ value, preview, save, apply, t }: Pick<Props, 'preview' | 'save' | 'apply' | 't'> & { value: number }) {
    const [draft, setDraft] = useState<number | null>(null);
    const [previewValue, setPreviewValue] = useState<number | null>(null);
    const [impact, setImpact] = useState<Impact | null>(null);
    const [applying, setApplying] = useState(false);
    const slider = useRef<HTMLInputElement>(null);
    const serial = useRef(Promise.resolve());
    const generation = useRef(0);
    const displayed = draft ?? value;

    useEffect(() => {
        if (previewValue === null || previewValue !== displayed) return;
        const current = generation.current;
        let cancelled = false;
        const timer = window.setTimeout(async () => {
            try {
                const result = await preview(previewValue);
                if (!cancelled && current === generation.current) setImpact(result);
            } catch (error) { console.warn('[Auto-Pilote] Erreur de simulation du seuil', error); }
        }, 150);
        return () => { cancelled = true; window.clearTimeout(timer); };
    }, [displayed, previewValue, preview]);

    // React change events fire during a drag. Persist on the native commit event.
    useEffect(() => {
        const input = slider.current;
        if (!input) return;
        const commit = () => {
            const next = input.valueAsNumber;
            const current = generation.current;
            serial.current = serial.current.then(() => save(next))
                .catch(error => console.warn('[Auto-Pilote] Erreur de sauvegarde du seuil', error))
                .finally(() => { if (current === generation.current) setDraft(null); });
        };
        input.addEventListener('change', commit);
        return () => input.removeEventListener('change', commit);
    }, [save]);

    async function applyExisting() {
        setApplying(true);
        try { await serial.current; await apply(displayed); }
        finally { setApplying(false); }
    }
    const currentImpact = previewValue === displayed ? impact : null;
    const result = currentImpact && t('autopilot_threshold_preview_result').replaceAll('<strong>', '').replaceAll('</strong>', '')
        .replace('{rel}', String(currentImpact.becoming_reliable_count)).replace('{rev}', String(currentImpact.becoming_review_count));
    return <section className="ap-settings-card ap-confidence">
        <div className="ap-settings-row"><div><h4><label htmlFor="thresholdSlider">{t('autopilot_threshold_title')}</label></h4>
            <p>{t('autopilot_threshold_desc')}</p></div><span className="badge" id="thresholdValBadge">{displayed}%</span></div>
        <div className="ap-range"><input ref={slider} type="range" id="thresholdSlider" min="70" max="99" step="1" value={displayed} disabled={applying}
            onInput={e => {
                generation.current++;
                setImpact(null);
                setDraft(e.currentTarget.valueAsNumber);
                setPreviewValue(e.currentTarget.valueAsNumber);
            }} />
            <div className="ap-range-labels">{(['permissive', 'balanced', 'strict'] as const).map((key, i) =>
                <span key={key}>{[70,85,99][i]}% ({t('autopilot_threshold_' + key)})</span>)}</div></div>
        <div id="thresholdLiveImpact" className="ap-threshold-impact-box"><div id="thresholdLiveImpactText" className="ap-threshold-impact-text">
            <Icon name="chart-bar" size={15}/><span>{t('autopilot_threshold_preview_help')}{colon()}<strong id="previewStatsText" aria-live="polite">{result ?? t('autopilot_threshold_preview_initial')}</strong></span></div>
            {currentImpact && <button id="btnApplyThresholdToExisting" className="btn btn-secondary btn-sm ap-threshold-apply-btn" disabled={applying}
                onClick={applyExisting}>{t('autopilot_threshold_apply_button')}</button>}</div>
    </section>;
}

export function AutonomyDrawer({ open, close, status, t, change, preview, save, apply, preset }: Props) {
    const bankConnected = useAutoSyncConnected();
    const [pending, setPending] = useState<Preset | null>(null);
    const list = useRef<HTMLDivElement>(null);
    const { active, count, label } = describePreset(status, t);
    useEffect(() => {
        if (!open) return;
        const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
        window.addEventListener('keydown', escape);
        return () => window.removeEventListener('keydown', escape);
    }, [open, close]);
    async function select(name: Preset) {
        if (pending) return;
        setPending(name);
        try { await preset(name); } finally { setPending(null); }
    }
    function focusSwitches() {
        list.current?.scrollIntoView({behavior:'smooth', block:'start'});
        list.current?.animate([{boxShadow:'0 0 16px color-mix(in srgb, var(--warning) 25%, transparent)'}, {boxShadow:'none'}], {duration:1200});
    }
    return <div id="apSettingsDrawer" className="modal-overlay" style={{display:open ? 'flex' : 'none'}} onClick={event => { if (event.target === event.currentTarget) close(); }}>
        <div className="ap-drawer-panel" role="dialog" aria-modal="true" aria-labelledby="apDrawerTitle">
            <header className="ap-drawer-header"><div><h3 id="apDrawerTitle"><Icon name="gear-six" size={14}/>{t('autopilot_drawer_title')}</h3>
                <p>{t('autopilot_drawer_subtitle')}</p></div><button className="btn btn-secondary btn-sm" onClick={close} aria-label={t('autopilot_drawer_close')}>✕</button></header>
            <div className="ap-drawer-body">
                <Threshold value={status?.threshold ?? 85} {...{ t, preview, save, apply }}/>
                {bankConnected && <section className="ap-settings-card ap-autosync-setting"><div className="ap-settings-row"><div><h4><Icon name="clock" size={14}/>{t('autopilot_drawer_autosync_title')}</h4>
                    <p>{t('autopilot_drawer_autosync_subtitle')}</p></div></div><AutoSyncSchedule t={t} pilot/></section>}
                <section className="ap-settings-card"><div className="ap-settings-row"><h4><Icon name="shield-check" size={14}/>{t('autopilot_preset_title')}</h4>
                    <span id="apCurrentPresetBadge" className="badge" style={{color: active.color, background: 'rgba('+active.rgb+',0.15)', border: '1px solid '+active.color}}>
                        {label}</span></div>
                    <p>{t('autopilot_preset_desc')}</p><div className="ap-preset-grid">{presets.map(option => {
                        const selected = active.key === option.key;
                        const suffix = option.key[0].toUpperCase() + option.key.slice(1);
                        return <button key={option.key} id={'btnPreset' + suffix} className="btn ap-preset-btn" aria-pressed={selected}
                            disabled={pending !== null} style={{opacity: pending === option.key ? .7 : 1, ...(selected && {borderColor: option.color, background: 'rgba('+option.rgb+',0.12)', boxShadow: '0 0 12px rgba('+option.rgb+',0.2)'})}}
                            onClick={() => option.key === 'custom' ? focusSwitches() : select(option.key)}>
                            <div className="ap-preset-btn-top"><div className="ap-preset-btn-title"><Icon name={option.icon} size={16}/>
                                <span>{option.key === 'custom' ? <>{t('autopilot_preset_custom_card')} (<span id="presetCustomCountVal">{count}</span>/{automationCount})</> : t('autopilot_preset_'+option.key)}</span></div>
                                {selected && <span className={'ap-preset-active-badge ap-preset-active-'+option.key} style={{display:'inline-block'}}>✓ {t('label_active')}</span>}</div>
                            <div className="ap-preset-btn-desc">{t('autopilot_preset_'+option.key+'_desc')}</div></button>;
                    })}</div></section>
                <section><div className="ap-settings-row"><h4><Icon name="package" size={14}/>{t('autopilot_drawer_briques_title')}</h4>
                    <p>{t('autopilot_drawer_briques_subtitle')}</p></div><div ref={list} id="apSubtogglesDrawerList"><AutomationSettings {...{status, change, t}}/></div></section>
            </div>
            <footer className="ap-drawer-footer"><button className="btn btn-secondary btn-sm" disabled={pending !== null} onClick={() => select('balanced')}>
                <Icon name="repeat" size={15}/> {t('autopilot_drawer_reset_recommended')}</button><button className="btn btn-primary btn-sm" onClick={close}>{t('autopilot_drawer_close')}</button></footer>
        </div></div>;
}
