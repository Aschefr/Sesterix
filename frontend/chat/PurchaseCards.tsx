import {useEffect,useState} from 'react';
import {LineIcon} from '../layout/LineIcon';
import {ChatSpinner} from './ChatSpinner';
import {applyCard,type PurchaseCandidate,type PurchaseCard} from './purchaseCaptures';
import type {Message} from './messageContent';
import purchaseStyles from './purchase.css?inline';

type T=(key:string)=>string;
interface Category {name:string; type?:string; is_closed?:boolean}
const EXPENSE_TYPES=new Set(['expense_fixed','expense_var','expense','Dépenses fixes','Dépenses variables']);
let categoriesRequest:Promise<string[]> | null=null;

/** Catégories de dépenses ouvertes, chargées une fois pour toutes les cartes. */
function expenseCategories():Promise<string[]> {
    categoriesRequest ??= API.get<Category[]>('/api/categories/')
        .then(list=>list.filter(c=>!c.is_closed && EXPENSE_TYPES.has(c.type || '')).map(c=>c.name).sort((a,b)=>a.localeCompare(b)))
        .catch(()=>{categoriesRequest=null;return [];});
    return categoriesRequest;
}
const money=(value:number)=>window.formatCurrency(value);
const day=(iso:string | null)=>iso ? new Date(iso+'T12:00:00').toLocaleDateString(window.i18n.lang || 'fr',{day:'numeric',month:'short'}) : '?';

/** Vignettes des captures envoyées : un clic ouvre l'image. */
export function CaptureThumbs({paths,t}:{paths:string[];t:T}) {
    const [sources,setSources]=useState<Record<string,string>>({});
    useEffect(()=>{
        let current=true;
        Promise.all(paths.map(async path=>[path,await API.withSession(API.fullUrl('/'+path))] as const))
            .then(entries=>{if(current) setSources(Object.fromEntries(entries));});
        return ()=>{current=false;};
    },[paths.join('|')]);
    return <div className="purchase-thumbs">{paths.map(path=><button type="button" key={path} className="purchase-thumb" title={t('capture_view')}
        onClick={()=>API.openFile(path)}>{sources[path] && <img src={sources[path]} alt={t('capture_view')}/>}</button>)}</div>;
}

function Title({card}:{card:PurchaseCard}) {
    const key=card.kind==='parcel' ? 'capture_card_parcel' : card.number ? 'capture_card_order' : 'capture_card_purchase';
    return <b>{window.i18n.tp(key,{date:day(card.kind==='parcel' ? card.date : card.order_date || card.date)})}</b>;
}
const bankLine=(c:PurchaseCandidate)=>[c.description,c.account,window.i18n.tp('capture_paid_on',{date:day(c.date)})].filter(Boolean).join(' · ');

/** Libellé que portera l'opération au clic sur « Appliquer » : celui des articles ou celui d'aujourd'hui, au choix. */
function LabelChoice({card,keep,setKeep,t}:{card:PurchaseCard;keep:boolean;setKeep:(keep:boolean)=>void;t:T}) {
    const current=card.status==='matched' ? card.candidates[0]?.description || '' : '';
    if(current && current===card.new_label) return null;
    const name='purchase-label-'+card.capture+'-'+card.number+'-'+card.amount+'-'+card.date;
    return <fieldset className="purchase-label">
        <legend>{t('capture_label_title')}</legend>
        <label><input type="radio" name={name} checked={!keep} onChange={()=>setKeep(false)}/>
            <span><span className="purchase-label-text">{card.new_label}</span><small>{t('capture_label_items')}</small></span></label>
        <label><input type="radio" name={name} checked={keep} onChange={()=>setKeep(true)}/>
            <span><span className="purchase-label-text">{current || t('capture_label_keep_generic')}</span>
                {current && <small>{t('capture_label_current')}</small>}</span></label>
    </fieldset>;
}

