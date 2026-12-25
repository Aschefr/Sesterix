import {LineIcon} from '../layout/LineIcon';
import type {ComponentProps,CSSProperties} from 'react';
import {useState} from 'react';
import {BankLoading,useBankAction} from './useBankAction';
import {GhostOperation,type GhostActions} from './GhostOperation';
import {PendingControls} from './PendingControls';

import { colon } from '../locale/punctuation';
export interface PendingBalance {
    name:string; color:string; bankBal:number; localBal:number; delta:number;
    isSynced:boolean; isResolvedBySync:boolean; isExplainedByComing:boolean; accComingCount?:number;
    review(trigger:HTMLElement):void; adjust():void;
}
type Header = ComponentProps<typeof PendingControls>;
interface Props {
    header:Omit<Header,'t'>; balances:PendingBalance[];
    rows:Pick<ComponentProps<typeof GhostOperation>,'operation'|'color'|'origin'>[];
    actions:GhostActions; t:Header['t']; tp(key:string,params:Record<string,number>):string;
}

const align = {display:'flex',alignItems:'center',flexWrap:'wrap'} as const;

function BalanceStatus({balance:b,t,tp}:{balance:PendingBalance;t:Props['t'];tp:Props['tp']}) {
    const review=useBankAction('pending-review');
    const base:CSSProperties={fontWeight:600,padding:'0 10px',height:26,borderRadius:6,fontSize:12,display:'inline-flex',alignItems:'center',gap:5,boxSizing:'border-box'};
    if(b.isSynced) return <span className="badge" style={{...base,background:'color-mix(in srgb, var(--success) 10%, transparent)',color:'var(--success)',border:'1px solid color-mix(in srgb, var(--success) 30%, transparent)',gap:4}}
        title={t('bank_sync_balance_tooltip_synced')}>✓ {t('bank_sync_balance_synced')}</span>;
    if(b.isResolvedBySync) return <button className="badge" style={{...base,background:'rgba(var(--accent-rgb), 0.12)',color:'var(--accent)',border:'1px solid rgba(var(--accent-rgb), 0.35)',cursor:'pointer'}}
        title={t('bank_sync_delta_resolved_by_sync_tip')} disabled={review.pending} onClick={e=>{const anchor=e.currentTarget;void review.run(()=>b.review(anchor));}}>{review.pending?<BankLoading label={t('loading')}/>:<><LineIcon name="lightbulb"/> {t('bank_sync_balance_will_sync')}</>}</button>;
    if(b.isExplainedByComing) return <span className="badge" style={{...base,background:'color-mix(in srgb, var(--warning) 12%, transparent)',color:'#d97706',border:'1px solid color-mix(in srgb, var(--warning) 35%, transparent)'}}
        title={tp('bank_sync_delta_explained_by_coming',{count:b.accComingCount ?? 0})}><LineIcon name="hourglass"/> {t('bank_sync_balance_explained_coming')}</span>;
    return <button type="button" className="badge" onClick={b.adjust} title={t('bank_sync_balance_adjust_tooltip')}
        style={{...base,background:'color-mix(in srgb, var(--danger) 12%, transparent)',color:'var(--danger)',border:'1px solid color-mix(in srgb, var(--danger) 35%, transparent)',fontWeight:700,gap:6,cursor:'pointer',transition:'all 0.15s ease'}}>
        <span><LineIcon name="warning"/> {t('bank_sync_balance_diff')}{colon()}<span className="privacy-blur">{b.delta>0 ? '+' : ''}{b.delta.toFixed(2)} €</span></span>
        <span style={{background:'color-mix(in srgb, var(--danger) 20%, transparent)',padding:'2px 6px',borderRadius:4,fontSize:12}}>{t('bank_sync_balance_adjust_btn')}</span>
    </button>;
}

const columns = [
    ['status','th_status',140],['date','th_date',95],['desc','col_description',undefined],
    ['account','th_account',130],['category','col_category',130],['amount','col_amount',100],['actions','th_actions',165],
] as const;

