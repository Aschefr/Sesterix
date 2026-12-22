import {useOutsideChartPointer} from './useOutsideChartPointer';
import {Fragment,  useMemo, useRef, useState, type PointerEvent} from 'react';
import {formatCurrency} from '../common/format';
import {analyticsCharts as charts} from './charts';
import type {ReportData} from './report';

import { percentSign } from '../locale/punctuation';
type Breakdown = ReturnType<typeof charts._expenseBreakdown>;
type Slices = ReturnType<typeof charts._expenseSlices>;
const translate = charts._t;

function Ring({slices, percent}: {slices: Slices; percent: (amount: number) => string}) {
    const root = useRef<HTMLDivElement>(null);
    const [focused, setFocused] = useState<Slices['items'][number] | null>(null);
    const [expanded, setExpanded] = useState<Slices['items'][number] | null>(null);
    const active = focused && slices.items.includes(focused) ? focused : null;
    const paths = charts.ringPaths(slices);
    useOutsideChartPointer(root,!!active,()=>setFocused(null));

    function interactions(slice: Slices['items'][number]) {
        return {
            onPointerEnter: (event: PointerEvent) => { if (event.pointerType === 'mouse') setFocused(slice); },
            onPointerLeave: (event: PointerEvent) => { if (event.pointerType === 'mouse') setFocused(null); },
            onPointerDown: (event: PointerEvent) => { if (event.pointerType !== 'mouse') setFocused(slice); },
            onFocus: () => setFocused(slice),
            onBlur: () => setFocused(null),
        };
    }
    return <div ref={root} className={'an-donut-layout' + (active ? ' has-focus' : '')}>
        <div className="an-donut">
            <svg viewBox="0 0 200 200" role="img" aria-labelledby="anBreakTitle">
                {slices.items.map((s, i) => <path key={i} className={'an-slice' + (s === active ? ' is-focus' : '')}
                    data-i={i} d={paths[i]} fill={s.color} {...interactions(s)}/>)}
            </svg>
            <div className="an-donut-center" aria-live="polite">
                <span className="an-center-label">{active?.name ?? translate('analytics_chart_total','Total')}</span>
                <span className="an-center-value privacy-blur">{formatCurrency(active?.amount ?? slices.total)}</span>
                <span className="an-center-pct">{active && percent(active.amount)}</span>
            </div>
        </div>
        <ul className="an-legend">{slices.items.map((s,i) => {
            const toggle = () => setExpanded(previous => previous === s ? null : s);
            return <Fragment key={i}><li data-i={i} tabIndex={0} {...interactions(s)}
                className={'an-legend-row' + (s.isOther ? ' is-other' : '') + (s === active ? ' is-focus' : '') + (expanded === s ? ' is-open' : '')}
                onClick={s.isOther ? toggle : undefined} onKeyDown={s.isOther ? event => {
                    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); }
                } : undefined}>
                <i className="an-swatch" style={{background:s.color}}/>
                <span className="an-legend-name" title={s.name}>{s.name}{s.isOther && <> <span className="an-muted">({s.members.length})</span></>}</span>
                <span className="an-legend-amt privacy-blur">{formatCurrency(s.amount)}</span>
                <span className="an-legend-pct">{percent(s.amount)}</span>
            </li>{s.isOther && <li className="an-other-list" hidden={expanded !== s}><ul>{s.members.map(m =>
                <li key={m.name}><span className="an-legend-name" title={m.name}>{m.name}</span>
                    <span className="an-legend-amt privacy-blur">{formatCurrency(m.amount)}</span>
                    <span className="an-legend-pct">{percent(m.amount)}</span></li>)}</ul></li>}</Fragment>;
        })}</ul>
    </div>;
}