function Card({card,index,msg,t,categories}:{card:PurchaseCard;index:number;msg:Message;t:T;categories:string[]}) {
    const actionId='purchase_'+index;
    // Relue depuis l'historique, une carte appliquée ne dit l'opération choisie que s'il n'y en avait qu'une
    const [applied,setApplied]=useState<number | null>(msg.applied_actions?.includes(actionId) ? (card.candidates.length===1 ? card.candidates[0].id : -1) : null);
    const [category,setCategory]=useState(card.category || '');
    // Lu sans IA, les noms d'articles peuvent être approximatifs : le libellé actuel est gardé par défaut
    const [keepLabel,setKeepLabel]=useState(card.source==='ocr' || !card.new_label);
    const [result,setResult]=useState<{description:string;kept:boolean} | null>(null);
    const [busy,setBusy]=useState<number | null>(null);
    const [error,setError]=useState('');
    const messageId=Number(msg.id);
    async function apply(candidate:PurchaseCandidate) {
        if(busy!==null || !Number.isFinite(messageId)) return;
        setBusy(candidate.id); setError('');
        try {
            const description=await applyCard(messageId,index,candidate.id,category || null,keepLabel);
            msg.applied_actions=[...(msg.applied_actions || []),actionId];
            setResult({description,kept:keepLabel});
            setApplied(candidate.id);
            window.dispatchEvent(new CustomEvent('transactions-changed'));
            window.dispatchEvent(new CustomEvent('stats-changed'));
        } catch(e) {setError(e instanceof Error ? e.message : String(e));}
        finally {setBusy(null);}
    }
    const items=<div className="purchase-items">{card.items.map((item,i)=><div key={i}><span>{item.label}</span>{item.price!=null && <span className="num">{money(item.price)}</span>}</div>)}</div>;
    if(card.status==='incomplete') return <div className="purchase-card warn">
        <div className="purchase-head"><LineIcon name="warning"/><b>{t('capture_incomplete_title')}</b></div>
        <div className="purchase-sub">{window.i18n.tp('capture_incomplete',{sum:money(card.items_sum ?? 0),total:money(card.amount)})}</div></div>;
    const done=applied!==null ? card.candidates.find(c=>c.id===applied) || {id:-1,description:'',amount:card.amount,date:null,account:'',category:''} : null;
    const icon=card.status==='not_found' ? 'clock' : card.status==='ambiguous' && !done ? 'warning' : 'check';
    return <div className={'purchase-card '+(done ? 'done' : card.status)}>
        <div className="purchase-head"><LineIcon name={icon}/><Title card={card}/>
            <span className="purchase-amount num">{card.status==='not_found' ? money(card.amount) : '−'+money(card.amount)}</span></div>
        {card.status==='matched' && !done && <div className="purchase-sub">{bankLine(card.candidates[0])}</div>}
        {card.status==='noted' && <div className="purchase-sub">{window.i18n.tp('capture_noted',{description:card.candidates[0]?.description || '',date:day(card.candidates[0]?.date ?? null)})}</div>}
        {card.status==='not_found' && <div className="purchase-sub">{window.i18n.tp('capture_not_found',{amount:money(card.amount),date:day(card.date)})}</div>}
        {done && <div className="purchase-sub ok"><LineIcon name="check-circle"/> {result
            ? window.i18n.tp(result.kept ? 'capture_applied_kept' : 'capture_applied',{description:result.description})
            : t('capture_applied_generic')}</div>}
        {items}
        {!done && (card.status==='matched' || card.status==='ambiguous') && <>
            {card.new_label ? <LabelChoice card={card} keep={keepLabel} setKeep={setKeepLabel} t={t}/>
                : <div className="purchase-sub">{t('capture_label_none')}</div>}
            {card.status==='ambiguous' && <><div className="purchase-sub">{t('capture_ambiguous')}</div>
                {card.candidates.map(c=><div key={c.id} className="purchase-choice"><span>{bankLine(c)}</span>
                    <button type="button" className="btn btn-secondary" disabled={busy!==null} onClick={()=>apply(c)}>
                        {busy===c.id ? <ChatSpinner size={10}/> : t('capture_this_one')}</button></div>)}</>}
            <div className="purchase-foot">
                <label className="purchase-category"><LineIcon name="tag"/>
                    <select value={category} aria-label={t('capture_category')} onChange={e=>setCategory(e.currentTarget.value)}>
                        <option value="">{window.i18n.tp('capture_category_keep',{name:card.candidates[0]?.category || '—'})}</option>
                        {[...new Set([...(card.category ? [card.category] : []),...categories])].map(name=><option key={name} value={name}>{name}</option>)}
                    </select></label>
                {card.status==='matched' && <button type="button" className="btn btn-primary" disabled={busy!==null} onClick={()=>apply(card.candidates[0])}>
                    {busy!==null ? <ChatSpinner size={10}/> : t('capture_apply')}</button>}
            </div></>}
        {error && <div className="purchase-sub error">{error}</div>}
    </div>;
}

/** Propositions de la réponse : une carte par colis ou par commande. Rien n'est écrit sans « Appliquer ». */
export function PurchaseCards({cards,msg,t}:{cards:PurchaseCard[];msg:Message;t:T}) {
    const [categories,setCategories]=useState<string[]>([]);
    useEffect(()=>{
        let current=true;
        expenseCategories().then(list=>{if(current) setCategories(list);});
        return ()=>{current=false;};
    },[]);
    return <div className="purchase-cards"><style>{purchaseStyles}</style>{cards.map((card,i)=><Card key={i} card={card} index={i} msg={msg} t={t} categories={categories}/>)}</div>;
}
