import {PrivateText} from '../common/privateText';
import {useState} from 'react';
import {CommittedInput} from '../common/CommittedInput';

import { percentSign } from '../locale/punctuation';
export interface AdvancedData {
    simulated_final_balance: number; other_income_avg?: number; other_income_full_avg?: number; usual_income_share?: number; excluded_outliers_count: number; excluded_outliers_total: number;
    monthly_data: { month: string; simulated_end_balance: number }[];
    scenario?: { favorable_available?: boolean; uncertain_income_year?: number | null; expense_month?: number; expense_factor?: number; inflation_rate?: number };
}
export interface AdvancedProps {
    data: AdvancedData | null; lang: string; horizon: number; level: number; adjustment: number; income: string;
    customIncome: number; inflation: number; seasonality: string; outliers: number; usualShare: number; detailsOpen: boolean;
    label: string; t(key: string): string; monthLabel(month: string): string;
    setLevel(n: number): void; inputLevel(value: string): void; inputEffort(value: string): void;
    setOutliers(value: string): void; setIncome(value: string): void; setAmount(value: string): void;
    setInflation(value: string): void; setSeasonality(value: string): void; setUsualShare(value: string): void; setDetails(value: boolean): void; reset(): void;
}

// Number fields commit on the native change event, after the user finishes editing.
function NumberSetting({ id, value, step, max, label, commit }: { id: string; value: string | number; step: number; max?: number;
    label?: string; commit(value: string): void }) {
    const [draft, setDraft] = useState<string | null>(null);
    return <CommittedInput type="number" id={id} aria-label={label} value={draft ?? value} min={0} max={max} step={step}
        onChange={event => setDraft(event.currentTarget.value)} onBlur={() => setDraft(null)}
        onCommit={input => commit(input.value)} />;
}

