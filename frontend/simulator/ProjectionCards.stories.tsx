import {wholeText} from '../../.storybook/wholeText';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import { ProjectionCards } from './ProjectionCards';

export default { title: 'Simulateur/Projections', decorators: [Story => <div id="simulatorRoot"><link rel="stylesheet" href="/static/css/views/simulator.css" /><Story /></div>], component: ProjectionCards, args: {
    t: key => (fr as Record<string, string>)[key] ?? key, data: null,
} } satisfies Meta<typeof ProjectionCards>;
type Story = StoryObj<typeof ProjectionCards>;

export const Chargement: Story = {
    play: async ({ canvas }) => { await expect(canvas.getAllByText('-- €')).toHaveLength(3); },
};

export const Decouvert: Story = {
    args: { data: { total_difference: -12.35, percentage_difference: -1.24, simulated_final_balance: 987.65,
        baseline_final_balance: 1000, is_overdraft_risk: true, first_overdraft_date: '2026-12-15',
        min_simulated_date: '2026-12-16', min_simulated_balance: -45.67, max_overdraft_amount: 45.67,
        avg_simulated_net: 2.34, avg_baseline_net: -1.23 } },
    play: async ({ canvas }) => {
        await expect(canvas.getByText('987,65 €')).toBeVisible();
        await expect(canvas.getByText(wholeText('-12,35 € (-1.24%)')).parentElement).toHaveClass('sim-badge-negative');
        await expect(canvas.getByText(/2026-12-15/)).toBeVisible();
        await expect(canvas.getByText('+2,34 €/mois')).toBeVisible();
        await expect(canvas.getByText(wholeText('-1,23 €/mois'))).toBeVisible();
    },
};
