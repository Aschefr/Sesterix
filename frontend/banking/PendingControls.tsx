import {PrivateText} from '../common/privateText';
import {IconText} from '../layout/IconText';
import {LineIcon} from '../layout/LineIcon';
import type {CSSProperties,ReactNode} from 'react';
import {createRef,useImperativeHandle,useState} from 'react';
import {BankLoading,useBankAction} from './useBankAction';
import type {PendingOperation} from './pendingSummary';

import { colon } from '../locale/punctuation';
interface Props {
    confirmed:number; coming?:number; fresh:number; reviewVisible:boolean;
    confirmedItems:PendingOperation[]; freshItems:PendingOperation[];
    reconcile():void; commit():void; review(trigger:HTMLButtonElement):void; purge?():void;
    t(key:string):string;
    disclosure?:{collapsed:boolean; difference?:string; toggle():void};
}

function OperationsTooltip({title,items,t,children}:{title:string;items:PendingOperation[];t:Props['t'];children:ReactNode}) {
    const [hover,setHover]=useState(false),[focus,setFocus]=useState(false);
    const visible=hover || focus;
    return <div className="overview-bulk-wrapper" style={visible?{zIndex:150}:undefined}
        onPointerEnter={()=>setHover(true)} onPointerLeave={()=>setHover(false)}
        onFocus={()=>setFocus(true)} onBlur={()=>setFocus(false)}>
        {children}<TooltipRows title={title} items={items} t={t} visible={visible}/>
    </div>;
}
function TooltipRows({title,items,t,visible}:{title:string;items:PendingOperation[];t:Props['t'];visible:boolean}) {
    if (!items.length) return null;
    return <div className="overview-bulk-tooltip" role="tooltip" style={{display:visible?'block':'none'}}>
        <div className="overview-tt-title">{title} ({items.length}) :</div>
        <div className="overview-tt-list">{items.slice(0,15).map((item,i)=>{
            const amount = parseFloat(String(item.raw_amount ?? item.amount)) || 0;
            const income = item.type === 'income' || (item.type !== 'expense' && amount >= 0);
            const date = item.date_operation;
            return <div key={i} className="overview-tt-item">
                <span className="overview-tt-date">{date ? (typeof formatDate==='function' ? formatDate(date) : date.slice(0,10)) : '—'}</span>
                <span className="overview-tt-acc" title={item.account_name || '—'}>{item.account_name || '—'}</span>
                <span className="overview-tt-desc" title={item.description || '—'}><PrivateText text={item.description || '—'}/></span>
                <span className="overview-tt-amt" style={{color:income ? 'var(--success)' : 'var(--danger)'}}>{typeof formatCurrency==='function' ? formatCurrency(Math.abs(amount)) : Math.abs(amount).toFixed(2)+' €'}</span>
            </div>;
        })}{items.length>15 && <div className="overview-tt-more">+ {items.length-15} {t('overview_more_unreconciled_ops')}...</div>}</div>
    </div>;
}

const flex = {display:'flex',alignItems:'center',flexWrap:'wrap'} as const;
function Counts({confirmed,coming=0,fresh,disclosure,t}:Props) {
    return <>{confirmed>0 && <><strong style={{color:'var(--success)'}}>{confirmed}</strong> {t('bank_sync_ready_to_reconcile')}</>}
        {confirmed>0 && coming>0 && ' • '}
        {coming>0 && <span style={{color:'var(--accent)',fontWeight:600}}><LineIcon name="hourglass"/> <strong>{coming}</strong> {t('bank_sync_coming_in_banner')}</span>}
        {(confirmed>0 || coming>0) && fresh>0 && ' • '}
        {fresh>0 && <><strong>{fresh}</strong> {t('bank_sync_pending_new')}</>}
        {disclosure?.difference && <>{(confirmed>0 || fresh>0) && ' • '}<LineIcon name="warning"/> {t('bank_sync_balance_diff')}{colon()}<span className="privacy-blur">{disclosure.difference}</span></>}
    </>;
}

