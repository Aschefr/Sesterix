import {PrivateText} from '../common/privateText';
import {useEffect, useRef, useState} from 'react';
import {LineIcon} from '../layout/LineIcon';
import {formatCurrency} from '../common/format';
import type {Occurrence} from './series';
import type {OccurrenceDetailsProps} from './OccurrenceDetails';
import {occurrenceActions, occurrenceStatus, statusIcon, statusTone, useOccurrenceDraft} from './occurrenceEditor';

// Téléphone : une ligne par échéance (date, état, montant), un appui ouvre sa fiche dans une feuille du bas,
// avec les actions du menu de l'échéance (ignorer, rapprocher, confirmer, rétablir, ouvrir l'opération).
const lang = () => window.i18n?.lang || 'fr';
const day = (date: string) => new Date(date.split('T')[0] + 'T12:00:00').toLocaleDateString(lang(), {day: 'numeric', month: 'short'});

function Act({icon, label, chevron, run}: {icon: string; label: string; chevron?: boolean; run(): void}) {
    return <button type="button" className="sxr-f sxr-act" onClick={run}><LineIcon name={icon}/><span className="sxr-val">{label}</span>
        {chevron && <LineIcon name="caret-right" className="sxr-chev"/>}</button>;
}

function OccurrenceSheet({tx, props, close}: {tx: Occurrence; props: OccurrenceDetailsProps; close(): void}) {
    const {t} = props;
    const {status, label, tip, disabled} = occurrenceStatus(tx, props);
    const panel = useRef<HTMLDivElement>(null);
    const {date, setDate, amount, setAmount, following, setFollowing, save} = useOccurrenceDraft(tx, props, close);
    useEffect(() => { panel.current?.focus({preventScroll: true}); }, []);
    const run = (action: () => void) => { close(); action(); };
    return <div className="sxr-sheet-layer sxo-layer">
        <div className="sxr-scrim" onClick={close}/>
        <div ref={panel} className="sxr-sheet" role="dialog" aria-modal="true" aria-labelledby="sxoSheetTitle" tabIndex={-1}
            onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } }}>
            <div className="sxr-grab"/>
            <div className="sxr-sheet-head">
                <div className="sxr-grow">
                    <div className="sxr-sheet-name" id="sxoSheetTitle">{t('rec_phone_occ_title').replace('{date}', day(tx.date_operation))}</div>
                    <div className="sxr-sheet-amount num privacy-blur">{formatCurrency(Number(amount) || 0)}</div>
                    <div className={'sxo-st is-' + statusTone[status]}><LineIcon name={statusIcon[status]}/>{label}</div>
                </div>
                <button type="button" className="sxr-icon-btn" aria-label={t('btn_close')} onClick={close}><LineIcon name="x"/></button>
            </div>
            {tip && <p className="sxr-why"><LineIcon name="info"/><span>{tip}</span></p>}
            <div className="sxr-fields">
                <label className="sxr-f"><span className="sxr-lab">{t('rec_phone_date')}</span>
                    <input type="date" className="sxr-val sxr-input num" value={date} disabled={disabled} onChange={event => setDate(event.target.value)}/></label>
                <label className="sxr-f"><span className="sxr-lab">{t('rec_col_amount')}</span>
                    <input type="number" step="0.01" inputMode="decimal" className="sxr-val sxr-input num" value={amount} disabled={disabled}
                        onChange={event => setAmount(event.target.value)}/></label>
                {!disabled && <label className="sxr-f sxo-switch-row"><span className="sxr-val">{t('rec_phone_apply_following')}</span>
                    <input type="checkbox" role="switch" className="sxe-switch" checked={following} onChange={event => setFollowing(event.target.checked)}/></label>}
            </div>
            <div className="sxr-acts">
                {occurrenceActions(tx, props).map(action => <Act key={action.key} icon={action.icon} label={action.label} chevron={action.chevron} run={() => run(action.run)}/>)}
            </div>
            <div className="sxr-sheet-foot sxo-foot">
                {disabled ? <button type="button" className="btn btn-secondary" onClick={close}>{t('btn_close')}</button> : <>
                    <button type="button" className="btn btn-secondary" onClick={close}>{t('btn_cancel')}</button>
                    <button type="button" className="btn btn-primary" onClick={save}>{t('btn_save')}</button></>}
            </div>
        </div>
    </div>;
}

export function OccurrencesPhone(props: OccurrenceDetailsProps) {
    const {transactions, t, closed, saved, last} = props;
    const [open, setOpen] = useState<number | null>(null);
    const year = transactions[0]?.date_operation.slice(0, 4);
    const pointed = transactions.filter(tx => occurrenceStatus(tx, props).reconciled).length;
    const undo = last && transactions.some(tx => tx.id === last.txId);
    const current = open !== null ? transactions.find(tx => tx.id === open) : undefined;
    return <div className="sxo">
        <div className="sxo-acts">
            <button type="button" className="btn btn-secondary" onClick={props.edit}><LineIcon name="pencil-simple"/>{t('tooltip_edit')}</button>
            <button type="button" className="btn btn-secondary" onClick={props.toggleClosed}><LineIcon name={closed ? 'lock-simple-open' : 'pause-circle'}/>{t(closed ? 'rec_phone_reopen' : 'rec_phone_close')}</button>
            <button type="button" className="btn btn-secondary sxo-danger" onClick={props.remove}><LineIcon name="trash"/>{t('tooltip_delete')}</button>
        </div>
        {transactions.length ? <>
            <div className="sxo-label"><span>{t('rec_phone_occurrences').replace('{year}', year ?? '')}</span>
                <span>{saved === 'saving' ? '…' : saved === 'saved' ? t('btn_saved') : t('rec_phone_pointed').replace('{n}', String(pointed)).replace('{total}', String(transactions.length))}</span></div>
            {undo && <button type="button" className="sxo-undo" onClick={props.undo}><LineIcon name="arrow-counter-clockwise"/>
                <PrivateText text={t('rec_phone_undo').replace('{amount}', formatCurrency(last.oldAmount))}/></button>}
            <div className="sxo-list">
                {transactions.map(tx => {
                    const {status, label, skipped, reconciled} = occurrenceStatus(tx, props);
                    return <button type="button" key={tx.id} data-occurrence-id={tx.id} className={'sxo-row' + (skipped ? ' is-skipped' : reconciled ? ' is-past' : '') + (open === tx.id ? ' is-open' : '')}
                        onClick={() => setOpen(tx.id)}>
                        <span className="sxo-day num">{day(tx.date_operation)}</span>
                        <span className={'sxo-status is-' + statusTone[status]}><LineIcon name={statusIcon[status]}/><span>{label}</span></span>
                        <span className="sxo-amount num privacy-blur">{formatCurrency(tx.amount)}</span>
                        <LineIcon name="caret-right" className="sxo-chev"/>
                    </button>;
                })}
            </div>
        </> : <p className="sxo-empty">{t('msg_no_operations_this_year')}</p>}
        {current && <OccurrenceSheet key={current.id} tx={current} props={props} close={() => setOpen(null)}/>}
    </div>;
}
