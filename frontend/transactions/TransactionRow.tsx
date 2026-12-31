import {PrivateText} from '../common/privateText';
import {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import type { ComponentPropsWithoutRef, MouseEvent } from 'react';
import {LineIcon} from '../layout/LineIcon';
import {isDueUnreconciled} from '../common/format';
import {SelectCell, type LedgerSelection} from './ledgerSelection';

export interface LedgerTransaction {
    id:number; amount:number; type:string; date_operation:string; date_saisie?:string; description?:string; category?:string;
    reconciliation_date?:string; is_skipped?:boolean; is_monthly?:boolean; is_yearly?:boolean; is_bimonthly?:boolean; recurrence_id?:number;
    from_account_id?:number; to_account_id?:number; budget_id?:number; attachments?:string; slip_number?:string; check_slip_number?:string;
    created_by?:string; created_at?:string; modified_by?:string; modified_at?:string; cross_profile_label?:string; cross_profile_status?:string;
    original_currency?:string; original_amount?:number; needs_review?:boolean; confidence_score?:number;
}
interface Account { name:string; color?:string }
export interface RowServices {
    view:'timeline' | 'all_operations';
    t(key:string):string;
    date(value?:string):string;
    money(value:number,currency?:string):string;
    typeLabel(value:string):string;
    overdue(tx:LedgerTransaction):boolean;
    account(id:number):Account | undefined;
    budget(tx:LedgerTransaction):string | undefined;
    reconciliationState(tx:LedgerTransaction):string;
    budgetOpen(name:string):void;
    attachmentsOpen(value:string):void;
    review(id:number,event:MouseEvent):void;
    reconcile(id:number):void; fast(id:number):void;
    edit(id:number):void; duplicate(id:number):void; remove(id:number):void; skip(id:number):void;
}

function AccountBadge({account,fallback}: {account?:Account; fallback?:string}) {
    if (!account && !fallback) return <>-</>;
    const color = account ? account.color || '#3366ff' : 'var(--accent)';
    return <span className="account-badge" title={account ? undefined : fallback} style={{background:account ? color+'18' : 'rgba(var(--accent-rgb), 0.15)',
        color, borderColor:account ? color+'40' : 'rgba(var(--accent-rgb), 0.3)'}}><span className="acc-badge-dot" style={{background:color}}/><span className="acc-badge-name">{account?.name ?? fallback}</span></span>;
}
function AuditName({name,at}: {name?:string; at?:string}) {
    return name ? <>{name}{at && <><br/><span style={{fontSize:10,color:'var(--text-muted)'}}>{at}</span></>}</> : <>-</>;
}
function InlineRowAction(props: ComponentPropsWithoutRef<'span'>) {
    return <span {...props} role="button" tabIndex={0} onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.currentTarget.click();
        }
    }}/>;
}

