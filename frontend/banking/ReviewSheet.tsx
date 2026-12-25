import {PrivateText} from '../common/privateText';
import {useEffect, useRef, type ComponentProps} from 'react';
import {CommittedInput} from '../CommittedInput';
import {CategoryTrigger} from '../categories/CategoryTrigger';
import {categoryPicker} from '../categories/categoryPicker';
import {LineIcon} from '../layout/LineIcon';
import {formatDate} from '../common/format';
import type {ReviewRow} from './ReviewRow';
import type {ReviewOperation} from './review';
import {phoneStatus, signedAmount} from './reviewPhone';
import {SuggestInput} from '../common/SuggestInput';

type RowProps = Omit<ComponentProps<typeof ReviewRow>,'tx'>;

/** Fiche d'une opération du relevé (téléphone) : la saisie quitte la liste pour une feuille du bas. */
export function ReviewSheet({tx, props, close}:{tx:ReviewOperation; props:RowProps; close():void}) {
    const {index, statement, aiEnabled, scores, actions, labels, money}=props;
    const t=(key:string)=>labels.t(key);
    const panel=useRef<HTMLDivElement>(null);
    const id=tx.csv_id, rec=!!tx.is_reconciled;
    const {debit, amount}=signedAmount(tx);
    const editable=!statement && !rec;
    const dismissed=tx.is_dismissed || tx.is_auto_dismissed;
    const status=phoneStatus(tx, statement, labels);
    const inspect=tx.audit_matched_id || tx.audit_created_id || tx.matched_db_id;
    useEffect(() => { panel.current?.focus({preventScroll:true}); }, []);
    const run=(action:()=>void) => { close(); action(); };
    return <div className="sxr-sheet-layer">
        <div className="sxr-scrim" onClick={close}/>
        <div ref={panel} className="sxr-sheet" role="dialog" aria-modal="true" aria-labelledby="sxrSheetTitle" tabIndex={-1}
            onKeyDown={event => { if (event.key==='Escape') { event.preventDefault(); event.stopPropagation(); close(); } }}>
            <div className="sxr-grab"/>
            <div className="sxr-sheet-head">
                <div className="sxr-grow">
                    <div className="sxr-sheet-name" id="sxrSheetTitle"><PrivateText text={tx.description || tx.raw_description}/></div>
                    <div className={'sxr-sheet-amount num'+(debit ? '' : ' is-in')}>{debit ? '−' : '+'}{money(amount)}</div>
                    <div className={'sxr-st is-'+status.tone}>{status.icon && <LineIcon name={status.icon}/>}{status.label}</div>
                </div>
                <button type="button" className="sxr-icon-btn" aria-label={t('btn_close')} onClick={close}><LineIcon name="x"/></button>
            </div>
            <div className="sxr-fields">
                <label className="sxr-f"><span className="sxr-lab">{t('review_sheet_label')}</span>
                    {editable ? <SuggestInput key={tx.description} type="text" className="sxr-val sxr-input" list="bankSyncDescList" defaultValue={tx.description}
                        onInput={event => actions.onSyncDescInput(index, id, event.currentTarget)}/> : <span className="sxr-val"><PrivateText text={tx.description}/></span>}</label>
                <div className="sxr-f"><span className="sxr-lab">{t('review_sheet_category')}</span>
                    {editable ? <>
                        <span className="sxr-val sxr-picker"><CategoryTrigger key={tx.category} picker={categoryPicker} options={{id:'sxrCat_'+id,value:tx.category || '',
                            allowedTypes:debit ? ['expense_var','expense_fixed'] : ['income'], direction:debit ? 'debit' : 'credit', inputClass:'sxr-input',
                            placeholder:t('review_phone_pick_category'), onChange:value => actions.updateTxCat(index, id, value)}}/></span>
                        <button type="button" className="sxr-link-btn" disabled={!!tx._ai_analyzing} onClick={event => actions.classifyRowWithAI(id, event.currentTarget)}
                            title={t(aiEnabled ? 'smart_label_ai_classify_tooltip' : 'smart_label_auto_classify_tooltip')}>
                            <LineIcon name={tx._ai_analyzing ? 'hourglass' : 'sparkle'}/>{t('review_sheet_suggest')}</button>
                    </> : <span className="sxr-val">{tx.category || (rec ? t('bank_sync_auto_cat') : '—')}</span>}</div>
                <label className="sxr-f"><span className="sxr-lab">{t('review_sheet_date')}</span>
                    {editable ? <input key={tx.date_operation} type="date" className="sxr-val sxr-input num" defaultValue={tx.date_operation}
                        onChange={event => actions.updateTxDate(index, id, event.currentTarget.value)}/> : <span className="sxr-val num">{formatDate(tx.date_operation)}</span>}</label>
                <label className="sxr-f"><span className="sxr-lab">{t('review_sheet_amount')}</span>
                    {editable ? <CommittedInput type="number" step="0.01" inputMode="decimal" className="sxr-val sxr-input num sxr-amount" value={amount.toFixed(2)}
                        onCommit={value => actions.updateTxAmount(index, id, value)}/> : <span className="sxr-val num sxr-amount">{money(amount)}</span>}
                    <span className="sxr-io">{t(debit ? 'review_sheet_out' : 'review_sheet_in')}</span></label>
            </div>
            {tx.raw_description && tx.raw_description!==tx.description && <p className="sxr-why"><LineIcon name="bank"/>
                <span>{labels.tp('review_sheet_bank_label',{label:tx.raw_description})}</span></p>}
            {rec && tx.db_description && <p className="sxr-why"><LineIcon name="link"/><span>{labels.tp('review_sheet_matched',{label:tx.db_description})}</span></p>}
            {scores && rec && (tx.match_score ?? 0)>0 && <p className="sxr-why"><LineIcon name="target"/><span>{labels.tp('review_sheet_score',{score:tx.match_score!})}</span></p>}
            <div className="sxr-acts">
                {statement ? inspect && <button type="button" className="sxr-f sxr-act" onClick={() => run(() => actions.viewTransactionInApp(inspect))}>
                    <LineIcon name="eye"/><span className="sxr-val">{t('review_sheet_view')}</span><LineIcon name="caret-right" className="sxr-chev"/></button>
                : <>
                    {!tx.already_reconciled && (rec
                        ? <button type="button" className="sxr-f sxr-act" onClick={() => run(() => actions.unlinkReviewRow(id))}><LineIcon name="x-circle"/><span className="sxr-val">{t('review_sheet_unlink')}</span></button>
                        : !dismissed && <button type="button" className="sxr-f sxr-act" onClick={() => run(() => actions.openLinkFromReview(id))}><LineIcon name="link"/><span className="sxr-val">{t('review_sheet_link')}</span><LineIcon name="caret-right" className="sxr-chev"/></button>)}
                    {dismissed || tx._excluded
                        ? <button type="button" className="sxr-f sxr-act" onClick={() => run(() => actions.restoreReviewRow(id))}><LineIcon name="arrow-counter-clockwise"/><span className="sxr-val">{t('bank_sync_btn_restore')}</span></button>
                        : <button type="button" className="sxr-f sxr-act" onClick={() => run(() => actions.removeTxRow(id))}><LineIcon name="eye-slash"/><span className="sxr-val">{t('review_sheet_skip')}</span></button>}
                </>}
            </div>
            <div className="sxr-sheet-foot"><button type="button" className="sxr-primary" onClick={close}>{t('review_sheet_done')}</button></div>
        </div>
    </div>;
}
