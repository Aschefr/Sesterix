import {PrivateText} from '../common/privateText';
import {createContext, Fragment, useContext, useRef, useState, type ReactNode} from 'react';
import {SeenBadge, shownPercent, useSeenFigure} from '../common/seenFigure';
import {BudgetIcon} from './BudgetIcon';
import {LineIcon} from '../layout/LineIcon';
import {useDismissibleMenu} from '../layout/useDismissibleMenu';
import {gaugeWidths} from './envelopeTotals';
import {AllocationForm,type InlineAllocationProps} from './EnvelopeDetail';
import {t,tp} from './labels';

export interface EnvelopeCardModel {
    id:number; name:string; tone:string; closed?:boolean; savings?:boolean; locked?:boolean; pinned?:boolean;
    amount:string; limit:string; status:string; meta?:string; categories?:string[]; added?:string[];
    pct:number; plannedPct:number; pace?:number; change?:string; issue?:string|null; suggestion?:string;
    year:number; month:number;
    /** Dépensé suivi par « dernier chiffre vu » (identifiant avec sa période) */
    figure?:{id:string; value:number};
    /** Ligne d'enveloppe : plafond (le reste s'en déduit), mot qui remplace le reste (« Épuisée »), note sous la barre,
        état court pour « À surveiller », icône, et « pas encore entamée » */
    limitValue?:number; leftWord?:string; note?:string; short?:string; icon?:string; idle?:boolean;
}
export interface EnvelopeActions {
    showDetail(id:number,name:string,year:number,month:number):void;
    /** Épingle ou retire l'enveloppe de la barre latérale (absent : l'entrée de menu n'apparaît pas) */
    togglePin?(id:number):void|Promise<void>;
    editBudget(id:number):void; deleteBudget(id:number):void; showAllocationForm(id:number):Promise<InlineAllocationProps>|void; openReviewModalForBudget(id:number):void;
}
type AllocationPanel = {id:number;props:InlineAllocationProps};
const AllocationContext=createContext<{
    panel:AllocationPanel|null;
    open(id:number,load:()=>Promise<InlineAllocationProps>|void):void;
    close():void;
}|null>(null);

export function AllocationProvider({children}:{children:ReactNode}) {
    const [panel,setPanel]=useState<AllocationPanel|null>(null);
    const sequence=useRef(0);
    async function open(id:number,load:()=>Promise<InlineAllocationProps>|void) {
        const request=++sequence.current;
        setPanel(null);
        const props=await load();
        if (props && request===sequence.current) setPanel({id,props});
    }
    return <AllocationContext.Provider value={{panel,open,close:()=>setPanel(current=>current===panel ? null : current)}}>{children}</AllocationContext.Provider>;
}

