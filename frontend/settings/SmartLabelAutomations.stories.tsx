import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect,fn,waitFor} from 'storybook/test';
import en from '../../static/i18n/en.json';
import {SmartLabelAutomations} from './SmartLabelAutomations';

export default {
    title:'Configuration/Automatismes de catégorisation',component:SmartLabelAutomations,
    args:{cfg:{auto_pilot_enabled:'true',auto_assign_chameleon_fallback:'true'},close:fn(),
        save:fn(async () => true)},
    beforeEach() {
        const previous = window.i18n;
        window.i18n = {...previous,t:key => (en as Record<string,string>)[key] ?? key} as typeof previous;
        return () => {window.i18n = previous;};
    },
} satisfies Meta<typeof SmartLabelAutomations>;
export const AdjustAutomations: StoryObj<typeof SmartLabelAutomations> = {
    play:async ({canvas,userEvent,args}) => {
        const boxes = canvas.getAllByRole('checkbox');
        await expect(boxes[0]).not.toBeChecked();
        await expect(boxes[1]).toBeChecked();
        await userEvent.click(boxes[0]);
        await userEvent.click(boxes[1]);
        await userEvent.click(canvas.getByRole('button',{name:en.btn_save}));
        await expect(args.save).toHaveBeenCalledWith(true,false);
        await waitFor(() => expect(args.close).toHaveBeenCalledTimes(1));
    },
};
export const DismissWithEscape: StoryObj<typeof SmartLabelAutomations> = {
    play:async ({canvas,userEvent,args}) => {
        const close = await canvas.findByRole('button',{name:en.btn_close});
        await expect(close).toHaveFocus();
        await userEvent.keyboard('{Escape}');
        await expect(args.close).toHaveBeenCalledOnce();
        await expect(args.save).not.toHaveBeenCalled();
    },
};
