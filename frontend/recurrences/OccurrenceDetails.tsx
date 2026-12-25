import {PrivateText} from '../common/privateText';
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {LineIcon} from '../layout/LineIcon';
import {formatCurrency} from '../common/format';
import type {Occurrence} from './series';
import {usePhoneLayout} from '../layout/usePhoneLayout';
import {OccurrencesPhone} from './OccurrencesPhone';
import {occurrenceActions, occurrenceStatus, statusIcon, statusTone, useOccurrenceDraft} from './occurrenceEditor';
type T=(key:string)=>string;
type AutoSkip={detailedTip:string;shortBadgeText:string}|null;
export interface OccurrenceDetailsProps {
    id:number;transactions:Occurrence[];closed:boolean;modified:Set<number>;saved?:'saving'|'saved';last?:{txId:number;oldAmount:number}|null;
    auto(tx:Occurrence):AutoSkip;save():void;edit():void;toggleClosed():void;remove():void;segment(tx:number,el:HTMLElement):void;
    change(id:number,patch:Partial<Pick<Occurrence,'amount'|'date_operation'>>):void;
    propagate(id:number):void;undo():void;restore(id:number):void;t:T;
    /** Actions de la fiche d'une échéance (mêmes que le menu de l'échéance) */
    skip?(id:number):void;reconcile?(id:number):void;confirm?(id:number):void;openOperation?(id:number):void;
}

// Ordinateur : la liste du téléphone (date, état, montant), versée en colonnes dans l'ordre du calendrier pour
// occuper la largeur sans défilement intérieur. Un clic ouvre la fiche de l'échéance, ancrée sous sa ligne ;
// les actions de la série, nommées, sont au pied avec le résumé de l'année.
const lang=()=>window.i18n?.lang || 'fr';
const isoDay=(date:string)=>date.split('T')[0];
const asDate=(date:string)=>new Date(isoDay(date)+'T12:00:00');
const shortDay=(date:string)=>asDate(date).toLocaleDateString(lang(),{day:'numeric',month:'short'});
const weekDay=(date:string)=>asDate(date).toLocaleDateString(lang(),{weekday:'short',day:'numeric'});
const monthName=(date:string)=>asDate(date).toLocaleDateString(lang(),{month:'long'});

