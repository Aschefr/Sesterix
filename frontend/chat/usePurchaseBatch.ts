import {useEffect,useState} from 'react';
import {applyCards,type PurchaseCandidate,type PurchaseCard} from './purchaseCaptures';
import type {Message} from './messageContent';
import type {Category} from '../categories/types';

/** Réglages d'un achat avant « Tout appliquer ». Une catégorie `null` n'a pas été touchée : la proposée est montrée. */
export interface PurchaseRow {
    included:boolean; payment:number | null; keep:boolean; label:string;
    itemsCategory:string | null; keptCategory:string | null;
}
const actionOf=(index:number)=>'purchase_'+index;
export const actionable=(card:PurchaseCard)=>card.status==='matched' || card.status==='ambiguous';
export const paymentOf=(card:PurchaseCard,row:PurchaseRow):PurchaseCandidate | undefined=>card.candidates.find(c=>c.id===row.payment);

/** Catégorie que portera l'opération : libellé gardé, catégorie gardée ; sinon celle proposée d'après les articles. */
export function categoryOf(card:PurchaseCard,row:PurchaseRow):string {
    const current=(paymentOf(card,row) || card.candidates[0])?.category || '';
    return row.keep ? row.keptCategory ?? current : row.itemsCategory ?? (card.category || current);
}

function initialRow(card:PurchaseCard):PurchaseRow {
    const matched=card.status==='matched';
    // Lu sans IA, les noms d'articles peuvent être approximatifs : le libellé actuel est gardé par défaut
    return {included:matched,payment:matched ? card.candidates[0].id : null,keep:card.source==='ocr' || !card.new_label,
        label:card.new_label || '',itemsCategory:null,keptCategory:null};
}

/** Achats d'une réponse, réglés un par un puis appliqués ensemble (tous ou aucun). */
export function usePurchaseBatch(cards:PurchaseCard[],msg:Message) {
    const [rows,setRows]=useState(()=>cards.map(initialRow));
    const [applied,setApplied]=useState<ReadonlySet<number>>(()=>new Set(cards.flatMap((_,i)=>msg.applied_actions?.includes(actionOf(i)) ? [i] : [])));
    const [results,setResults]=useState<Record<number,{description:string;kept:boolean}>>({});
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');
    const [,setLoaded]=useState(false);
    useEffect(()=>{
        // Le sélecteur de catégories lit la liste de l'appli, pas toujours chargée depuis le chat
        if(!cards.some(actionable) || window.app?.categoriesList?.length) return;
        let current=true;
        API.get<Category[]>('/api/categories/').then(list=>{
            if(window.app) window.app.categoriesList=list;
            if(current) setLoaded(true);
        }).catch(()=>{});
        return ()=>{current=false;};
    },[]);
    const pending=cards.flatMap((card,i)=>actionable(card) && !applied.has(i) ? [i] : []);
    const chosen=pending.filter(i=>rows[i].included && rows[i].payment!==null);
    function update(index:number,change:Partial<PurchaseRow>) {
        setError('');
        setRows(list=>list.map((row,i)=>i===index ? {...row,...change} : row));
    }
    /** Débit déjà retenu pour un autre achat : il ne peut servir qu'une fois. */
    const taken=(index:number,payment:number)=>chosen.some(i=>i!==index && rows[i].payment===payment);
    function includeAll(included:boolean) {
        setError('');
        setRows(list=>list.map((row,i)=>pending.includes(i) && row.payment!==null ? {...row,included} : row));
    }
    async function applyAll() {
        const messageId=Number(msg.id);
        if(busy || !chosen.length || !Number.isFinite(messageId)) return;
        setBusy(true); setError('');
        try {
            const done=await applyCards(messageId,chosen.map(i=>({index:i,transaction_id:rows[i].payment!,category:categoryOf(cards[i],rows[i]),
                keep_label:rows[i].keep,label:rows[i].keep ? null : rows[i].label.trim() || null})));
            msg.applied_actions=[...new Set([...(msg.applied_actions || []),...chosen.map(actionOf)])];
            setResults(old=>({...old,...Object.fromEntries(done.map(r=>[r.index,{description:r.description || '',kept:rows[r.index].keep}]))}));
            setApplied(old=>new Set([...old,...chosen]));
            window.dispatchEvent(new CustomEvent('transactions-changed'));
            window.dispatchEvent(new CustomEvent('stats-changed'));
        } catch(e) {setError(e instanceof Error ? e.message : String(e));}
        finally {setBusy(false);}
    }
    return {cards,msg,rows,applied,results,busy,error,pending,chosen,update,taken,includeAll,applyAll};
}
export type PurchaseBatch=ReturnType<typeof usePurchaseBatch>;