export function PendingOperations({header,balances,rows,actions,t,tp}:Props) {
    const hasRows=rows.length>0;
    const operations=(mobile:boolean)=>rows.map((row,i)=><GhostOperation key={row.operation.csv_id ?? i} {...row} actions={actions} mobile={mobile} t={t}/>);
    return <div className="ghost-rows-container" style={{background:hasRows ? 'color-mix(in srgb, var(--warning) 6%, transparent)' : 'rgba(var(--accent-rgb), 0.06)',
        border:hasRows ? '1px dashed color-mix(in srgb, var(--warning) 35%, transparent)' : '1px solid rgba(var(--accent-rgb), 0.25)',borderRadius:8,padding:'12px 14px',marginBottom:4}}>
        <PendingControls {...header} t={t}/>
        <div id="ghostBoxContent" style={header.disclosure?.collapsed ? {display:'none'} : {marginTop:10,maxHeight:'min(45vh, 400px)',overflowY:'auto',overflowX:'hidden',paddingRight:4}}>
            {balances.map((b,i)=><div key={i} className="ghost-balance-bar" style={{...align,background:'var(--bg-card)',border:'1px solid var(--border-color)',borderRadius:8,padding:'6px 12px',marginBottom:10,justifyContent:'space-between',gap:8,fontSize:12}}>
                <div style={{...align,gap:10}}>
                    {b.name && <span style={{display:'inline-flex',alignItems:'center',gap:6}}><span style={{display:'inline-block',width:7,height:7,borderRadius:'50%',background:b.color,flexShrink:0}}/><strong style={{color:'var(--text-main)',fontWeight:700}}>{b.name} :</strong></span>}
                    <span><LineIcon name="bank"/> {t('bank_sync_balance_bank')}{colon()}<strong style={{color:'var(--text-main)'}}><span className="privacy-blur">{b.bankBal.toFixed(2)} €</span></strong></span>
                    <span style={{color:'var(--text-muted)',opacity:0.5}}>•</span>
                    <span>💻 {t('bank_sync_balance_local')}{colon()}<strong style={{color:'var(--text-main)'}}><span className="privacy-blur">{b.localBal.toFixed(2)} €</span></strong></span>
                </div><div><BalanceStatus balance={b} t={t} tp={tp}/></div>
            </div>)}
            {!hasRows && header.confirmed>0 && <div style={{...align,padding:'10px 14px',background:'color-mix(in srgb, var(--success) 8%, transparent)',border:'1px solid color-mix(in srgb, var(--success) 25%, transparent)',borderRadius:8,fontSize:12.5,color:'var(--text-main)',justifyContent:'space-between',gap:10}}>
                <div style={{display:'flex',alignItems:'center',gap:8}}><span><LineIcon name="sparkle"/></span><span><strong>{header.confirmed}</strong> {t('bank_pending_confirmed_detail')} <strong>{t('bank_pending_reconcile_short')} ({header.confirmed})</strong> {t('bank_pending_finalize_detail')}</span></div>
            </div>}
            {hasRows && <><div className="ghost-desktop-table-wrapper"><table style={{width:'100%',borderCollapse:'collapse',fontSize:12}}>
                <thead><tr style={{borderBottom:'1px solid color-mix(in srgb, var(--warning) 20%, transparent)',textAlign:'left',color:'var(--text-muted)',fontSize:12}}>
                    {columns.map(([name,key,width])=><th key={name} className={'ghost-col-'+name} style={{padding:'6px 10px',width,textAlign:name==='amount'||name==='actions' ? 'right' : undefined}}>{t(key)}</th>)}
                </tr></thead><tbody>{operations(false)}</tbody>
            </table></div><div className="ghost-mobile-cards-wrapper">{operations(true)}</div></>}
        </div>
    </div>;
}

export interface JournalPending extends Omit<Props,'t'|'tp'|'header'> {
    header:Omit<Props['header'],'disclosure'>;
    difference?:string;
    generation?:number;
}

export function JournalPendingOperations({pending,t}:{pending:JournalPending;t:Header['t']}) {
    const [manualCollapse,setManualCollapse]=useState<boolean>();
    const collapsed=manualCollapse ?? (!pending.rows.length && pending.header.confirmed===0);
    return <PendingOperations {...pending} t={t} tp={(key,params)=>window.i18n.tp(key,params)}
        header={{...pending.header,disclosure:{collapsed,difference:pending.difference,toggle:()=>setManualCollapse(!collapsed)}}}/>;
}
