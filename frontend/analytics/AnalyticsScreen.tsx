import {useAnalyticsFilters} from './useAnalyticsFilters';
import type {AnalyticsFilters} from './filterPreferences';
import {ReportDialogHost} from './ExportDialog';
import {useDismissibleMenu} from '../layout/useDismissibleMenu';
import {MonthlyChart} from './MonthlyChart';
import {TrendCards} from './TrendCards';
import {ExpenseBreakdown} from './ExpenseBreakdown';
import {AccountBadges} from './AccountBadges';
import {AnalyticsTables,type TableProps} from './AnalyticsTable';
import type {ReportData} from './report';
import { useEffect, useState } from 'react';
import {LineIcon} from '../layout/LineIcon';

import { colon } from '../locale/punctuation';
interface Account { id: number; name: string; color?: string }
export type AnalyticsContent = {kind:'empty'} | {kind:'error'; message:string} | {kind:'charts';data:ReportData} | {kind:'tables';tables:TableProps[]};
export interface AnalyticsProps {
    content?:AnalyticsContent;

    mode: string; period: string; reconciled: string; years: string[]; selectedYears: string[] | null;
    accounts: Account[]; selectedAccounts: number[] | null; customAllowed: boolean;
    custom: { enabled: boolean; start: string | null; end: string | null };
    t(key: string): string;
    actions: {
        applyFilters(previous:AnalyticsFilters,next:AnalyticsFilters):void;
        invalidRange():void;
        showExportModal():void;
    };
}
const periods = [['m1','analytics_this_month'],['m3','analytics_rolling_3m'],['m6','analytics_rolling_6m'],['m12','analytics_rolling_12m'],['m24','analytics_rolling_24m'],['m0','analytics_all_history']];
const statuses = [['all','analytics_all_amounts'],['reconciled','analytics_reconciled_only'],['unreconciled','analytics_unreconciled_only']];

function Years({ years, selectedYears, t, actions }: ReturnType<typeof useAnalyticsFilters>) {
    const {open,setOpen,wrapper,trigger} = useDismissibleMenu();
    return <div ref={wrapper} style={{ position: 'relative', display: 'inline-block' }}>
        <button ref={trigger} aria-controls="analyticsYearsPopover" id="analyticsYearsBtn" className="btn btn-secondary toolbar-btn" onClick={() => setOpen(!open)} aria-expanded={open}><LineIcon name="gear-six" /> <span>{t('analytics_btn_years')}</span></button>
        <div id="analyticsYearsPopover" className="years-popover print-hide" style={{ display: open ? 'flex' : 'none', position: 'absolute', right: 0, top: 'calc(100% + 5px)', background: 'var(--bg-surface)', border: '1px solid var(--border-color)', borderRadius: 8, boxShadow: 'var(--shadow-md)', padding: 12, minWidth: 180, zIndex: 2500, flexDirection: 'column', gap: 8, backdropFilter: 'blur(12px)' }}>
            {years.length ? <><div style={{ fontWeight: 600, fontSize: 12, borderBottom: '1px solid var(--border-color)', paddingBottom: 6, marginBottom: 6, color: 'var(--text-main)' }}>{t('analytics_popover_years_title')}</div>
                {years.map(year => <label key={year} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13, color: 'var(--text-main)', userSelect: 'none', margin: '4px 0' }}>
                    <input type="checkbox" className="analytics-year-cb" value={year} checked={!selectedYears || selectedYears.includes(year)} onChange={e => actions.onYearToggle(year, e.currentTarget.checked)} style={{ accentColor: 'var(--accent)', width: 14, height: 14, cursor: 'pointer' }} /><span>{year}</span>
                </label>)}</> : <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>{t('analytics_no_data')}</div>}
        </div>
    </div>;
}

function AnalyticsResults({content,t}:Pick<AnalyticsProps,'content'|'t'>) {
    return <div key={content?.kind} id="analyticsContainer" style={{overflowX:'auto',display:'flex',flexDirection:'column',gap:28}}>
        {content?.kind==='charts' && <div className="an-charts">
            <ExpenseBreakdown data={content.data}/>
            <MonthlyChart data={content.data}/>
            <TrendCards content={content}/>
        </div>}
        {!content && <div style={{textAlign:'center',padding:40,color:'var(--text-muted)'}}>{t('loading')}</div>}
        {content?.kind==='empty' && <p style={{color:'var(--text-muted)',padding:20}}>{t('analytics_no_data')}</p>}
        {content?.kind==='error' && <p style={{color:'var(--color-expense)',padding:20}}>{t('title_error')}{colon()}{content.message}</p>}
        {content?.kind==='tables' && <AnalyticsTables tables={content.tables}/>}
    </div>;
}

function CustomDates({custom, actions, t}: Pick<ReturnType<typeof useAnalyticsFilters>, 'custom' | 'actions' | 't'>) {
    const [start,setStart] = useState(custom.start ?? '');
    const [end,setEnd] = useState(custom.end ?? '');
    useEffect(() => setStart(custom.start ?? ''), [custom.start]);
    useEffect(() => setEnd(custom.end ?? ''), [custom.end]);
    return <div id="analyticsCustomRangeInputs" style={{ display: custom.enabled ? 'flex' : 'none', alignItems: 'center', gap: 4, marginLeft: 6 }}>
        <input type="date" aria-label={t('export_date_start')} id="analyticsCustomStart" className="inline-input" value={start} style={dateStyle}
            onChange={({currentTarget:{value}}) => {setStart(value); actions.onCustomRangeChange(value || null,end || null);}} />
        <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>→</span>
        <input type="date" aria-label={t('export_date_end')} id="analyticsCustomEnd" className="inline-input" value={end} style={dateStyle}
            onChange={({currentTarget:{value}}) => {setEnd(value); actions.onCustomRangeChange(start || null,value || null);}} />
    </div>;
}