export function AdvancedPanel(p: AdvancedProps) {
    const { data, t } = p;
    const [detailsOpen, setDetailsOpen] = useState(p.detailsOpen);
    const s = data?.scenario;
    // Le profil d'abord : uncertain_income_year n'est renseigné qu'en mode recommandé
    const org = String(window.app?.config?.enable_org_mode) === 'true' || s?.uncertain_income_year != null;
    const euro = (n = 0) => Math.round(n).toLocaleString(p.lang === 'en' ? 'en-US' : 'fr-FR') + ' €';
    const factor = Math.round(((s?.expense_factor || 1) - 1) * 100);
    const rows = [];
    if (org) { if (s?.uncertain_income_year != null) rows.push(['sim_adv_org_income', 'sim_adv_org_income_hint', euro(s.uncertain_income_year) + t('sim_adv_per_year')]); }
    else if (p.income === 'auto') {
        const share = data?.usual_income_share ?? 1;
        const part = share < 1 && data?.other_income_full_avg ? ' ' + t('sim_adv_share_of').replace('{pct}', String(Math.round(share * 100)))
            .replace('{amount}', euro(data.other_income_full_avg)) : '';
        rows.push(['sim_adv_other_income', 'sim_adv_other_income_hint', euro(data?.other_income_avg) + t('sim_adv_per_month') + part]);
    }
    rows.push(['sim_adv_expenses', 'sim_adv_expenses_hint', euro(s?.expense_month) + t('sim_adv_per_month') + (factor ? ' (' + (factor > 0 ? '+' : '−') + Math.abs(factor) + ' %)' : '')]);
    rows.push(['sim_adv_inflation', '', ((s?.inflation_rate || 0) * 100).toFixed(1).replace('.', p.lang === 'en' ? '.' : ',') + ' ' + t('sim_adv_percent_per_year')]);
    const months = data?.monthly_data ?? [];
    const negative = months.find(m => m.simulated_end_balance < 0);
    const note = negative ? t('sim_adv_overdraft_from').replace('{month}', p.monthLabel(negative.month).toLowerCase()) :
        months.length ? t('sim_adv_no_overdraft').replace('{amount}', euro(Math.min(...months.map(m => m.simulated_end_balance)))) : '';
    const effort = Math.round(p.adjustment * 100);
    const sign = effort > 0 ? '+' : '−';
    const impact = Math.round((s?.expense_month || 0) * Math.abs(p.adjustment)).toLocaleString('fr-FR');
    const result = data?.simulated_final_balance ?? 0;
    const twoSided = !!s?.favorable_available;
    return <div className="sim-adv">
        <div className="sim-adv-main">
            <div className="sim-adv-scenario">
                <div className="sim-adv-head"><h3 className="sim-adv-title" id="simScenarioTitle">{t('sim_adv_scenario_title')}</h3>
                    <span className="sim-adv-level" id="simScenarioLabel">{p.label}</span></div>
                <div className="sim-adv-slider-row">
                    <button type="button" className="sim-adv-stop" onClick={() => p.setLevel(twoSided ? -1 : 0)}>{t(twoSided ? 'sim_adv_stop_favorable' : 'sim_adv_level_recommended')}</button>
                    <div className={'sim-adv-track' + (twoSided ? ' two-sided' : '')} title={twoSided ? t('sim_adv_level_recommended') : undefined}>
                        <input type="range" id="simScenarioSlider" className="sim-range-input" min={twoSided ? -100 : 0} max={100} step={5}
                            value={Math.round(p.level * 100)} aria-labelledby="simScenarioTitle" aria-valuetext={p.label} onInput={e => p.inputLevel(e.currentTarget.value)} />
                    </div>
                    <button type="button" className="sim-adv-stop" onClick={() => p.setLevel(1)}>{t('sim_adv_level_hard')}</button>
                </div>
                <dl className="sim-adv-readout" id="simScenarioReadout">{rows.map(([title, hint, value]) =>
                    <div key={title}><dt title={hint ? t(hint) : undefined}>{t(title)}</dt><dd><PrivateText text={value}/></dd></div>)}</dl>
                {!twoSided && <p className="sim-adv-note">{t('sim_adv_favorable_unavailable')}</p>}
            </div>
            <div className="sim-adv-effort">
                <div className="sim-adv-head"><label className="sim-adv-title" htmlFor="simVarAdjSlider">{t('sim_adv_effort_title')}</label>
                    <span className="sim-adv-effort-value" id="simVarAdjBadge"><PrivateText text={effort ? sign + Math.abs(effort) + ' % (' + sign + impact + ' €' + t('sim_adv_per_month') + ')' : '0 %'}/></span></div>
                <div className="sim-adv-slider-row"><span className="sim-adv-stop">−50 %</span><div className="sim-adv-track">
                    <input type="range" id="simVarAdjSlider" className="sim-range-input" min={Math.min(-50, effort)} max={30} step={5} value={effort}
                        onInput={e => p.inputEffort(e.currentTarget.value)} /></div><span className="sim-adv-stop">+30 %</span></div>
                <div className="sim-adv-result"><span>{t('sim_adv_result_label').replace('{months}', String(p.horizon))}</span>
                    <span className={'sim-adv-result-value' + (result < 0 ? ' is-negative' : '')} id="simAdvResultValue">{euro(result)}</span><span id="simAdvResultNote"><PrivateText text={note}/></span></div>
            </div>
        </div>
        <div className="sim-adv-bottom"><details className="sim-adv-details" open={detailsOpen} onToggle={e => {
            const open = e.currentTarget.open;
            if (open !== detailsOpen) { setDetailsOpen(open); p.setDetails(open); }
        }}>
            <summary>{t('sim_adv_more_settings')}</summary>
            <div className="sim-adv-fields">
                {!org && <label className="sim-adv-field">{t('sim_adv_purchases_label')}
                    <select id="simOutlierSelect" value={p.outliers} onChange={e => p.setOutliers(e.target.value)}>
                        <option value={4}>{t('sim_adv_purchases_exceptional')}</option><option value={2}>{t('sim_adv_purchases_unusual')}</option><option value={5}>{t('sim_adv_purchases_keep')}</option></select>
                    <span className="sim-adv-field-hint" id="simOutlierHint"><PrivateText text={data?.excluded_outliers_count ? t('sim_adv_excluded').replace('{count}', String(data.excluded_outliers_count))
                        .replace('{amount}', euro(data.excluded_outliers_total)) : t('sim_adv_none_excluded')}/></span></label>}
                <label className="sim-adv-field">{t('sim_adv_income_label')}<select id="simIncomeModeSelect" value={p.income} onChange={e => p.setIncome(e.target.value)}>
                    {['auto','average','custom','none'].map(i => <option key={i} value={i}>{t('sim_adv_income_' + i)}</option>)}</select>
                    {p.income === 'custom' && <NumberSetting id="simCustomIncomeInput" label={t('sim_adv_income_custom')} step={50} value={p.customIncome} commit={p.setAmount} />}</label>
                {!org && p.income === 'auto' && <label className="sim-adv-field">{t('sim_adv_usual_share_label')}
                    <select id="simUsualShareSelect" value={p.usualShare} onChange={e => p.setUsualShare(e.target.value)}>
                        {[0, 0.25, 0.5, 0.75, 1].map(v => <option key={v} value={v}>{Math.round(v * 100) + percentSign() + (v === 0.5 ? ' ' + t('sim_adv_usual_share_default') : '')}</option>)}</select>
                    <span className="sim-adv-field-hint">{t('sim_adv_usual_share_hint')}</span></label>}
                <label className="sim-adv-field">{t('sim_adv_rhythm_label')}<select id="simSeasonalitySelect" value={p.seasonality} onChange={e => p.setSeasonality(e.target.value)}>
                    <option value="disabled">{t('sim_adv_rhythm_smooth')}</option><option value="historical">{t('sim_adv_rhythm_last_year')}</option></select></label>
                <label className="sim-adv-field">{t('sim_adv_extra_inflation')}<NumberSetting id="simInflationInput" step={0.5} max={20} value={(p.inflation * 100).toFixed(1)} commit={p.setInflation} /></label>
            </div>
        </details><button type="button" className="sim-adv-reset" onClick={p.reset}>{t('sim_adv_back_to_recommended')}</button></div>
    </div>;
}
