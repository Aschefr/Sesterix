import {PrivateText} from '../common/privateText';
import {LineIcon} from '../layout/LineIcon';
import {useBankAction} from './useBankAction';
import type {CSSProperties} from 'react';
import {signedAmount,type PendingOperation} from './pendingSummary';

export interface GhostActions {
    validate(id:string):void; link(id:string):void; edit(id:string):void; dismiss(id:string):void;
}
interface Props {
    operation:PendingOperation; mobile?:boolean; color:string; origin?:{icon:string;tip:string};
    actions:GhostActions; t(key:string):string;
}

const ellipsis:CSSProperties = {overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'};
const cell:CSSProperties = {padding:'8px 10px',fontSize:12};
const align:CSSProperties = {display:'flex',alignItems:'center'};

function GhostActionsRow({operation,mobile,actions,t,busy}:Props & {busy:boolean}) {
    const id = operation.csv_id;
    const call = (action:(id:string)=>void) => {if(id !== undefined) action(id);};
    const base:CSSProperties = {fontSize:12,borderRadius:6,height:mobile ? 32 : 26,display:'inline-flex',alignItems:'center',justifyContent:'center',gap:mobile ? 4 : 3};
    const secondary = mobile ? {...base,padding:'6px 10px'} : undefined;
    return <div style={mobile ? {...align,gap:6,marginTop:4,paddingTop:6,borderTop:'1px dashed var(--border-color)'} : {display:'inline-flex',alignItems:'center',gap:4,justifyContent:'flex-end'}}>
        <button disabled={busy} className="btn btn-primary" onClick={()=>call(actions.validate)} title={mobile ? undefined : t('ghost_validate_single')}
            style={{...base,padding:mobile ? '6px 8px' : '0 8px',flex:mobile ? 1 : undefined,fontWeight:700,whiteSpace:'nowrap'}}><LineIcon name="check"/> {t('ghost_validate_single')}</button>
        <button disabled={busy} className={mobile ? 'btn btn-secondary' : 'btn-action-icon'} style={secondary} onClick={()=>call(actions.link)} title={t('ghost_link_single')}><LineIcon name="link"/>{mobile && ' '+t('ghost_link_single_short')}</button>
        <button disabled={busy} className={mobile ? 'btn btn-secondary' : 'btn-action-icon'} style={secondary} onClick={()=>call(actions.edit)} title={t('ghost_edit_single')}><LineIcon name="pencil-simple"/></button>
        <button disabled={busy} className={mobile ? 'btn btn-secondary' : 'btn-action-del'} style={mobile ? {...secondary,color:'var(--text-muted)'} : undefined} onClick={()=>call(actions.dismiss)} title={t('ghost_dismiss_single')}>✕</button>
    </div>;
}

export function GhostOperation(props:Props) {
    const {operation:g,mobile,color,origin,t}=props;
    const mutation=useBankAction('ghost-row:'+g.csv_id);
    const actionProps={...props,busy:mutation.pending,actions:{...props.actions,
        validate:(id:string)=>mutation.run(()=>props.actions.validate(id)),
        dismiss:(id:string)=>mutation.run(()=>props.actions.dismiss(id)),
    }};
    const activity:CSSProperties=mutation.pending?{opacity:0.15,transform:'translateX(-10px)',pointerEvents:'none',transition:'opacity 0.2s, transform 0.2s'}:{};
    const raw=signedAmount(g);
    const amount=(raw>=0 ? '+ ' : '- ')+Math.abs(parseFloat(String(g.amount)) || raw || 0).toFixed(2)+' €';
    const amountColor=raw>=0 ? 'var(--accent-success, #10b981)' : 'var(--text-main, #f87171)';
    const date=g.date_operation?.slice(0,10);
    const borderLeft=g._resolves_diff ? '3px solid var(--success)' : '3px dashed var(--warning)';
    const badge:CSSProperties={fontWeight:700,padding:'2px 6px',borderRadius:4,fontSize:12,whiteSpace:mobile ? undefined : 'nowrap'};
    const badges=<>
        <span className="badge ghost-badge" style={{...badge,background:'color-mix(in srgb, var(--warning) 15%, transparent)',color:'var(--warning)'}}> {t('ghost_badge')}</span>
        {g.is_coming && <span className="badge coming-badge" style={{...badge,marginLeft:mobile ? 4 : undefined,background:'rgba(var(--accent-rgb), 0.15)',color:'var(--accent)'}} title={t('bank_sync_coming_tooltip')}><LineIcon name="hourglass"/> {t('bank_sync_coming_badge')}</span>}
        {g._resolves_diff && <span className="badge resolves-badge" style={{...badge,marginLeft:mobile ? 4 : undefined,background:'color-mix(in srgb, var(--success) 15%, transparent)',color:'var(--success)',border:'1px solid color-mix(in srgb, var(--success) 35%, transparent)'}} title={t('bank_sync_resolves_diff_tooltip')}><LineIcon name="target"/> {t('bank_sync_resolves_diff')}</span>}
    </>;
    const description=<>
        <div style={{...align,gap:mobile ? 4 : 6,minWidth:mobile ? undefined : 0}}>
            <span style={mobile ? undefined : {...ellipsis,fontWeight:600}} title={mobile ? undefined : g.description}><PrivateText text={g.description}/></span>
            {origin && <span className="smart-origin-icon" title={origin.tip} style={{cursor:'help',fontSize:12,marginLeft:2}}>{origin.icon}</span>}
        </div>
        {g.raw_description && g.raw_description!==g.description && <div style={{fontSize:12,color:'var(--text-muted)',fontStyle:'italic',fontWeight:'normal',marginTop:2,opacity:0.85,...(!mobile && ellipsis)}}><LineIcon name="bank"/> {g.raw_description}</div>}
    </>;
    const account=g.account_name && <span className="account-badge" title={mobile ? undefined : g.account_name} style={{borderColor:color+'40',background:color+'18',color,...(!mobile && {...ellipsis,maxWidth:'100%',display:'inline-flex',alignItems:'center',gap:5})}}>
        <span className="acc-badge-dot" style={{background:color,flexShrink:mobile ? undefined : 0}}/>{mobile ? g.account_name : <span style={ellipsis}>{g.account_name}</span>}
    </span>;
    const category=g.category ? <span title={mobile ? undefined : g.category} style={{background:'rgba(var(--accent-rgb), 0.12)',color:'var(--accent, var(--accent))',padding:mobile ? '1px 6px' : '2px 6px',borderRadius:4,fontSize:12,fontWeight:600,...(!mobile && {...ellipsis,display:'inline-block',maxWidth:'100%'})}}><LineIcon name="tag"/> {g.category}</span>
        : <span style={{color:'var(--text-muted)',fontSize:12,fontStyle:'italic'}}>{t('no_category')}</span>;
    if(mobile) return <div id={'ghostCard_'+g.csv_id} aria-busy={mutation.pending || undefined} className="ghost-mobile-card" style={{background:'var(--bg-surface)',border:'1px solid var(--border-color)',borderLeft,borderRadius:10,padding:'10px 12px',display:'flex',flexDirection:'column',gap:6,boxShadow:'var(--shadow-sm)',...activity}}>
        <div style={{...align,justifyContent:'space-between'}}><div style={{...align,gap:6}}>{badges}<span style={{fontSize:12,color:'var(--text-muted)'}}>{date}</span></div>
            <span style={{fontSize:13,fontWeight:800,color:amountColor}}><span className="privacy-blur">{amount}</span></span></div>
        <div style={{fontSize:13,fontWeight:600,color:'var(--text-main)',lineHeight:1.3}}>{description}</div>
        <div style={{...align,gap:6,flexWrap:'wrap',fontSize:12}}>{account}{category}</div><GhostActionsRow {...actionProps}/>
    </div>;
    return <tr id={'ghostRow_'+g.csv_id} aria-busy={mutation.pending || undefined} className="ghost-row" style={{background:g._resolves_diff ? 'color-mix(in srgb, var(--success) 5%, transparent)' : 'color-mix(in srgb, var(--warning) 4%, transparent)',borderLeft,transition:'background 0.15s ease',...activity}}>
        <td className="ghost-col-status" style={cell}><div style={{...align,gap:4,flexWrap:'wrap'}}>{badges}</div></td>
        <td className="ghost-col-date" style={{...cell,whiteSpace:'nowrap',color:'var(--text-muted)'}}>{date}</td>
        <td className="ghost-col-desc" style={{...cell,fontWeight:600,color:'var(--text-main)',overflow:'hidden'}}>{description}</td>
        <td className="ghost-col-account" style={{...cell,overflow:'hidden'}}>{account}</td>
        <td className="ghost-col-category" style={{...cell,overflow:'hidden'}}>{category}</td>
        <td className="ghost-col-amount" style={{...cell,fontWeight:700,textAlign:'right',color:amountColor,whiteSpace:'nowrap'}}>{amount}</td>
        <td className="ghost-col-actions" style={{padding:'8px 10px',textAlign:'right',whiteSpace:'nowrap'}}><GhostActionsRow {...actionProps}/></td>
    </tr>;
}
