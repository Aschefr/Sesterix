import {Fragment, type CSSProperties} from 'react';
import {flushSync} from 'react-dom';
import {containerRoot} from '../containerRoot';
import {EnvelopeGauge} from '../budgets/EnvelopeCards';
import {BudgetIcon} from '../budgets/BudgetIcon';
import {envelopeIcon, SAVINGS_ICON} from '../budgets/envelopeIcon';
import {LineIcon} from '../layout/LineIcon';
import { percentSign } from '../locale/punctuation';
import {savingsAfterOverflow, type SavingsOverflow} from '../budgets/envelopeTotals';

interface Subtotal {target?:number; expenses?:number; reconciled_expenses?:number; accent_color?:string; account_names?:string[]}
export interface SidebarBudgetStats {
    savings_overflow?:SavingsOverflow & {fully_consumed?:boolean};
    budget_display?:{period_kind?:string;fixed_excluded?:Record<string,number>;show_totals?:boolean};
    budget_summary?:Record<string,Subtotal & {accounts?:Record<string,Subtotal>}>;
    budget_pinned?:{id:number;name:string;spent_to_date?:number;planned?:number;budget_amount?:number;status?:string;is_fixed_charges?:boolean;period?:string;end_date?:string;icon?:string|null;categories?:string[]}[];
    budget_over?:{count:number;id:number;name:string;amount:number}|null;
    savings_details?:{id:number;name:string;is_closed?:boolean;balance?:number;goal?:number;icon?:string|null}[];
}

interface Actions {
    budget(id:number):void;
    section(period:string, account:string):void;
    /** Ouvre le choix des enveloppes à épingler (absent : pas d'invitation) */
    pin?():void;
    money(value:number):string;
    t(key:string, fallback:string):string;
}
interface Row {
    key:string; original:string; label:string; sub?:string; accounts?:string[]; accent?:string;
    spent:number; planned:number; limit:number; tone:string; title?:string; open():void;
    /** Enveloppe épinglée : son icône. Un total n'en a pas. */
    icon?:string;
    /** Chiffre mis en avant, comme sur la page Budgets : ce qu'il reste (négatif si dépassée), ou un mot (« Terminée ») */
    lead:{word?:string; amount:string};
}

export function budgetRows(stats:SidebarBudgetStats, labels:Record<string,string>, {budget,section,t,money}:Actions) {
    const today = new Date().toISOString().slice(0,10);
    const spentOf = t('bv_total_spent','{spent} sur {limit}');
    const figures = (spent:number, limit:number) => spentOf.split('{spent}').join(money(spent)).split('{limit}').join(money(limit));
    // Comme sur la page Budgets : le reste, négatif quand l'enveloppe est dépassée
    const lead = (spent:number, limit:number, over:boolean) => ({word:t('sb_env_left','reste'),amount:money(over ? limit-spent : Math.max(limit-spent,0))});
    const pinned:Row[] = (stats.budget_pinned ?? []).map(b => {
        const key = 'env:'+b.id;
        const ended = b.period === 'custom' && !!b.end_date && b.end_date < today;
        const fixed = b.is_fixed_charges || ended;
        const spent = b.spent_to_date || 0, limit = b.budget_amount || 0, over = b.status === 'over';
        // Mêmes mots que la ligne de la page Budgets : « Terminée », « Épuisée », sinon le reste
        const word = ended && !over ? t('bv_status_ended','Terminée') : b.status === 'near' && limit-spent <= 0.5 ? t('bv_status_empty','Épuisée') : '';
        return {key, original:b.name, label:labels[key] || b.name, spent, planned:b.planned || 0, limit, open:() => budget(b.id),
            icon:envelopeIcon(b.name,b.categories,b.icon), lead:word ? {amount:word} : lead(spent,limit,over), title:figures(spent,limit),
            tone:b.status === 'over' ? 'over' : fixed ? 'fixed' : b.status === 'near' ? 'near' : 'ok'};
    });
    const totals:Row[] = [];
    const display = stats.budget_display ?? {};
    if (display.show_totals === false) return {pinned,totals};
    const periods = {
        monthly: display.period_kind === 'cycle' ? t('bv_total_cycle','Total du cycle') : t('bv_total_month','Total du mois'),
        yearly: t('bv_total_yearly','Total annuel'), indefinite:t('bv_total_long','Long terme'), custom:t('bv_total_dated','Enveloppes datées'),
    };
    for (const [period,periodLabel] of Object.entries(periods)) {
        const data = stats.budget_summary?.[period];
        if (!data) continue;
        for (const [account,sub] of Object.entries(data.accounts ?? {__global__:data})) {
            const key = 'total:'+period+':'+account;
            const grouped = account !== '__global__';
            const names = sub.account_names ?? [];
            const spent = sub.reconciled_expenses || 0, limit = sub.target || 0;
            const pct = limit > 0 ? spent / limit * 100 : 0;
            totals.push({key,original:grouped ? names.join(' + ')+' · '+periodLabel : periodLabel,
                label:labels[key] || periodLabel, accounts:grouped && !labels[key] ? names : undefined,
                sub:grouped && !labels[key] ? periodLabel : undefined, accent:sub.accent_color || 'var(--accent)',
                spent,limit,planned:Math.max((sub.expenses || 0)-spent,0),tone:pct>100 ? 'over' : pct>=90 ? 'near' : 'ok',
                open:() => section(period,account), lead:lead(spent,limit,pct>100),
                title:figures(spent,limit)+((display.fixed_excluded?.[period] ?? 0)>0 ? ' · '+t('bv_total_without_fixed','hors charges prévues') : '')});
        }
    }
    return {pinned,totals};
}

