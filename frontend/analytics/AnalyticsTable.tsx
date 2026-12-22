import {IconText, EmojiIcon} from '../layout/IconText';
import {FloatingHeader,useFloatingHeader} from '../layout/FloatingHeader';
import {useEffect, useRef, useState, type CSSProperties} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import type {TypeData} from './report';

import { colon } from '../locale/punctuation';
export interface TableProps {
    type:string; data:TypeData; months:string[]; years:string[]; title:string; emoji:string; sign:string; defaultColor:string;
    savedColor:string|null; initialGradient:number; width:number; fit:{fontPx:number;catW:number;widths:number[]}|null;
    initiallyExpanded:boolean; t(key:string):string; money(value:number):string; monthLabel(key:string):string;
    drill(category:string,period:string,annual:boolean):void; savedWidth:number|null; saveWidth(width:number):void;
    setPreference(key:'color'|'gradient',value:string|null):void;
}

function ResetControl({visible, symbol, title, className, reset, reserve=false}:{
    visible:boolean;symbol:string;title:string;className:string;reset():void;reserve?:boolean;
}) {
    const [hover,setHover]=useState(false);
    return <span className={className} title={title} aria-label={title} role="button" tabIndex={visible ? 0 : -1}
        onMouseEnter={()=>setHover(true)} onMouseLeave={()=>setHover(false)} onClick={reset}
        onKeyDown={e=>{if(e.key==='Enter' || e.key===' '){e.preventDefault();reset();}}}
        style={{cursor:'pointer',opacity:hover ? 1 : .6,fontSize:11,transition:'opacity .2s, visibility .2s',
            visibility:reserve && !visible ? 'hidden' : undefined,display:!reserve && !visible ? 'none' : undefined}}>{symbol}</span>;
}

export function AnalyticsTables({tables}:{tables:TableProps[]}) {
    const [width,setWidth] = useState<number>();
    return <>{tables.map(table => <AnalyticsTable key={table.type} {...table}
        liveWidth={width} setLiveWidth={setWidth}/>)}</>;
}

function ColumnHandle({initialWidth,resize,save}:{initialWidth:number;resize(width:number):void;save(width:number):void}) {
    const drag = useRef<{id:number;x:number;width:number;latest?:number} | null>(null);
    const [active,setActive] = useState(false);
    function finish() {
        if (drag.current?.latest !== undefined) save(drag.current.latest);
        drag.current = null;
        setActive(false);
    }
    return <span className={'col-resize-handle'+(active ? ' resizing' : '')} style={{touchAction:'none'}}
        onPointerDown={event => {
            if (event.button !== 0 || drag.current) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = {id:event.pointerId,x:event.clientX,width:initialWidth};
            setActive(true);
        }}
        onPointerMove={event => {
            const state = drag.current;
            if (!state || event.pointerId !== state.id) return;
            state.latest = Math.max(60,Math.min(500,state.width+event.clientX-state.x));
            resize(state.latest);
        }}
        onLostPointerCapture={event => {if (drag.current?.id === event.pointerId) finish();}}
        onPointerUp={event => {if (drag.current?.id === event.pointerId) finish();}}/>;
}

