import {PrivateText} from '../common/privateText';
import {renderEditorOutlet} from './BudgetEditor';
import {BudgetIcon} from './BudgetIcon';
import {gaugeWidths} from './envelopeTotals';
import {useState,type CSSProperties} from 'react';
import {CommittedInput} from '../CommittedInput';
import type {Envelope,budgetRender} from './render';

type T=(key:string,params?:Record<string,string|number>)=>string;
type Money=(n:number)=>string;
type Gauge=ReturnType<typeof budgetRender._envGauge>;

interface Account {id:number;name:string;color?:string|null;type?:string;is_main?:boolean;is_closed?:boolean}
export interface AllocationInput {amount:number;note:string|null;account_id:number|null}
interface AllocationProps {accounts:Account[];hosted:Record<string,number>;inline?:boolean;submit(sign:1|-1,input:AllocationInput):Promise<boolean>|void;close?():void;t:T;money:Money}
export type InlineAllocationProps=Omit<AllocationProps,'inline'|'close'>;
export function AllocationForm({accounts,hosted,inline,submit,close,t,money}:AllocationProps) {
    const [amount,setAmount]=useState('');
    const [account,setAccount]=useState('');
    const [note,setNote]=useState('');
    const [pending,setPending]=useState(false);
    async function save(sign:1|-1) {
        const value=Number(amount);
        if (pending || !Number.isFinite(value) || value<=0) return;
        setPending(true);
        try {
            if (await submit(sign,{amount:value,note:note || null,account_id:account ? Number(account) : null})) {
                close?.();
                setAmount('');
                setAccount('');
                setNote('');
            }
        } finally { setPending(false); }
    }
    const active=accounts.filter(a=>!a.is_closed);
    const main=active.find(a=>a.type==='Compte courant' || a.is_main) || active[0];
    const mainLabel=main ? main.name+' ('+t('budget_main_account_tag')+')' : t('budget_alloc_default_account');
    const option=(label:string,n:number)=>'🏦 '+label+' · '+money(n)+' '+t('budget_hosted_suffix');
    const fields=<><input type="number" id={inline ? 'allocAmount' : 'detailAllocAmount'} className="inline-input" placeholder={t('budget_savings_add_placeholder')} step="0.01" value={amount} disabled={pending} autoFocus={inline} onChange={e=>setAmount(e.target.value)}
        style={inline ? {width:110,fontSize:12,padding:'6px 10px',borderRadius:6} : undefined}/>
        <select id={inline ? 'allocAccountId' : 'detailAllocAccountId'} className="inline-input" value={account} disabled={pending} onChange={e=>setAccount(e.target.value)} title={t('budget_alloc_select_tooltip')} style={{fontSize:12,padding:'6px 10px',borderRadius:6,minWidth:200,maxWidth:260}}>
            <option value="">{option(mainLabel,(hosted.main || 0)+(main ? hosted[main.id] || 0 : 0))}</option>
            {active.filter(a=>a!==main).map(a=><option key={a.id} value={a.id}>{option(a.name,hosted[a.id] || 0)}</option>)}</select>
        <input type="text" id={inline ? 'allocNote' : 'detailAllocNote'} className={'inline-input'+(inline ? '' : ' bv-detail-alloc-note')} value={note} disabled={pending} onChange={e=>setNote(e.target.value)} placeholder={t('budget_savings_note_placeholder')}
            style={inline ? {flex:1,minWidth:140,fontSize:12,padding:'6px 10px',borderRadius:6} : undefined}/></>;
    const buttons=<>{([1,-1] as const).map(sign=><button key={sign} type="button" className={'btn '+(sign===1 ? 'btn-primary' : 'btn-secondary')+(inline ? '' : ' bv-btn-compact')}
        style={inline ? {padding:'6px 14px',fontSize:12} : undefined} disabled={pending} onClick={()=>void save(sign)}>{inline && (sign===1 ? '↑ ' : '↓ ')}{t(sign===1 ? 'budget_savings_deposit' : 'budget_savings_withdrawal')}</button>)}
        {close && <button type="button" className="btn btn-secondary" style={{padding:'6px 10px',fontSize:12}} aria-label={t('btn_close')} onClick={close}>✕</button>}</>;
    if(!inline) return <div className="bv-detail-alloc">{fields}<div className="bv-detail-alloc-actions">{buttons}</div></div>;
    return <div id="allocationInlineForm" style={{display:'flex',flexDirection:'column',gap:10,padding:12,marginTop:8,background:'var(--bg-surface)',border:'1px solid color-mix(in srgb, var(--warning) 30%, transparent)',borderRadius:8}}
        onClick={e=>e.stopPropagation()}><div style={{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'}}>{fields}</div><div style={{display:'flex',gap:8,justifyContent:'flex-end',alignItems:'center'}}>{buttons}</div></div>;
}

interface SavingsProps extends AllocationProps {balance:number;effective:number;goal:number;funded:number;withdrawn:number}
export function SavingsDetail(props:SavingsProps) {
    const {balance,effective,goal,funded,withdrawn,t,money}=props;
    const reached=goal>0 && balance>=goal;
    const title=t('budget_savings_goal');
    return <><div className={'bv-detail-summary '+(reached ? 'bv-tone-near' : 'bv-tone-ok')}>
        <div className="bv-detail-top"><span className="bv-detail-period">{title.charAt(0).toUpperCase()+title.slice(1)}</span>
            <span className="bv-env-figures privacy-blur"><strong>{money(effective)}</strong><span> / {money(goal)}</span></span></div>
        <div className="bv-env-bar"><span className="bv-env-fill" style={{width:(goal>0 ? Math.min(effective/goal*100,100) : 0)+'%'}}/></div>
        <div className="bv-env-foot"><span className="bv-env-meta privacy-blur">{money(funded)} {t('budget_savings_funded')}{withdrawn>0 && ' · '+money(withdrawn)+' '+t('budget_savings_withdrawn')}</span>
            <span className="bv-env-status privacy-blur">{reached ? t('budget_savings_goal_reached') : money(Math.max(goal-balance,0))+' '+t('budget_savings_remaining')}</span></div>
    </div><AllocationForm {...props}/></>;
}

interface SpendingProps {budget:Envelope;gauge:Gauge;period:string;pinned:boolean;raise?:number;update(value:string|number):void;pin():void;lock():void;t:T;money:Money}
export function SpendingDetail({budget,gauge:g,period,pinned,raise,update,pin,lock,t,money}:SpendingProps) {
    const {fill,preview}=gaugeWidths(g.pct,g.plannedPct);
    return <><div className={'bv-detail-summary bv-tone-'+g.tone}><div className="bv-detail-top"><span className="bv-detail-period">{period}</span>
        <span className="bv-env-figures privacy-blur"><strong>{money(g.spent)}</strong><span> / {money(g.limit)}</span></span></div>
        <div className="bv-env-bar" role="img" aria-label={t('bv_bar_label',{pct:Math.round(g.pct)})}>
            <span className="bv-env-fill" style={{width:fill+'%'}}/>{preview>0 && <span className="bv-env-planned" style={{left:fill+'%',width:preview+'%'}}/>}
            {g.showPace && <span className="bv-env-pace" style={{left:Math.min(g.expected ?? 0,100)+'%'}} title={t('bv_pace_marker',{pct:Math.round(g.expected ?? 0)})}/>}</div>
        <div className="bv-env-foot"><span className="bv-env-meta">{budget.categories?.join(', ') || t('bv_detail_no_cats')}</span><span className="bv-env-status privacy-blur">{g.statusText}</span></div></div>
        <div className="bv-detail-controls"><label className="bv-detail-limit"><span>{t('bv_detail_limit')}</span>
            <CommittedInput type="number" className="inline-input privacy-blur" value={String(budget.budget_amount ?? '')} min={0} step="0.01" onCommit={value=>{update(value);}}/><span aria-hidden="true">€</span></label>
            {raise!==undefined && <button className="btn btn-secondary bv-btn-compact" type="button" title={t('bv_detail_raise_hint')} onClick={()=>update(raise)}><PrivateText text={t('bv_detail_raise',{amount:money(raise)})}/></button>}
            <span className="bv-detail-toggles"><button type="button" className="bv-toggle" aria-pressed={pinned} title={t('bv_pin_hint')} onClick={pin}><BudgetIcon name="pin" size={14}/><span>{t(pinned ? 'bv_pinned_short' : 'bv_pin')}</span></button>
                <button type="button" className="bv-toggle" aria-pressed={!!budget.is_locked} title={t('bv_locked')} onClick={lock}><BudgetIcon name="lock" size={14}/><span>{t(budget.is_locked ? 'bv_locked_short' : 'bv_detail_lock')}</span></button></span></div></>;
}

export interface OperationRow {date:string|null;label:string;amount:number;isIncome:boolean;category?:string;sign?:string;added?:boolean;account?:Account;remove?():void}
interface ListProps {items:OperationRow[];lang:string;money:Money;t:T}
export function Operations({items,lang,money,t}:ListProps) {
    const now=new Date();
    const today=now.toISOString().slice(0,10);
    return <ul className="bv-ops">{items.map((it,i)=>{
        // Sans date : une opération prévue, pas encore placée dans le temps
        const d=new Date(it.date+'T00:00:00'),planned=!it.date || it.date>today;
        const date=it.date ? d.toLocaleDateString(lang,{day:'numeric',month:'short',year:d.getFullYear()===now.getFullYear() ? undefined : 'numeric'}) : '—';
        return <li key={i} className={'bv-op'+(planned ? ' bv-op--planned' : '')+(it.added ? ' bv-op--added' : '')}>
            <span className="bv-op-date">{date}</span><span className="bv-op-desc"><span className="bv-op-label">{it.label}{it.account && <> <span className="bv-env-account" style={{'--acc':it.account.color || 'var(--accent)'} as CSSProperties}>{it.account.name}</span></>}</span>
                {planned && <span className="bv-op-tag">{t('bv_op_planned')}</span>}</span>
            {it.category ? <span className="bv-op-cat">{it.category}</span> : <span/>}
            <span className={'bv-op-amount privacy-blur'+(it.isIncome ? ' bv-op-amount--in' : '')}>{it.isIncome ? '+' : it.sign || ''}{money(Math.abs(it.amount))}</span>
            {it.remove && <button type="button" className="bv-icon-btn bv-icon-btn--danger" aria-label={t('tooltip_delete')} title={t('tooltip_delete')} onClick={e=>{e.stopPropagation();it.remove?.();}}><BudgetIcon name="close" size={14}/></button>}</li>;
    })}</ul>;
}
const labels={t:(key:string,params?:Record<string,string|number>)=>params ? window.i18n.tp(key,params) : window.i18n.t(key),money:(n:number)=>formatCurrency(n)};
export function renderSavings(host:HTMLElement,props:Omit<SavingsProps,'t'|'money'>) {renderEditorOutlet(host,<SavingsDetail {...props} {...labels}/>);}
export function renderSpending(host:HTMLElement,props:Omit<SpendingProps,'t'|'money'>|null) {renderEditorOutlet(host,props && <SpendingDetail {...props} {...labels}/>);}
export function renderDetailMessage(host:HTMLElement,message?:string,error=false) {renderEditorOutlet(host,message ? <p className={error ? 'bv-detail-error' : 'bv-detail-loading'}>{message}</p> : null);}
export function renderOperationList(host:HTMLElement,items:OperationRow[]) {
    renderEditorOutlet(host,items.length ? <><h4 className="bv-ops-title">{labels.t('budget_operations_count',{count:items.length})}</h4>
        <Operations {...labels} lang={window.i18n.currentLang==='en' ? 'en-US' : 'fr-FR'} items={items}/></> : <p className="bv-detail-empty">{labels.t('budget_no_operations')}</p>);
}
export interface Preview {title:string;period?:string;error?:string;empty?:string;help?:string;items?:OperationRow[];count?:string;total?:number;more?:string;legend?:boolean}
export function EnvelopePreview(p:Preview) {
    return <><div className="bv-preview-head"><h4 className="bv-ops-title">{p.title}</h4>{p.period && <span className="bv-preview-period">{p.period}</span>}</div>
        {p.error && <p className="bv-detail-error">{p.error}</p>}{p.empty && <p className="bv-detail-empty">{p.empty}</p>}{p.help && <p className="bv-detail-empty">{p.help}</p>}
        {p.count && <p className="bv-preview-sum"><span>{p.count}</span><strong className="privacy-blur">{labels.money(p.total ?? 0)}</strong></p>}
        {!!p.items?.length && <Operations {...labels} lang={window.i18n.currentLang==='en' ? 'en-US' : 'fr-FR'} items={p.items}/>}
        {p.more && <p className="bv-detail-empty">{p.more}</p>}{p.legend && <p className="bv-preview-legend"><span className="bv-preview-swatch" aria-hidden="true"/>{labels.t('bv_form_preview_added')}</p>}</>;
}
