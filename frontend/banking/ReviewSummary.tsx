import {PrivateText} from '../common/privateText';
import type {CSSProperties} from 'react';
import {LineIcon} from '../layout/LineIcon';

export interface AccountTab {name:string;pending:number;suspicious:boolean;unassigned:boolean;color?:string}
export function ReviewAccountTabs({tabs,active,select}:{tabs:AccountTab[];active:number;select(index:number):void}) {
    // Pastille à la couleur du compte, comme dans le Journal et sur téléphone
    const label=(tab:AccountTab)=><>{tab.suspicious ? <LineIcon name="shield-check"/> : tab.unassigned ? <LineIcon name="warning"/> : <i className="review-acc-dot"/>}{(tab.suspicious || tab.unassigned) && ' '}{tab.name}</>;
    const accent=(tab:AccountTab)=>({'--acc':tab.color || 'var(--accent)'}) as CSSProperties;
    if(tabs.length===1) return <span className="review-acc-single" style={{...accent(tabs[0]),fontWeight:700,fontSize:13,color:tabs[0].suspicious ? 'var(--danger)' : 'var(--text-main)'}}>{label(tabs[0])}</span>;
    return tabs.map((tab,i)=>{
        const selected=active===i;
        return <button key={i} aria-pressed={selected} className="btn btn-sm review-acc-tab" onClick={()=>select(i)}
            style={{...accent(tab),padding:'4px 12px',fontSize:12,borderRadius:8,display:'inline-flex',alignItems:'center',...(tab.suspicious && {borderColor:'var(--danger)',color:'var(--danger)'})}}>
            <span style={{display:'inline-flex',alignItems:'center'}}>{label(tab)}</span>{tab.pending>0 && <span className="review-tab-count" style={{alignSelf:'center',lineHeight:1.4,background:selected ? 'rgba(255,255,255,0.25)' : 'rgba(217,119,6,0.2)',color:selected ? '#fff' : '#d97706',
                padding:'1px 6px',borderRadius:10,fontSize:12,marginLeft:6,fontWeight:700}}>{tab.pending}</span>}
        </button>;
    });
}

export interface ReviewBalance {
    kind:'file'|'synced'|'resolved'|'coming'|'difference';
    title:string; text:string; adjust?:()=>void; adjustTitle?:string; adjustLabel?:string;
    // Montants bruts pour la présentation téléphone (le texte ci-dessus reste celui de l'ordinateur)
    bank?:number; local?:number; delta?:number; note?:string;
}
interface Metric {icon:string;label:string;color?:string;title?:string;click?:()=>void}
const plainButton:CSSProperties={background:'transparent',border:0,padding:0,font:'inherit',cursor:'pointer'};
const colors={
    file:['rgba(var(--accent-rgb), 0.12)','var(--accent)','rgba(var(--accent-rgb), 0.3)'],
    synced:['color-mix(in srgb, var(--success) 15%, transparent)','var(--success)',undefined],
    resolved:['color-mix(in srgb, var(--success) 12%, transparent)','var(--success)','color-mix(in srgb, var(--success) 35%, transparent)'],
    coming:['color-mix(in srgb, var(--warning) 12%, transparent)','#d97706','color-mix(in srgb, var(--warning) 35%, transparent)'],
    difference:['color-mix(in srgb, var(--danger) 12%, transparent)','var(--danger)','color-mix(in srgb, var(--danger) 30%, transparent)'],
} as const;
function BalanceBadge({balance:b}:{balance:ReviewBalance}) {
    const [background,color,border]=colors[b.kind];
    const icon=b.kind==='difference' ? 'warning' : b.kind==='coming' ? 'hourglass' : b.kind==='resolved' ? 'check-circle' : null;
    return <span style={{borderLeft:'1px solid var(--border-color)',paddingLeft:12,marginLeft:4}}>
        <span className="badge" title={b.title} style={{background,color,border:border && '1px solid '+border,fontWeight:700,padding:b.kind==='synced' ? '2px 8px' : '3px 10px',
            borderRadius:6,fontSize:12,display:'inline-flex',alignItems:'center',gap:4}}>
            <span>{icon && <><LineIcon name={icon}/>{' '}</>}<PrivateText text={b.text}/></span>{b.adjust && <button type="button" onClick={b.adjust} title={b.adjustTitle} style={{...plainButton,color:'inherit',background:'color-mix(in srgb, var(--danger) 20%, transparent)',padding:'1px 5px',borderRadius:3,fontSize:12,marginLeft:6}}>{b.adjustLabel}</button>}
        </span>
    </span>;
}
export function ReviewSummary({metrics,balance}:{metrics:Metric[];balance?:ReviewBalance}) {
    return <>{metrics.map(metric=>{
        const content=<><LineIcon name={metric.icon}/> <strong>{metric.label}</strong></>;
        return metric.click ? <button key={metric.icon+metric.label} onClick={metric.click} style={{...plainButton,color:metric.color}} title={metric.title}>{content}</button>
            : <span key={metric.icon+metric.label} style={{color:metric.color}} title={metric.title}>{content}</span>;
    })}{balance && <BalanceBadge balance={balance}/>}</>;
}
