import {useState} from 'react';
import type {Meta, StoryObj} from '@storybook/react-vite';
import {expect} from 'storybook/test';
import {orgPeriodChoices, orgPeriodRange, type OrgPeriod} from './orgPeriod';
import fr from '../../static/i18n/fr.json';

const labels = fr as Record<string, string>;
function PeriodControl({today}: {today: string}) {
    const [choice, setChoice] = useState<OrgPeriod>('month');
    const range = orgPeriodRange(choice, new Date(today + 'T12:00:00'));
    return <><select aria-label={fr.budget_label_period} value={choice} onChange={e => setChoice(e.target.value as OrgPeriod)}>
        {orgPeriodChoices.map(key => <option key={key} value={key}>{labels['filter_org_period_' + key]}</option>)}
    </select><output>{range ? range.start + ' → ' + range.end : '—'}</output></>;
}

export default {title:'Opérations/Période en mode Organisation', component:PeriodControl} satisfies Meta<typeof PeriodControl>;
type Story = StoryObj<typeof PeriodControl>;
export const EarlyJanuary: Story = {
    args:{today:'2027-01-05'},
    play:async ({canvas, userEvent}) => {
        const select = canvas.getByRole('combobox');
        const output = canvas.getByRole('status');
        await expect(output).toHaveTextContent('2027-01-01 → 2027-01-31');
        await userEvent.selectOptions(select, 'last_month');
        await expect(output).toHaveTextContent('2026-12-01 → 2026-12-31');
        await userEvent.selectOptions(select, 'last_3_months');
        await expect(output).toHaveTextContent('2026-11-01 → 2027-01-31');
        await userEvent.selectOptions(select, 'last_6_months');
        await expect(output).toHaveTextContent('2026-08-01 → 2027-01-31');
        await userEvent.selectOptions(select, 'year');
        await expect(output).toHaveTextContent('2027-01-01 → 2027-12-31');
        await userEvent.selectOptions(select, 'custom');
        await expect(output).toHaveTextContent('—');
    },
};
export const LeapFebruary: Story = {
    args:{today:'2028-02-29'},
    play:async ({canvas}) => {
        await expect(canvas.getByRole('status')).toHaveTextContent('2028-02-01 → 2028-02-29');
    },
};
