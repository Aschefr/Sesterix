import {PrivateText} from '../common/privateText';
import {IconText} from '../layout/IconText';
import {LineIcon} from '../layout/LineIcon';
import {useState} from 'react';
import type {PendingOperation} from './pendingSummary';

export interface LinkTarget extends PendingOperation {
    id:number; amount:number; description:string; reconciliation_date?:string;
    from_account_id?:number; to_account_id?:number;
}

interface Props {
    transactions: LinkTarget[];
    accounts: {id:number; name:string; color?:string | null}[];
    selectedId?: number;
    select(id:number):void;
    t(key:string):string;
}

export function LinkTargets({transactions, accounts, selectedId, select, t}:Props) {
    const [hovered,setHovered]=useState<number|null>(null);
    if (!transactions.length) return <ListMessage message={t('ghost_link_no_results')} empty/>;
    return transactions.map(tx => {
        const selected = selectedId === tx.id;
        const account = accounts.find(a => a.id === (tx.from_account_id || tx.to_account_id));
        const color = account?.color || '#3366ff';
        const reconciled = Boolean(tx.reconciliation_date);
        return <button type="button" key={tx.id} aria-pressed={selected} data-selected={selected || undefined}
            onClick={() => select(tx.id)}
            onMouseEnter={() => setHovered(tx.id)} onMouseLeave={() => setHovered(null)}
            style={{font:'inherit', textAlign:'left',background:selected ? 'rgba(var(--accent-rgb),  0.18)' : 'var(--bg-surface, var(--bg-base))',
                border:'1px solid',borderColor:selected || hovered===tx.id ? 'var(--accent, var(--accent))' : 'var(--border-color)',borderRadius:8,padding:'8px 12px',
                cursor:'pointer',display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,transition:'all 0.15s ease'}}>
            <span style={{display:'flex',flexDirection:'column',gap:2,overflow:'hidden',flex:1}}>
                <span style={{display:'flex',alignItems:'center',gap:6,flexWrap:'wrap'}}>
                    <span style={{fontWeight:700,fontSize:12.5,color:'var(--text-main)',whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}><PrivateText text={tx.description}/></span>
                    <span style={{fontSize:12,background:reconciled ? 'color-mix(in srgb, var(--success) 15%, transparent)' : 'color-mix(in srgb, var(--danger) 15%, transparent)',color:reconciled ? 'var(--success)' : 'var(--danger)',padding:'1px 5px',borderRadius:4,fontWeight:700}}>
                        <IconText text={reconciled ? '🟢 ' + t('ghost_link_status_reconciled') : '⚪ ' + t('ghost_link_status_unreconciled')}/>
                    </span>
                    {account && <span className="account-badge" style={{borderColor:color+'40',background:color+'18',color,fontSize:12,padding:'1px 6px',height:20}}>
                        <span className="acc-badge-dot" style={{background:color,width:5,height:5}}/>{account.name}
                    </span>}
                </span>
                {tx.raw_description && tx.raw_description !== tx.description && <span style={{fontSize:12,color:'var(--text-muted)',fontStyle:'italic',marginTop:2,opacity:0.85}}><LineIcon name="bank"/> {tx.raw_description}</span>}
                <span style={{fontSize:12,color:'var(--text-muted)',display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'}}>
                    <span><LineIcon name="calendar-blank"/> {tx.date_operation?.slice(0,10)}</span>{tx.category && <span>• <LineIcon name="tag"/> {tx.category}</span>}
                </span>
            </span>
            <span style={{fontWeight:800,fontSize:13,color:'var(--text-main)',whiteSpace:'nowrap'}}><span className="privacy-blur">{(tx.amount || 0).toFixed(2)} €</span></span>
        </button>;
    });
}

export function ListMessage({message,error,empty}:{message:string;error?:boolean;empty?:boolean}) {
    return <div role="status" style={{padding:empty ? 14 : 12,textAlign:'center',color:error ? 'var(--danger)' : 'var(--text-muted)',fontSize:12}}>{message}</div>;
}
