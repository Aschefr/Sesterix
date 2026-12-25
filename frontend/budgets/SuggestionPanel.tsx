import {PrivateText} from '../common/privateText';
import {BudgetIcon as Icon} from './BudgetIcon';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {CommittedInput} from '../CommittedInput';
import {LineIcon} from '../layout/LineIcon';
import {createPortal} from 'react-dom';
import type {budgetSuggestions,Panel,Proposal} from './suggestions';

type Actions=Pick<typeof budgetSuggestions,'closeSuggestions'|'setSuggestionWindow'|'cancelSuggestionsAi'|'refineSuggestionsWithAi'|'setSuggestionMargin'|
    'resetSuggestionAmounts'|'toggleSuggestion'|'renameSuggestion'|'setSuggestionAmount'|'removeSuggestionCategory'|'dismissSuggestion'|'assignSuggestionCategory'|
    'applySuggestions'|'_sgMonthly'|'_sgKeep'>;
type Translate=(key:string,params?:Record<string,string|number>)=>string;
interface Props {
    sg:Panel; actions:Actions; isOrg:boolean; ai:boolean; marginOpen:boolean; setMarginOpen(open:boolean):void;
    t:Translate; money(amount:number):string;
}

function Elapsed({start,t}:{start?:number;t:Translate}) {
    const [now,setNow]=useState(Date.now);
    useEffect(()=>{const id=window.setInterval(()=>setNow(Date.now()),1000);return ()=>window.clearInterval(id);},[]);
    return <span id="sgElapsed" className="sg-elapsed">{t('sg_ai_elapsed',{s:Math.max(0,Math.round((now-(start ?? now))/1000))})}</span>;
}

function ProposalRow({proposal:p,index,actions,t,money}:Pick<Props,'actions'|'t'|'money'> & {proposal:Proposal;index:number}) {
    const annual=p.period==='yearly';
    const name=p.targetName || p.name;
    const examples=[...new Set(p.categories.flatMap(c=>p.catDetails[c]?.top_descs || []))].slice(0,3);
    const reason=p.kind==='recalibration' || !/^(Basé sur|Based on|Même type|Same kind|Dépense ponctuelle|One-off)/.test(p.reason) ? p.reason : '';
    const hint=reason || (p.kind!=='recalibration' && examples.length ? t('sg_examples',{list:examples.join(', ')}) : '');
    const label=p.kind==='recalibration' ? t('sg_amount_new') : p.targetId ? t('sg_amount_added') : t('sg_amount');
    let meta=annual ? t('sg_meta_yearly',{amount:money(actions._sgMonthly(p))}) : t('sg_meta_monthly');
    if(p.kind==='recalibration' || p.targetId) meta=t(p.kind==='recalibration' ? 'sg_meta_recalib' : 'sg_meta_addition',
        {from:money(p.currentAmount),to:money((p.kind==='recalibration' ? 0 : p.currentAmount)+(p.amount || 0))});
    return <li className={'sg-item '+(p.selected ? '' : 'is-off')} data-sg-target={p.targetId || undefined}>
        <input type="checkbox" className="sg-check" checked={p.selected} aria-label={t('sg_keep',{name})} onChange={e=>actions.toggleSuggestion(index,e.currentTarget.checked)}/>
        <div className="sg-main"><div className="sg-line">
            {p.targetId || (p.decisionId && p.kind!=='creation') ? <span className="sg-name">{name}</span> :
                <CommittedInput type="text" className="sg-name-input" value={p.name} maxLength={60} aria-label={t('sg_name')} onCommit={v=>{actions.renameSuggestion(index,v);return p.name;}}/>}
            <label className="sg-amount privacy-blur"><span className="sr-only sg-amount-label">{label}</span>{p.kind==='addition' && <span aria-hidden="true">+</span>}
                <CommittedInput type="number" inputMode="decimal" min="0" step="1" value={String(p.amount)} onCommit={v=>{actions.setSuggestionAmount(index,v);return String(p.amount);}}/>
                <span className="sg-unit">{t(annual ? 'sg_unit_year' : 'sg_unit_month')}</span></label>
        </div><div className="sg-meta privacy-blur">{meta}{p.exceptional && ' · '+t('sg_meta_oneoff')}</div>
        {p.categories.length>0 && !(p.categories.length===1 && p.categories[0].toLowerCase()===name.toLowerCase()) && <ul className="sg-cats">{p.categories.map(c=><li key={c} className="sg-cat"><span>{c}</span><span className="sg-cat-amt privacy-blur">{money(p.catAmounts[c] || 0)}</span>
            {!p.decisionId && <button type="button" className="sg-cat-x" aria-label={t('sg_remove_cat',{cat:c})} onClick={()=>actions.removeSuggestionCategory(index,c)}><Icon name="close" size={12}/></button>}</li>)}</ul>}
        {hint && <p className="sg-hint"><PrivateText text={hint}/></p>}
        {!!p.decisionId && <button type="button" className="sg-link sg-dismiss" onClick={()=>actions.dismissSuggestion(index)}><LineIcon name="x-circle" className="sg-dismiss-ico"/>{t('sg_dismiss')}</button>}</div>
    </li>;
}

