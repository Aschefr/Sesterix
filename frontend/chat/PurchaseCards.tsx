import {PrivateText} from '../common/privateText';
import {useEffect,useState} from 'react';
import {LineIcon} from '../layout/LineIcon';
import {CategoryTrigger} from '../categories/CategoryTrigger';
import {categoryPicker} from '../categories/categoryPicker';
import {ChatSpinner} from './ChatSpinner';
import {KeepCapture} from './KeepCapture';
import {withoutPayment,type PurchaseCandidate,type PurchaseCard} from './purchaseCaptures';
import {actionable,categoryOf,paymentOf,usePurchaseBatch,type PurchaseBatch} from './usePurchaseBatch';
import type {Message} from './messageContent';
import purchaseStyles from './purchase.css?inline';

type T=(key:string)=>string;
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

interface RowProps {batch:PurchaseBatch; index:number; t:T}

/** Libellé que portera l'opération : celui des articles, modifiable sur place, ou celui d'aujourd'hui. */
function LabelChoice({batch,index,t}:RowProps) {
    const card=batch.cards[index], row=batch.rows[index];
    const current=paymentOf(card,row)?.description || '';
    const name='purchase-label-'+batch.msg.id+'-'+index;
    return <fieldset className="purchase-label" disabled={batch.busy}>
        <legend>{t('capture_label_title')}</legend>
        {!card.new_label && <small>{t('capture_label_none')}</small>}
        <div className="purchase-option">
            <input type="radio" name={name} checked={!row.keep} aria-label={t('capture_label_items')} onChange={()=>batch.update(index,{keep:false})}/>
            <span><input type="text" className={'purchase-label-input'+(row.keep ? ' off' : '')} value={row.label} maxLength={200}
                placeholder={card.new_label || t('capture_label_write')} aria-label={t('capture_label_title')}
                onClick={()=>{if(row.keep) batch.update(index,{keep:false});}}
                onChange={event=>batch.update(index,{label:event.currentTarget.value,keep:false})}/>
                {card.new_label && <small>{t('capture_label_items')}</small>}</span></div>
        <label className="purchase-option"><input type="radio" name={name} checked={row.keep} onChange={()=>batch.update(index,{keep:true})}/>
            <span><span className="purchase-label-text">{current || t('capture_label_keep_generic')}</span>
                {current && <small>{t('capture_label_current')}</small>}</span></label>
    </fieldset>;
}

function CategoryChoice({batch,index,t}:RowProps) {
    const card=batch.cards[index], row=batch.rows[index];
    // Le sélecteur garde sa valeur : il est recréé quand le libellé ou le débit choisi change la catégorie de départ
    return <div className="purchase-category"><span>{t('capture_category')}</span>
        <CategoryTrigger key={(row.keep ? 'kept' : 'items')+row.payment} picker={categoryPicker} options={{id:'purchaseCat_'+batch.msg.id+'_'+index,
            value:categoryOf(card,row),allowedTypes:['expense_var','expense_fixed'],direction:'debit',disabled:batch.busy,
            placeholder:t('cat_picker_no_category'),onChange:name=>batch.update(index,row.keep ? {keptCategory:name} : {itemsCategory:name})}}/></div>;
}

/** Achat à créer : ouvre la fenêtre « Ajouter » pré-remplie. */
function CreateButton({batch,index,t}:RowProps) {
    return batch.creatable(index) ? <div className="purchase-create"><button type="button" className="btn btn-secondary" disabled={batch.busy}
        onClick={()=>batch.create(index)}><LineIcon name="plus"/> <span>{t('capture_create')}</span></button></div> : null;
}
const Created=({t}:{t:T})=><div className="purchase-sub ok"><LineIcon name="check-circle"/> {t('capture_created')}</div>;