// Pastille d'icône d'une ligne : la même que sur la page Budgets, en plus petit
function RowIcon({name}:{name:string}) {
    return <span className="bv-row-ico sb-env-ico" aria-hidden="true"><LineIcon name={name} size={15}/></span>;
}
function BudgetRow({row}:{row:Row}) {
    const pct = row.limit > 0 ? row.spent / row.limit * 100 : 0;
    return <button type="button" className={'sb-env bv-tone-'+row.tone+(row.icon ? ' sb-env--ico' : '')} onClick={row.open} title={row.title}>
        {row.icon && <RowIcon name={row.icon}/>}
        <span className="sb-env-name">{row.accounts ? row.accounts.map((name,i) => <Fragment key={i}>{i>0 && ' '}
            <span className="bv-env-account" style={{'--acc':row.accent} as CSSProperties}>{name}</span></Fragment>) : row.label}
            {row.sub && <span className="sb-env-sub">{row.sub}</span>}</span>
        <EnvelopeGauge pct={pct} plannedPct={row.limit>0 ? row.planned/row.limit*100 : 0}/>
        <span className="sb-env-left privacy-blur">{row.lead.word && <small>{row.lead.word}</small>}<strong>{row.lead.amount}</strong></span>
    </button>;
}

export function SidebarBudgets({stats,rows,actions}:{stats:SidebarBudgetStats;rows:ReturnType<typeof budgetRows>;actions:Actions}) {
    const {pinned,totals} = rows;
    const savings = stats.savings_details?.filter(s => !s.is_closed) ?? [];
    const {money,t} = actions;
    return <>
        {(pinned.length+totals.length)>0 && <div className="stat-box sb-envs"><span className="stat-label">{t('sb_envelopes','Enveloppes')}</span>
            {pinned.map(row => <BudgetRow key={row.key} row={row}/>)}
            {pinned.length===0 && actions.pin && <button type="button" className="sb-env-pin" onClick={actions.pin}>
                <BudgetIcon name="pin" size={13}/><span>{t('sb_env_pin','Épingler une enveloppe')}</span></button>}
            {pinned.length>0 && totals.length>0 && <hr className="sb-env-sep"/>}
            {totals.map(row => <BudgetRow key={row.key} row={row}/>)}</div>}
        {savings.length>0 && <div className="stat-box sb-envs"><span className="stat-label">{t('budget_savings_section','Tirelires')}</span>
            {savings.map(sav => {
                const balance=sav.balance || 0, goal=sav.goal || 0;
                const {withdrawn,effective}=savingsAfterOverflow(balance,stats.savings_overflow);
                const pct=goal>0 ? Math.min(Math.max(effective/goal,0)*100,100) : 0;
                const ghost=goal>0 ? Math.min(balance/goal*100,100) : 0;
                return <button key={sav.id} type="button" className="sb-env sb-env--ico bv-tone-ok" data-sidebar-budget-id={sav.id} onClick={() => actions.budget(sav.id)}>
                    <RowIcon name={envelopeIcon(sav.name,[],sav.icon,SAVINGS_ICON)}/>
                    <span className="sb-env-name">{sav.name}</span>
                    <span className="bv-env-bar">{withdrawn>0 && <span className="bv-env-fill sb-env-ghost" style={{width:ghost+'%'}}/>}
                        <span className="bv-env-fill" style={{width:pct+'%'}}/></span>
                    <span className="sb-env-foot"><span className="privacy-blur"><strong>{money(effective)}</strong> / {money(goal)}</span>
                        {withdrawn>0 ? <span className="sb-env-pct sb-env-withdrawn privacy-blur" title={t('savings_temp_withdrawn','Provisoirement retiré')}>−{money(withdrawn)}</span>
                            : <span className="sb-env-pct">{Math.round(pct)}{percentSign()}</span>}</span></button>;
            })}</div>}
    </>;
}

export function renderSidebarBudgets(host:HTMLElement, stats:SidebarBudgetStats, labels:Record<string,string>, actions:Actions) {
    const rows=budgetRows(stats,labels,actions);
    flushSync(() => containerRoot(host).render(<SidebarBudgets stats={stats} rows={rows} actions={actions}/>));
    return [...rows.pinned,...rows.totals].map(({key,original}) => ({key,label:original}));
}
