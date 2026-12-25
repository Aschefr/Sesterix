import {IconText} from '../layout/IconText';
import { signed } from './amounts';
import type { ReactNode } from 'react';

export interface Projection {
    simulated_final_balance: number;
    baseline_final_balance: number;
    total_difference: number;
    percentage_difference: number;
    is_overdraft_risk: boolean;
    first_overdraft_date: string | null;
    min_simulated_balance: number;
    min_simulated_date: string | null;
    max_overdraft_amount: number;
    avg_simulated_net: number;
    avg_baseline_net: number;
}

function money(amount: number, showSign = false) {
    return signed(amount, showSign ? '+' : '') + ' €';
}

function Card({ title, badge, amount, formatted, children, border }: {
    title: string; badge?: ReactNode; amount: number; formatted: string; children: ReactNode; border?: string;
}) {
    return <div className="sim-card" style={{ borderLeft: border }}>
        <div className="sim-card-title"><span>{title}</span>{badge}</div>
        <div className="sim-card-val" style={{ color: amount < 0 ? 'var(--danger)' : 'var(--text-main)' }}>{formatted}</div>
        <div className="sim-card-sub">{children}</div>
    </div>;
}

export function ProjectionCards({ data, t }: { data: Projection | null; t: (key: string) => string }) {
    if (!data) return <div className="sim-kpi-grid">{[0, 1, 2].map(i =>
        <div key={i} className="sim-card"><div className="sim-card-val">-- €</div></div>)}</div>;
    const diff = data.total_difference;
    const trend = diff > 0 ? 'positive' : diff < 0 ? 'negative' : 'neutral';
    const risk = data.is_overdraft_risk;
    return <div className="sim-kpi-grid">
        <Card title={t('sim_kpi_final_balance')} amount={data.simulated_final_balance} formatted={money(data.simulated_final_balance)}
            badge={<span className={'sim-badge sim-badge-' + trend}><span><span className="privacy-blur">{money(diff, true)}</span> ({diff > 0 ? '+' : ''}{`${data.percentage_difference}%`})</span></span>}>
            {t('sim_kpi_baseline')} <strong><span className="privacy-blur">{money(data.baseline_final_balance)}</span></strong>
        </Card>
        <Card title={t('sim_kpi_min_cash_overdraft')} amount={data.min_simulated_balance} formatted={money(data.min_simulated_balance)}
            border={'3px solid ' + (risk ? 'var(--danger)' : 'var(--success)')}
            badge={<span className={'sim-badge sim-badge-' + (risk ? 'negative' : 'positive')}>
                <IconText text={risk ? '🚨 ' + t('sim_kpi_overdraft_detected').replace('{date}', data.first_overdraft_date ?? '') : '✅ ' + t('sim_kpi_overdraft_safe')}/>
            </span>}>
            {t('sim_kpi_min_date')} <strong>{data.min_simulated_date || '--'}</strong>
            {risk && !!data.max_overdraft_amount && <> · {t('sim_kpi_max_overdraft_prefix')} <strong><span className="privacy-blur">-{money(data.max_overdraft_amount)}</span></strong></>}
        </Card>
        <Card title={t('sim_kpi_avg_rest')} amount={data.avg_simulated_net} formatted={money(data.avg_simulated_net, true) + '/mois'}>
            {t('sim_kpi_baseline')} <strong><span className="privacy-blur">{money(data.avg_baseline_net, true)}/mois</span></strong>
        </Card>
    </div>;
}
