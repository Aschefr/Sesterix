import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import { PayPeriod, payPeriodData } from './PayPeriod';
import { lastDayBeforePay } from './ledgerPayPeriod';

const source = { history:false, skipped:true, bounds:null, nextDate:'2026-12-28', nextAmount:1234.56,
    validatedDate:'2026-11-30', previous:true, next:false };
const meta = { title:'Opérations/Période de paie', component:PayPeriod, args:{
    t:key => (fr as Record<string,string>)[key] ?? key, money:value => value.toFixed(2), formatDate:value => value,
    data:payPeriodData(source), navigate:fn(), skip:fn(),
} } satisfies Meta<typeof PayPeriod>;
export default meta;
export const ClosedManually: StoryObj<typeof meta> = {
    play: async ({canvas,args,userEvent}) => {
        await expect(canvas.getByText(/2026-12-01/)).toHaveTextContent('1234.56');
        await userEvent.click(canvas.getByTitle(fr.tooltip_prev_period));
        await expect(args.navigate).toHaveBeenCalledWith('prev');
        await userEvent.click(canvas.getByText(fr.paycheck_widget_btn_cancel));
        await expect(args.skip).toHaveBeenCalled();
        await expect(canvas.getByTitle(fr.tooltip_next_period)).toBeDisabled();
    },
};
export const PastPeriod: StoryObj<typeof meta> = {
    args:{ data:payPeriodData({...source, history:true, bounds:{ start:'2026-10-28', end:'2026-11-27' }, next:true}) },
    play: async ({canvas,userEvent,args}) => {
        await expect(canvas.getByText(/2026-10-28/)).toHaveTextContent('2026-11-27');
        await expect(canvas.getByTitle(fr.tooltip_historical_disabled)).toBeDisabled();
        await userEvent.click(canvas.getByTitle(fr.tooltip_next_period));
        await expect(args.navigate).toHaveBeenLastCalledWith('next');
        await userEvent.click(canvas.getByTitle(fr.btn_current_period));
        await expect(args.navigate).toHaveBeenLastCalledWith('current');
    },
};

export const SkipCurrentPeriod:StoryObj<typeof meta> = {
    args:{data:payPeriodData({...source,skipped:false})},
    play:async ({canvas,args,userEvent}) => {
        await userEvent.click(canvas.getByText(fr.paycheck_widget_btn_force));
        await expect(args.skip).toHaveBeenCalledOnce();
    },
};

/** Paie en retard : les sorties prévues comptent jusqu'à aujourd'hui. */
export const LatePay:StoryObj<typeof meta> = {
    play:async () => {
        const today = new Date(2026, 11, 30, 9);
        await expect(lastDayBeforePay('2027-01-05', today)).toBe('2027-01-05');
        await expect(lastDayBeforePay('2026-12-30', today)).toBe('2026-12-30');
        await expect(lastDayBeforePay('2026-12-29', today)).toBe('2026-12-30');
    },
};