function OccurrenceCard({tx,anchor,props,close}:{tx:Occurrence;anchor:HTMLElement;props:OccurrenceDetailsProps;close():void}) {
    const {t}=props;
    const {status,label,tip,disabled}=occurrenceStatus(tx,props);
    const {date,setDate,amount,setAmount,following,setFollowing,save}=useOccurrenceDraft(tx,props,close);
    const panel=useRef<HTMLDivElement>(null);
    const [position,setPosition]=useState<{left:number;top:number}|null>(null);
    useLayoutEffect(()=>{
        const place=()=>{
            if(!panel.current) return;
            const rect=anchor.getBoundingClientRect(),width=panel.current.offsetWidth,height=panel.current.offsetHeight;
            const left=Math.min(window.innerWidth-width-10,Math.max(10,rect.right-width));
            const below=rect.bottom+6+height<=window.innerHeight || rect.top-height-6<10;
            setPosition({left,top:below ? rect.bottom+6 : rect.top-height-6});
        };
        place();
        window.addEventListener('scroll',place,true);
        window.addEventListener('resize',place);
        return ()=>{window.removeEventListener('scroll',place,true);window.removeEventListener('resize',place);};
    },[anchor]);
    useEffect(()=>{
        panel.current?.querySelector<HTMLElement>('input:not(:disabled), button')?.focus({preventScroll:true});
        const outside=(event:MouseEvent)=>{
            if(event.target instanceof Node && !panel.current?.contains(event.target) && !anchor.contains(event.target)) close();
        };
        const escape=(event:KeyboardEvent)=>{
            if(event.key!=='Escape') return;
            event.preventDefault();
            close();
            if(anchor.isConnected) anchor.focus({preventScroll:true});
        };
        const observer=new MutationObserver(()=>{if(!anchor.isConnected) close();});
        observer.observe(document.body,{subtree:true,childList:true});
        document.addEventListener('mousedown',outside);
        document.addEventListener('keydown',escape);
        return ()=>{observer.disconnect();document.removeEventListener('mousedown',outside);document.removeEventListener('keydown',escape);};
    },[anchor,close]);
    const run=(action:()=>void)=>{close();action();};
    const title='recOccCardTitle'+tx.id;
    return createPortal(<div ref={panel} className="rec-occ-card" role="dialog" aria-labelledby={title}
        style={position ? position : {visibility:'hidden',left:0,top:0}} onClick={event=>event.stopPropagation()}>
        <div className="rec-occ-card-head">
            <div className="rec-occ-card-grow">
                <div className="rec-occ-card-title" id={title}>{t('rec_phone_occ_title').replace('{date}',shortDay(tx.date_operation))}</div>
                <div className={'rec-occ-status is-'+statusTone[status]}><LineIcon name={statusIcon[status]}/><span>{label}</span></div>
            </div>
            <button type="button" className="rec-occ-icon" aria-label={t('btn_close')} onClick={close}><LineIcon name="x"/></button>
        </div>
        {tip && <p className="rec-occ-card-tip">{tip}</p>}
        <form onSubmit={event=>{event.preventDefault();if(!disabled) save();}}>
            <label className="rec-occ-field"><span>{t('rec_phone_date')}</span>
                <input type="date" className="num" value={date} disabled={disabled} onChange={event=>setDate(event.target.value)}/></label>
            <label className="rec-occ-field"><span>{t('rec_col_amount')}</span>
                <input type="number" step="0.01" className="num privacy-blur" value={amount} disabled={disabled} onChange={event=>setAmount(event.target.value)}/></label>
            {!disabled && <label className="rec-occ-switch"><span>{t('rec_phone_apply_following')}</span>
                <input type="checkbox" role="switch" checked={following} onChange={event=>setFollowing(event.target.checked)}/></label>}
            <div className="rec-occ-card-acts">
                {occurrenceActions(tx,props).map(action=><button type="button" key={action.key} className="rec-occ-card-act" onClick={()=>run(action.run)}>
                    <LineIcon name={action.icon}/><span>{action.label}</span>{action.chevron && <LineIcon name="caret-right" className="rec-occ-chev"/>}</button>)}
            </div>
            <div className="rec-occ-card-foot">
                {disabled ? <button type="button" className="btn btn-secondary" onClick={close}>{t('btn_close')}</button> : <>
                    <button type="button" className="btn btn-secondary" onClick={close}>{t('btn_cancel')}</button>
                    <button type="submit" className="btn btn-primary">{t('btn_save')}</button></>}
            </div>
        </form>
    </div>,document.body);
}

function OccurrenceRow({tx,props,grouped,next,open,select}:{tx:Occurrence;props:OccurrenceDetailsProps;grouped:boolean;next:boolean;open:boolean;select(anchor:HTMLElement):void}) {
    const {status,label,tip,skipped,reconciled,adjusted}=occurrenceStatus(tx,props);
    const classes=['rec-occ-row',skipped ? 'is-skipped' : reconciled ? 'is-past' : '',adjusted ? 'is-adjusted' : '',next ? 'is-next' : '',
        props.modified.has(tx.id) ? 'is-modified' : '',open ? 'is-open' : ''].filter(Boolean).join(' ');
    return <button type="button" className={classes} data-occurrence-id={tx.id} title={tip || undefined} aria-haspopup="dialog" aria-expanded={open}
        onClick={event=>select(event.currentTarget)}>
        <span className="rec-occ-day num">{grouped ? weekDay(tx.date_operation) : shortDay(tx.date_operation)}</span>
        <span className={'rec-occ-status is-'+statusTone[status]}><LineIcon name={statusIcon[status]}/><span>{label}</span></span>
        <span className="rec-occ-amount num privacy-blur">{formatCurrency(tx.amount)}</span>
        <LineIcon name="caret-right" className="rec-occ-chev"/>
    </button>;
}

