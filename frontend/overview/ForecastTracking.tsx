import {PrivateText} from '../common/privateText';
import {useLayoutEffect, useRef, useState} from 'react';
import type {Chart as ChartInstance} from 'chart.js';
import {useChartInspection} from '../common/useChartInspection';
import type {Tracking} from './tracking';

declare const Chart: typeof ChartInstance;

interface TrackingChart {
    data:Tracking;
    date(iso:string):string;
    locale:string;
}
export interface TrackingProps {
    title:string; hint:string; status:string; statusText:string; open:boolean;
    exercise:boolean; note:string; pace?:{level:string; text:string}; chart:TrackingChart;
}

function TrackingCanvas({model,label,t}: {model:TrackingChart; label:string; t(key:string):string}) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const chartRef = useRef<ChartInstance<'line'> | null>(null);
    const inspection = useChartInspection(chartRef);
    useLayoutEffect(() => {
        const element = canvas.current;
        if (!element || typeof Chart === 'undefined') return;
        const {data,date,locale} = model;
        const realByDate = Object.fromEntries(data.real.map(p => [p.date, p.balance]));
        const forecastByDate = Object.fromEntries(data.points.map(p => [p.date, p]));
        const dates = [...new Set([...data.points.map(p => p.date), ...data.real.map(p => p.date)])].sort();
        const styles = getComputedStyle(document.body);
        const accent = styles.getPropertyValue('--accent').trim() || 'var(--accent)';
        const muted = styles.getPropertyValue('--text-muted').trim() || '#94a3b8';
        const grid = styles.getPropertyValue('--border-color').trim() || 'rgba(148,163,184,0.2)';
        const band = 'rgba(148,163,184,0.14)';
        const forecast = (day: string) => forecastByDate[day]?.balance ?? null;
        const limit = (day: string, sign: number) => forecastByDate[day] ? forecastByDate[day].balance + sign * forecastByDate[day].tolerance : null;
        const isExercise = data.kind === 'exercise';
        const euro = (value: number | string | null) => `${Math.round(Number(value)).toLocaleString(locale)} €`;

        const chart = new Chart(element, {
            type: 'line',
            data: {
                labels: dates,
                datasets: [
                    { label: 'high', order: 3, data: dates.map(d => limit(d, 1)), borderWidth: 0, pointRadius: 0, backgroundColor: band, fill: '+1', spanGaps: true },
                    { label: 'low', order: 3, data: dates.map(d => limit(d, -1)), borderWidth: 0, pointRadius: 0, fill: false, spanGaps: true },
                    { label: t('cockpit_track_legend_forecast'), order: 2, data: dates.map(forecast), borderColor: muted, borderDash: [5, 4], borderWidth: 1.5, pointRadius: 0, tension: 0, fill: false, spanGaps: true },
                    { label: t('cockpit_track_legend_real'), order: 1, data: dates.map(d => realByDate[d] ?? null), borderColor: accent, backgroundColor: accent, borderWidth: 2.5, pointRadius: dates.length <= 14 || data.real.length <= 1 ? 3 : 0, tension: 0, fill: false, spanGaps: true },
                ],
            },
            options: {
                events: [],
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                interaction: { mode: 'index', intersect: false },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        filter: item => item.datasetIndex >= 2 && item.parsed.y !== null,
                        callbacks: {
                            title: items => date(items[0].label),
                            label: item => `${item.dataset.label} : ${euro(item.parsed.y)}`,
                        },
                    },
                },
                scales: {
                    x: {
                        grid: { display: false },
                        ticks: { color: muted, maxTicksLimit: isExercise ? 12 : 6, maxRotation: 0, font: { size: 12 }, callback: (value, index) => date(dates[index]) },
                    },
                    y: {
                        grid: { color: grid },
                        border: { display: false },
                        ticks: { color: muted, maxTicksLimit: 4, font: { size: 12 }, callback: value => euro(value) },
                    },
                },
            },
        });
        chartRef.current = chart;
        return () => {
            chartRef.current = null;
            chart.destroy();
        };
    }, [model,t]);
    return <canvas {...inspection} ref={canvas} id="ovTrackingCanvas" role="img" aria-label={label}/>;
}

export function ForecastTracking({model,t}: {model:TrackingProps; t(key:string):string}) {
    const [open,setOpen] = useState(model.open);
    const [hintOpen,setHintOpen] = useState(false);

    const toggleOpen = () => {
        window.ProfileStorage?.set('ov_tracking_open',String(!open));
        setOpen(!open);
    };
    return <>
        <div className="cockpit-tracking-head"><div className="cockpit-tracking-summary">
            <h3 className="cockpit-tracking-title" title={model.hint}>{model.title}</h3>
            <button type="button" className="cockpit-tracking-info" title={model.hint} aria-label={model.hint} aria-expanded={hintOpen} onClick={() => setHintOpen(visible => !visible)}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
            </button><span className={'cockpit-tracking-status is-' + model.status}><PrivateText text={model.statusText}/></span>
        </div><button type="button" className="cockpit-tracking-toggle" aria-expanded={open} onClick={toggleOpen}>{t(open ? 'cockpit_track_hide' : 'cockpit_track_show')}</button></div>
        {hintOpen && <p className="cockpit-tracking-hint"><PrivateText text={model.hint}/></p>}
        {model.pace && <p className={'cockpit-tracking-pace is-' + model.pace.level}><PrivateText text={model.pace.text}/></p>}
        {open && <><div className="cockpit-tracking-chart"><TrackingCanvas model={model.chart} label={model.title + ' : ' + model.statusText} t={t}/></div>
            <div className="cockpit-tracking-foot"><span className="cockpit-tracking-legend"><span className="cockpit-tracking-key is-real" />{t('cockpit_track_legend_real')}
                <span className="cockpit-tracking-key is-forecast" />{t('cockpit_track_legend_forecast')}</span><span className="cockpit-tracking-note"><PrivateText text={model.note}/></span></div>
            <p className="cockpit-tracking-explain">{t(model.exercise ? 'cockpit_track_explain_org' : 'cockpit_track_explain')}</p></>}
    </>;
}