function Reconciliation({tx,s}: {tx:LedgerTransaction;s:RowServices}) {
    const state = s.reconciliationState(tx);
    const { t } = s;
    if (state === 'skipped') return <span className="recon-badge recon-skipped">{t('rec_status_skipped')}</span>;
    const confidence = Math.round(tx.confidence_score || 0);
    if (tx.reconciliation_date) {
        const review = state === 'reconciled_needs_review';
        const discrepancy = state === 'reconciled_discrepancy';
        const date = <InlineRowAction className="recon-date-link" onClick={() => s.reconcile(tx.id)}
            title={t('tooltip_cancel_reconciliation')}>
            {!discrepancy && <span className="recon-mark" style={{color:review ? 'var(--warning)' : 'var(--success)',fontWeight:700,marginRight:4,fontSize:11}}>{review ? <LineIcon name="warning"/> : <LineIcon name="check"/>}</span>}
            {/* Téléphone : « ✓ Rapprochée » (une deuxième date sur la carte prêtait à confusion) */}
            <span className="recon-on-phone" aria-hidden="true">{t('ledger_reconciled_chip')}</span>
            <span className="recon-date-full">{s.date(tx.reconciliation_date)}</span></InlineRowAction>;
        if (!review && !discrepancy) return date;
        return <div className={'recon-cell-stack'+(review ? ' ledger-review-stack' : '')}>{date}{review
            ? <button className="recon-btn recon-btn-review ledger-review-small" onClick={e => s.review(tx.id,e)}
                title={t('autopilot_review_reconciled_tip').replace('{conf}',String(confidence))+'\n'+t('ledger_reconciled_chip')+' : '+s.date(tx.reconciliation_date)}
                aria-label={t('autopilot_review_reconciled_badge')+' ('+confidence+'%)'}><LineIcon name="warning" size={14} /> <span>{t('autopilot_review_reconciled_badge')}<span className="recon-pct"> ({confidence}%)</span></span></button>
            : <span className="recon-badge recon-discrepancy" title={t('bank_badge_discrepancy_tooltip')}><LineIcon name="clock" size={14} /> <span>{t('bank_badge_discrepancy')}</span></span>}</div>;
    }
    if (state === 'match_coming' || state === 'match_confirmed') {
        const coming = state === 'match_coming';
        return <button className={'recon-btn recon-btn-'+(coming ? 'coming' : 'matched')} onClick={() => s.fast(tx.id)}
            title={t(coming ? 'bank_sync_coming_tooltip' : 'bank_badge_found_online_tooltip')}><LineIcon name={coming ? 'clock' : 'lightning'} size={14} /> <span>{t(coming ? 'bank_sync_coming_badge' : 'bank_badge_found_online')}</span></button>;
    }
    if (state === 'needs_review') return <button className="recon-btn recon-btn-review ledger-review" onClick={e => s.review(tx.id,e)} title={t('autopilot_review_btn_tooltip')}><LineIcon name="magnifying-glass" size={14} /> <span>{t('autopilot_review_action_btn')}</span></button>;
    // Téléphone : pastille « ○ Rapprocher » (la coche est réservée à ce qui est déjà rapproché)
    return <button className="recon-btn recon-btn-unmatched" onClick={() => s.reconcile(tx.id)} title={t('btn_reconcile')}>
        <span className="recon-txt">{t('btn_reconcile')}</span><span className="recon-txt-phone" aria-hidden="true">{t('ledger_reconcile_chip')}</span></button>;
}

