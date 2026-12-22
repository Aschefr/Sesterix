import {within} from 'storybook/test';
import type {Meta,StoryObj} from '@storybook/react-vite';
import {useState} from 'react';
import {sessionHeader} from './sessionHeaderRequests';
import {expect,fn,spyOn} from 'storybook/test';
import en from '../../static/i18n/en.json';
import {SessionHeader,SwitchPinForm} from './SessionHeader';

export default {title:'Session/Switch protected profile',component:SwitchPinForm,args:{
    id:'association',t:key=>(en as Record<string,string>)[key] ?? key,cancel:fn(),
    activate:fn(async (_id:string,pin:string)=>{if(pin==='1111')throw new Error('Denied');}),
}} satisfies Meta<typeof SwitchPinForm>;
export const SubmitAndRetry:StoryObj<typeof SwitchPinForm>={
    play:async({canvas,args,userEvent})=>{
        const pin=canvas.getByLabelText(en.profiles_pin_enter,{selector:'input'});
        await expect(pin).toHaveFocus();
        await userEvent.type(pin,'1111{Enter}');
        await expect(await canvas.findByRole('alert')).toHaveTextContent('Denied');
        await expect(args.cancel).not.toHaveBeenCalled();
        await userEvent.clear(pin);await userEvent.type(pin,'1234');
        await userEvent.click(canvas.getByRole('button',{name:en.session_unlock}));
        await expect(args.activate).toHaveBeenCalledWith('association','1234');
        await expect(args.cancel).toHaveBeenCalledOnce();
    },
};
export const Cancel:StoryObj<typeof SwitchPinForm>={
    play:async({canvas,args,userEvent})=>{
        await userEvent.click(canvas.getByRole('button',{name:en.btn_cancel}));
        await expect(args.cancel).toHaveBeenCalledOnce();
        await expect(args.activate).not.toHaveBeenCalled();
    },
};
export const OrganizationPickerLifecycle: StoryObj<typeof SwitchPinForm> = {
    render: function PickerHarness() {
        const [mounted,setMounted] = useState(true);
        return <>
            {mounted && <SessionHeader/>}
            <button onClick={() => { void sessionHeader.choose([{name:'Alex'}]).then(chosenUser); }}>Choose user</button>
            <button onClick={() => setMounted(false)}>Close workspace</button>
        </>;
    },
    play: async ({canvas,userEvent}) => {
        const schedule = spyOn(window,'setTimeout');
        const cancel = spyOn(window,'clearTimeout');
        try {
            await userEvent.click(canvas.getByText('Choose user'));
            const badge = await within(document.body).findByRole('button',{name:/Alex/});
            badge.focus();
            await userEvent.keyboard('{Enter}');
            const index = schedule.mock.calls.findIndex(([,delay]) => delay === 300);
            await expect(index).toBeGreaterThanOrEqual(0);
            const timer = schedule.mock.results[index].value;
            await userEvent.click(canvas.getByText('Close workspace'));
            await expect(cancel).toHaveBeenCalledWith(timer);
            await expect(within(document.body).queryByRole('button',{name:/Alex/})).toBeNull();
            await expect(chosenUser).not.toHaveBeenCalled();
        } finally {
            schedule.mockRestore();
            cancel.mockRestore();
            sessionHeader.update({picker:null});
        }
    },
};
const chosenUser = fn();
