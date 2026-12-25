import {PrivateText} from '../common/privateText';
import {LineIcon} from '../layout/LineIcon';
import {ChatSpinner} from './ChatSpinner';
import type {CSSProperties} from 'react';

export type EntityKind='budget'|'account'|'category'|'recurrence'|'transaction';
interface AmountRow {description:string;amount:number;is_income?:boolean;date_operation?:string;date?:string}
interface Field {label:string;value:string;weight?:number;color?:string}
export interface PopoverData {
    kind:EntityKind;name:string;tag?:string;date?:string;actions:{label:string;run():void}[];
    fields?:Field[];recent?:AmountRow[];empty?:string;
    budget?:{pct:number;color:string;annual:boolean;future:boolean;historical:boolean;year:number;month:number};
}
const icons={budget:'🏷️',account:'🏦',category:'🛒',recurrence:'🔄',transaction:'💳'};
const tags={budget:['',''],account:['#3b82f6','rgba(59,130,246,0.15)'],category:['var(--warning)','color-mix(in srgb, var(--warning) 15%, transparent)'],
    recurrence:['#a855f7','rgba(168,85,247,0.15)'],transaction:['#06b6d4','rgba(6,182,212,0.15)']};
const muted='var(--text-muted)',main='var(--text-main)';
const badge:CSSProperties={fontSize:10,padding:'2px 6px',borderRadius:4,whiteSpace:'nowrap'};
const ellipsis:CSSProperties={whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'};
type Format=(value:number)=>string;

function SnapshotBadge({data}:{data:PopoverData}) {
    const b=data.budget;
    if(b && !b.historical) return b.annual ? <span style={{...badge,background:'rgba(59,130,246,0.15)',color:'#60a5fa',fontWeight:600}}>Annuel</span> : null;
    if(!b && data.date===undefined) return null;
    return <span title={b?.future ? 'Projection prévisionnelle pour cette période future' : 'Données enregistrées lors de cette réponse'}
        style={{...badge,background:b?.future ? 'rgba(139,92,246,0.18)' : 'rgba(255,255,255,0.08)',color:b?.future ? '#c084fc' : muted,
            fontWeight:b ? 600 : 500,display:'inline-flex',alignItems:'center',gap:3,flexShrink:0,border:b ? '1px solid '+(b.future ? 'rgba(192,132,252,0.3)' : 'transparent') : undefined}}>
        <span>{b?.future ? '🔮' : '📸'}</span><span>{b ? (b.annual ? b.year+' (Annuel)' : b.month+'/'+b.year)+(b.future ? ' (Prévu)' : '') : data.date}</span></span>;
}

function RecentOperations({items,detailed,money,title}:{items:AmountRow[];detailed:boolean;money:Format;title:string}) {
    return <div style={{marginTop:10,borderTop:'1px solid var(--border-color)',paddingTop:8}}>
        <div style={{fontSize:11,fontWeight:600,color:muted,marginBottom:6}}>{title} :</div>
        <div style={{display:'flex',flexDirection:'column',gap:detailed ? 5 : 4}}>{items.map((item,i)=>
            <div key={i} style={{display:'flex',justifyContent:'space-between',alignItems:'center',fontSize:11,padding:detailed ? '2px 0' : undefined}}>
                {detailed ? <div style={{display:'flex',flexDirection:'column',maxWidth:180,overflow:'hidden'}}>
                    <span style={{...ellipsis,fontWeight:500}} title={item.description}><PrivateText text={item.description}/></span><span style={{fontSize:9,color:muted}}>{item.date_operation || item.date}</span></div> :
                    <span style={{...ellipsis,maxWidth:180}} title={item.description}><PrivateText text={item.description}/></span>}
                <span style={{fontWeight:600,color:item.is_income ? 'var(--success)' : 'var(--danger)',whiteSpace:detailed ? 'nowrap' : undefined}}><span className="privacy-blur">{item.is_income ? '+' : '-'}{money(Math.abs(item.amount))}</span></span></div>)}</div></div>;
}

export function EntityPopover({data,close,money,t,runAction=(run)=>run()}:{data:PopoverData;close():void;money:Format;t(key:string):string;runAction?(run:()=>void):void}) {
    const {budget:b,kind,fields,actions}=data;
    const [color,background]=tags[kind];
    return <><div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:10,gap:8}}>
        <div style={{display:'flex',alignItems:'center',gap:6,fontWeight:700,fontSize:13,color:main,minWidth:0,flex:1,overflow:'hidden'}}>
            <span style={{flexShrink:0}}>{icons[kind]}</span><span title={data.name} style={ellipsis}>{data.name}</span></div>
        <div style={{display:'flex',alignItems:'center',gap:6,flexShrink:0}}><SnapshotBadge data={data}/>
            {b ? <span style={{fontSize:11,fontWeight:700,color:b.color,whiteSpace:'nowrap'}}>{b.pct.toFixed(1)}%</span> :
                <span style={{...badge,color,background,fontWeight:600,textTransform:kind==='category' ? undefined : 'uppercase'}}>{data.tag}</span>}
            <button type="button" onClick={close} title={t('btn_close')} style={{background:'transparent',border:'none',color:muted,cursor:'pointer',fontSize:15,padding:'0 4px',lineHeight:1,display:'flex',alignItems:'center'}}>✕</button></div></div>
        {b && <div style={{background:'rgba(128,128,128,0.2)',borderRadius:999,height:8,overflow:'hidden',marginBottom:8}}>
            <div style={{background:b.color,width:Math.min(100,b.pct)+'%',height:'100%',borderRadius:999,transition:'width 0.3s ease'}}/></div>}
        {fields && <div style={b ? {display:'grid',gridTemplateColumns:'1fr 1fr',gap:6,fontSize:11,background:'rgba(0,0,0,0.15)',padding:8,borderRadius:8,marginBottom:8} :
            {display:kind==='account' ? undefined : 'flex',flexDirection:'column',gap:6,background:'rgba(0,0,0,0.15)',padding:10,borderRadius:8,marginBottom:12}}>
            {fields.map((field,i)=><div key={field.label} style={b ? undefined : {display:'flex',justifyContent:'space-between',fontSize:11,marginBottom:kind==='account' && i===0 ? 4 : undefined}}>
                <span style={{color:muted}}>{field.label} :</span>
                <span style={{display:b ? 'block' : undefined,fontWeight:field.weight || 600,color:field.color || main}}><PrivateText text={field.value}/></span></div>)}</div>}
        {!!data.recent?.length && <RecentOperations items={data.recent} detailed={kind==='category'} money={money} title={t('chat_entity_recent_txs')}/>}
        {data.empty && <div style={{fontSize:11,color:muted,margin:'10px 0',fontStyle:'italic'}}>{data.empty}</div>}
        {/* Chaque bouton prend la largeur de son libellé ; trop long, il passe sur deux lignes dans le bouton (chat.css) */}
        <div className="entity-popover-actions" style={{display:'flex',gap:8,marginTop:b || kind==='category' ? 12 : undefined}}>{actions.map((action,i)=>
            <button type="button" key={i} className={'btn btn-'+(i ? 'secondary' : 'primary')} onClick={()=>runAction(action.run)}
                style={{flex:actions.length>1 || kind==='transaction' ? '1 1 auto' : undefined,width:actions.length===1 && kind!=='transaction' ? '100%' : undefined,padding:'6px 8px',fontSize:11,borderRadius:6}}>{action.label}</button>)}</div></>;
}