export function TransactionRow({tx,anchor,s,highlight,selection}: {tx:LedgerTransaction;anchor?:string;s:RowServices;highlight?:string;selection?:LedgerSelection}) {
    const {t} = s;
    const [pending,setPending]=useState(false);
    const running=useRef(false);
    async function perform(action:(id:number)=>unknown) {
        if (running.current) return;
        running.current=true;
        setPending(true);
        try { await action(tx.id); }
        finally { running.current=false; setPending(false); }
    }
    const journal = s.view === 'timeline';
    const recurring = Boolean(tx.recurrence_id || tx.is_monthly || tx.is_yearly);
    const label = s.typeLabel(tx.type) || (journal ? '-' : '');
    const confidence = Math.round(tx.confidence_score || 0);
    const from = tx.from_account_id ? s.account(tx.from_account_id) : undefined;
    const to = tx.to_account_id ? s.account(tx.to_account_id) : undefined;
    const fallback = journal ? undefined : tx.cross_profile_label;
    const budget = s.budget(tx);
    const frequency = tx.is_bimonthly ? t('rec_bimonthly') : tx.is_yearly ? t('rec_yearly') : tx.is_monthly ? t('rec_monthly') : '-';
    const amountColor = tx.type === 'income' ? 'var(--color-income)' : tx.type === 'transfer' ? 'var(--color-transfer)' : 'inherit';
    const crossStatus = !journal && tx.cross_profile_status;
    const openAttachment = () => { if (tx.attachments) s.attachmentsOpen(tx.attachments); };
    const singleAttachment = tx.attachments && !tx.attachments.includes(',');
    // Trait doré du thème Sesterix : ce qui attend d'être rapproché maintenant (pas ce que la banque annonce « à venir »)
    const toReconcile = isDueUnreconciled(tx) && s.reconciliationState(tx) !== 'match_coming';
    return <tr aria-busy={pending || undefined} style={pending ? {opacity:.5} : undefined} onClick={event => {
        if (pending || !(event.target instanceof Element) || event.target.closest('button, a, input, select, label, [role="button"]')) return;
        if (selection) selection.mark([tx.id], !selection.ids().has(tx.id));
        else if (window.matchMedia('(max-width: 1024px)').matches) s.edit(tx.id);
    }} data-id={tx.id} id={anchor} className={[highlight, tx.reconciliation_date && 'reconciled-row', tx.is_skipped && 'skipped-row', toReconcile && 'to-reconcile-row', recurring ? 'recurrent-row' : 'non-recurrent-row'].filter(Boolean).join(' ')}>
        <td className="row-marker"/>{selection && <SelectCell tx={tx} selection={selection} t={t}/>}<td className="col-dateSaisie" data-label={t('dl_date_entry')}>{s.date(tx.date_saisie)}</td>
        <td className="col-date" data-label={t('dl_date_op')}>{s.overdue(tx) ? <span className="date-past-unreconciled" title={t('ledger_overdue')}>{s.date(tx.date_operation)}</span> : s.date(tx.date_operation)}</td>
        <td className="col-desc" data-label={t('dl_description')} title={tx.description || ''}><span className="desc-text"><PrivateText text={tx.description}/></span>
            {(crossStatus === 'pending' || crossStatus === 'rejected') && <div className={'ledger-cross ledger-'+crossStatus}>{crossStatus === 'pending' ? '⏳' : '❌'} {t('cross_profile_'+crossStatus)}</div>}
            {tx.needs_review && <InlineRowAction className="badge ledger-review ledger-review-label" title={t('ledger_review_score').replace('{score}', String(confidence))}
                onClick={e => s.review(tx.id,e)}><LineIcon name="magnifying-glass" size={14} /> {t('autopilot_review_action_btn')} ({confidence}%)</InlineRowAction>}</td>
        <td className="col-type" data-label={t('dl_type')} title={label}>{label}</td>
        <td className="col-cat" data-label={t('dl_category')} title={tx.category || ''} style={journal ? {whiteSpace:'nowrap'} : undefined}><span className="cat-badge">{tx.category || '-'}</span></td>
        <td className="col-amount" data-label={t('dl_amount')}><span className="privacy-blur" style={{color:amountColor,fontWeight:'bold'}}>{s.money(tx.amount)}</span>
            {!!tx.original_amount && tx.original_currency && <div className="ledger-original"><LineIcon name="globe"/> {s.money(tx.original_amount,tx.original_currency)}</div>}</td>
        <td className="col-budget" data-label={t('dl_envelope')}>{budget ? <InlineRowAction className="budget-badge" title={budget} onClick={() => s.budgetOpen(budget)}><LineIcon name="folder-simple" size={14} /> {budget}</InlineRowAction> : <span style={{color:'var(--text-muted)',fontSize:11}}>—</span>}</td>
        <td className="col-depuis" data-label={t('dl_from')} title={from?.name || fallback || ''}><AccountBadge account={from} fallback={fallback}/></td>
        <td className="col-vers" data-label={t('dl_to')} title={to?.name || fallback || ''}><AccountBadge account={to} fallback={fallback}/></td>
        <td className="col-recurrence" data-label={t('dl_recurrence')} title={frequency}>{frequency}</td>
        <td className="col-slip" data-label={t('dl_slip')}>{journal ? tx.check_slip_number || '-' : tx.slip_number ? <span className="ledger-slip">{tx.slip_number}</span> : '-'}</td>
        <td className="col-attachments" data-label={t('dl_attachments')}>{tx.attachments ? <InlineRowAction style={{cursor:'pointer'}} title={tx.attachments} onClick={openAttachment}><LineIcon name="paperclip"/></InlineRowAction> : '-'}</td>
        <td className="col-createdBy" data-label={t('dl_created_by')}><AuditName name={tx.created_by} at={tx.created_at}/></td>
        <td className="col-modifiedBy" data-label={t('dl_modified_by')}><AuditName name={tx.modified_by} at={tx.modified_at}/></td>
        <td className="col-recon" data-label={t('dl_reconciled')} style={{textAlign:'center'}}><Reconciliation tx={tx} s={{...s, reconcile:() => perform(s.reconcile), fast:() => perform(s.fast)}}/></td>
        <td className="col-mflags"><span className="mflag" title={recurring ? t('col_recurrence') : ''}>{recurring && <LineIcon name="repeat" size={15} />}</span>
            <span className="mflag" title={tx.attachments ? t('col_attachments') : ''} style={singleAttachment ? {cursor:'pointer'} : undefined}
                onClick={singleAttachment ? e => { e.stopPropagation(); openAttachment(); } : undefined}>{tx.attachments && <LineIcon name="paperclip" size={15} />}</span>
            <span className="mflag" title={tx.budget_id ? t('col_envelope') : ''}>{!!tx.budget_id && <LineIcon name="folder-simple" size={15} />}</span></td>
        <td className="col-actions mobile-card-actions"><RowActions tx={tx} s={s} pending={pending} perform={perform}/></td></tr>;
}

