import {PrivateText} from '../common/privateText';
import {LineIcon} from '../layout/LineIcon';
import { decimals, signed } from './amounts';

import { colon } from '../locale/punctuation';
export interface ForecastMonth {
    month: string; start_balance_simulated: number; simulated_end_balance: number; baseline_end_balance: number;
    baseline_income: number; baseline_fixed: number; baseline_variable: number; simulated_events_impact: number;
    simulated_net: number; difference: number; seasonal_pct?: number; seasonal_factor?: number; seasonal_tag?: string;
    baseline_inflation_delta: number; is_min_cash?: boolean; events_applied?: string[];
}
export interface MonthlyTableProps {
    months: ForecastMonth[]; monthLabel(month: string): string;
    t(key: string): string; tp(key: string, params: Record<string, string>): string;
}
const empty = <span style={{ opacity: 0.35 }}>—</span>;
const columns = ['month', 'start_bal', 'income', 'fixed', 'variable', 'sim_impact', 'net', 'end_bal', 'events'];
const icons: Record<string,string> = { holidays: '🎄', summer: '🏖️', back_to_school: '🎒', winter: '❄️' };

function Difference({ value, tp }: { value: number; tp: MonthlyTableProps['tp'] }) {
    return value !== 0 && <div className={'sim-table-diff ' + (value > 0 ? 'income' : 'expense')}
        title={tp('sim_diff_vs_baseline_tooltip', { diff: signed(value) })}><span className="privacy-blur">{signed(value)} €</span> vs base</div>;
}

function Impact({ value }: { value: number }) {
    return <td className={value === 0 ? 'muted' : value > 0 ? 'income' : 'expense'}>{value === 0 ? empty : <PrivateText text={signed(value) + ' €'}/>}</td>;
}

function ForecastRow({ m, labels }: { m: ForecastMonth; labels: MonthlyTableProps }) {
    const { t, tp, monthLabel } = labels;
    const pct = m.seasonal_pct ?? 0;
    const percent = (pct > 0 ? '+' : '') + pct;
    const inflation = m.baseline_inflation_delta >= 0.005;
    const details = (pct ? tp('sim_table_var_seasonality_suffix', { pct: percent }) : '') +
        (inflation ? ' (' + tp('sim_inflation_detail', { amount: decimals.format(m.baseline_inflation_delta) }) + ')' : '');
    const income = signed(m.baseline_income || 0) + ' €';
    const fixed = signed(m.baseline_fixed || 0, '-') + ' €';
    const variable = signed(m.baseline_variable || 0, '-') + ' €';
    const net = signed(m.simulated_net) + ' €';
    const tooltip = [
        '💼 ' + t('sim_th_income') + colon() + income, '🏠 ' + t('sim_th_fixed') + colon() + fixed,
        '🛒 ' + t('sim_th_variable') + colon() + variable + details,
        ...(m.simulated_events_impact ? ['🎯 ' + t('sim_th_sim_impact') + colon() + signed(m.simulated_events_impact) + ' €'] : []),
        '─────────────────────', '➜ ' + t('sim_th_net') + colon() + net,
    ].join('\n');
    return <tr className={m.simulated_end_balance < 0 ? 'sim-negative-month' : ''}>
        <td>{monthLabel(m.month)}{' '}
            {m.is_min_cash && <span className="sim-badge sim-minimum" title={t('sim_kpi_min_cash')}> {t('sim_badge_min_cash')}</span>}{' '}
            {m.simulated_end_balance < 0 && <span className="sim-badge sim-overdraft" title={t('sim_kpi_overdraft_title')}><LineIcon name="warning"/> {t('sim_badge_overdraft')}</span>}
        </td>
        <td className="muted"><span className="privacy-blur">{decimals.format(m.start_balance_simulated)} €</span></td>
        <td className="income"><PrivateText text={income}/></td><td className="expense"><PrivateText text={fixed}/></td>
        <td className="variable" title={details ? tp('sim_table_var_tooltip', { amount: decimals.format(m.baseline_variable || 0) }) + details : undefined}>
            <div className="sim-table-variable"><span><PrivateText text={variable}/></span>
                {!!pct && <span className={'sim-badge ' + (pct > 0 ? 'sim-season-up' : 'sim-season-down')}
                    title={tp('sim_seas_var_tooltip', { pct: percent, factor: (m.seasonal_factor || 1).toFixed(2) })}>{percent}% {icons[m.seasonal_tag ?? ''] ?? '🍂'}</span>}
            </div>
            {inflation && <div className="sim-table-inflation">(<span className="privacy-blur">+{Math.round(m.baseline_inflation_delta)}€</span> infl.)</div>}
        </td>
        <Impact value={m.simulated_events_impact} />
        <td className={m.simulated_net >= 0 ? 'income' : 'expense'} title={tooltip}><PrivateText text={net}/></td>
        <td className={m.simulated_end_balance < 0 ? 'expense' : ''}><div><span className="privacy-blur">{decimals.format(m.simulated_end_balance)} €</span></div><Difference value={m.difference} tp={tp} /></td>
        <td>{m.events_applied?.length ? m.events_applied.map((e,i) => <span key={i} className="sim-badge sim-badge-neutral">{e}</span>) : empty}</td>
    </tr>;
}

export function MonthlyTable(props: MonthlyTableProps) {
    const { months, t, tp } = props;
    if (!months.length) return <div style={{ padding: 16, textAlign: 'center', color: 'var(--text-muted)' }}>{t('sim_no_data')}</div>;
    const totals = { income: 0, fixed: 0, variable: 0, events: 0, net: 0 };
    for (const month of months) {
        totals.income += month.baseline_income || 0;
        totals.fixed += month.baseline_fixed || 0;
        totals.variable += month.baseline_variable || 0;
        totals.events += month.simulated_events_impact || 0;
        totals.net += month.simulated_net || 0;
    }
    const final = months[months.length - 1];
    const difference = Math.round((final.simulated_end_balance - final.baseline_end_balance) * 100) / 100;
    return <table className="data-table sim-monthly-table">
        <thead><tr>{columns.map(c => <th key={c} title={c === 'month' || c === 'events' ? undefined : t('sim_th_' + c + '_title')}>{t('sim_th_' + c)}</th>)}</tr></thead>
        <tbody>{months.map(m => <ForecastRow key={m.month} m={m} labels={props} />)}</tbody>
        <tfoot><tr>
            <td><LineIcon name="chart-bar"/> {t('sim_th_total')}</td>
            <td className="muted"><span className="privacy-blur">{decimals.format(months[0].start_balance_simulated)} €</span></td><td className="income"><span className="privacy-blur">{signed(totals.income)} €</span></td>
            <td className="expense"><span className="privacy-blur">{signed(totals.fixed, '-')} €</span></td><td className="variable"><span className="privacy-blur">{signed(totals.variable, '-')} €</span></td>
            <Impact value={totals.events} /><td className={totals.net >= 0 ? 'income' : 'expense'}><span className="privacy-blur">{signed(totals.net)} €</span></td>
            <td className={final.simulated_end_balance < 0 ? 'expense' : ''}><div><span className="privacy-blur">{decimals.format(final.simulated_end_balance)} €</span></div><Difference value={difference} tp={tp} /></td>
            <td>{empty}</td>
        </tr></tfoot>
    </table>;
}