export function PendingControls(props:Props) {
    const {confirmed,fresh,disclosure,t} = props;
    const review=useBankAction('pending-review'),bulk=useBankAction('pending-bulk');
    const button:CSSProperties = {fontSize:12,padding:'5px 12px',borderRadius:6,fontWeight:600,height:disclosure ? 30 : 28,display:'inline-flex',alignItems:'center',gap:4};
    const actions = <div className={disclosure ? 'ghost-box-header-btn-wrap' : undefined} style={{...flex,gap:8}}>
        {confirmed>0 && <OperationsTooltip title={t('bank_btn_reconcile_confirmed_tooltip')} items={props.confirmedItems} t={t}>
            <button className="btn btn-primary" style={{...button,fontWeight:disclosure ? 700 : 600}} disabled={bulk.pending} onClick={()=>void bulk.run(props.reconcile)}><span><LineIcon name="lightning"/></span> <span>{t('bank_btn_reconcile_confirmed')} ({confirmed})</span></button>
        </OperationsTooltip>}
        {fresh>0 && <OperationsTooltip title={t('ghost_commit_all_tooltip')} items={props.freshItems} t={t}>
            <button className={'btn '+(confirmed>0 ? 'btn-secondary' : 'btn-primary')+(disclosure ? ' ghost-box-header-btn' : '')}
                style={{...button,...(disclosure && {padding:'5px 14px',gap:6})}} disabled={bulk.pending} onClick={()=>void bulk.run(props.commit)}><span><LineIcon name="tray"/></span> <span>{t('ghost_commit_all')} ({fresh})</span></button>
        </OperationsTooltip>}
        {props.reviewVisible && <button className="btn btn-secondary" style={button} title={disclosure && t('bank_sync_pending_review_tooltip')}
            disabled={review.pending} onClick={e=>{const anchor=e.currentTarget;void review.run(()=>props.review(anchor));}}>{review.pending?<BankLoading label={t('loading')}/>:<><span><LineIcon name="clipboard-text"/></span> <span>{t('bank_sync_pending_review_btn')}</span></>}</button>}
        {props.purge && <button className="btn btn-secondary" style={{...button,padding:'4px 8px',fontWeight:undefined,opacity:0.6,color:'var(--text-muted)'}}
            disabled={bulk.pending} onClick={()=>{if(props.purge)void bulk.run(props.purge);}} title={t('bank_sync_purge_tooltip')}><span><LineIcon name="trash"/></span> <span>{t('bank_sync_purge_btn')}</span></button>}
    </div>;
    const row:CSSProperties = {...flex,justifyContent:'space-between',gap:10};
    if (disclosure) return <div style={{...row,cursor:'pointer',userSelect:'none'}} onClick={e=>{if(e.target===e.currentTarget) disclosure.toggle();}}>
        <button type="button" aria-expanded={!disclosure.collapsed} aria-controls="ghostBoxContent" onClick={disclosure.toggle}
            style={{...flex,gap:8,background:'transparent',border:0,padding:0,textAlign:'left',font:'inherit',cursor:'pointer'}}>
            <span style={{fontSize:14,color:'var(--text-muted)'}}><IconText text={disclosure.collapsed ? '▶' : '▼'}/></span>
            <span style={{fontSize:18}}><IconText text={fresh ? '👻' : '📥'}/></span>
            <span style={{fontSize:13,fontWeight:700,color:'var(--text-main)'}}>{t(fresh ? 'ghost_box_title' : 'bank_sync_pending_box_title')}</span>
            {fresh>0 && <span className="badge" style={{background:'color-mix(in srgb, var(--warning) 20%, transparent)',color:'var(--warning)',fontWeight:700,fontSize:12,padding:'2px 8px',borderRadius:10}}>{fresh}</span>}
            {disclosure.collapsed && <span style={{fontSize:12,color:'var(--text-muted)',marginLeft:4}}><Counts {...props}/></span>}
        </button>{actions}
    </div>;
    return <div style={{...row,background:'rgba(var(--accent-rgb),  0.08)',border:'1px solid rgba(var(--accent-rgb),  0.25)',borderRadius:8,padding:'10px 16px'}}>
        <div style={{display:'flex',alignItems:'center',gap:10}}><span style={{fontSize:20}}><LineIcon name="tray"/></span>
            <div><span style={{fontSize:13,fontWeight:700,color:'var(--text-main)',marginRight:6}}>{t('bank_sync_pending_box_title')} :</span>{' '}
                <span style={{fontSize:12,color:'var(--text-muted)'}}><Counts {...props}/></span></div>
        </div>{actions}
    </div>;
}

export type BankPendingProps=Omit<Props,'t'>;
export const bankPending=createRef<{update(next:BankPendingProps|null):void}>();

export function BankPendingControls({t,compact}:{t:Props['t'];compact?:boolean}) {
    const [data,setData]=useState<BankPendingProps|null>(null);
    useImperativeHandle(bankPending,()=>({update:setData}),[]);
    return <div id="bankPendingSyncBox" style={{display:data?'block':'none',marginBottom:compact?undefined:14}}>
        {data && <PendingControls {...data} t={t}/>}
    </div>;
}
