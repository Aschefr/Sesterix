import {wholeText} from '../../.storybook/wholeText';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import { SimulatorScreen } from './SimulatorScreen';
import headerStory from './SimulatorHeader.stories';
import eventStory from './ScenarioEvents.stories';
import tableStory from './MonthlyTable.stories';

const t = headerStory.args.t;
export default { title: 'Écrans/Simulateur', component: SimulatorScreen, args: {
    header: { ...headerStory.args, simMode: 'advanced' }, events: eventStory.args, table: tableStory.args, tableOpen: true, saveTableOpen: fn(),
    data: { simulated_final_balance: -20.26, baseline_final_balance: 0, total_difference: -20.26, percentage_difference: 0,
        is_overdraft_risk: true, first_overdraft_date: '2026-01-12', min_simulated_balance: -20.26, min_simulated_date: '2026-01-12',
        max_overdraft_amount: 20.26, avg_simulated_net: -15.03, avg_baseline_net: 0,
        break_even_monthly_saving: 15.03, avg_variable_expense: 100, break_even_var_reduction_pct: 15.03,
        is_fixed_expenses_deficit: false, fixed_deficit_monthly: 0, horizon_months: 2,
        scenario: { favorable_available: true, expense_month: 100 }, monthly_data: tableStory.args.months,
        projection_profile: 'recommended', variable_expense_history_months: 8, seasonality_mode: 'historical',
        seasonal_history_months: 12, inflation_rate: 0.02, excluded_outliers_count: 0, excluded_outliers_total: 0,
        excluded_income_outliers_count: 0, excluded_income_outliers_total: 0, variable_expense_stddev: 3.5 },
    advice: { adjustment: 0, apply: fn(), reset: fn() }, sources: { open: true, toggle: fn(), scenarioLabel: () => '' },
    advanced: { lang: 'fr', horizon: 2, level: 0, adjustment: 0, income: 'auto', customIncome: 0, inflation: 0, seasonality: 'historical',
        outliers: 4, usualShare: 0.5, detailsOpen: true, label: t('sim_adv_level_recommended'), monthLabel: m => m,
        setLevel: fn(), inputLevel: fn(), inputEffort: fn(), setOutliers: fn(), setIncome: fn(), setAmount: fn(),
        setInflation: fn(), setSeasonality: fn(), setUsualShare: fn(), setDetails: fn(), reset: fn() },
} } satisfies Meta<typeof SimulatorScreen>;

export const Advanced: StoryObj<typeof SimulatorScreen> = {
    play: async ({ canvas, args, userEvent }) => {
        await userEvent.click(canvas.getByRole('button', { name: fr.sim_adv_level_hard }));
        await expect(args.advanced.setLevel).toHaveBeenCalledWith(1);
        await expect(canvas.getByText(wholeText('15,03 €/mois'))).toBeVisible();
        await userEvent.click(canvas.getByRole('button', { name: /16%/ }));
        await expect(args.advice.apply).toHaveBeenCalledWith(16);
        await expect(canvas.getByText(/±3,50 €/)).toBeVisible();
        await userEvent.click(canvas.getByRole('button', { name: new RegExp(fr.sim_hide_details) }));
        await expect(args.sources.toggle).toHaveBeenCalledOnce();
        await expect(canvas.getByRole('table')).toBeVisible();
    },
};
