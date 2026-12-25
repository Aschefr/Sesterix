import {PrivateText} from '../common/privateText';
import {LineIcon} from '../layout/LineIcon';
import {useState} from 'react';
import {containerRoot} from '../containerRoot';
import {flushSync} from 'react-dom';
import type {LedgerTransaction} from '../transactions/TransactionRow';
import type {ReviewItem} from './ReviewQueue';
import {formatCurrency, formatDate} from '../common/format';

export type ReviewTransaction = LedgerTransaction & {raw_description?:string};
type Data = {phase: 'loading' | 'error'} | {phase:'ready'; tx:ReviewTransaction; review?:ReviewItem};
export interface QuickReviewProps {
    data: Data;
    close():void;
    edit():void;
    validate():Promise<void>;
    link(id:number):Promise<void>;
}

export function QuickReviewDialog({data, close, edit, validate, link}: QuickReviewProps) {
    const [pending, setPending] = useState<'link' | 'validate' | null>(null);
    const submit = async (kind:'link' | 'validate', action:()=>Promise<void>) => {
        setPending(kind);
        try { await action(); } finally { setPending(null); }
    };
    if (data.phase === 'loading') return (
        <div className="modal-content" style={{background: 'var(--bg-surface)', border: '1px solid var(--border-color)', borderRadius: '8px', width: '90%', maxWidth: '520px', padding: '24px', boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.3)'}}>
                <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px'}}>
                    <h3 style={{margin: '0', fontSize: '16px', fontWeight: '700', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '8px'}}>
                        <span><LineIcon name="magnifying-glass"/></span>
                        <span>{window.i18n ? window.i18n.t('autopilot_quick_review_title') : 'Vérification du rapprochement'}</span>
                    </h3>
                    <button className="btn btn-sm" style={{border: 'none', background: 'transparent', fontSize: '18px', cursor: 'pointer', color: 'var(--text-muted)'}} onClick={() => close()}>✕</button>
                </div>
                <div style={{textAlign: 'center', padding: '20px', color: 'var(--text-muted)'}}>
                    Chargement...
                </div>
            </div>
    );
    if (data.phase !== 'ready') return (
        <div className="modal-content" style={{background: 'var(--bg-surface)', border: '1px solid var(--border-color)', borderRadius: '8px', width: '90%', maxWidth: '440px', padding: '20px', textAlign: 'center'}}>
                    <div style={{color: 'var(--danger)', fontWeight: '700', marginBottom: '8px'}}>Erreur</div>
                    <div style={{color: 'var(--text-muted)', fontSize: '12.5px', marginBottom: '14px'}}>Impossible de charger les détails de l'opération.</div>
                    <button className="btn btn-secondary btn-sm" onClick={() => close()}>Fermer</button>
                </div>
    );
    const {tx, review} = data;
    const bestCandidate = review?.candidate_forecasts?.[0];
    const conf = Math.round(tx.confidence_score || review?.confidence_score || 0);
    const dateStr = formatDate(tx.date_operation);
    const bank = review?.bank_amount, planned = review?.forecast_amount;
    const differs = bank != null && planned != null && Math.abs(bank - planned) >= 0.005;
    // Comme la carte « À vérifier » : le montant de la banque, celui que la validation applique, puis le montant prévu
    const amtStr = formatCurrency(differs ? (Number(tx.amount) < 0 ? -1 : 1) * Math.abs(bank) : tx.amount);
    const amtColor = tx.type === 'income' || Number(tx.amount) > 0
        ? 'var(--color-income, #10b981)' : 'var(--color-expense, #ef4444)';
    return (
        <div className="modal-content" style={{background: 'var(--bg-surface)', border: '1px solid var(--border-color)', borderRadius: '8px', width: '90%', maxWidth: '520px', padding: '22px', boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.3)'}}>
                    <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px'}}>
                        <div style={{display: 'flex', alignItems: 'center', gap: '8px'}}>
                            <h3 style={{margin: '0', fontSize: '16px', fontWeight: '700', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '8px'}}>
                                <span><LineIcon name="magnifying-glass"/></span>
                                <span>{window.i18n ? window.i18n.t('autopilot_quick_review_title') : 'Vérifier le rapprochement'}</span>
                            </h3>
                            <span className="badge" style={{background: 'color-mix(in srgb, var(--warning) 15%, transparent)', color: 'var(--warning)', border: '1px solid color-mix(in srgb, var(--warning) 35%, transparent)', fontWeight: '700', fontSize: '11px', padding: '2px 7px', borderRadius: '6px'}}>
                                Score : {conf}%
                            </span>
                        </div>
                        <button className="btn btn-sm" style={{border: 'none', background: 'transparent', fontSize: '18px', cursor: 'pointer', color: 'var(--text-muted)'}} onClick={() => close()}>✕</button>
                    </div>
                    <div style={{background: 'var(--bg-base)', border: '1px solid var(--border-color)', borderRadius: '8px', padding: '12px', marginBottom: '12px'}}>
                        <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px'}}>
                            <span style={{fontSize: '11.5px', color: 'var(--text-muted)', fontWeight: '600'}}>Opération enregistrée</span>
                            <span className="privacy-blur" style={{fontWeight: '800', fontSize: '15px', color: amtColor}}>{amtStr}</span>
                        </div>
                        <div style={{fontWeight: '700', fontSize: '13.5px', color: 'var(--text-main)'}}><PrivateText text={tx.description || ''}/></div>
                        {differs && <div className="privacy-blur" style={{fontSize: '12px', fontWeight: '600', color: 'var(--warning)', marginTop: '3px'}}>{window.i18n ? window.i18n.t('autopilot_review_forecast_was').replace('{forecast}', formatCurrency(Math.abs(planned))) : ''}</div>}
                        <div style={{fontSize: '11.5px', color: 'var(--text-muted)', marginTop: '3px'}}><LineIcon name="calendar-blank"/> {dateStr} • Catégorie : <span className="badge" style={{fontSize: '10.5px'}}>{tx.category || '—'}</span></div>
                        {tx.raw_description && tx.raw_description !== tx.description && (
                            <div style={{marginTop: '8px', paddingTop: '8px', borderTop: '1px dashed var(--border-color)', fontSize: '11px', color: 'var(--text-muted)'}}>
                                <span style={{fontWeight: '600'}}>{window.i18n ? window.i18n.t('autopilot_quick_review_bank_raw') : 'Libellé banque brut'} :</span>
                                <code style={{fontFamily: 'monospace', background: 'rgba(0,0,0,0.06)', padding: '1px 4px', borderRadius: '3px', marginLeft: '4px'}}><PrivateText text={tx.raw_description}/></code>
                            </div>
                        )}
                    </div>
                    {bestCandidate && (
                        <div style={{background: 'rgba(var(--accent-rgb), 0.08)', border: '1px dashed rgba(var(--accent-rgb), 0.35)', borderRadius: '8px', padding: '12px', marginBottom: '16px'}}>
                            <div style={{fontSize: '11.5px', fontWeight: '700', color: 'var(--accent)', marginBottom: '6px', display: 'flex', alignItems: 'center', gap: '5px'}}>
                                <span><LineIcon name="link"/></span> <span>{window.i18n ? window.i18n.t('autopilot_quick_review_alternative') : 'Autre prévision suggérée :'}</span>
                            </div>
                            <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
                                <div>
                                    <div style={{fontWeight: '600', fontSize: '13px', color: 'var(--text-main)'}}><PrivateText text={bestCandidate.description}/></div>
                                    <div style={{fontSize: '11px', color: 'var(--text-muted)', marginTop: '2px'}}>Prévu : {bestCandidate.date_operation} • <span className="badge" style={{fontSize: '10px'}}>{bestCandidate.category || '—'}</span></div>
                                </div>
                                <div style={{display: 'flex', alignItems: 'center', gap: '8px'}}>
                                    <span className="privacy-blur" style={{fontWeight: '700', fontSize: '13px', color: 'var(--accent)'}}>{Number(bestCandidate.amount).toFixed(2)} €</span>
                                    <button className="btn btn-sm" style={{background: 'rgba(var(--accent-rgb), 0.18)', color: 'var(--accent)', border: '1px solid var(--accent)', fontWeight: '600', padding: '4px 10px', fontSize: '11.5px'}} disabled={pending !== null} onClick={() => submit('link', () => link(bestCandidate.id))}>{pending === 'link' ? '...' : <><LineIcon name="link"/> {window.i18n ? (window.i18n.t('autopilot_review_btn_link_action') || 'Lier à cette prévision') : 'Lier à cette prévision'}</>}</button>
                                </div>
                            </div>
                        </div>
                    )}
                    <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginTop: '14px', flexWrap: 'wrap'}}>
                        <button className="btn btn-secondary btn-sm" style={{fontSize: '12px', padding: '6px 12px'}} onClick={() => edit()}>
                            <LineIcon name="pencil-simple"/> Éditer / Corriger
                        </button>
                        <div style={{display: 'flex', gap: '8px'}}>
                            <button className="btn btn-secondary btn-sm" style={{fontSize: '12px', padding: '6px 12px'}} onClick={() => close()}>
                                Annuler
                            </button>
                            <button className="btn btn-success btn-sm" style={{background: 'var(--success)', border: 'none', color: 'white', fontWeight: '700', fontSize: '12px', padding: '6px 14px', display: 'inline-flex', alignItems: 'center', gap: '5px'}} disabled={pending !== null} onClick={() => submit('validate', validate)}>
                                {pending === 'validate' ? '...' : <>✓ {bestCandidate ? (window.i18n ? window.i18n.t('autopilot_review_btn_confirm_standalone') : 'Valider telle quelle') : (window.i18n ? window.i18n.t('autopilot_review_btn_confirm') : 'Valider')}</>}
                            </button>
                        </div>
                    </div>
                </div>
    );
}

export function renderQuickReview(element: HTMLElement, props: QuickReviewProps | null, request: number) {
    flushSync(() => containerRoot(element).render(props && <div id="quickReviewModal" className="modal-overlay"
        role="dialog" aria-modal="true"
        style={{display:'flex', position:'fixed', inset:0, background:'rgba(0,0,0,0.65)', zIndex:10005,
            alignItems:'center', justifyContent:'center', backdropFilter:'blur(4px)'}}
        onClick={event => { if (event.target === event.currentTarget) props.close(); }}>
        <QuickReviewDialog key={request} {...props}/>
    </div>));
}