// Actions de ligne : « Modifier » reste direct, le reste (ignorer l'échéance, dupliquer, supprimer) passe dans « ⋯ »
function RowActions({tx,s,pending,perform}:{tx:LedgerTransaction;s:RowServices;pending:boolean;perform(action:(id:number)=>unknown):Promise<void>}) {
    const {t} = s;
    const trigger = useRef<HTMLButtonElement>(null);
    const list = useRef<HTMLDivElement>(null);
    const [place,setPlace] = useState<{top?:number;bottom?:number;right:number}|null>(null);
    const canSkip = !!tx.recurrence_id && (!!tx.is_skipped || !tx.reconciliation_date);
    useEffect(() => {
        if (!place) return;
        list.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
        const close = () => setPlace(null);
        const outside = (event:Event) => { if (event.target instanceof Node && !list.current?.contains(event.target) && !trigger.current?.contains(event.target)) close(); };
        const key = (event:KeyboardEvent) => {
            const items = [...(list.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
            const at = items.indexOf(document.activeElement as HTMLButtonElement);
            if (event.key === 'Escape' || event.key === 'Tab') { close(); if (event.key === 'Escape') trigger.current?.focus(); }
            else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
            }
        };
        const scroll = (event:Event) => { if (!list.current?.contains(event.target as Node)) close(); };
        document.addEventListener('pointerdown', outside, true);
        document.addEventListener('keydown', key);
        window.addEventListener('scroll', scroll, true);
        window.addEventListener('resize', close);
        return () => {
            document.removeEventListener('pointerdown', outside, true);
            document.removeEventListener('keydown', key);
            window.removeEventListener('scroll', scroll, true);
            window.removeEventListener('resize', close);
        };
    }, [place]);
    function toggle() {
        if (place) { setPlace(null); return; }
        const box = trigger.current!.getBoundingClientRect();
        const right = Math.max(8, window.innerWidth - box.right);
        setPlace(box.bottom + 150 > window.innerHeight ? {bottom:window.innerHeight - box.top + 4, right} : {top:box.bottom + 4, right});
    }
    const run = (action:() => unknown) => () => { setPlace(null); action(); };
    return <div className="row-actions-group">
        <button type="button" className="btn-action-icon btn-action-pencil" onClick={() => s.edit(tx.id)} title={t('tooltip_edit')} aria-label={t('tooltip_edit')}>
            <LineIcon name="pencil-simple" size={15} /></button>
        <button type="button" ref={trigger} className="btn-action-icon btn-action-more" aria-haspopup="menu" aria-expanded={!!place}
            onClick={toggle} title={t('label_more_actions')} aria-label={t('label_more_actions')}>⋯</button>
        {place && createPortal(<div ref={list} role="menu" className="row-actions-menu" style={{position:'fixed', ...place}}>
            {canSkip && <button type="button" role="menuitem" disabled={pending} onClick={run(() => perform(s.skip))}>
                <LineIcon name={tx.is_skipped ? 'arrow-counter-clockwise' : 'skip-forward'} size={15} /> {t(tx.is_skipped ? 'tooltip_unskip' : 'tooltip_skip')}</button>}
            <button type="button" role="menuitem" onClick={run(() => s.duplicate(tx.id))}><LineIcon name="clipboard-text" size={15} /> {t('tooltip_duplicate')}</button>
            <button type="button" role="menuitem" className="is-danger" disabled={pending} onClick={run(() => perform(s.remove))}>
                <LineIcon name="trash" size={15} /> {t('btn_delete')}</button>
        </div>, document.body)}
    </div>;
}
