import {PrivateText} from '../common/privateText';
import {FloatingHeader,useFloatingHeader} from '../layout/FloatingHeader';
import {OccurrenceDetails,type OccurrenceDetailsProps} from './OccurrenceDetails';
import {occurrenceFlags} from './series';
import { Fragment } from 'react';

interface Transaction {
    id: number; recurrence_id: number; date_operation: string; description: string; amount: number;
    reconciliation_date?: string | null; is_skipped?: boolean | string; needs_review?: boolean;
}
interface Template {
    id: number; description: string; category?: string; frequency: string; displayAmount: number;
}
export interface TimelineProps {
    details?(id:number):OccurrenceDetailsProps;
    templates: Template[]; transactions: Transaction[]; year: number; locale: string; language: string; expanded: Set<number>;
    money(value: number): string; t(key: string): string;
    colors(row: Template): { border: string; text: string; label: string };
    autoSkip(tx: Transaction, row: Template): { timelineText: string } | null;
    toggle(id: number): void;
    showSegment(tx: number, row: number, anchor: HTMLElement): void;
}

const months = Array.from({ length: 12 }, (_, index) => index);

function dayLabel(day: number, count: number, language: string) {
    const suffix = count > 1 ? '+' + (count - 1) : '';
    if (language !== 'en') return 'Le ' + day + suffix;
    const ordinal = new Intl.PluralRules('en', { type: 'ordinal' }).select(day);
    const endings: Record<string, string> = { one: 'st', two: 'nd', few: 'rd' };
    return day + (endings[ordinal] ?? 'th') + suffix;
}

function MonthSegment({ txs, row, radius, screen }: { txs: Transaction[]; row: Template; radius?: string; screen: TimelineProps }) {
    const tx = txs[0];
    if (!tx) return <div className="gantt-segment gantt-segment-empty" />;
    const {skipped,reconciled}=occurrenceFlags(tx);
    const auto = !skipped && !reconciled ? screen.autoSkip(tx, row) : null;
    let status = 'pending';
    if (skipped) status = 'skipped';
    else if (reconciled) status = tx.needs_review ? 'review' : 'reconciled';
    else if (auto) status = 'autoskip';
    let label = screen.t('rec_gantt_status_' + (reconciled ? 'reconciled' : skipped ? 'skipped' : 'pending'));
    if (status === 'review') label += ' (' + screen.t('rec_gantt_status_needs_review') + ')';
    if (auto) label += ' (⚙️ ' + auto.timelineText + ')';
    const date = tx.date_operation.split('T')[0].split('-');
    const amount = screen.money(tx.amount);
    return <div className={'gantt-segment gantt-segment-' + status} style={{ borderRadius: radius }}
        title={tx.description + ' — ' + date.slice().reverse().join('/') + '\n' + amount + ' • ' + label}
        role="button" tabIndex={0} aria-haspopup="dialog"
        onKeyDown={event=>{if(event.key==='Enter' || event.key===' '){event.preventDefault();event.stopPropagation();screen.showSegment(tx.id,row.id,event.currentTarget);}}}
        data-tx-id={tx.id} data-template-id={row.id} onClick={evt => { evt.stopPropagation(); screen.showSegment(tx.id, row.id, evt.currentTarget); }}>
        <span className="gantt-segment-label" style={{ textDecoration: skipped ? 'line-through' : undefined }}>
            <span>{dayLabel(Number(date[2]), txs.length, screen.language)}</span>
            <span style={{ fontSize: 12, opacity: 0.95, fontWeight: 600 }}><span className="privacy-blur">{amount}</span></span>
        </span>
    </div>;
}

export function RecurrenceTimeline(screen: TimelineProps) {
    const { year, templates, transactions, expanded, colors, locale, t } = screen;
    const floating=useFloatingHeader<HTMLDivElement>();
    const formatter = new Intl.DateTimeFormat(locale, { month: 'short' });
    const occurrences = new Map<number, Transaction[][]>();
    for (const tx of transactions) {
        if (!tx.date_operation || Number(tx.date_operation.slice(0, 4)) !== year) continue;
        const id = Number(tx.recurrence_id);
        const groups = occurrences.get(id) ?? months.map(() => [] as Transaction[]);
        groups[Number(tx.date_operation.slice(5, 7)) - 1]?.push(tx);
        occurrences.set(id, groups);
    }
    const heading=(duplicate=false)=><div ref={duplicate ? undefined : floating.header} className="gantt-header" style={duplicate ? {position:'static'} : undefined}><div style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, color: 'var(--text-muted)' }}>{t('col_description')}</div>
                <div className="gantt-header-months">{months.map(m => {
                    const label = formatter.format(new Date(year, m, 1));
                    return <div key={m}>{label.charAt(0).toUpperCase() + label.slice(1)}</div>;
                })}</div>
            </div>;
    return <><FloatingHeader position={floating.position}>{heading(true)}</FloatingHeader>
        <div className="gantt-mobile-swipe-hint"><span></span> <span>{t('rec_gantt_scroll_hint')}</span></div>
        <div ref={floating.box} className="gantt-scroll-wrapper" style={{ border: '1px solid var(--border-color)', borderRadius: 10, marginTop: 6, overflowX: 'auto', WebkitOverflowScrolling: 'touch', width: '100%' }}>
            {heading()}
            {templates.map(row => {
                const palette = colors(row);
                const groups = occurrences.get(Number(row.id)) ?? [];
                const occupied = months.filter(m => groups[m]?.length);
                return <Fragment key={row.id}>
                    <div id={'rec-row-' + row.id} className="gantt-row" style={{ position: 'relative' }} onClick={() => screen.toggle(row.id)}>
                        <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 3, background: palette.border, boxShadow: '-3px 0 8px -1px ' + palette.border, zIndex: 2 }} />
                        <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 10, cursor: 'help', zIndex: 3 }} title={palette.label} onClick={e => e.stopPropagation()} />
                        <div className="gantt-desc">
                            <span id={'chevron_' + row.id} style={{ display: 'inline-block', transition: 'transform 0.2s ease', transform: expanded.has(row.id) ? 'rotate(90deg)' : 'rotate(0deg)', fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer' }}>❯</span>
                            <span style={{ marginLeft: 5 }}><PrivateText text={row.description}/></span>
                            <div style={{ fontSize: 12, fontWeight: 'normal', color: 'var(--text-muted)', marginTop: 2 }}>{row.category || '--'} • {t('rec_' + row.frequency.toLowerCase()) || row.frequency} • <span className="privacy-blur" style={{ color: palette.text }}>{screen.money(row.displayAmount)}</span></div>
                        </div>
                        <div className="gantt-bar-container">{months.map(m => {
                            const first = m === occupied[0], last = m === occupied[occupied.length - 1];
                            const radius = first && last ? '4px' : first ? '4px 0 0 4px' : last ? '0 4px 4px 0' : undefined;
                            return <MonthSegment key={m} row={row} screen={screen} radius={radius} txs={(groups[m] ?? []).sort((a,b) => a.date_operation.localeCompare(b.date_operation))} />;
                        })}</div>
                    </div>
                    <div id={'details_row_' + row.id} className="gantt-details" style={{ display: expanded.has(row.id) ? undefined : 'none', background: 'var(--bg-sidebar)', borderBottom: '1px solid var(--border-color)' }}>
                        <div style={{ padding: '10px 16px' }}><div id={'details_content_' + row.id}>{expanded.has(row.id) && screen.details && <OccurrenceDetails {...screen.details(row.id)}/>}</div></div>
                    </div>
                </Fragment>;
            })}
        </div>
    </>;
}
