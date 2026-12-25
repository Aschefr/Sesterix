import {PrivateText} from '../common/privateText';
import {IconText} from '../layout/IconText';
import {LineIcon} from '../layout/LineIcon';
import { useState, type ReactElement } from 'react';
import { renderContainer } from '../containerRoot';
import { InlineDialog } from '../common/InlineDialog';

export interface MaintenanceTransaction { id: number; date_operation: string; description: string; category: string; amount: number }
export interface RecurrenceGroup { template_id: number; template_description: string; transactions: MaintenanceTransaction[]; is_closed?: boolean; fallback_amount?: number | null }
type Kind = 'orphan' | 'convert';
export function ReviewFrame({ title, children, busy, finish, t }: { title: string; children: ReactElement; busy?: boolean; finish(ok: boolean): void; t(key: string): string }) {
    return <InlineDialog open dialog={{ kind: 'confirm', page: true, title, message: children, busy, finish, okLabel: t('btn_confirm'), cancelLabel: t('btn_cancel') }} />;
}
export function askReview<T>(build: (finish: (value: T | null) => void) => ReactElement) {
    return new Promise<T | null>(resolve => {
        const host = document.getElementById('confirmMount');
        if (!host) throw new Error('Conteneur de dialogue introuvable');
        renderContainer(host, build(value => { renderContainer(host, null); resolve(value); }));
    });
}
function Summary({ kind, count, t }: { kind: Kind; count: number; t(key: string): string }) {
    return kind === 'orphan' ? (<div style={{ background: 'var(--bg-surface)', borderRadius: '10px', padding: '14px', marginBottom: '14px', border: '1px solid var(--border-color)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
            <span style={{ fontSize: '20px' }}><LineIcon name="magnifying-glass"/></span>
            <strong style={{ fontSize: '14px' }}>{t('maintenance_orphan_summary')}</strong>
        </div>
        <p style={{ margin: '0', fontSize: '13px', color: 'var(--text-muted)', lineHeight: '1.5' }}>
            <strong style={{ color: 'var(--text-main)' }}>{count}</strong>{' '}
            {t('maintenance_orphan_summary_desc')}
        </p>
    </div>) : (<div style={{ background: 'var(--bg-surface)', borderRadius: '10px', padding: '14px', marginBottom: '14px', border: '1px solid var(--border-color)', lineHeight: '1.4' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
            <span style={{ fontSize: '20px' }}><LineIcon name="lightbulb"/></span>
            <strong style={{ fontSize: '14px', color: 'var(--accent)' }}>{t('maintenance_convert_zeroed_why')}</strong>
        </div>
        <p style={{ margin: '0 0 10px 0', fontSize: '13px', color: 'var(--text-muted)' }}>
            {t('maintenance_convert_zeroed_desc_1')}
        </p>
        <p style={{ margin: '0 0 10px 0', fontSize: '13px', color: 'var(--text-muted)' }}>
            {t('maintenance_convert_zeroed_desc_2')}
        </p>
        <p style={{ margin: '0', fontSize: '13px', color: 'var(--text-muted)' }}>
            <strong>{t('maintenance_convert_zeroed_action_label')}</strong> {t('maintenance_convert_zeroed_action_desc').replace('{count}', String(count))}
        </p>
    </div>);
}
interface Props {
    kind: Kind; count: number; groups: RecurrenceGroup[]; t(key: string): string; money(value: number): string;
    closeTemplate?(group: RecurrenceGroup): Promise<boolean>; finish(ids: number[] | null): void;
}
export function RecurrenceReview({ kind, count, groups, t, money, closeTemplate, finish }: Props) {
    const orphan = kind === 'orphan';
    const [closed, setClosed] = useState<number[]>([]);
    const [closing, setClosing] = useState<number | null>(null);
    const [unchecked, setUnchecked] = useState<Set<number>>(() => new Set());
    const visible = groups.filter(group => !closed.includes(group.template_id));
    const ids = visible.flatMap(group => group.transactions.map(tx => tx.id));
    const chosen = ids.filter(id => !unchecked.has(id));
    async function closeGroup(group: RecurrenceGroup) {
        if (closing !== null || !closeTemplate) return;
        setClosing(group.template_id);
        try { if (await closeTemplate(group)) setClosed(previous => [...previous, group.template_id]); }
        finally { setClosing(null); }
    }
    return <ReviewFrame t={t} busy={closing !== null} title={t(orphan ? 'maintenance_orphan_preview_title' : 'maintenance_convert_zeroed_title')}
        finish={ok => finish(ok ? chosen : null)}>
        <div style={{ maxHeight: '60vh', overflowY: 'auto', textAlign: orphan ? undefined : 'left' }}>
            <style>{'.maintenance-review-row:hover{background:var(--review-hover)}.wizard-close-tpl-btn:hover{background:var(--danger-color)!important;color:white!important}'}</style>
            <Summary kind={kind} count={count} t={t} />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)' }}>{t(orphan ? 'maintenance_orphan_select_label' : 'maintenance_convert_zeroed_select_label')}</span>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12, fontWeight: 600, color: 'var(--primary-color)' }}>
                    <input type="checkbox" id={kind + 'SelectAll'} checked={ids.length > 0 && chosen.length === ids.length} onChange={e => setUnchecked(new Set(e.target.checked ? [] : ids))} />
                    {t(orphan ? 'wizard_tooltip_select_all' : 'maintenance_convert_zeroed_select_all')}</label></div>
            {visible.map(group => <div key={group.template_id} id={orphan ? undefined : 'wizard-group-' + group.template_id} style={{ marginBottom: 12, border: '1px solid var(--border-color)', borderRadius: 10, overflow: 'hidden' }}>
                <div style={{ padding: '10px 14px', background: 'var(--bg-surface)', borderBottom: '1px solid var(--border-color)', display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 14 }}><LineIcon name="arrows-clockwise"/></span><strong style={{ fontSize: 13 }}>{group.template_description}</strong>
                    {orphan && group.is_closed && <span style={{ background: 'color-mix(in srgb, var(--danger) 15%, transparent)', color: 'var(--danger)', padding: '2px 8px', borderRadius: 4, fontSize: 12, fontWeight: 700, marginLeft: 8 }}>{t('badge_closed')}</span>}
                    {!orphan && group.fallback_amount != null && <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--success-color)', fontWeight: 500 }}>→ <span className="privacy-blur">{money(group.fallback_amount)}</span></span>}
                    <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-muted)' }}>{group.transactions.length} {orphan ? 'op.' : t('maintenance_convert_zeroed_ops')}</span>
                    {!orphan && <button type="button" className="wizard-close-tpl-btn" data-tpl-id={group.template_id} data-tpl-name={group.template_description}
                        title={t('maintenance_close_recurrence_tooltip')} disabled={closing !== null} onClick={() => closeGroup(group)}
                        style={{ marginLeft: 8, background: 'none', border: '1px solid var(--danger-color)', color: 'var(--danger-color)', borderRadius: 6, padding: '3px 10px', fontSize: 12, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, transition: 'all .15s', whiteSpace: 'nowrap' }}>
                        <IconText text={closing === group.template_id ? '⏳...' : '🚫 ' + t('maintenance_close_recurrence')}/></button>}
                </div>
                <div style={{ padding: 0 }}>{group.transactions.map(tx => <label key={tx.id} className="maintenance-review-row" style={{ '--review-hover': orphan ? 'color-mix(in srgb, var(--danger) 4%, transparent)' : 'rgba(var(--accent-rgb), 0.04)', display: 'flex', alignItems: 'center', gap: 10, padding: '8px 14px', borderBottom: '1px solid var(--border-color)', cursor: 'pointer', transition: 'background 0.15s' } as React.CSSProperties}>
                    <input type="checkbox" className={kind + '-tx-cb'} value={tx.id} checked={!unchecked.has(tx.id)} style={{ width: 16, height: 16, flexShrink: 0 }}
                        onChange={e => { const checked = e.target.checked; setUnchecked(prev => { const next = new Set(prev); if (checked) next.delete(tx.id); else next.add(tx.id); return next; }); }} />
                    <span style={{ flex: 1, fontSize: 12, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ color: 'var(--text-muted)', minWidth: 85 }}>{tx.date_operation.split('T')[0]}</span>
                        <span style={{ fontWeight: 500, flex: 1, minWidth: 120 }}><PrivateText text={tx.description}/></span>
                        <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>{tx.category}</span>
                        <span style={{ fontWeight: 700, minWidth: 80, textAlign: 'right' }}><span className="privacy-blur">{money(tx.amount)}</span></span>
                    </span></label>)}</div></div>)}
            {orphan && <div style={{ padding: 10, background: 'color-mix(in srgb, var(--danger) 6%, transparent)', borderRadius: 8, border: '1px solid color-mix(in srgb, var(--danger) 20%, transparent)', marginTop: 8 }}>
                <p style={{ fontSize: 12, color: 'var(--danger)', margin: 0, fontWeight: 500 }}><LineIcon name="warning"/> {t('maintenance_orphan_warning')}</p></div>}
        </div>
    </ReviewFrame>;
}
export function reviewRecurrences(props: Omit<Props, 'finish'>) {
    return askReview<number[]>(finish => <RecurrenceReview {...props} finish={finish} />);
}