function Ranking({items, percent}: {items: Breakdown['items']; percent: (amount: number) => string}) {
    const [expanded, setExpanded] = useState(charts._showAll);
    const open = charts._drillTarget();
    const limited = items.length > charts.TOP_ROWS + 2;
    const colors = items.length > charts.MAX_SLICES + 1 ? charts.MAX_SLICES : items.length;
    return <><ol className="an-rank" aria-labelledby="anBreakTitle">{items.map((c,i) =>
        <li key={c.name} className={'an-rank-row' + (open ? ' is-link' : '')} data-cat={c.name}
            hidden={limited && !expanded && i >= charts.TOP_ROWS} tabIndex={open ? 0 : undefined} role={open ? 'link' : undefined}
            title={open ? translate('overview_top3_click_tooltip',"Voir les opérations dans l'historique") : undefined}
            onClick={open ? () => open(c.name) : undefined} onKeyDown={open ? event => {
                if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(c.name); }
            } : undefined}>
            <span className="an-rank-name" title={c.name}>{c.name}</span>
            <span className="an-rank-track" aria-hidden="true"><i style={{width:Math.max(0.5,c.amount/items[0].amount*100).toFixed(2)+'%', background:i < colors ? 'var(--an-s'+(i+1)+')' : 'var(--an-other)'}}/></span>
            <span className="an-rank-amt privacy-blur">{formatCurrency(c.amount)}</span>
            <span className="an-rank-pct">{percent(c.amount)}</span>
        </li>)}</ol>
        {limited && <button type="button" className="an-rank-more" aria-expanded={expanded}
            onClick={() => { charts._showAll = !expanded; setExpanded(!expanded); }}>
            {expanded ? translate('analytics_chart_show_less','Afficher moins') :
                window.i18n.tp('analytics_chart_show_all',{n:items.length},'Afficher les '+items.length+' catégories')}
        </button>}
    </>;
}

export function ExpenseBreakdown({data}: {data: ReportData}) {
    const [style, setStyle] = useState(charts._style);
    const breakdown = useMemo(() => charts._expenseBreakdown(data.by_type || {}), [data]);
    const slices = useMemo(() => charts._expenseSlices(breakdown), [breakdown]);
    const percent = (amount: number) => (amount/breakdown.total*100).toLocaleString(charts._lang(),{minimumFractionDigits:1, maximumFractionDigits:1})+percentSign();
    return <section className="an-chart-card an-card-break" aria-labelledby="anBreakTitle">
        <header className="an-chart-head an-chart-head-stack"><div className="an-chart-head-row">
            <h3 id="anBreakTitle" className="an-chart-title">{translate('analytics_chart_breakdown','Répartition des dépenses')}</h3>
            <div className="analytics-mode-toggle is-compact" role="group" aria-label={translate('analytics_chart_style','Affichage de la répartition')}>
                {(['bars','ring'] as const).map(mode => <button key={mode} type="button" data-style={mode} aria-pressed={style === mode} onClick={() => {
                    if (mode === style) return;
                    try { window.ProfileStorage?.set('analytics_breakdown_style',mode); } catch { /* Stockage indisponible */ }
                    setStyle(mode);
                }}>{mode === 'bars' ? translate('analytics_chart_style_bars','Barres') : translate('analytics_chart_style_ring','Anneau')}</button>)}
            </div></div>
            <div className="an-chart-sub"><span>{translate('analytics_chart_total','Total')} <b className="an-sub-total privacy-blur">{formatCurrency(breakdown.total)}</b></span>
                {(['expense_fixed','expense_var'] as const).map(type => <Fragment key={type}><span className="an-dot-sep" aria-hidden="true">·</span>
                    <span>{window.app.getTypeLabel(type)} <span className="privacy-blur">{formatCurrency(data.by_type?.[type]?.grand_total || 0)}</span></span></Fragment>)}
            </div>
        </header>
        <div className="an-break-body">{breakdown.total <= 0 ? <p className="an-chart-empty">{translate('analytics_chart_no_expense','Aucune dépense sur cette période.')}</p> :
            style === 'ring' ? <Ring slices={slices} percent={percent}/> : <Ranking items={breakdown.items} percent={percent}/>}</div>
    </section>;
}
