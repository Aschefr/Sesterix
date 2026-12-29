import {FloatingHeader,useFloatingHeader} from '../layout/FloatingHeader';
import {OccurrenceDetails} from './OccurrenceDetails';
import {LineIcon} from '../layout/LineIcon';
import { type CSSProperties } from 'react';
import type { TimelineProps } from './RecurrenceTimeline';

interface Row {
    id: number; description: string; type?: string; category?: string; frequency: string; day_of_month?: number;
    is_closed?: boolean; totalAnnualAmount: number; displayAmount: number; progressPct: number; reconciledCount: number; totalCount: number;
}
export interface TableProps extends Pick<TimelineProps, 'details' | 'expanded' | 'money' | 't' | 'toggle' | 'colors'> {
    templates: Row[];
    categories: { name: string; type?: string; is_closed?: boolean }[];
    sortBy: string;
    sortOrder: string;
    setSort(column: string): void;
    changeCategory(select: HTMLSelectElement, id: number): void;
}

const headers = [
    ['description', 'col_description', 150], ['category', 'col_category', 140],
    ['frequency', 'wizard_th_frequency', 104], ['status', 'col_status', 88], ['day', 'wizard_th_day', 100],
    ['progress', 'col_progress', 108], ['amount', 'col_amount', 100], ['annual_total', 'col_total_annual', 112],
] as const;

const badgeColors: Record<string, [string, string]> = {
    monthly: ['51,102,255', 'var(--accent)'], yearly: ['139,92,246', '#8b5cf6'],
    weekly: ['245,158,11', 'var(--warning)'], quarterly: ['14,165,233', '#0ea5e9'], 'semi-annually': ['236,72,153', '#ec4899'],
    closed: ['100,116,139', '#64748b'], active: ['16,185,129', 'var(--success)'],
};

function Badge({ kind, label }: { kind: string; label: string }) {
    const [rgb, color] = badgeColors[kind] ?? badgeColors.active;
    return <span style={{ display: 'inline-block', padding: '3px 8px', borderRadius: 6, fontSize: 12, fontWeight: 600, color,
        background: 'rgba(' + rgb + ',0.1)', border: '1px solid rgba(' + rgb + ',0.2)' }}>{label}</span>;
}

