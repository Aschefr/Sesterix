import {Fragment, type CSSProperties} from 'react';
import {flushSync} from 'react-dom';
import {containerRoot} from '../containerRoot';
import {EnvelopeGauge} from '../budgets/EnvelopeCards';
import {savingsAfterOverflow, type SavingsOverflow} from '../budgets/envelopeTotals';

import { percentSign } from '../locale/punctuation';
interface Subtotal {target?:number; expenses?:number; reconciled_expenses?:number; accent_color?:string; account_names?:string[]}
export interface SidebarBudgetStats {
    savings_overflow?:SavingsOverflow & {fully_consumed?:boolean};
    budget_display?:{period_kind?:string;fixed_excluded?:Record<string,number>;show_totals?:boolean};
    budget_summary?:Record<string,Subtotal & {accounts?:Record<string,Subtotal>}>;
    budget_pinned?:{id:number;name:string;spent_to_date?:number;planned?:number;budget_amount?:number;status?:string;is_fixed_charges?:boolean;period?:string;end_date?:string}[];
    savings_details?:{id:number;name:string;is_closed?:boolean;balance?:number;goal?:number}[];
}

interface Actions {
    budget(id:number):void;
    section(period:string, account:string):void;
    money(value:number):string;
    t(key:string, fallback:string):string;
}
interface Row {
    key:string; original:string; label:string; sub?:string; accounts?:string[]; accent?:string;
    spent:number; planned:number; limit:number; tone:string; title?:string; open():void;
}

export function budgetRows(stats:SidebarBudgetStats, labels:Record<string,string>, {budget,section,t}:Actions) {
    const today = new Date().toISOString().slice(0,10);
    const pinned:Row[] = (stats.budget_pinned ?? []).map(b => {
        const key = 'env:'+b.id;
        const fixed = b.is_fixed_charges || (b.period === 'custom' && b.end_date && b.end_date < today);
        return {key, original:b.name, label:labels[key] || b.name, spent:b.spent_to_date || 0,
            planned:b.planned || 0, limit:b.budget_amount || 0, open:() => budget(b.id),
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
                open:() => section(period,account),
                title:(display.fixed_excluded?.[period] ?? 0)>0 ? t('bv_total_without_fixed','hors charges prévues') : undefined});
        }
    }
    return {pinned,totals};
}

function BudgetRow({row,money}:{row:Row;money:Actions['money']}) {
    const pct = row.limit > 0 ? row.spent / row.limit * 100 : 0;
    return <button type="button" className={'sb-env bv-tone-'+row.tone} onClick={row.open} title={row.title}>
        <span className="sb-env-name">{row.accounts ? row.accounts.map((name,i) => <Fragment key={i}>{i>0 && ' '}
            <span className="bv-env-account" style={{'--acc':row.accent} as CSSProperties}>{name}</span></Fragment>) : row.label}
            {row.sub && <span className="sb-env-sub">{row.sub}</span>}</span>
        <EnvelopeGauge pct={pct} plannedPct={row.limit>0 ? row.planned/row.limit*100 : 0}/>
        <span className="sb-env-foot"><span className="privacy-blur"><strong>{money(row.spent)}</strong> / {money(row.limit)}</span>
            <span className="sb-env-pct">{Math.round(pct)}{percentSign()}</span></span>
    </button>;
}

export function SidebarBudgets({stats,rows,actions}:{stats:SidebarBudgetStats;rows:ReturnType<typeof budgetRows>;actions:Actions}) {
    const {pinned,totals} = rows;
    const savings = stats.savings_details?.filter(s => !s.is_closed) ?? [];
    const {money,t} = actions;
    return <>
        {(pinned.length+totals.length)>0 && <div className="stat-box sb-envs"><span className="stat-label">{t('sb_envelopes','Enveloppes')}</span>
            {pinned.map(row => <BudgetRow key={row.key} row={row} money={money}/>)}
            {pinned.length>0 && totals.length>0 && <hr className="sb-env-sep"/>}
            {totals.map(row => <BudgetRow key={row.key} row={row} money={money}/>)}</div>}
        {savings.length>0 && <div className="stat-box sb-envs"><span className="stat-label">{t('budget_savings_section','Tirelires')}</span>
            {savings.map(sav => {
                const balance=sav.balance || 0, goal=sav.goal || 0;
                const {withdrawn,effective}=savingsAfterOverflow(balance,stats.savings_overflow);
                const pct=goal>0 ? Math.min(Math.max(effective/goal,0)*100,100) : 0;
                const ghost=goal>0 ? Math.min(balance/goal*100,100) : 0;
                return <button key={sav.id} type="button" className="sb-env bv-tone-ok" data-sidebar-budget-id={sav.id} onClick={() => actions.budget(sav.id)}>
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