export function AnalyticsTable(props:TableProps & {liveWidth?:number;setLiveWidth?(width:number):void}) {
    const {data,months,years,fit,t,type}=props;
    const [localWidth,setLocalWidth] = useState<number>();
    const resizedWidth = props.liveWidth ?? localWidth;
    const width=resizedWidth ?? props.width;
    const [expanded,setExpanded]=useState(props.initiallyExpanded);
    const [slider,setSlider]=useState(props.initialGradient);
    const [savedColor,setColor]=useState(props.savedColor);
    const color=savedColor || props.defaultColor;
    const mapped=2-slider;
    const exponent=mapped<=1 ? .02*Math.pow(50,mapped) : 1+(mapped-1)*2;
    const proportional=slider>=.98 && slider<=1.02;
    const gradientLabel=proportional ? t('analytics_gradient_prop') : t(slider>1.02 ? 'analytics_gradient_log' : 'analytics_gradient_exp')+' ('+exponent.toFixed(2)+')';
    const changeGradient=(value:string)=>{setSlider(Number(value));props.setPreference('gradient',value);};
    const changeColor=(value:string|null)=>{setColor(value);props.setPreference('color',value);};
    const bg=color+'22', border='1px solid '+color+'44', sep='3px solid rgba(255,255,255,.15)';
    const entries=Object.entries(data.categories);
    const inactive=Object.entries(data.inactive_by_cat || {});
    let maximum=0;
    for (const [,values] of entries) for (const n of Object.values(values)) maximum=Math.max(maximum,Math.abs(n));
    const position=fit ? 'static' : 'sticky';
    const catStyle:CSSProperties={width,minWidth:60,maxWidth:500,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',position,left:0,zIndex:5,
        background:'var(--bg-surface)',boxShadow:fit ? 'none' : '3px 0 8px rgba(0,0,0,.25)'};
    const header:CSSProperties={textAlign:'right',borderBottom:border,position:fit ? undefined : 'sticky',top:fit ? undefined : 0,zIndex:fit ? undefined : 20,background:'var(--bg-surface)'};
    const total:CSSProperties={textAlign:'right',color:'var(--text-main)',background:bg,position,bottom:0,zIndex:20,borderTop:'2px solid '+color+'44',backdropFilter:fit ? undefined : 'blur(5px)'};
    const valueText=(value:number)=> (data.signed && value>0 ? '+' : '')+props.money(value);
    const dash=<span style={{color:'var(--text-muted)'}}>—</span>;
    const open=(category:string,key:string,annual:boolean)=> fit ? {} : {
        tabIndex:0, onClick:()=>props.drill(category,key,annual),
        onKeyDown:(e:React.KeyboardEvent)=>{if(e.key==='Enter'){props.drill(category,key,annual);}},
    };
    function row(category:string,hidden:boolean) {
        const annual=hidden ? data.inactive_by_cat?.[category] : data.annual_by_cat?.[category];
        return <tr key={(hidden ? 'inactive:' : 'active:')+category} data-category={category} data-inactive={hidden ? type : undefined}
            style={hidden ? {display:expanded ? undefined : 'none',opacity:.6,fontStyle:'italic'} : undefined}>
            <td title={category} style={{...catStyle,fontWeight:hidden ? 400 : 500,color:hidden ? 'var(--text-muted)' : undefined}}>{category}</td>
            {months.map(key=>{
                const value=hidden ? 0 : data.categories[category][key] || 0;
                if (hidden) return <td key={key} data-year={key.slice(0,4)} data-col-type="month" style={{textAlign:'right'}}>{dash}</td>;
                const alpha=maximum && value ? Math.round(Math.pow(Math.abs(value)/maximum,exponent)*55)/100 : 0;
                return <td key={key} data-year={key.slice(0,4)} data-col-type="month" data-val={value}
                    style={{textAlign:'right',background:value ? color+Math.round(alpha*255).toString(16).padStart(2,'0') : 'transparent',transition:'opacity .2s',cursor:'pointer'}}
                    title={'🔍 '+category+' — '+props.monthLabel(key)+' — Voir les opérations'} {...open(category,key,false)}>
                    <span className="privacy-blur">{value ? valueText(value) : dash}</span></td>;
            })}
            {years.map(year=><td key={year} data-year={year} data-col-type="year" title={'🔍 '+category+' — '+year} {...open(category,year,true)}
                style={{textAlign:'right',borderLeft:sep,background:bg,fontWeight:500,cursor:'pointer'}}><span className="privacy-blur">{annual?.[year] ? valueText(annual[year]) : dash}</span></td>)}
        </tr>;
    }
    const floating=useFloatingHeader<HTMLTableSectionElement>();
    // Ouverture sur le mois en cours plutôt que sur janvier : sur un écran étroit, il était hors champ à droite
    const shownMonths=months.join(',');
    useEffect(()=>{
        const box=floating.box.current;
        if (fit || !box) return;
        const now=new Date();
        const cell=box.querySelector<HTMLElement>(`th[data-month="${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}"]`);
        if (cell) box.scrollLeft=Math.max(0,cell.offsetLeft+cell.offsetWidth-box.clientWidth);
    },[fit,shownMonths,floating.box]);
    const heading=(mirror=false)=><thead ref={mirror ? undefined : floating.header}><tr style={{background:'var(--bg-surface)'}}><th data-col-type="cat"
                    style={{...catStyle,textAlign:'left',minWidth:fit ? 70 : 60,maxWidth:fit ? 135 : 500,borderBottom:border,top:0,zIndex:30,boxSizing:'border-box',boxShadow:fit ? 'none' : '3px 0 6px rgba(0,0,0,.2)'}}>
                    <span data-i18n="analytics_th_category">{t('analytics_th_category')}</span>{!fit && !mirror && <ColumnHandle initialWidth={resizedWidth ?? props.savedWidth ?? 160} resize={props.setLiveWidth ?? setLocalWidth} save={props.saveWidth}/>}</th>
                    {months.map(key=><th key={key} data-year={key.slice(0,4)} data-month={key} data-col-type="month" style={{...header,whiteSpace:'nowrap'}}>{props.monthLabel(key)}</th>)}
                    {years.map(year=><th key={year} data-year={year} data-col-type="year" style={{...header,whiteSpace:'normal',lineHeight:1.2,paddingTop:fit ? 4 : 8,paddingBottom:fit ? 4 : 8,
                        borderLeft:sep,color:'var(--text-main)',background:bg,backdropFilter:fit ? undefined : 'blur(5px)'}}>TOT.<span className="year-br"/>{year}</th>)}</tr></thead>;
    return <div data-type={type} style={{border,borderRadius:8,...(fit ? {display:'block',pageBreakInside:'auto',breakInside:'auto',marginBottom:20,'--print-table-size':fit.fontPx+'px'} : {display:'flex',flexDirection:'column'})} as CSSProperties}>
        <div className="analytics-card-header" style={{background:bg,borderBottom:border}}>
            <div className="analytics-card-header-top"><span className="analytics-card-title"><EmojiIcon emoji={props.emoji}/> {props.title}</span>
                <div className="analytics-card-stats"><span className="privacy-blur analytics-card-total">{t('analytics_total_period')}{colon()}{data.signed ? valueText(data.grand_total) : props.sign+props.money(data.grand_total)}</span>
                    {!!inactive.length && !fit && <button data-inactive-btn={type} className="btn btn-secondary print-hide analytics-inactive-btn"
                        aria-expanded={expanded} title={t('analytics_inactive_cats_tooltip')} onClick={()=>setExpanded(!expanded)} style={expanded ? {opacity:1,borderStyle:'solid'} : undefined}>
                        <IconText text={expanded ? '🙈' : '👁'}/> {inactive.length} {t('analytics_inactive_cats')}</button>}</div></div>
            {!fit && <div className="print-hide analytics-card-controls">
                <div className="analytics-gradient-control"><span className="analytics-control-label" data-i18n="analytics_gradient_label">{t('analytics_gradient_label')}</span>
                    <input type="range" min="0.0" max="2.0" value={slider} step=".01" aria-label={t('analytics_gradient_label')} className="analytics-slider" onChange={e=>changeGradient(e.target.value)}/>
                    <ResetControl className="reset-gradient-btn" symbol="↺" title="Réinitialiser (Proportionnel)" visible={!proportional} reserve reset={()=>changeGradient('1.0')}/>
                    <span className="gradient-label-value">{gradientLabel}</span></div>
                <div className="analytics-control-sep"/>
                <div className="analytics-color-control"><span className="analytics-control-label" data-i18n="analytics_color_label">{t('analytics_color_label')}</span>
                    <input type="color" value={color} className="analytics-color-input" title="Changer la couleur du tableau" onInput={e=>changeColor(e.currentTarget.value)} onChange={e=>{if(e.target.value!==color) changeColor(e.target.value);}}/>
                    <ResetControl className="reset-color-btn" symbol="⟲" title="Restaurer la couleur par défaut" visible={!!savedColor} reset={()=>changeColor(null)}/></div></div>}
        </div>
        {!fit && <FloatingHeader position={floating.position} className="analytics-table-scroll-container">
            <table className="data-table" style={{width:'100%',tableLayout:'fixed',margin:0,borderCollapse:'separate',borderSpacing:0}}>
                <colgroup>{floating.position?.columns.map((width,index)=><col key={index} style={{width}}/>)}</colgroup>
                {heading(true)}
            </table>
        </FloatingHeader>}
        <div ref={floating.box} className="analytics-table-scroll-container" style={{...(fit ? {overflow:'visible'} : {overflowX:'auto',overflowY:'hidden'}),flexGrow:1,borderBottomLeftRadius:12,borderBottomRightRadius:12} as CSSProperties}>
            <table className="data-table" style={{width:'100%',tableLayout:fit ? 'fixed' : 'auto',borderRadius:0,border:'none',margin:0,borderCollapse:'separate',borderSpacing:0}}>
                {fit && <colgroup><col style={{width:fit.catW}}/>{fit.widths.map((w,i)=><col key={i} style={{width:w}}/>)}</colgroup>}
                {heading()}
                <tbody>{entries.map(([category])=>row(category,false))}{inactive.map(([category])=>row(category,true))}
                    <tr style={{fontWeight:700}}><td style={{...catStyle,color:'var(--text-main)',fontWeight:700,bottom:0,zIndex:25,paddingLeft:fit ? 4 : 16,borderTop:total.borderTop,
                        minWidth:undefined,maxWidth:fit ? 135 : 500,boxShadow:fit ? 'none' : 'inset 0 0 0 999px '+bg+', 3px 0 8px rgba(0,0,0,.3)'}}>TOT. {props.title.toUpperCase()}</td>
                        {months.map(key=><td key={key} data-year={key.slice(0,4)} data-col-type="month" style={total}><span className="privacy-blur">{data.totals_per_month[key] ? valueText(data.totals_per_month[key]) : '—'}</span></td>)}
                        {years.map(year=><td key={year} data-year={year} data-col-type="year" style={{...total,borderLeft:sep}}><span className="privacy-blur">{data.annual_totals_per_year?.[year] ? valueText(data.annual_totals_per_year[year]) : '—'}</span></td>)}
                    </tr></tbody></table></div>
    </div>;
}

export function printAnalyticsTable(props:TableProps & {liveWidth?:number;setLiveWidth?(width:number):void}) {
    const container=document.createElement('div');
    const root=createRoot(container);
    try {
        flushSync(()=>root.render(<AnalyticsTable {...props}/>));
        return container.innerHTML;
    } finally {root.unmount();}
}