export function EntityLoading({kind,name,t}:{kind:EntityKind;name:string;t(key:string):string}) {
    return <><div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:10,borderBottom:'1px solid var(--border-color)',paddingBottom:8}}>
        <div style={{...ellipsis,display:'flex',alignItems:'center',gap:6,fontWeight:700,fontSize:13,color:main}}><span>{icons[kind]}</span><span title={name}>{name}</span></div>
        <span style={{...badge,background:'rgba(var(--accent-rgb), 0.15)',color:'var(--accent)',textTransform:'uppercase',fontWeight:600}}>{kind}</span></div>
        <div style={{textAlign:'center',padding:'15px 0',fontSize:12,color:muted}}><ChatSpinner size={14} duration={0.7}/>
            <span style={{marginLeft:6}}>{t('budget_loading')}</span></div></>;
}
export function EntityError({kind,name,t,history}:{kind:EntityKind;name:string;t(key:string):string;history?:()=>void}) {
    return history ? <><div style={{fontWeight:700,fontSize:13,marginBottom:8}}>{icons[kind]} {name}</div>
        <button type="button" className="btn btn-primary" style={{width:'100%',fontSize:11}} onClick={history}><LineIcon name="magnifying-glass"/> {t('chat_entity_filter_ops')}</button></> :
        <div style={{fontSize:12,color:muted,padding:10}}>{icons[kind]} {name}</div>;
}
