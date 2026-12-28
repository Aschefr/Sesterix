import {useState} from 'react';
import {InlineDialog} from '../common/InlineDialog';
import {formatCurrency, formatDate} from '../common/format';
import {PrivateText} from '../common/privateText';
import {mountSeriesDialog} from '../recurrences/recurrenceEffects';
import {notifyDecisionChanges} from './feed';

export interface SimilarOperation {
    id:number; date_operation:string; amount:number; type:string; description:string;
    raw_description?:string | null; category?:string | null; account_name?:string | null; needs_review:boolean;
}
export interface SimilarOffer {
    description:string; category:string | null; items:SimilarOperation[];
    /** Faux pour les chèques et les enseignes qui vendent de tout : rien n'est coché d'avance. */
    checked:boolean;
}
interface Props {
    offer:SimilarOffer;
    t(key:string):string;
    apply(ids:number[]):Promise<boolean>;
    close():void;
}

export function SimilarDialog({offer, t, apply, close}:Props) {
    const {items} = offer;
    const [chosen, setChosen] = useState<ReadonlySet<number>>(() => new Set(offer.checked ? items.map(item => item.id) : []));
    const [busy, setBusy] = useState(false);
    const all = chosen.size === items.length;
    const toggle = (id:number) => setChosen(current => {
        const next = new Set(current);
        if (!next.delete(id)) next.add(id);
        return next;
    });
    const message = <div className="ap-similar">
        <p>{t(offer.checked ? 'autopilot_similar_intro' : 'autopilot_similar_intro_each')}</p>
        <div className="ap-similar-target">
            <strong><PrivateText text={offer.description}/></strong>
            <span className="badge">{offer.category}</span>
        </div>
        <label className="ap-similar-all">
            <input type="checkbox" checked={all} disabled={busy}
                onChange={() => setChosen(new Set(all ? [] : items.map(item => item.id)))}/>
            <span>{t('autopilot_similar_all').replace('{n}', String(items.length))}</span>
        </label>
        <ul className="ap-similar-list">
            {items.map(item => <li key={item.id}><label>
                <input type="checkbox" checked={chosen.has(item.id)} disabled={busy} onChange={() => toggle(item.id)}/>
                <span className="ap-similar-text">
                    <span><PrivateText text={item.raw_description || item.description}/></span>
                    <small>{[formatDate(item.date_operation), item.account_name, item.category].filter(Boolean).join(' · ')}</small>
                    {item.description !== offer.description &&
                        <small>{t('autopilot_similar_keeps_name').replace('{name}', item.description)}</small>}
                </span>
                <span className="ap-similar-amount privacy-blur">{formatCurrency(item.amount)}</span>
            </label></li>)}
        </ul>
    </div>;
    return <InlineDialog open dialog={{
        kind:'confirm', page:true, focusOnOpen:true, tone:'primary', busy, message,
        title:t(items.length > 1 ? 'autopilot_similar_title' : 'autopilot_similar_title_one').replace('{n}', String(items.length)),
        okLabel:t('autopilot_similar_apply').replace('{n}', String(chosen.size)),
        okDisabled:!chosen.size, cancelLabel:t('autopilot_similar_skip'),
        async finish(confirmed) {
            if (busy) return;
            if (!confirmed) return close();
            setBusy(true);
            try { if (await apply([...chosen])) close(); } finally { setBusy(false); }
        },
    }}/>;
}

/** Après la correction d'une opération par l'Auto-Pilote : propose le même nom et la même catégorie aux semblables. */
export async function proposeSimilar(txId?:number | null) {
    if (!txId) return;
    let offer:SimilarOffer;
    try {
        offer = await API.get<SimilarOffer>(`/api/autopilot/similar/${txId}`);
    } catch (error) {
        console.warn('[AutopilotView] Opérations semblables non lues :', error);
        return;
    }
    if (!offer?.items?.length) return;
    const t = (key:string) => window.i18n.t(key);
    mountSeriesDialog(close => <SimilarDialog offer={offer} t={t} close={close} apply={async ids => {
        try {
            const {updated} = await API.post<{updated:number}>(`/api/autopilot/similar/${txId}/apply`, {ids});
            showToast(t('autopilot_similar_done').replace('{n}', String(updated)), 'success');
        } catch {
            showToast(t('autopilot_toast_update_error'), 'error');
            return false;
        }
        await window.AutopilotView?.refresh?.();
        window.app?.updateAutopilotBadge?.();
        notifyDecisionChanges();
        return true;
    }}/>);
}