function IconButton({icon,title,label=title,onClick}:{icon:string;title:string;label?:string;onClick():void}) {
    return <button type="button" className={'bv-icon-btn' + (icon === 'trash' ? ' bv-icon-btn--danger' : '')}
        onClick={onClick} aria-label={label} title={title}><BudgetIcon name={icon}/></button>;
}
function CardNote({issue=false,onClick,children}:{issue?:boolean;onClick():void;children:ReactNode}) {
    return <button type="button" className={'bv-env-sugg' + (issue ? ' bv-env-issue' : '')}
        onClick={event=>{event.stopPropagation();onClick();}}><BudgetIcon name={issue?'alert':'bulb'} size={14}/><span>{children}</span></button>;
}
function CategorySummary({categories,added=[]}:{categories:string[];added?:string[]}) {
    const ordered=[...categories.filter(c=>added.includes(c)),...categories.filter(c=>!added.includes(c))];
    return <>{ordered.slice(0,3).map((c,index)=><Fragment key={index}>{index>0 && ', '}{added.includes(c) ? <mark className="bv-changed-cat">{c}</mark> : c}</Fragment>)}
        {ordered.length>3 && ' +' + (ordered.length-3)}</>;
}
// Enveloppe d'une seule catégorie qui porte le même nom : inutile de répéter ce nom sous le titre
function sameAsName(card:EnvelopeCardModel) {
    return card.categories?.length===1 && card.categories[0]===card.name;
}
export function EnvelopeGauge({pct,plannedPct,pace,savings}:Pick<EnvelopeCardModel,'pct'|'plannedPct'|'pace'|'savings'>) {
    const {fill,preview}=gaugeWidths(pct,plannedPct);
    return <div className="bv-env-bar" role={savings?undefined:'img'} aria-label={savings?undefined:tp('bv_bar_label',{pct:Math.round(pct)},'{pct} % utilisés')}>
        <span className="bv-env-fill" style={{width:fill+'%'}}/>
        {preview>0 && <span className="bv-env-planned" style={{left:fill+'%',width:preview+'%'}}/>}
        {pace!==undefined && <span className="bv-env-pace" style={{left:Math.min(pace,100)+'%'}}
            title={tp('bv_pace_marker',{pct:Math.round(pace)},"Rythme attendu aujourd'hui : {pct} %")}/>}
    </div>;
}
// Actions d'une ligne : rangées dans « ⋯ » (le clic sur la ligne ouvre le détail)
function RowMenu({card,actions}:{card:EnvelopeCardModel;actions:EnvelopeActions}) {
    const {open,setOpen,wrapper,trigger}=useDismissibleMenu();
    const more=t('label_more_actions',"Plus d'actions");
    return <div className="bv-row-menu" ref={wrapper}>
        <button type="button" ref={trigger} className="bv-icon-btn bv-row-more" aria-haspopup="menu" aria-expanded={!!open}
            aria-label={more+' '+card.name} title={more} onClick={()=>setOpen(previous=>!previous)}><LineIcon name="dots-three" size={18}/></button>
        <div className="bv-tools-menu bv-row-menu-list" role="menu" hidden={!open}>
            {actions.togglePin && <button type="button" role="menuitem" onClick={()=>{setOpen(false);void actions.togglePin?.(card.id);}}><BudgetIcon name="pin"/>
                <span>{card.pinned ? t('bv_unpin_sidebar','Retirer de la barre latérale') : t('bv_pin_sidebar','Épingler dans la barre latérale')}</span></button>}
            <button type="button" role="menuitem" onClick={()=>{setOpen(false);actions.editBudget(card.id);}}><BudgetIcon name="pencil"/><span>{t('tooltip_edit','Modifier')}</span></button>
            <button type="button" role="menuitem" className="bv-tools-danger" onClick={()=>{setOpen(false);actions.deleteBudget(card.id);}}><BudgetIcon name="trash"/><span>{t('tooltip_delete','Supprimer')}</span></button>
        </div></div>;
}
// Enveloppe de dépenses : une ligne (icône, nom, barre, reste). Le reste est le chiffre principal.
function EnvelopeRow({card,actions}:{card:EnvelopeCardModel;actions:EnvelopeActions}) {
    const open=()=>actions.showDetail(card.id,card.name,card.year,card.month);
    // Le suivi « dernier chiffre vu » observe un élément qui a toujours une boîte, téléphone compris : le reste
    const figureRef=useRef<HTMLElement>(null);
    const value=card.figure?.value ?? null;
    const seen=useSeenFigure(card.figure?.id ?? null,value,figureRef);
    const spent=seen.shown ?? value;
    const amount=seen.shown!==null && seen.shown!==value ? formatCurrency(seen.shown) : card.amount;
    const remaining=card.limitValue!==undefined && spent!==null ? card.limitValue-spent : null;
    const left=card.leftWord ?? (remaining===null ? card.status : formatCurrency(Math.abs(remaining)<0.005 ? 0 : remaining));
    const [before,between,after]=t('bv_total_spent','{spent} sur {limit}').split(/\{spent\}|\{limit\}/);
    return <article data-budget-id={card.id} tabIndex={0}
        className={'bv-env bv-row bv-tone-' + card.tone + (card.closed?' bv-env--closed':'') + (card.change?' bv-env--changed':'') + (card.idle?' bv-row--idle':'')}
        onAnimationEnd={event=>{if(event.target===event.currentTarget) event.currentTarget.classList.remove('bv-env--flash');}}
        onClick={event=>{if(!(event.target instanceof Element && event.target.closest('.bv-row-menu'))) open();}}
        onKeyDown={event=>{if(event.key==='Enter' && event.currentTarget===event.target) open();}}>
        <span className="bv-row-ico" aria-hidden="true"><LineIcon name={card.icon ?? 'wallet'} size={18}/></span>
        <div className="bv-row-text">
            <div className="bv-env-name"><strong>{card.name}</strong>
                {card.locked && <span className="bv-env-lock" title={t('bv_locked',"Verrouillée : pas d'ajustement automatique")}><BudgetIcon name="lock" size={13}/></span>}
                {card.pinned && <span className="bv-env-lock" title={t('bv_pinned','Épinglée dans la barre latérale')}><BudgetIcon name="pin" size={13}/></span>}
                <SeenBadge figure={seen} value={value} money={amount=>formatCurrency(amount)}/>
            </div>
            <span className="bv-env-meta">{card.meta ?? (!sameAsName(card) && <CategorySummary categories={card.categories ?? []} added={card.added}/>)}</span>
        </div>
        <div className="bv-row-gauge"><EnvelopeGauge {...card} pct={shownPercent(card.pct,seen,value)}/>
            {card.note && <span className="bv-row-note privacy-blur">{card.note}</span>}</div>
        <div className="bv-row-figures" title={card.status}>
            <strong ref={figureRef} className="bv-row-left privacy-blur">{left}</strong>
            <span className="bv-env-figures privacy-blur">{before}<span>{amount}</span>{between}<span className={card.change?'bv-changed-value':undefined}>{card.limit}</span>{after}</span>
        </div>
        <RowMenu card={card} actions={actions}/>
        {(card.change || card.issue || card.suggestion) && <div className="bv-row-extra">
            {card.change && <p className="bv-env-change privacy-blur">{card.change}</p>}
            {card.issue && <CardNote issue onClick={()=>actions.editBudget(card.id)}>{card.issue}</CardNote>}
            {card.suggestion && <CardNote onClick={()=>actions.openReviewModalForBudget(card.id)}><PrivateText text={card.suggestion}/></CardNote>}
        </div>}
    </article>;
}
export function EnvelopeCard(props:{card:EnvelopeCardModel;actions:EnvelopeActions}) {
    return props.card.savings ? <SavingsCard {...props}/> : <EnvelopeRow {...props}/>;
}
// Tirelire : carte (solde, objectif, versement)
function SavingsCard({card,actions}:{card:EnvelopeCardModel;actions:EnvelopeActions}) {
    const allocation=useContext(AllocationContext);
    const form=allocation?.panel?.id===card.id ? allocation.panel.props : null;
    const openAllocation=()=>allocation
        ? allocation.open(card.id,()=>actions.showAllocationForm(card.id))
        : actions.showAllocationForm(card.id);
    const open=()=>actions.showDetail(card.id,card.name,card.year,card.month);
    const edit=t('tooltip_edit','Modifier'), remove=t('tooltip_delete','Supprimer');
    const suffix=card.savings ? '' : ' ' + card.name;
    const figureRef=useRef<HTMLDivElement>(null);
    const value=card.figure?.value ?? null;
    const seen=useSeenFigure(card.figure?.id ?? null,value,figureRef);
    const amount=seen.shown!==null && seen.shown!==value ? formatCurrency(seen.shown) : card.amount;
    return <article data-budget-id={card.id} tabIndex={0}
        className={'bv-env' + (card.savings?' bv-env--savings':'') + ' bv-tone-' + card.tone + (card.closed?' bv-env--closed':'') + (card.change?' bv-env--changed':'')}
        onAnimationEnd={event=>{if(event.target===event.currentTarget) event.currentTarget.classList.remove('bv-env--flash');}}
        onClick={open} onKeyDown={event=>{if(event.key==='Enter' && event.currentTarget===event.target) open();}}>
        <div className={'bv-env-head' + (card.icon ? ' bv-env-head--ico' : '')}>
            {card.icon && <span className="bv-row-ico" aria-hidden="true"><LineIcon name={card.icon} size={17}/></span>}
            <div className="bv-env-name"><strong>{card.name}</strong>
                {card.locked && <span className="bv-env-lock" title={t('bv_locked',"Verrouillée : pas d'ajustement automatique")}><BudgetIcon name="lock" size={13}/></span>}
                {card.pinned && <span className="bv-env-lock" title={t('bv_pinned','Épinglée dans la barre latérale')}><BudgetIcon name="pin" size={13}/></span>}
                <SeenBadge figure={seen} value={value} money={amount=>formatCurrency(amount)}/>
            </div>
            <div ref={figureRef} className="bv-env-figures privacy-blur"><strong>{amount}</strong><span className={card.change?'bv-changed-value':undefined}> / {card.limit}</span></div>
            <div className="bv-env-actions" onClick={event=>event.stopPropagation()}>
                {card.savings && !card.closed && <IconButton icon="plus" title={t('budget_savings_add_funds','Alimenter')} onClick={openAllocation}/>}
                <IconButton icon="pencil" title={edit} label={edit+suffix} onClick={()=>actions.editBudget(card.id)}/>
                <IconButton icon="trash" title={remove} label={remove+suffix} onClick={()=>actions.deleteBudget(card.id)}/>
            </div>
        </div>
        <EnvelopeGauge {...card} pct={shownPercent(card.pct,seen,value)}/>
        <div className="bv-env-foot"><span className={'bv-env-meta' + (card.savings?' privacy-blur':'')}>{card.meta ?? (!sameAsName(card) && <CategorySummary categories={card.categories ?? []} added={card.added}/>)}</span>
            <span className="bv-env-status privacy-blur">{card.status}</span></div>
        {card.change && <p className="bv-env-change privacy-blur">{card.change}</p>}
        {card.issue && <CardNote issue onClick={()=>actions.editBudget(card.id)}>{card.issue}</CardNote>}
        {card.suggestion && <CardNote onClick={()=>actions.openReviewModalForBudget(card.id)}><PrivateText text={card.suggestion}/></CardNote>}
        {form && allocation && <AllocationForm {...form} inline close={allocation.close}/>}
    </article>;
}
