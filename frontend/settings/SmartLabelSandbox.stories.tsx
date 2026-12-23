import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect,fn,waitFor} from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import {SmartLabelSandbox} from './SmartLabelSandbox';
import type {Simulation} from './smartLabels';

const result: Simulation = {description:'Pass tram',raw_label:'Market tram',source:'history',confidence:0.879,category:'Transports',
    operations:[{id:4,date:'2026-11-03',description:'Pass tram - Novembre',category:'Transports',amount:12}]};
export default {
    title:'Configuration/Simulation de libellé',component:SmartLabelSandbox,
    args:{t:key => (fr as Record<string,string>)[key] ?? key,
        actions:{runSandboxTest:fn(async () => result),forgetOldName:fn(async () => true)}},
} satisfies Meta<typeof SmartLabelSandbox>;
export const ShowsWhereTheNameComesFrom: StoryObj<typeof SmartLabelSandbox> = {
    play:async ({canvas,userEvent,args}) => {
        const input = canvas.getByPlaceholderText(fr.smart_label_sandbox_placeholder);
        await userEvent.click(canvas.getByRole('button',{name:new RegExp(fr.smart_label_sandbox_btn)}));
        await expect(input).toHaveFocus();
        await userEvent.type(input,'Market tram{Enter}');
        await expect(args.actions.runSandboxTest).toHaveBeenCalledWith('Market tram');
        await waitFor(() => expect(canvas.getByText('Pass tram')).toBeVisible());
        await expect(canvas.getByText(/88%/)).toBeVisible();
        await expect(canvas.getByText('Pass tram - Novembre')).toBeVisible();
        await expect(canvas.queryByRole('button',{name:fr.label_old_name_forget})).toBeNull();
        await userEvent.click(canvas.getByTitle(fr.btn_close));
        await expect(canvas.queryByText('Pass tram')).toBeNull();
    },
};
export const ForgetsAnOldName: StoryObj<typeof SmartLabelSandbox> = {
    args:{actions:{runSandboxTest:fn(async () => ({...result,source:'rule',mapping_id:9,operations:[]})),forgetOldName:fn(async () => true)}},
    play:async ({canvas,userEvent,args}) => {
        await userEvent.type(canvas.getByPlaceholderText(fr.smart_label_sandbox_placeholder),'Market tram{Enter}');
        await userEvent.click(await canvas.findByRole('button',{name:fr.label_old_name_forget}));
        await expect(args.actions.forgetOldName).toHaveBeenCalledWith(9);
        await waitFor(() => expect(canvas.queryByText('Pass tram')).toBeNull());
    },
};