function applyLabel(selected:Proposal[],t:Translate) {
    const c=selected.filter(p=>p.kind==='creation').length,a=selected.filter(p=>p.kind==='addition').length,r=selected.filter(p=>p.kind==='recalibration').length;
    if(r && (a || c)) return t('sg_apply_many',{n:selected.length});
    if(r) return t(r>1 ? 'sg_apply_recalib_many' : 'sg_apply_recalib_one',{n:r});
    if(a && c) return t('sg_apply_both',{c,a});
    if(a) return t(a>1 ? 'sg_apply_add_many' : 'sg_apply_add_one',{n:a});
    return t(c>1 ? 'sg_apply_create_many' : 'sg_apply_create_one',{n:c});
}

export function SuggestionPanel({sg,actions,t,money,isOrg,ai,marginOpen,setMarginOpen}:Props) {
    const close=useRef<HTMLButtonElement>(null);
    const [open,setOpen]=useState(false);
    const [applying,setApplying]=useState(false);
    async function apply() {
        if (applying) return;
        setApplying(true);
        try { await actions.applySuggestions(); }
        finally { setApplying(false); }
    }
    useLayoutEffect(()=>{
        const frame=requestAnimationFrame(()=>{setOpen(true);close.current?.focus();});
        const key=(e:KeyboardEvent)=>{if(e.key==='Escape') actions.closeSuggestions();};
        document.addEventListener('keydown',key);
        return ()=>{cancelAnimationFrame(frame);document.removeEventListener('keydown',key);};
    },[actions]);
    const proposals=sg.proposals, selected=proposals.filter(p=>actions._sgKeep(p));
    const busy=!!sg.loading, analysis=sg.source==='analysis';
    const monthly=selected.reduce((total,p)=>total+actions._sgMonthly(p),0);
    const salary=sg.meta?.regular_salary || 0, left=salary-(sg.meta?.already_engaged_monthly || 0)-monthly;
    const fixed=sg.meta?.fixed_categories || [];
    const groups=[['addition','sg_group_additions'],['recalibration','sg_group_recalibs'],['creation','sg_group_creations']];
    return <><div id="sgOverlay" className={'sg-overlay'+(open ? ' is-open' : '')} onClick={()=>actions.closeSuggestions()}/>
        <aside id="sgPanel" className={'sg-panel'+(open ? ' is-open' : '')} role="dialog" aria-modal="true" aria-labelledby="sgTitle">
            <header className="sg-head"><div className="sg-head-text"><h3 id="sgTitle">{t('sg_title')}</h3>
                <div id="sgSub" className="sg-sub">{analysis ? <label className="sg-window">{t('sg_sub_window')}{' '}
                    <select value={sg.windowMonths} disabled={busy} onChange={e=>actions.setSuggestionWindow(e.currentTarget.value)}>
                        {[3,6,12].map(n=><option key={n} value={n}>{t('sg_months',{n})}</option>)}</select></label> : t('sg_sub_autopilot')}</div></div>
                <button type="button" className="bv-icon-btn" data-sg-close="" ref={close} aria-label={t('btn_close')} onClick={()=>actions.closeSuggestions()}><Icon name="close" size={18}/></button></header>
            <div className="sg-body" id="sgBody">
                {(sg.loading==='deterministic' || sg.loading==='amounts') && <p className="sg-status" role="status"><span className="sg-spinner" aria-hidden="true"/>{t('sg_loading')}</p>}
                {sg.loading==='ai' && <div className="sg-status sg-status--ai" role="status"><span className="sg-spinner" aria-hidden="true"/><span>{t('sg_ai_running')} <Elapsed start={sg.aiStart} t={t}/></span>
                    <button type="button" className="btn btn-secondary bv-btn-compact" onClick={()=>actions.cancelSuggestionsAi()}>{t('btn_cancel')}</button></div>}
                {sg.notice && <p className="sg-note sg-note--warn" role="status">{sg.notice}</p>}{sg.error && <p className="sg-note sg-note--error" role="alert">{sg.error}</p>}
                {!busy && !proposals.length && !sg.unclassified.length && <div className="sg-empty"><p>{sg.empty || (sg.error ? '' : t('sg_empty'))}</p>
                    {sg.error && <button type="button" className="btn btn-secondary bv-btn-compact" onClick={()=>actions.setSuggestionWindow(sg.windowMonths)}>{t('sg_retry')}</button>}</div>}
                {proposals.length>0 && <><p className="sg-summary"><strong>{t(selected.length>1 ? 'sg_count_many' : 'sg_count_one',{n:selected.length})}</strong> · <span className="privacy-blur">{t('sg_per_month',{amount:money(monthly)})}</span>
                    {salary>0 && <> · <span className={'privacy-blur'+(left<0 ? ' sg-over' : '')}>{t(left>=0 ? (isOrg ? 'sg_left_org' : 'sg_left') : (isOrg ? 'sg_over_org' : 'sg_over'),{amount:money(Math.abs(left))})}</span></>}</p>
                    <div className="sg-tools">{ai && analysis && sg.engine!=='ai' && <button type="button" className="btn btn-secondary bv-btn-compact" disabled={busy} onClick={()=>actions.refineSuggestionsWithAi()}><Icon name="bulb" size={14}/><span>{t('sg_refine_ai')}</span></button>}
                        {analysis && <details className="sg-margin" open={marginOpen} onToggle={e=>setMarginOpen(e.currentTarget.open)}>
                            <summary>{t('sg_adjust')}<Icon name="chevronDown" size={14}/></summary>
                            <div className="sg-margin-body"><div className="sg-seg" role="radiogroup" aria-label={t('sg_adjust')}>
                                {([[1,'sg_margin_tight'],[2,'sg_margin_usual'],[4,'sg_margin_wide']] as const).map(([level,key])=><button key={level} type="button" role="radio"
                                    aria-checked={level===sg.sensitivity} className={level===sg.sensitivity ? 'is-on' : ''} disabled={busy} onClick={()=>actions.setSuggestionMargin(level)}>{t(key)}</button>)}
                            </div><p className="sg-hint">{t('sg_margin_hint')}</p>{proposals.some(p=>p.edited) && <button type="button" className="sg-link" onClick={()=>actions.resetSuggestionAmounts()}>{t('sg_reset_amounts')}</button>}</div>
                        </details>}</div>
                    {groups.map(([kind,key])=>{
                        const items=proposals.flatMap((proposal,index)=>proposal.kind===kind ? [<ProposalRow key={index} proposal={proposal} index={index} actions={actions} t={t} money={money}/>] : []);
                        return items.length ? <section key={kind} className="sg-group"><h4>{t(key)}</h4><ul className="sg-list">{items}</ul></section> : null;
                    })}
                </>}
                {sg.unclassified.length>0 && <section className="sg-group"><h4>{t('sg_group_unclassified')}</h4><p className="sg-hint">{t('sg_unclassified_hint')}</p>
                    <ul className="sg-loose">{sg.unclassified.map(({name})=><li key={name}><span>{name}</span>{proposals.length>0 && <select aria-label={t('sg_assign',{cat:name})} value="" onChange={e=>{if(e.currentTarget.value!=='') actions.assignSuggestionCategory(name,e.currentTarget.value);}}>
                        <option value="">{t('sg_assign_to')}</option>{proposals.map((p,i)=><option key={i} value={i}>{p.targetName || p.name}</option>)}</select>}</li>)}</ul></section>}
                {fixed.length>0 && <p className="sg-footnote">{t('sg_fixed_note',{names:fixed.slice(0,4).map(c=>c.name).join(', ')+(fixed.length>4 ? t('sg_and_more',{n:fixed.length-4}) : '')})}</p>}
            </div>
            <footer id="sgFoot" className="sg-foot"><button type="button" className="btn btn-secondary" data-sg-close="" onClick={()=>actions.closeSuggestions()}>{t('btn_cancel')}</button>
                <button type="button" className="btn btn-primary" id="sgApply" disabled={applying || sg.applying || busy || !selected.length} onClick={apply}>{applyLabel(selected,t)}</button></footer>
        </aside></>;
}

export const suggestionOutlets = new WeakMap<object,(props:Props|null)=>void>();

export function SuggestionOutlet({actions}:{actions:{leaveSuggestions?():void}}) {
    const [panel,setPanel]=useState<Props|null>(null);
    useLayoutEffect(()=>{
        suggestionOutlets.set(actions,setPanel);
        return ()=>{
            suggestionOutlets.delete(actions);
            actions.leaveSuggestions?.();
        };
    },[actions]);
    return panel && createPortal(<div id="sgPanelHost"><SuggestionPanel {...panel}/></div>,document.body);
}
