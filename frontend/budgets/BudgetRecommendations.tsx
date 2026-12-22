import {LineIcon} from '../layout/LineIcon';
import type {ReactNode} from 'react';
import {renderBudgetOutlet} from './BudgetOutlet';
import type {Notice,suggestionImpact} from './autopilot';

import { colon } from '../locale/punctuation';
type Impact=ReturnType<typeof suggestionImpact>;
export type BudgetStrip=
    | {kind:'analysis';deterministic:boolean;step:string;percent:number}
    | {kind:'monitor';collapsed:boolean;descriptionKey:string;lastRun:string}
    | {kind:'proposals';impact:Impact;count:number;lastRun:string};
interface Props {
    strip:BudgetStrip|null; items:Notice[]; held:string[]; money(amount:number):string;
    t(key:string,params?:Record<string,number|string>):string;
    history(tab?:string):void; refresh():void; toggle():void; review():void; dismissAll():void;
    openEnvelope(id:number):void; acknowledge():void;
}
const icons={
    history:<><path d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/><path d="M3.05 11a9 9 0 0 1 .5-2m1.8-3.4A9 9 0 0 1 11 3.05"/></>,
    refresh:<path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/>,
    expand:<><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></>,
    collapse:<line x1="5" y1="12" x2="19" y2="12"/>,
    dismiss:<><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></>,
    star:<path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>,
    table:<><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="9" y1="21" x2="9" y2="9"/></>,
    review:<path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4"/>,
};
function StripButton({icon,kind,title,text,onClick,primary=false}:{icon:keyof typeof icons;kind:string;title:string;text?:string;onClick():void;primary?:boolean}) {
    return <button type="button" className={'btn btn-'+(primary ? 'primary' : 'secondary')+' budget-strip-btn-'+kind} onClick={onClick} title={title} aria-label={text ? undefined : title}>
        <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={kind==='toggle' ? 2.5 : 2} strokeLinecap="round" strokeLinejoin="round">{icons[icon]}</svg>
        {text && <span className="btn-text">{text}</span>}</button>;
}
const titleStyle={display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'} as const;
function RecommendationStrip(props:Props) {
    const {strip,t,money}=props;
    if(!strip) return null;
    if(strip.kind==='analysis') {
        const {deterministic,percent,step}=strip;
        const label=t(deterministic ? 'budget_auto_det_analyzing_title' : 'budget_auto_ai_analyzing_title');
        return <div className="budget-suggestions-strip budget-strip-analyzing" role="region" aria-label={label}>
            <div className="budget-strip-left"><span className="budget-monitoring-pulse-dot" style={{background:'var(--accent)',boxShadow:'0 0 8px var(--accent)'}} title={label}/>
                <div className="budget-strip-info"><span className="budget-strip-title" style={titleStyle}><strong style={{color:'var(--accent)'}}><LineIcon name={deterministic ? 'lightning' : 'robot'}/> {label}</strong>
                    <span style={{fontSize:12,color:'var(--text-muted)'}}>{step || t(deterministic ? 'budget_auto_det_step_grouping' : 'budget_auto_ai_analyzing_step')}</span></span></div></div>
            <div className="budget-strip-right" style={{display:'flex',alignItems:'center',gap:12}}>
                <div className="budget-ai-progress-bar-wrap" role="progressbar" aria-label={label} aria-valuenow={percent} style={{width:130,height:7,background:'var(--border-color)',borderRadius:4,overflow:'hidden',position:'relative'}}>
                    <div id="budgetAiBannerProgressBar" style={{width:percent+'%',height:'100%',background:'var(--accent)',borderRadius:4,transition:'width 0.3s ease'}}/></div>
                <span style={{fontSize:12,fontWeight:700,color:'var(--text-muted)',minWidth:32}}>{percent}%</span></div></div>;
    }
    const history=t('budget_auto_btn_history_dismissed');
    const historyButton=<StripButton icon="history" kind="history" title={history} text={history} onClick={()=>props.history()}/>;
    const lastRun=strip.lastRun ? ' • '+t('budget_auto_last_analyzed')+' '+strip.lastRun : '';
    if(strip.kind==='monitor') {
        const title=t('budget_auto_active_monitoring_title'), desc=t(strip.descriptionKey)+lastRun;
        const toggle=t(strip.collapsed ? 'budget_auto_strip_expand_tt' : 'budget_auto_strip_collapse_tt');
        return <div className={'budget-suggestions-strip budget-strip-active-monitoring'+(strip.collapsed ? ' budget-strip-monitoring-collapsed' : '')} role="region" aria-label={title}>
            {strip.collapsed ? <div className="budget-strip-left" style={{cursor:'pointer'}} onClick={props.toggle} title={toggle}><span className="budget-monitoring-pulse-dot" title={title}/>
                <span className="budget-monitoring-title-text" style={{fontSize:12,color:'var(--text-muted)'}}>{title} {desc}</span></div> :
                <div className="budget-strip-left"><span className="budget-monitoring-pulse-dot" title={title}/><div className="budget-strip-info">
                    <span className="budget-strip-title" style={titleStyle}><strong className="budget-monitoring-title-text">{title}</strong><span className="budget-monitoring-desc-text">{desc}</span></span></div></div>}
            <div className="budget-strip-right">{!strip.collapsed && <>{historyButton}<StripButton icon="refresh" kind="refresh" title={t('budget_auto_btn_refresh_tt')} onClick={props.refresh}/></>}
                <StripButton icon={strip.collapsed ? 'expand' : 'collapse'} kind="toggle" title={toggle} onClick={props.toggle}/></div></div>;
    }
    const {count,impact}=strip;
    const {creationsCount:c,recalibsCount:r,netTotalImpact:net,recalibDelta:delta}=impact;
    const signed=(value:number)=>(value>=0 ? '+' : '')+money(value);
    const signClass=(value:number)=>value>=0 ? 'net-plus' : 'net-minus';
    const units=t('budget_strip_month_unit');
    const creations=t(c===1 ? 'budget_strip_creation_one' : 'budget_strip_creation_many',{n:c});
    const adjusts=t(r===1 ? 'budget_strip_adjust_one' : 'budget_strip_adjust_many',{n:r});
    const impactRow=(label:string,amount:ReactNode)=><div className="autopilot-tooltip-summary-row"><span className="autopilot-tooltip-cat-name">{label}</span><span className="autopilot-tooltip-cat-sum">{amount}</span></div>;
    const review=t('budget_suggestions_review_btn'),dismiss=t('budget_auto_btn_dismiss_all_month');
    return <div className="budget-suggestions-strip" role="region" aria-label={t('autopilot_budget_summary_title')}>
        <div className="budget-strip-left"><span className="budget-strip-icon"><LineIcon name="lightbulb"/></span><div className="budget-strip-info">
            <span className="budget-strip-title"><strong>{t(count===1 ? 'budget_strip_suggestion_one' : 'budget_strip_suggestion_many',{n:count})}</strong>{' '}
                <span className="budget-strip-sub">({[r && adjusts,c && creations].filter(Boolean).join(', ')}){lastRun}</span></span>
            <div className="autopilot-tooltip-wrapper budget-strip-tooltip-wrapper"><span className={'budget-strip-impact-pill '+signClass(net)} tabIndex={0} role="button" aria-label={t('autopilot_budget_summary_total_impact')}>
                <span>{t('budget_strip_net')}{colon()}<span className="privacy-blur">{signed(net)}{units}</span></span><span className="autopilot-info-icon"><LineIcon name="info"/></span></span>
                <div className="autopilot-tooltip-popover autopilot-summary-popover"><div className="autopilot-tooltip-title"><span><LineIcon name="chart-bar"/> {t('autopilot_budget_summary_title')}</span></div>
                    <div className="autopilot-tooltip-content">{c>0 && impactRow('✨ '+creations,<strong className="privacy-blur">+{money(impact.creationsTotal)}{units}</strong>)}
                        {r>0 && impactRow('📊 '+adjusts,<><span className="privacy-blur" style={{textDecoration:'line-through',opacity:0.7}}>{money(impact.recalibOldTotal)}</span> → <strong className="privacy-blur">{money(impact.recalibNewTotal)}</strong>{' '}
                            <span className={signClass(delta)+' privacy-blur'} style={{fontSize:12,marginLeft:4}}>({signed(delta)})</span></>)}
                        <div className="autopilot-tooltip-summary-divider"/><div className="autopilot-tooltip-summary-row" style={{fontWeight:700,color:'var(--text-main)',paddingTop:2}}>
                            <span>{t('autopilot_budget_summary_total_impact')} :</span><span className={signClass(net)+' privacy-blur'}>{signed(net)}{units}</span></div></div></div></div></div></div>
        <div className="budget-strip-right budget-strip-actions">{historyButton}<StripButton icon="dismiss" kind="dismiss" title={dismiss} text={dismiss} onClick={props.dismissAll}/>
            <StripButton primary icon={c ? 'star' : 'review'} kind="review" title={c ? t('budget_suggestions_btn_wizard') : review} text={review+' ('+count+')'} onClick={props.review}/>
            {c>0 && <StripButton icon="table" kind="quick" title={t('budget_suggestions_btn_table')} onClick={props.review}/>}</div></div>;
}

export function BudgetRecommendations(props:Props) {
    const {items,held,money,t}=props;
    return <>{items.length>0 && <section className="bv-notice" role="status"><div className="bv-notice-body"><h3>{t('bv_auto_notice_title')}</h3>
        <ul className="bv-auto-list">{items.map((it,i)=><li key={i} className="bv-auto-item">
            <button type="button" className="bv-auto-name" onClick={()=>props.openEnvelope(it.budget_id)}>{it.name}</button>
            <span className="bv-auto-meta">{t(it.created ? 'bv_auto_notice_created' : 'bv_auto_notice_extended')} · <span className="privacy-blur">
                {!it.created && it.old_amount!=null && Math.abs(it.old_amount-it.amount)>=0.01 ? t('bv_auto_notice_cap_raised',{from:money(it.old_amount),amount:money(it.amount)}) : t('bv_auto_notice_cap',{amount:money(it.amount)})}
            </span></span><span className="bv-auto-cats">{it.categories.join(', ')}</span></li>)}</ul>
        <p className="bv-auto-hint">{t('bv_auto_notice_hint')} <button type="button" className="bv-auto-link" onClick={()=>props.history('executed')}>{t('bv_auto_notice_history')}</button></p></div>
        <button type="button" className="btn btn-secondary bv-btn-compact" onClick={props.acknowledge}>{t('bv_notice_ok')}</button></section>}
        {held.length>0 && <section className="bv-notice" role="status"><div className="bv-notice-body"><h3>{t('bv_held_title')}</h3><p className="bv-auto-hint">{t('bv_held_body')}</p><p className="bv-auto-hint">{t('bv_held_names',{names:held.join(', ')})}</p></div></section>}
        {props.strip && <div className="bv-sugg-zone"><RecommendationStrip {...props}/></div>}</>;
}

export function mountBudgetRecommendations(host:HTMLElement,props:Props) {renderBudgetOutlet(host,<BudgetRecommendations {...props}/>);}
