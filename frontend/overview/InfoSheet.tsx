import {PrivateText} from '../common/privateText';
import {EmojiIcon} from '../layout/IconText';
import {ChartPeriods} from './ChartPeriods';
import {createRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import type {Tile} from './cockpitTiles';

import type {Chart as ChartInstance} from 'chart.js';
import type {SheetChart} from './sheetCharts';
declare const Chart: typeof ChartInstance;
interface Sheet {tile:Tile; period?:string; chart(period:string, context:CanvasRenderingContext2D):SheetChart | undefined}
export const infoSheet=createRef<{show(sheet:Sheet):void;close():void;refresh():void}>();

export function InfoSheet({t}:{t(key:string):string}) {
    const [period,setPeriod]=useState('current');
    const [model,setModel]=useState<SheetChart>();
    // Redessine la courbe quand des opérations plus anciennes arrivent après l'ouverture
    const [stamp,setStamp]=useState(0);
    const canvas=useRef<HTMLCanvasElement>(null);
    const [sheet,setSheet]=useState<Sheet>();
    const [shown,setShown]=useState(false);
    const [active,setActive]=useState(false);
    const close=()=>{setShown(false);setActive(false);};
    useImperativeHandle(infoSheet,()=>({show(next){setPeriod(next.period || 'current');setSheet(next);setShown(true);},close,refresh(){setStamp(n=>n+1);}}),[]);
    useLayoutEffect(()=>{
        if (!sheet || !shown) return;

        const frame=requestAnimationFrame(()=>setActive(true));
        return ()=>cancelAnimationFrame(frame);
    },[sheet,shown]);
    useLayoutEffect(() => {
        const context = canvas.current?.getContext('2d');
        setModel(shown && sheet && context ? sheet.chart(period,context) : undefined);
    },[sheet,shown,period,stamp]);
    useLayoutEffect(() => {
        if (!shown || !model || !canvas.current || typeof Chart === 'undefined') return;
        const chart = new Chart(canvas.current,model.config);
        return () => chart.destroy();
    },[shown,model]);
    useEffect(()=>{
        if (!shown) return;
        const escape=(e:KeyboardEvent)=>{if(e.key==='Escape') close();};
        document.addEventListener('keydown',escape);
        return ()=>document.removeEventListener('keydown',escape);
    },[shown]);
    if (!sheet) return null;
    const {tile}=sheet;
    return createPortal(<div id="ovCockpitInfoSheetOverlay" inert={!active} aria-hidden={!active} className={'cockpit-info-sheet-overlay'+(active?' active':'')}
        onClick={e=>{if(e.target===e.currentTarget) close();}}>
        <div className="cockpit-info-sheet" role="dialog" aria-modal="true" aria-labelledby="ovSheetTitle">
            <div className="cockpit-info-sheet-handle"/>
            <div className="cockpit-info-sheet-header"><div className="cockpit-info-sheet-title-group">
                <span className="cockpit-info-sheet-icon" id="ovSheetIcon"><EmojiIcon emoji={tile.icon || 'ℹ️'}/></span>
                <span className="cockpit-info-sheet-title" id="ovSheetTitle">{tile.title}</span></div>
                <button className="cockpit-info-sheet-close" id="ovSheetCloseBtn" aria-label={t('btn_close')} onClick={close}>✕</button></div>
            <div className="cockpit-info-sheet-value-card" id="ovSheetValueCard"><div>
                <div className={'cockpit-info-sheet-value privacy-blur '+(tile.valueClass || '')} id="ovSheetValue">{tile.value || '—'}</div>
                <div className="cockpit-gauge-detail privacy-blur" id="ovSheetSubtitle" style={{marginTop:4,display:tile.subtitle?'block':'none'}}>{tile.subtitle}</div></div>
                <span id="ovSheetBadge" className={'cockpit-card-badge '+(tile.badgeClass || '')} style={{display:tile.badge?'inline-flex':'none'}}>{tile.badge}</span></div>
            <div className="cockpit-info-sheet-chart-section" id="ovSheetChartSection" style={{display:model?'flex':'none'}}>
                <div className="cockpit-sheet-chart-header"><span className="cockpit-sheet-chart-title" id="ovSheetChartTitle">{model?.title}</span>
                    <div className="cockpit-sheet-period-segmented" id="ovSheetPeriodGroup">{model?.periods && <ChartPeriods periods={model.periods} selected={period} select={setPeriod}/>}</div></div>
                <div className="cockpit-sheet-chart-canvas-wrapper"><canvas ref={canvas} id="ovSheetChartCanvas"/></div></div>
            <div className="cockpit-info-sheet-rows" id="ovSheetRows" style={{display:tile.rows?.length?'flex':'none'}}>
                {tile.rows?.map((row,i)=><div className="cockpit-info-sheet-row" key={i}>
                    <span className="cockpit-info-sheet-row-label">{row.label}{row.amount && <> <span className="cockpit-info-sheet-row-amount privacy-blur">{row.amount}</span></>}
                        {row.detail && <span className="cockpit-info-sheet-row-detail">{row.detail}</span>}</span>
                    <span className={'cockpit-info-sheet-row-value privacy-blur '+(row.valueClass || '')}>{row.value}</span></div>)}</div>
            <div className="cockpit-info-sheet-text" id="ovSheetText" style={{display:tile.text?'block':'none'}}><PrivateText text={tile.text}/></div>
            <div className="cockpit-info-sheet-actions">
                <button className="cockpit-info-sheet-btn-secondary" id="ovSheetSecondaryBtn" style={{display:tile.onActionClick && tile.actionBtnText?'flex':'none'}}
                    onClick={()=>{close();tile.onActionClick?.();}}>{tile.actionBtnText && tile.actionBtnText+' ➔'}</button>
                <button className="cockpit-info-sheet-btn" id="ovSheetActionBtn" onClick={close}>{t('cockpit_sheet_close')}</button>
            </div>
        </div>
    </div>,document.body);
}