export function AnalyticsScreen(initial: AnalyticsProps) {
    const props=useAnalyticsFilters(initial);
    const { actions, t, custom } = props;
    // Téléphone : les réglages se replient derrière « Filtres », un résumé reste visible
    const [filtersOpen, setFiltersOpen] = useState(false);
    const activeFilters = Number(props.reconciled !== 'all') + Number(custom.enabled)
        + Number(Boolean(props.selectedYears && props.selectedYears.length < props.years.length)) + Number(props.selectedAccounts !== null);
    const periodLabel = custom.enabled ? [custom.start, custom.end].filter(Boolean).join(' → ')
        : props.period.startsWith('y') ? t('label_year').replace('{year}', props.period.slice(1))
        : t(periods.find(([value]) => value === props.period)?.[1] ?? 'analytics_this_month');
    const statusLabel = t(statuses.find(([value]) => value === props.reconciled)?.[1] ?? 'analytics_all_amounts');
    return <div className={'analytics-screen' + (filtersOpen ? ' mobile-filters-open' : '')} style={{ padding: 0 }}>
        <div className="view-header-bar">
            <div className="view-header-title-group"><h2 className="view-header-title"><LineIcon name="chart-pie-slice" size={20} className="view-title-ico" /> <span>{t('analytics_title')}</span></h2>
                <button type="button" className="btn btn-secondary analytics-export-icon" onClick={() => actions.showExportModal()} title={t('tooltip_export_pdf')} aria-label={t('tooltip_export_pdf')}>
                    <svg className="ico" width={18} height={18} aria-hidden="true"><use href="#ni-download-simple" /></svg></button></div>
            <div className="view-header-toolbar">
                <div className="analytics-mode-toggle" role="group" aria-label={t('analytics_display_mode')}>
                    {['tables','charts'].map(mode => <button type="button" key={mode} data-mode={mode} aria-pressed={props.mode === mode} onClick={() => actions.setDisplayMode(mode)}>{t('analytics_mode_' + mode)}</button>)}
                </div>
                <div className="analytics-filter-summary">
                    <span className="analytics-filter-summary-text">{periodLabel} · {statusLabel}</span>
                    <button type="button" className="btn btn-secondary analytics-filters-toggle" onClick={() => setFiltersOpen(!filtersOpen)} aria-expanded={filtersOpen} aria-controls="analyticsFilters">
                        <span>{t('label_filters')}</span> <span className="mobile-filters-count" hidden={!activeFilters}>{activeFilters}</span></button>
                </div>
                <div id="analyticsFilters" className="analytics-filters">
                <div id="analyticsPeriodWrapper" className="filter-pill" style={{ display: custom.enabled ? 'none' : undefined }}>
                    <span className="filter-pill-label"><LineIcon name="calendar-blank" /> <span>{t('budget_label_period')}</span></span>
                    <select value={props.period} id="analyticsPeriod" className="filter-pill-select" disabled={custom.enabled} style={{ minWidth: 140 }} onChange={e => actions.changeFilter('period', e.currentTarget.value)}>
                        {periods.map(([value, key]) => <option key={value} value={value}>{t(key)}</option>)}
                        <option disabled>{t('analytics_years_separator')}</option>
                        {props.years.map(year => <option key={year} value={'y' + year}>{t('label_year').replace('{year}', year)}</option>)}
                    </select>
                </div>
                <div className="filter-pill"><span className="filter-pill-label"><LineIcon name="lock-simple" /> <span>{t('col_status')}</span></span>
                    <select id="analyticsReconciled" className="filter-pill-select" style={{ minWidth: 140 }} value={props.reconciled} onChange={e => actions.changeFilter('reconciled', e.currentTarget.value)}>
                        {statuses.map(([value,key]) => <option key={value} value={value}>{t(key)}</option>)}
                    </select>
                </div>
                <Years {...props} />
                <button className="btn btn-secondary toolbar-btn analytics-export-btn" onClick={() => actions.showExportModal()} title={t('tooltip_export_pdf')}>{t('btn_export_pdf')}</button>
                <div id="analyticsCustomRangeWrapper" className="filter-pill" style={{ display: props.customAllowed ? 'flex' : 'none' }}>
                    <label className="filter-pill-toggle"><span>{t('analytics_custom_range_toggle')}</span><span className="toggle-switch">
                        <input type="checkbox" id="analyticsCustomRangeToggle" checked={custom.enabled} onChange={e => actions.onCustomRangeToggle(e.currentTarget.checked)} /><span className="slider" /></span></label>
                    <CustomDates custom={custom} actions={actions} t={t}/>
                </div>
                </div>
            </div>
        </div>
        <div id="analyticsAccountBar" style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}><AccountBadges accounts={props.accounts} selectedAccounts={props.selectedAccounts} allLabel={t('analytics_all_accounts')}
            toggle={id => id === null ? actions.toggleAllAccounts() : actions.toggleAccount(id)}/></div>
        <ReportDialogHost/>
        <AnalyticsResults content={props.content} t={t}/>
    </div>;
}
const dateStyle = { width: 130, height: 28, fontSize: 11, padding: '2px 6px' };
