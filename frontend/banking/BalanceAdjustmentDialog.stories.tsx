import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect,fn,waitFor} from 'storybook/test';
import en from '../../static/i18n/en.json';
import {BalanceAdjustmentDialog,balanceAdjustment,type AdjustmentModel,type AdjustmentValues} from './BalanceAdjustmentDialog';

const debit:AdjustmentModel={accountId:4,accountName:'Checking <local>',bankBalance:100.25,localBalance:112.8,delta:-12.55,categories:['Frais bancaires','Autre <local>']};
function Fixture({save}:{save:(values:AdjustmentValues)=>Promise<boolean>}) {
    return <><button onClick={() => balanceAdjustment.current?.open(debit)}>Debit</button>
        <button onClick={() => balanceAdjustment.current?.open({...debit,bankBalance:113,delta:0.2,categories:['Épargne','Autre']})}>Credit</button>
        <BalanceAdjustmentDialog save={save}/></>;
}
const save=fn(async (_:AdjustmentValues) => true);
export default {title:'Banque/Ajuster le solde',component:Fixture,args:{save},
    beforeEach() {
        const previous=Object.getOwnPropertyDescriptor(window,'i18n');
        Object.defineProperty(window,'i18n',{configurable:true,value:{...window.i18n,t:(key:string)=> (en as Record<string,string>)[key] ?? key}});
        return () => {if(previous) Object.defineProperty(window,'i18n',previous);else Reflect.deleteProperty(window,'i18n');};
    },
} satisfies Meta<typeof Fixture>;

export const DebitAndRetry:StoryObj<typeof Fixture>={
    play:async ({canvas,userEvent}) => {
        const trigger=canvas.getByRole('button',{name:'Debit'});
        await userEvent.click(trigger);
        await expect(canvas.getByText('100.25 €')).toBeVisible();
        await expect(canvas.getByText('112.80 €')).toBeVisible();
        const desc=canvas.getByRole('textbox'),category=canvas.getByRole('combobox');
        await expect(category).toHaveValue('Frais bancaires');
        await userEvent.clear(desc);await userEvent.type(desc,'Fee <bank>');
        await userEvent.selectOptions(category,'Autre <local>');
        const submit=canvas.getByRole('button',{name:new RegExp(en.modal_adjust_opt_tx_btn.split('{diff}')[0].split('(')[0].trim())});
        save.mockResolvedValueOnce(false);
        await userEvent.click(submit);
        await expect(desc).toHaveValue('Fee <bank>');
        await expect(save).toHaveBeenCalledWith({accountId:4,delta:-12.55,mode:'transaction',description:'Fee <bank>',category:'Autre <local>'});
        submit.focus();await userEvent.keyboard('{Enter}');
        await waitFor(() => expect(canvas.queryByRole('dialog')).not.toBeInTheDocument());
        await expect(trigger).toHaveFocus();
    },
};
export const CreditAndCancel:StoryObj<typeof Fixture>={
    play:async ({canvas,userEvent}) => {
        const trigger=canvas.getByRole('button',{name:'Credit'});
        await userEvent.click(trigger);
        await expect(canvas.getAllByText('+0.20 €')[0]).toBeVisible();
        await expect(canvas.getByRole('combobox')).toHaveValue('Épargne');
        await userEvent.keyboard('{Escape}');
        await expect(canvas.queryByRole('dialog')).not.toBeInTheDocument();
        await expect(trigger).toHaveFocus();
        await userEvent.click(trigger);
        const close=canvas.getByRole('button',{name:en.btn_close});
        await userEvent.click(close);
        await expect(trigger).toHaveFocus();
        await userEvent.click(trigger);
        await userEvent.click(canvas.getByRole('button',{name:new RegExp(en.modal_adjust_opt_initial_btn.split('{diff}')[0].split('(')[0].trim())}));
        await expect(save).toHaveBeenCalledWith({accountId:4,delta:0.2,mode:'initial_balance',description:en.modal_adjust_tx_default_interest,category:'Épargne'});
    },
};
