import {PrivateText} from '../common/privateText';
import {IconText} from '../layout/IconText';
import {LineIcon} from '../layout/LineIcon';
import { useEffect, useRef, useState } from 'react';
import type { LedgerTransaction } from './TransactionRow';
export interface LinkCandidate extends LedgerTransaction { planned_amount?: number; holds_bank_line?: boolean }
interface Props {
    search(query: string): Promise<LinkCandidate[]>;
    save(id: number, amount: number, adjust: boolean): Promise<void>;
    current(): { description: string; amount: number | string }; t(key: string): string;
}
function shownAmount(c: LinkCandidate) { return Number(c.planned_amount ?? c.amount ?? 0); }
function CandidateRow({ candidate: c, selected, t, choose }: { candidate: LinkCandidate; selected: boolean; t: Props['t']; choose(): void }) {
    return <div className="candidate-link-card" style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 10px', borderRadius: 6,
        border: '1px solid ' + (selected ? 'var(--accent)' : 'var(--border-color)'), background: selected ? 'rgba(var(--accent-rgb), 0.12)' : 'var(--bg-surface)', cursor: 'pointer', transition: 'all 0.15s ease'
    }} onClick={choose}>
        <div style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
            <div style={{ fontWeight: 600, fontSize: 12, color: 'var(--text-main)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}><PrivateText text={c.description}/></div>
            <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 1 }}><LineIcon name="calendar-blank"/> {c.date_operation?.slice(0, 10) || '—'} • <LineIcon name="tag"/> {c.category || t('no_category')}
                {c.holds_bank_line && <span title={t('link_candidate_held_tip')} style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--warning)', background: 'color-mix(in srgb, var(--warning) 12%, transparent)', border: '1px solid color-mix(in srgb, var(--warning) 30%, transparent)', borderRadius: 4, padding: '1px 5px', marginLeft: 6, whiteSpace: 'nowrap' }}>
                    <PrivateText text={t('link_candidate_held').replace('{amount}', Number(c.amount || 0).toFixed(2) + ' €')}/></span>}</div></div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}><span style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--accent)' }}><span className="privacy-blur">{shownAmount(c).toFixed(2)} €</span></span>
            <button type="button" aria-pressed={selected} className={'btn btn-sm ' + (selected ? 'btn-primary' : 'btn-secondary')} style={{ fontSize: 11, padding: '3px 8px', borderRadius: 4 }}>{selected ? '✓ Choisi' : 'Choisir'}</button></div></div>;
}
export function OperationLinkPanel({ search, save, current, t }: Props) {
    const [open, setOpen] = useState(false), [query, setQuery] = useState(''), [refresh, setRefresh] = useState(0);
    const [candidates, setCandidates] = useState<LinkCandidate[]>([]), [state, setState] = useState<'loading' | 'error' | 'ready'>('loading');
    const [target, setTarget] = useState<LinkCandidate | null>(null), [adjust, setAdjust] = useState(true), [busy, setBusy] = useState(false);
    const [source, setSource] = useState<{ description: string; amount: string | number }>({ description: '', amount: 0 });
    const panel = useRef<HTMLDivElement>(null), searchInput = useRef<HTMLInputElement>(null), confirmation = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!open) return;
        let live = true;
        const timer = window.setTimeout(() => {
            setState('loading');
            search(query.trim()).then(rows => { if (live) { setCandidates(rows); setState('ready'); } }, () => { if (live) setState('error'); });
        }, query ? 250 : 0);
        return () => { live = false; clearTimeout(timer); };
    }, [open, query, refresh, search]);
    useEffect(() => { if (open) { panel.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); searchInput.current?.focus(); } }, [open]);
    useEffect(() => { if (target) confirmation.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [target]);
    async function submit() {
        if (!target || busy) return;
        setBusy(true);
        try { await save(target.id, shownAmount(target), adjust); } finally { setBusy(false); }
    }
    return <>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '14px', color: 'var(--accent)' }}><LineIcon name="link"/></span>
                <div>
                    <span style={{ fontSize: '12.5px', fontWeight: '700', color: 'var(--text-main)' }}>{t('op_link_forecast_title')}</span>
                    <p style={{ fontSize: '12px', color: 'var(--text-muted)', margin: '2px 0 0 0' }}>{t('op_link_forecast_sub')}</p>
                </div>
            </div>
            <button type="button" id="op_link_toggle_btn" aria-expanded={open} aria-controls="op_link_panel" className="btn btn-secondary btn-sm" onClick={() => { setOpen(!open); setTarget(null); setQuery(''); setState('loading'); }} style={{ fontSize: '12px', fontWeight: '600', padding: '4px 10px', borderRadius: '6px', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                <span id="op_link_toggle_icon"><LineIcon name={open ? "x" : "magnifying-glass"}/></span> <span id="op_link_toggle_text" >{open ? t('btn_cancel') : t('op_btn_find_existing')}</span>
            </button>
        </div>
        <div id="op_link_panel" ref={panel} style={{ display: open ? "block" : "none", marginTop: '12px', paddingTop: '12px', borderTop: '1px solid var(--border-color)' }}>
            <div style={{ display: 'flex', gap: '8px', marginBottom: '8px' }}>
                <input type="text" id="op_link_search_input" className="inline-input" placeholder="Filtrer par libellé ou montant..." style={{ flex: '1', fontSize: '12px', padding: '6px 10px', borderRadius: '6px', border: '1px solid var(--border-color)', background: 'var(--bg-input)' }} ref={searchInput} value={query} onChange={e => { setTarget(null); setState('loading'); setQuery(e.target.value); }} />
                <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: '12px', padding: '6px 10px', borderRadius: '6px' }} onClick={() => { setTarget(null); setState('loading'); setRefresh(n => n + 1); }}>Actualiser</button>
            </div>
            <div id="op_link_results" style={{ maxHeight: '180px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {state === 'ready' && candidates.length ? candidates.map(c => <CandidateRow key={c.id} candidate={c} selected={c.id === target?.id} t={t} choose={() => {
                    setSource(current()); setTarget(c);
                }} />) : <div style={{ textAlign: 'center', padding: state === 'ready' ? 14 : 12, color: state === 'error' ? 'var(--danger)' : 'var(--text-muted)', fontSize: 11.5 }}>
                    {state === 'error' ? 'Erreur de recherche' : state === 'loading' ? 'Chargement des opérations non pointées...' : t('ghost_link_no_results')}</div>}
            </div>
            <div id="op_link_confirm_box" ref={confirmation} style={{ display: target ? "block" : "none", marginTop: '10px', padding: '10px 12px', borderRadius: '8px', background: 'rgba(var(--accent-rgb),  0.08)', border: '1px solid var(--accent)' }}>
                <div style={{ fontSize: '12px', fontWeight: '700', color: 'var(--accent)', marginBottom: '4px' }}>{t('op_link_confirm_title')}</div>
                <div id="op_link_confirm_desc" style={{ fontSize: '12px', color: 'var(--text-main)', marginBottom: '8px', lineHeight: '1.4' }}>{target && <>Fusionner l'écriture bancaire <strong>« {source.description} »</strong> (<span className="privacy-blur">{source.amount} €</span>) avec la prévision <strong>« {target.description} »</strong> (<span className="privacy-blur">{shownAmount(target).toFixed(2)} €</span>).<br />
                    <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>L'écriture doublon créée par l'Auto-Pilote sera supprimée et les métadonnées bancaires rattachées à la prévision.</span></>}</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '10px' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--text-muted)', cursor: 'pointer', userSelect: 'none' }}>
                        <input type="checkbox" id="op_link_adjust_amount" checked={adjust} onChange={event => setAdjust(event.target.checked)} style={{ accentColor: 'var(--accent)' }} />
                        <span>{t('op_link_adjust_amount_label')}</span>
                    </label>
                </div>
                <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTarget(null)}>{t('btn_cancel')}</button>
                    <button type="button" className="btn btn-primary btn-sm" id="op_link_confirm_btn" disabled={busy} onClick={submit} style={{ fontWeight: '700' }}>
                        <IconText text={busy ? '⏳ Liaison en cours...' : '🔗 Confirmer la liaison'}/>
                    </button>
                </div>
            </div>
        </div>

    </>;
}
