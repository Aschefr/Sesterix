import {PrivateText} from '../common/privateText';
import {LineIcon} from '../layout/LineIcon';
import {useState} from 'react';
import { decimals } from './amounts';

import { colon } from '../locale/punctuation';
export interface SourceData {
    projection_profile: string; conservative_weight?: number; other_income_avg?: number; usual_income_share?: number; scenario?: { level?: number };
    historical_real_income_avg?: number; predicted_salary?: number; historical_real_fixed_avg?: number; historical_real_net_avg?: number;
    monthly_data: { baseline_expense?: number }[]; avg_variable_expense: number; variable_expense_history_months: number;
    seasonality_mode: string; seasonality_intensity?: number; seasonal_history_months?: number; inflation_rate: number;
    recent_history?: boolean; excluded_outliers_count: number; excluded_outliers_total: number;
    excluded_income_outliers_count: number; excluded_income_outliers_total: number; variable_expense_stddev: number;
}
interface Labels { t(key: string): string; scenarioLabel(level: number): string }
const whole = (n?: number) => Math.round(n || 0).toLocaleString('fr-FR');

function Profile({ data: d, t, scenarioLabel }: Labels & { data: SourceData }) {
    const weight = d.conservative_weight || 0;
    const percent = Math.round(weight * 100);
    const income = d.historical_real_income_avg || d.predicted_salary || 0;
    if (d.projection_profile === 'recommended') return <>
        <span className="sim-profile-real"><LineIcon name="target"/> <PrivateText text={d.other_income_avg && d.other_income_avg > 0
            ? t('sim_transparency_recommended').replace('{other}', whole(d.other_income_avg))
                .replace('{share}', String(Math.round((d.usual_income_share ?? 1) * 100))) : t('sim_transparency_recommended_no_other')}/></span>
        {!!d.scenario?.level && <span style={{ fontWeight: 700 }}>{t('sim_adv_transparency_scenario').replace('{label}', scenarioLabel(d.scenario.level))}</span>}
    </>;
    if (!percent) return <span className="sim-profile-real"><LineIcon name="target"/> <strong>{t('sim_prudence_badge_100real')} :</strong>{' '}
        <PrivateText text={t('sim_transparency_real_profile').replace('{income}', whole(income)).replace('{fixed}', whole(d.historical_real_fixed_avg)).replace('{net}', whole(d.historical_real_net_avg))}/></span>;
    if (percent === 100) return <span className="sim-profile-conservative"><LineIcon name="shield-check"/> <strong>{t('sim_prudence_badge_100cons')} :</strong>{' '}
        <PrivateText text={d.predicted_salary && d.predicted_salary > 0 ? t('sim_transparency_conservative_profile').replace('{salary}', whole(d.predicted_salary)) : t('sim_transparency_conservative_no_salary')}/></span>;
    const blend = (real = 0, conservative = 0) => whole((1 - weight) * real + weight * conservative);
    return <span className="sim-profile-blend">⚖️ <strong>{t('sim_transparency_blend_profile').replace('{real}', String(100 - percent)).replace('{cons}', String(percent))
        .replace('{income}', blend(income, d.predicted_salary)).replace('{fixed}', blend(d.historical_real_fixed_avg, d.monthly_data?.[0]?.baseline_expense))}</strong></span>;
}

export function ForecastSources({ data, open: initialOpen, toggle, t, scenarioLabel }: Labels & { data: SourceData | null; open: boolean; toggle(open: boolean): void }) {
    const [open, setOpen] = useState(initialOpen);
    if (!data) return null;
    const d = data;
    const intensity = Math.round((d.seasonality_intensity || 1) * 100);
    return <div style={{ marginBottom: 14 }}>
        <button className="sim-sources-toggle" onClick={() => { setOpen(!open); toggle(!open); }} aria-expanded={open}>
            <span id="simSourcesChevron" className={'sim-collapsible-chevron' + (open ? ' open' : '')} style={{ fontSize: 10 }}>▸</span>
            <span><LineIcon name="info"/></span><span>{t(open ? 'sim_hide_details' : 'sim_show_details')}</span>
        </button>
        <div id="simSourcesBody" style={{ maxHeight: open ? 500 : 0, opacity: open ? 1 : 0, marginTop: open ? 6 : 0 }}>
            <div className="sim-sources-list">
                <Profile data={d} t={t} scenarioLabel={scenarioLabel} />
                {d.avg_variable_expense > 0 ? <span><LineIcon name="chart-bar"/> {t('sim_transparency_var_avg')}{colon()}<strong>{decimals.format(d.avg_variable_expense)} €/mois</strong> ({d.variable_expense_history_months} mois)</span>
                    : <span><LineIcon name="chart-bar"/> {t('sim_transparency_no_var_data')}</span>}
                {d.seasonality_mode === 'historical'
                    ? <span className="sim-season-source">🍂 <strong>{t('sim_seasonality_mode_historical')} :</strong> {d.seasonal_history_months || 0} mois analysés ({intensity}%)</span>
                    : d.seasonality_mode === 'preset_standard'
                        ? <span className="sim-season-source">🏖️ <strong>{t('sim_seasonality_mode_preset')} :</strong> {intensity}% d'amplitude</span>
                        : <span>🍂 <strong>{t('sim_seasonality_title')} :</strong> {t('sim_seasonality_mode_disabled')}</span>}
                {d.inflation_rate > 0 && <span><LineIcon name="chart-bar"/> {t('sim_transparency_inflation').replace('{rate}', (d.inflation_rate * 100).toFixed(1))}</span>}
                {d.recent_history && <span>🌱 {t('sim_transparency_recent_history')}</span>}
                {d.excluded_outliers_count > 0 && <span><LineIcon name="lightning"/> <PrivateText text={t('sim_transparency_outliers').replace('{count}', String(d.excluded_outliers_count)).replace('{total}', decimals.format(d.excluded_outliers_total))}/></span>}
                {d.excluded_income_outliers_count > 0 && <span><LineIcon name="coins"/> <PrivateText text={t('sim_transparency_income_outliers').replace('{count}', String(d.excluded_income_outliers_count)).replace('{total}', decimals.format(d.excluded_income_outliers_total))}/></span>}
                {d.variable_expense_stddev > 0 && <span><LineIcon name="sliders-horizontal"/> <span>{t('sim_transparency_confidence')} (<span className="privacy-blur">±{decimals.format(d.variable_expense_stddev)} €</span>)</span></span>}
            </div>
        </div>
    </div>;
}