function OccurrencesDesktop(props:OccurrenceDetailsProps) {
    const {transactions,t,closed,saved,last}=props;
    const [open,setOpen]=useState<{id:number;anchor:HTMLElement}|null>(null);
    const close=useRef(()=>setOpen(null)).current;
    const flags=transactions.map(tx=>occurrenceStatus(tx,props));
    const skipped=flags.filter(flag=>flag.skipped).length;
    const reconciled=flags.filter(flag=>flag.reconciled).length;
    const yearTotal=transactions.reduce((sum,tx,index)=>flags[index].skipped ? sum : sum+tx.amount,0);
    const today=new Date().toISOString().slice(0,10);
    const next=transactions.find((tx,index)=>!flags[index].skipped && !flags[index].reconciled && isoDay(tx.date_operation)>=today)?.id;
    // Plusieurs échéances dans un même mois (hebdomadaire…) : un intitulé par mois pour s'y retrouver
    const months=new Map<string,Occurrence[]>();
    for (const tx of transactions) months.set(tx.date_operation.slice(0,7),[...(months.get(tx.date_operation.slice(0,7)) ?? []),tx]);
    const grouped=[...months.values()].some(list=>list.length>1);
    const pending=transactions.filter(tx=>props.modified.has(tx.id)).length;
    const undo=last && transactions.some(tx=>tx.id===last.txId);
    const current=open ? transactions.find(tx=>tx.id===open.id) : undefined;
    const row=(tx:Occurrence)=><OccurrenceRow key={tx.id} tx={tx} props={props} grouped={grouped} next={tx.id===next} open={open?.id===tx.id}
        select={anchor=>setOpen(open?.id===tx.id ? null : {id:tx.id,anchor})}/>;
    const summary=[t('rec_occ_summary').replace('{year}',transactions[0]?.date_operation.slice(0,4) ?? '')
        .replace('{n}',String(reconciled)).replace('{total}',String(transactions.length-skipped)),
        skipped ? t('rec_occ_skipped').replace('{n}',String(skipped)) : '',
        t('rec_occ_year_total').replace('{amount}',formatCurrency(Math.abs(yearTotal)))].filter(Boolean).join(' · ');
    return <div className="rec-occ">
        {transactions.length ? <div className="rec-occ-list">
            {grouped ? [...months.entries()].map(([month,list])=><div key={month} className="rec-occ-group">
                <div className="rec-occ-month"><span>{monthName(list[0].date_operation)}</span>
                    <span className="num privacy-blur">{formatCurrency(Math.abs(list.reduce((sum,tx)=>sum+(occurrenceStatus(tx,props).skipped ? 0 : tx.amount),0)))}</span></div>
                {list.map(row)}</div>) : transactions.map(row)}
        </div> : <p className="rec-occ-empty">{t('msg_no_operations_this_year')}</p>}
        <div className={'rec-occ-foot'+(pending ? ' is-dirty' : '')}>
            {pending ? <>
                <span className="rec-occ-sum">{t('rec_occ_pending').replace('{n}',String(pending))}</span>
                <span className="rec-occ-spacer"/>
                <button type="button" className="btn btn-primary" onClick={props.save} disabled={saved==='saving'}>{saved==='saving' ? '…' : t('btn_save')}</button>
            </> : <>
                <span className="rec-occ-sum num"><PrivateText text={summary}/>{saved==='saved' && <span className="rec-occ-saved"><LineIcon name="check-plain"/>{t('btn_saved')}</span>}</span>
                {undo && <button type="button" className="rec-occ-act" onClick={props.undo}><LineIcon name="arrow-counter-clockwise"/>
                    <PrivateText text={t('rec_phone_undo').replace('{amount}',formatCurrency(last.oldAmount))}/></button>}
                <span className="rec-occ-spacer"/>
                <button type="button" className="rec-occ-act" onClick={props.edit}><LineIcon name="pencil-simple"/>{t('rec_occ_edit_series')}</button>
                <button type="button" className="rec-occ-act" onClick={props.toggleClosed}><LineIcon name={closed ? 'lock-simple-open' : 'pause-circle'}/>{t(closed ? 'rec_phone_reopen' : 'rec_phone_close')}</button>
                <button type="button" className="rec-occ-act is-danger" onClick={props.remove}><LineIcon name="trash"/>{t('tooltip_delete')}</button>
            </>}
        </div>
        {current && open && <OccurrenceCard key={current.id} tx={current} anchor={open.anchor} props={props} close={close}/>}
    </div>;
}

export function OccurrenceDetails(props:OccurrenceDetailsProps) {
    const phone=usePhoneLayout(768);
    return phone ? <OccurrencesPhone {...props}/> : <OccurrencesDesktop {...props}/>;
}