function Card({batch,index,t}:RowProps) {
    const card=batch.cards[index], row=batch.rows[index], result=batch.results[index];
    const created=batch.created.has(index), done=batch.applied.has(index) || created;
    if(card.status==='incomplete') return <div className={'purchase-card '+(created ? 'done' : 'warn')}>
        <div className="purchase-head"><LineIcon name={created ? 'check' : 'warning'}/><b>{t('capture_incomplete_title')}</b>
            <span className="purchase-amount num">{money(card.amount)}</span></div>
        <div className="purchase-sub"><PrivateText text={window.i18n.tp('capture_incomplete',{sum:money(card.items_sum ?? 0),total:money(card.amount)})}/></div>
        {card.candidates.length>0 && <div className="purchase-sub">{window.i18n.tp('capture_incomplete_paid',{payment:bankLine(card.candidates[0])})}</div>}
        {created && <Created t={t}/>}
        <CreateButton batch={batch} index={index} t={t}/></div>;
    const editable=!done && actionable(card);
    const excluded=editable && !row.included && row.payment!==null;
    const Head=editable ? 'label' : 'div';
    return <div className={'purchase-card '+(done ? 'done' : card.status)+(excluded ? ' off' : '')}>
        <Head className="purchase-head">
            {editable ? <input type="checkbox" checked={row.included} disabled={batch.busy || row.payment===null} aria-label={t('capture_include')}
                onChange={event=>batch.update(index,{included:event.currentTarget.checked})}/>
                : <LineIcon name={card.status==='not_found' && !created ? 'clock' : 'check'}/>}
            <Title card={card}/>
            <span className="purchase-amount num">{card.status==='not_found' ? money(card.amount) : '−'+money(card.amount)}</span></Head>
        {card.status==='matched' && !done && <div className="purchase-sub">{bankLine(card.candidates[0])}</div>}
        {card.status==='noted' && <div className="purchase-sub">{window.i18n.tp('capture_noted',{description:card.candidates[0]?.description || '',date:day(card.candidates[0]?.date ?? null)}).replace('..','.')}</div>}
        {card.status==='not_found' && !created && <div className="purchase-sub"><PrivateText text={window.i18n.tp('capture_not_found',{amount:money(card.amount),date:day(card.date)})}/></div>}
        {created && <Created t={t}/>}
        {done && !created && <div className="purchase-sub ok"><LineIcon name="check-circle"/> {result?.description
            ? window.i18n.tp(result.kept ? 'capture_applied_kept' : 'capture_applied',{description:result.description})
            : t('capture_applied_generic')}</div>}
        {card.items.length>0 && <div className="purchase-items">{card.items.map((item,i)=><div key={i}><span title={item.label}><PrivateText text={item.label}/></span>
            {item.price!=null && <span className="num">{money(item.price)}</span>}</div>)}</div>}
        {editable && card.status==='ambiguous' && <fieldset disabled={batch.busy}>
            <legend>{t('capture_ambiguous')}</legend>
            {card.candidates.map(c=><label key={c.id} className="purchase-option"><input type="radio" name={'purchase-payment-'+batch.msg.id+'-'+index}
                checked={row.payment===c.id} disabled={batch.taken(index,c.id)} onChange={()=>batch.update(index,{payment:c.id,included:true})}/><span>{bankLine(c)}</span></label>)}
        </fieldset>}
        {editable && row.included && <div className="purchase-settings">
            <LabelChoice batch={batch} index={index} t={t}/><CategoryChoice batch={batch} index={index} t={t}/></div>}
        {excluded && <div className="purchase-sub">{t('capture_excluded')}</div>}
        <CreateButton batch={batch} index={index} t={t}/>
    </div>;
}

/** Les achats à régler d'abord, puis ceux à créer (aucun débit), puis ceux qui n'ont plus rien à faire. */
export function PurchaseList({batch,t}:{batch:PurchaseBatch;t:T}) {
    const order=batch.cards.map((_,i)=>i);
    const first=order.filter(i=>actionable(batch.cards[i])), unpaid=order.filter(i=>withoutPayment(batch.cards[i]));
    const others=order.filter(i=>!first.includes(i) && !unpaid.includes(i));
    return <div className="purchase-cards"><style>{purchaseStyles}</style>
        {first.map(i=><Card key={i} batch={batch} index={i} t={t}/>)}
        {first.length>0 && unpaid.length>0 && <h4 className="purchase-others">{t('capture_unpaid')}</h4>}
        {unpaid.map(i=><Card key={i} batch={batch} index={i} t={t}/>)}
        {first.length+unpaid.length>0 && others.length>0 && <h4 className="purchase-others">{t('capture_others')}</h4>}
        {others.map(i=><Card key={i} batch={batch} index={i} t={t}/>)}
    </div>;
}

export function PurchaseError({batch}:{batch:PurchaseBatch}) {
    return batch.error ? <div className="purchase-error" role="alert">{batch.error}</div> : null;
}

/** Case « Retenus : 3 sur 5 » : retient ou exclut tout. Inutile pour un seul achat. */
export function PurchaseSelection({batch,t}:{batch:PurchaseBatch;t:T}) {
    const selectable=batch.pending.filter(i=>batch.rows[i].payment!==null);
    const all=selectable.length>0 && batch.chosen.length===selectable.length;
    if(batch.pending.length<2) return null;
    return <label className="purchase-selection" title={t('capture_select_all')}>
        <input type="checkbox" checked={all} disabled={batch.busy || !selectable.length} aria-label={t('capture_select_all')}
            ref={node=>{if(node) node.indeterminate=!all && batch.chosen.length>0;}} onChange={()=>batch.includeAll(!all)}/>
        <span>{window.i18n.tp('capture_selected',{n:batch.chosen.length,total:batch.pending.length})}</span></label>;
}

export function PurchaseApply({batch,t}:{batch:PurchaseBatch;t:T}) {
    const count=batch.chosen.length, total=batch.pending.length;
    if(!total) return null;
    const text=total===1 || count===1 ? t('capture_apply') : !count || count===total ? t('capture_apply_all')
        : window.i18n.tp('capture_apply_some',{n:count});
    return <button type="button" className="btn btn-primary purchase-apply" disabled={batch.busy || !count} onClick={()=>void batch.applyAll()}>
        {batch.busy && <ChatSpinner size={11}/>}<span>{text}</span></button>;
}

/** Propositions d'une réponse du chat : réglages par achat, un seul bouton pour tout appliquer. */
export function PurchaseCards({cards,msg,t}:{cards:PurchaseCard[];msg:Message;t:T}) {
    const batch=usePurchaseBatch(cards,msg);
    return <><PurchaseList batch={batch} t={t}/><PurchaseError batch={batch}/>
        {batch.pending.length>0 && <KeepCapture t={t} many/>}
        {batch.pending.length>0 && <div className="purchase-bar"><PurchaseSelection batch={batch} t={t}/><PurchaseApply batch={batch} t={t}/></div>}</>;
}
