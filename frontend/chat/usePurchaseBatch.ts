import {useEffect,useState} from 'react';
import {applyCards,draftOf,withoutPayment,type PurchaseCandidate,type PurchaseCard,type PurchaseDraft} from './purchaseCaptures';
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

/** Opérations créées depuis les cartes : carte → opération. */
const createdIn=(msg:Message)=>new Map((msg.applied_actions || []).flatMap(action=>{
    const found=/^created_(\d+)_(\d+)$/.exec(action);
    return found ? [[Number(found[1]),Number(found[2])] as const] : [];
}));
const isGone=async(id:number)=>API.get('/api/transactions/'+id).then(()=>false,error=>(error as {status?:number}).status===404);

/** Achats d'une réponse, réglés un par un puis appliqués ensemble (tous ou aucun). `openForm` : fenêtre « Ajouter ». */
export function usePurchaseBatch(cards:PurchaseCard[],msg:Message,openForm:(draft:PurchaseDraft)=>unknown=draft=>window.FormView?.openFromPurchase(draft)) {
    const [rows,setRows]=useState(()=>cards.map(initialRow));
    const [applied,setApplied]=useState<ReadonlySet<number>>(()=>new Set(cards.flatMap((_,i)=>msg.applied_actions?.includes(actionOf(i)) ? [i] : [])));
    const [results,setResults]=useState<Record<number,{description:string;kept:boolean}>>({});
    const [created,setCreated]=useState<ReadonlyMap<number,number>>(()=>createdIn(msg));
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
    const pending=cards.flatMap((card,i)=>actionable(card) && !applied.has(i) && !created.has(i) ? [i] : []);
    const chosen=pending.filter(i=>rows[i].included && rows[i].payment!==null);
    const unpaid=cards.flatMap((card,i)=>withoutPayment(card) && !created.has(i) ? [i] : []);
    /** L'achat peut être créé : aucun débit trouvé, aucun désigné, ou celui proposé n'est pas le bon. */
    const creatable=(index:number)=>unpaid.includes(index)
        || pending.includes(index) && !created.has(index) && (rows[index].payment===null || !rows[index].included);
    function create(index:number) {
        const draft=draftOf(cards[index],msg.id,index);
        void openForm({...draft,created:id=>{
            draft.created?.(id);
            msg.applied_actions=[...(msg.applied_actions || []),`created_${index}_${id}`];
            setCreated(old=>new Map([...old,[index,id]]));
        }});
    }
    // Création annulée ou opération supprimée : l'achat peut être créé à nouveau
    useEffect(()=>{
        if(!created.size) return;
        const check=async()=>{
            const gone=(await Promise.all([...created].map(async entry=>await isGone(entry[1]) ? [entry] : []))).flat();
            if(!gone.length) return;
            const actions=new Set(gone.map(([index,id])=>`created_${index}_${id}`));
            msg.applied_actions=(msg.applied_actions || []).filter(action=>!actions.has(action));
            setCreated(old=>new Map([...old].filter(([index,id])=>!actions.has(`created_${index}_${id}`))));
        };
        window.addEventListener('transactions_updated',check);
        return ()=>window.removeEventListener('transactions_updated',check);
    },[created,msg]);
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
    return {cards,msg,rows,applied,created,results,busy,error,pending,chosen,unpaid,creatable,create,update,taken,includeAll,applyAll};
}
export type PurchaseBatch=ReturnType<typeof usePurchaseBatch>;