function RecurrenceRow({ row, screen }: { row: Row; screen: TableProps }) {
    const { t, expanded, money } = screen;
    const { id, description, category, progressPct, reconciledCount, totalCount } = row;
    const palette = screen.colors(row);
    const frequency = row.frequency.toLowerCase(), day = row.day_of_month || 1;
    const freqLabel = t('rec_' + frequency) || row.frequency;
    const status = row.is_closed ? 'closed' : 'active', statusLabel = t('rec_status_' + status);
    const center: CSSProperties = { padding: 12, textAlign: 'center' };
    const amount: CSSProperties = { padding: 12, textAlign: 'right', color: palette.text };
    // La catégorie de la récurrence reste dans la liste même si elle est d'un autre type : sinon la case affichait
    // « Sans catégorie » pour une récurrence qui en a une
    const options = screen.categories.filter(c => c.name === category || !c.is_closed && (!row.type || row.type === c.type));
    const unknownCategory = !!category && !options.some(c => c.name === category);
    return <>
        <tr id={'rec-row-' + id} className={'rec-row' + (row.is_closed ? ' is-closed' : '')} onClick={() => screen.toggle(id)} style={{ cursor: 'pointer', borderBottom: '1px solid var(--border-color)', transition: 'background-color 0.2s' }}>
            <td style={{ width: 3, minWidth: 3, maxWidth: 3, padding: 0, position: 'relative', overflow: 'visible' }} onClick={e => e.stopPropagation()}>
                <div style={{ position: 'absolute', top: 0, bottom: 0, left: -2, width: 3, background: palette.border, boxShadow: '-3px 0 8px -1px ' + palette.border, cursor: 'help' }} title={palette.label} />
            </td>
            <td className="rec-c-chevron" style={center}><span id={'chevron_' + id} style={{ display: 'inline-block', transition: 'transform 0.2s ease', transform: expanded.has(id) ? 'rotate(90deg)' : 'rotate(0deg)', fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer' }}>❯</span></td>
            <td data-label={t('col_description')} className="rec-c-desc" style={{ padding: 12, fontWeight: 600, color: 'var(--text-main)', fontSize: 14 }}>{description}</td>
            <td data-label={t('col_category')} className="rec-c-cat" style={{ padding: '6px 12px' }} onClick={e => e.stopPropagation()}>
                <span className="rec-phone-only rec-cat-pill" aria-hidden="true"><span>{category || t('opt_no_category')}</span><LineIcon name="caret-down" /></span>
                <select className="inline-input" value={category || ''} onChange={e => screen.changeCategory(e.currentTarget, id)}
                    style={{ padding: '4px 8px', borderRadius: 6, fontSize: 13, width: '100%', border: '1px solid var(--border-color)', background: 'var(--bg-surface)', cursor: 'pointer' }}>
                    <option value="">{t('opt_no_category')}</option>
                    {unknownCategory && <option value={category}>{category}</option>}
                    {options.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                    <option value="__new__" style={{ color: 'var(--primary-color)', fontWeight: 'bold' }}>{t('cat_picker_new_category')}</option>
                </select>
            </td>
            <td data-label={t('wizard_th_frequency')} className="rec-c-freq" style={center}><Badge kind={frequency} label={freqLabel} /><span className="rec-phone-only">{freqLabel}</span></td>
            <td data-label={t('col_status')} className="rec-c-status" style={center}><Badge kind={status} label={statusLabel} /><span className="rec-phone-only"><i aria-hidden="true" />{statusLabel}</span></td>
            <td data-label={t('wizard_th_day')} className="rec-c-day" style={{ ...center, fontSize: 13, color: 'var(--text-muted)', fontWeight: 500 }}><span className="rec-desk-only">{day}</span><span className="rec-phone-only">{t('rec_phone_day').replace('{day}', String(day))}</span></td>
            <td data-label={t('col_progress')} className="rec-c-progress" style={center} onClick={e => e.stopPropagation()}>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, width: '100%', minWidth: 90 }}>
                    <div style={{ width: '100%', height: 6, background: 'rgba(255,255,255,0.08)', borderRadius: 3, overflow: 'hidden', border: '1px solid var(--border-color)' }}>
                        <div style={{ width: progressPct + '%', height: '100%', background: progressPct === 100 ? 'linear-gradient(90deg,#2ecc71,#27ae60)' : 'linear-gradient(90deg,var(--accent,#6c5ce7),#a29bfe)', borderRadius: 3, transition: 'width 0.3s ease' }} />
                    </div>
                    <span className="rec-desk-only" style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)' }}>{progressPct}% <span style={{ fontSize: 12, fontWeight: 500, opacity: 0.7 }}>({reconciledCount}/{totalCount})</span></span>
                    <span className="rec-phone-only" title={t('col_progress')}>{reconciledCount}/{totalCount}</span>
                </div>
            </td>
            <td data-label={t('col_amount')} className="rec-c-amount" style={{ ...amount, fontWeight: 600, fontSize: 13 }}><span className="privacy-blur">{money(row.displayAmount)}</span></td>
            <td data-label={t('col_total_annual')} className="rec-c-annual" style={{ ...amount, fontWeight: 700, fontSize: 14 }}><span className="privacy-blur">{money(row.totalAnnualAmount)}</span></td>
        </tr>
        <tr id={'details_row_' + id} className="rec-details-row" style={{ display: expanded.has(id) ? 'table-row' : 'none', background: 'var(--bg-sidebar)' }}>
            <td colSpan={10} className="rec-details-cell" style={{ padding: '10px 16px', borderBottom: '1px solid var(--border-color)' }}><div id={'details_content_' + id}>{expanded.has(id) && screen.details && <OccurrenceDetails {...screen.details(id)}/>}</div></td>
        </tr>
    </>;
}

export function RecurrenceTable(screen: TableProps) {
    const floating=useFloatingHeader<HTMLTableSectionElement>();
    const heading=(duplicate=false)=><thead ref={duplicate ? undefined : floating.header}><tr style={{ textAlign: 'left', background: 'rgba(0,0,0,0.02)', borderBottom: '2px solid var(--border-color)', userSelect: 'none' }}>
                <th style={{ width: 3, padding: 0, overflow: 'visible' }} /><th style={{ padding: 12, width: 45, textAlign: 'center' }} />
                {headers.map(([key, label, width], i) => <th key={key} onClick={duplicate ? undefined : () => screen.setSort(key)} style={{ padding: 12, width: i ? width : undefined, minWidth: width, whiteSpace: i < 2 ? 'nowrap' : 'normal', textAlign: i < 2 ? 'left' : i < 6 ? 'center' : 'right', cursor: 'pointer' }}>
                    {screen.t(label)} <span style={{ fontSize: 12, color: key === screen.sortBy ? 'var(--accent)' : 'var(--text-muted)', opacity: key === screen.sortBy ? 1 : 0.3 }}>{key === screen.sortBy && screen.sortOrder === 'desc' ? '▼' : '▲'}</span>
                </th>)}
            </tr></thead>;
    return <><FloatingHeader position={floating.position}>
        <table className="data-table mobile-card-table rec-table" style={{width:'100%',tableLayout:'fixed',borderCollapse:'separate',borderSpacing:0,margin:0}}>
            <colgroup>{floating.position?.columns.map((width,index)=><col key={index} style={{width}}/>)}</colgroup>
            {heading(true)}
        </table>
    </FloatingHeader><div ref={floating.box} className="table-responsive" style={{ width: '100%', overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
        <table className="data-table mobile-card-table rec-table" style={{ width: '100%', tableLayout: 'auto', borderCollapse: 'separate', borderSpacing: 0, marginTop: 10 }}>
            {heading()}
            <tbody>{screen.templates.map(row => <RecurrenceRow key={row.id} row={row} screen={screen} />)}</tbody>
        </table>
    </div></>;
}
