import {PrivateText} from '../common/privateText';
import {createRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode} from 'react';
import {countdownLabel} from '../autopilot/status';
import type {WidgetDecision, WidgetStatus} from './cockpitAutopilot';
import {LineIcon} from '../layout/LineIcon';
import {budgetProposalKind} from '../autopilot/decisionRowModel';

import { percentSign } from '../locale/punctuation';
type Translate=(key:string)=>string;
interface Props {t:Translate; money(value:number):string; toggle():Promise<void>; refresh():Promise<void>; expire():void; navigate():void}
export const overviewPilot=createRef<{update(status:WidgetStatus,decisions:WidgetDecision[]):void;open():void;close():void}>();

function PilotIcon({size}:{size:number}) {
    return <svg className="ov-autopilot-svg" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"
        style={size===16?{color:'var(--accent)'}:undefined}>
        <circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="12" r="3"/><line x1="12" y1="15" x2="12" y2="21.5"/><line x1="2.5" y1="12" x2="9" y2="12"/><line x1="15" y1="12" x2="21.5" y2="12"/>
    </svg>;
}

function relativeTime(isoString: string) {
        if (!isoString) return '';
        try {
            const date = new Date(isoString);
            if (isNaN(date.getTime())) return '';
            const now = new Date();
            const diffMs = now.getTime() - date.getTime();
            const diffSec = Math.floor(diffMs / 1000);
            const diffMin = Math.floor(diffSec / 60);
            const diffHrs = Math.floor(diffMin / 60);
            const diffDays = Math.floor(diffHrs / 24);

            if (diffSec < 60) return "À l'instant";
            if (diffMin < 60) return `Il y a ${diffMin} min`;
            if (diffHrs < 24) return `Il y a ${diffHrs} h`;
            if (diffDays === 1) return `Hier ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
            return date.toLocaleDateString([], { day: 'numeric', month: 'short' });
        } catch (e) {
            return '';
        }
    }

function PilotDecision({d,t,money}:{d:WidgetDecision;t:Translate;money:Props['money']}) {
    let badgeClass = 'badge-blue';
    let typeLabel = t('autopilot_action_committed') || 'Saisie directe';
    let tooltipText = '';
    let icon = 'sparkle';

    if (d.decision_type === 'reconciliation' || d.decision_type === 'reconcile') {
        if (d.action === 'LINKED_COMING' || d.action === 'LINKED_COMING_PENDING_REVIEW') {
            badgeClass = 'badge-amber';
            typeLabel = t('autopilot_action_linked_coming') || 'Opération à venir liée';
            tooltipText = t('autopilot_action_linked_coming_desc') || 'L\'opération prévisionnelle a été rattachée à l\'annonce bancaire à venir.';
            icon = 'hourglass';
        } else if (d.action === 'AUTO_RECONCILED_DEVIANT') {
            badgeClass = 'badge-emerald';
            typeLabel = t('autopilot_action_deviant_confirmed') || 'Rapprochement ajusté';
            tooltipText = t('autopilot_action_deviant_confirmed_desc') || 'Le débit effectif a été pointé et le montant ajusté.';
            icon = 'lightning';
        } else {
            badgeClass = 'badge-emerald';
            typeLabel = t('autopilot_action_reconciled_confirmed') || 'Rapprochement confirmé';
            tooltipText = t('autopilot_action_reconciled_confirmed_desc') || 'Le débit effectif a été pointé et rapproché.';
            icon = 'check-circle';
        }
    } else if (d.action === 'AUTO_SKIPPED_UNRECONCILED' || d.decision_type === 'recurrence_skip') {
        badgeClass = 'badge-slate';
        typeLabel = t('autopilot_action_recurrence_skipped') || 'Échéance ignorée';
        tooltipText = t('autopilot_action_recurrence_skipped_desc') || 'Échéance récurrente non débitée après 30 jours : ignorée pour préserver l\'exactitude du solde.';
        icon = 'skip-forward';
    } else if (d.action === 'AUTO_CLOSED_SKIPPED' || d.decision_type === 'recurrence_close') {
        badgeClass = 'badge-slate';
        typeLabel = t('autopilot_action_recurrence_closed') || 'Abonnement clôturé';
        tooltipText = t('autopilot_action_recurrence_closed_desc') || 'Modèle de récurrence clôturé automatiquement après 3 échéances consécutives non prélevées.';
        icon = 'lock-simple';
    } else if (d.decision_type === 'recurrence_promotion' && d.details && d.details.decision_reason === 'first_month_fixed') {
        badgeClass = 'badge-purple';
        typeLabel = t('autopilot_action_first_month_recurrence') || 'Récurrence (1er mois)';
        tooltipText = t('autopilot_action_first_month_recurrence_desc') || '';
        icon = 'repeat';
    } else if (d.decision_type === 'recurrence' || d.decision_type === 'recurrence_promoted' || d.decision_type === 'recurrence_promotion') {
        badgeClass = 'badge-purple';
        typeLabel = t('autopilot_action_promoted') || 'Récurrence';
        icon = 'repeat';
    } else if (d.decision_type === 'recurrence_hike') {
        badgeClass = 'badge-purple';
        typeLabel = t('autopilot_action_hike') || 'Hausse propagée';
        icon = 'repeat';
    } else if (d.decision_type === 'budget_recurrence_sync') {
        badgeClass = 'badge-amber';
        typeLabel = t('autopilot_action_budget_synced') || 'Budget synchronisé';
        tooltipText = t('autopilot_action_budget_synced_desc') || 'Enveloppe budgétaire automatiquement mise à jour suite à l\'ajustement ou la promotion d\'une récurrence.';
        icon = 'target';
    } else if (d.decision_type === 'budget_enrichment_suggestion') {
        badgeClass = 'badge-amber';
        typeLabel = t('autopilot_action_budget_enriched') || 'Catégorie rattachée';
        tooltipText = t('autopilot_action_budget_enriched_desc') || 'Nouvelle catégorie de dépense récurrente intégrée automatiquement à une enveloppe budgétaire existante.';
        icon = 'target';
    } else if (budgetProposalKind(d)) {
        const kind = budgetProposalKind(d)!;
        badgeClass = /_(dismissed|expired)$/.test(kind) ? 'badge-slate' : 'badge-amber';
        typeLabel = t('autopilot_action_' + kind);
        icon = 'target';
    } else if (d.decision_type === 'transfer_link') {
        badgeClass = 'badge-blue';
        typeLabel = t('autopilot_action_transfer_linked') || 'Virement lié';
        tooltipText = t('autopilot_action_transfer_linked_desc') || 'Virement interne détecté et automatiquement rapproché entre vos comptes.';
        icon = 'link';
    } else if (d.action === 'AUTO_COMMIT_COMING') {
        badgeClass = 'badge-blue';
        typeLabel = t('autopilot_action_coming_detected') || 'Débit à venir';
        tooltipText = t('autopilot_action_coming_detected_desc') || 'Opération bancaire à venir annoncée par la banque.';
        icon = 'hourglass';
    }

    let amount:ReactNode='';
    let color='text-main';
    const proposal=budgetProposalKind(d);
    if (badgeClass==='badge-slate' && !proposal) {
        amount=<span style={{textDecoration:'line-through',opacity:0.65}}>-{money(Math.abs(d.amount))}</span>;
        color='text-muted';
    } else if (d.decision_type==='budget_recurrence_sync' && d.details?.old_amount!==undefined && d.details.new_amount!==undefined) {
        amount=<><span style={{fontSize:11,opacity:0.7}}>{money(d.details.old_amount)} →</span> {money(d.details.new_amount)}</>;
    } else if (proposal && proposal!=='budget_created' && proposal!=='budget_recalibrated' && d.amount!=null && Math.abs(d.amount)>=0.005) {
        amount=money(Math.abs(d.amount));
        color=badgeClass==='badge-slate' ? 'text-muted' : 'text-main';
    } else if (d.amount!=null && Math.abs(d.amount)>=0.005) {
        amount=(d.amount>0?'+':'')+money(d.amount);
        if (d.amount>0 && d.decision_type!=='transfer_link') color='text-green';
    } else {
        amount='—';
        color='text-muted';
    }
    const tone=badgeClass.replace('badge-','');
    const category=d.category && d.category!=='—' ? d.category : '';
    return <div className={'ov-ap-decision-card is-'+tone}><span className="ov-ap-decision-ico" aria-hidden="true"><LineIcon name={icon} size={16}/></span>
        <div className="ov-ap-decision-left">
        <span className="ov-ap-decision-label" title={d.label || ''}><PrivateText text={d.label || 'Opération'}/></span>
        <span className="ov-ap-decision-cat"><span className={'ov-ap-decision-badge '+badgeClass} title={tooltipText}>{typeLabel}</span>{category && <> · {category}</>}</span></div>
        <div className="ov-ap-decision-right"><span className={'ov-ap-decision-amount '+color+' privacy-blur'}>{amount}</span>
        <span className="ov-ap-decision-time">{d.created_at && relativeTime(d.created_at)}</span></div></div>;
}

export function OverviewPilot({t,money,toggle,expire,refresh,navigate}:Props) {
    const [model,setModel]=useState<{status:WidgetStatus; decisions:WidgetDecision[]; end:number|null}>();
    const [open,setOpen]=useState(false);
    const [remaining,setRemaining]=useState(0);
    const [saving,setSaving]=useState(false);
    const widget=useRef<HTMLDivElement>(null);
    const openedAt=useRef(0);
    const hideTimer=useRef<number|undefined>(undefined);
    const callbacks=useRef({expire,refresh});
    useEffect(()=>{callbacks.current={expire,refresh};},[expire,refresh]);
    const keep=()=>window.clearTimeout(hideTimer.current);
    const close=()=>{keep();setOpen(false);};
    const show=()=>{keep();openedAt.current=Date.now();setOpen(true);};
    const schedule=()=>{if(window.innerWidth>1024){keep();hideTimer.current=window.setTimeout(close,280);}};
    useImperativeHandle(overviewPilot,()=>({
        open:show,close,update(status,decisions) {
            const seconds=status.next_execution_countdown_seconds;
            setRemaining(Math.max(0,seconds ?? 0));
            setModel({status,decisions,end:seconds==null?null:Date.now()+seconds*1000});
        },
    }),[]);
    useEffect(()=>()=>window.clearTimeout(hideTimer.current),[]);
    useEffect(()=>{
        if (!open) return;
        const outside=(e:MouseEvent)=>{if(e.target instanceof Node && !widget.current?.contains(e.target)) close();};
        document.addEventListener('click',outside);
        return ()=>document.removeEventListener('click',outside);
    },[open]);
    useEffect(()=>{
        if (!model?.status.is_enabled || model.end==null) return;
        const end=model.end;
        let refreshTimer:number|undefined;
        const tick=()=>{
            const seconds=Math.max(0,Math.floor((end-Date.now())/1000));
            setRemaining(seconds);
            if (seconds===0 && refreshTimer===undefined) {
                callbacks.current.expire();
                refreshTimer=window.setTimeout(()=>void callbacks.current.refresh(),3500);
            }
        };
        tick();
        const timer=window.setInterval(tick,1000);
        return ()=>{window.clearInterval(timer);window.clearTimeout(refreshTimer);};
    },[model]);
    const status=model?.status, enabled=!!status?.is_enabled;
    // La pastille compte les opérations à vérifier pas encore vues : son infobulle le dit (la carte « À faire » les compte toutes)
    const unseen=status?.unseen_review_count;
    const badge=unseen ?? status?.review_queue_count ?? 0;
    const badgeTitle=t(unseen!=null?'nav_pilot_new_reviews':'nav_pilot_reviews').replace('{count}',String(badge));
    const hrs=Math.floor(remaining/3600), mins=Math.floor((remaining%3600)/60);
    const chipIcon=!enabled?'pause-circle':model?.end==null?'lightning':'hourglass';
    const chipText=!enabled?t('overview_autopilot_timer_chip_paused'):model?.end==null?t('overview_autopilot_timer_chip_ondemand')
        :(remaining<=0?'Imminent':(hrs>0?hrs+'h ':'')+mins+'m');
    const chip=<><LineIcon name={chipIcon} size={12} /> {chipText}</>;
    const last=status?.last_execution_at || status?.last_run_at;
    const muted={color:'var(--text-muted)',fontSize:11};
    return <div ref={widget} className="overview-autopilot-widget" id="ovAutopilotWidget">
        <button type="button" className={'overview-autopilot-btn '+(enabled?'is-active':'is-inactive')+(model?' has-chip':'')} id="ovAutopilotBtn"
            onClick={e=>{e.stopPropagation();e.preventDefault();if(!open) show();else if(Date.now()-openedAt.current>=400) close();}}
            onMouseEnter={()=>{if(window.innerWidth>1024) show();}} onMouseLeave={schedule} aria-haspopup="dialog" aria-expanded={open}
            title={t(model?(enabled?'overview_autopilot_btn_active':'overview_autopilot_btn_inactive'):'overview_autopilot_btn')}>
            <span className="overview-autopilot-icon"><PilotIcon size={15}/></span>
            <span className="overview-autopilot-label" id="ovAutopilotLabel">{t('overview_autopilot_btn')}</span>
            <span className="overview-autopilot-dot" id="ovAutopilotDot"/>
            <span className="overview-autopilot-timer-chip" id="ovAutopilotTimerChip" style={{display:model?'inline-flex':'none'}}>{model && chip}</span>
            <span className="overview-autopilot-badge" id="ovAutopilotBadge" style={{display:badge>0?'inline-flex':'none'}} title={badge>0?badgeTitle:undefined}>{badge>99?'99+':badge}</span>
        </button>
        <div id="ovAutopilotBackdrop" className={'ov-autopilot-backdrop'+(open && window.innerWidth<=768?' active':'')}
            style={{display:open && window.innerWidth<=768?'block':'none'}} onClick={close}/>
        <div id="ovAutopilotPopover" className={'overview-autopilot-popover'+(open?' active':'')} role="dialog" style={{display:open?'block':'none'}} onMouseEnter={keep} onMouseLeave={schedule}>
            {!model ? <div className="ov-ap-popover-body" style={{padding:16,textAlign:'center',color:'var(--text-muted)'}}><LineIcon name="hourglass" size={14}/> {t('loading')}</div> : <>
            <div className="ov-ap-popover-header"><div className="ov-ap-popover-title-row">
                <div className="ov-ap-popover-title"><PilotIcon size={16}/><span>{t('overview_autopilot_popover_title')}</span></div>
                <div className="ov-ap-toggle-switch-wrapper"><span className={'ov-ap-status-pill '+(enabled?'is-active':'is-inactive')}>{t(enabled?'autopilot_status_active':'autopilot_status_inactive')}</span>
                    <label className="ov-ap-switch" title={enabled?'Désactiver':'Activer'}><input type="checkbox" role="switch" aria-label={t('overview_autopilot_popover_title')} id="ovApQuickToggle" checked={enabled} disabled={saving}
                        onChange={async()=>{setSaving(true);try{await toggle();}finally{setSaving(false);}}}/><span className="ov-ap-slider"/></label>
                    <button type="button" className="ov-ap-close-btn" onClick={close} title={t('btn_close')} aria-label={t('btn_close')}><LineIcon name="x" size={16}/></button>
                </div></div>
                <div className="ov-ap-timing-grid"><div className="ov-ap-timing-card">
                    <div className="ov-ap-timing-label"><LineIcon name="clock-counter-clockwise" size={15}/><span>{t('overview_autopilot_last_exec')}</span></div>
                    <div className="ov-ap-timing-value" title={last?new Date(last).toLocaleString():''}>{last?<>{relativeTime(last)} <span style={{opacity:0.75,fontSize:10}}>({new Date(last).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})})</span></>
                        :<span style={muted}>{t('overview_autopilot_no_past_exec')}</span>}</div></div>
                    <div className="ov-ap-timing-card"><div className="ov-ap-timing-label"><LineIcon name="clock" size={15}/><span>{t('overview_autopilot_next_exec')}</span></div>
                    <div className="ov-ap-timing-value" id="ovApNextTimingValue">{enabled && status?.bank_auto_sync_enabled && model.end!=null ? <>
                        <span id="ovApNextCountdownBadge" className="ov-ap-countdown-badge">{remaining<=0?t('overview_autopilot_next_exec_imminent'):countdownLabel(remaining,true)}</span>
                        {!status.vault_unlocked && <span style={{fontSize:9.5,color:'var(--warning)',display:'block',marginTop:2}} title={t('overview_autopilot_next_exec_vault_locked')}><LineIcon name="lock-simple" size={11}/> {t('autopilot_vault_locked')}</span>}</>
                        :<span style={muted}>{t(enabled?'overview_autopilot_next_exec_ondemand':'overview_autopilot_btn_inactive')}</span>}</div></div>
                    <div className="ov-ap-timing-card"><div className="ov-ap-timing-label"><LineIcon name="target" size={15}/><span>{t('overview_autopilot_tolerance')}</span></div>
                    <div className="ov-ap-timing-value">{Math.round(status?.threshold || 85)}{percentSign()}</div></div></div>
            </div>
            <div className="ov-ap-popover-body"><div className="ov-ap-section-title"><span>{t('overview_autopilot_recent_actions')}</span>
                {model.decisions.length>0 && <span className="ov-ap-actions-count">{model.decisions.length}</span>}</div>
                {model.decisions.length ? model.decisions.map((d,index)=><PilotDecision key={d.id ?? index} d={d} t={t} money={money}/>)
                    : <div className="ov-ap-empty-state"><div className="ov-ap-empty-icon"><LineIcon name={enabled?'shield-check':'moon'} size={26}/></div>
                        <div className="ov-ap-empty-text">{t(enabled?'overview_autopilot_no_actions_active':'overview_autopilot_no_actions_inactive')}</div></div>}
            </div>
            <div className="ov-ap-popover-footer"><button type="button" className="ov-ap-footer-btn" onClick={()=>{close();navigate();}}>
                <span className="ov-ap-footer-text"><LineIcon name="sliders-horizontal" size={16}/>{t('overview_autopilot_open_center')}</span><LineIcon name="caret-right" size={16} className="ov-ap-footer-arrow"/></button></div></>}
        </div></div>;
}
