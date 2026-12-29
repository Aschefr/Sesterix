import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect,fn,waitFor} from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import {bankVaultPrompt,BankSecurityDialogs} from './BankSecurityDialogs';
import {bankProgress,BankProgressDialogs} from './BankProgressDialogs';
import type {BankActions} from './BankDialogFrame';

const resetVault=fn();
const t=(key:string)=>(fr as Record<string,string>)[key] ?? key;
const meta={
    title:'Bank Sync/Dialog lifecycle',
    beforeEach:()=>{
        const previous=window.i18n;
        window.i18n=Object.assign(Object.create(previous ?? null),{t}) as typeof window.i18n;
        return ()=>{window.i18n=previous;};
    }
} satisfies Meta;
export default meta;

export const VaultUnlock:StoryObj={
    render:()=>{
        const bank={
            _submitMasterPw:fn(async (password:string)=>{
                if (password==='invalid') throw new Error('Incorrect');
                bankVaultPrompt.current?.(null);
            }),
            _cancelMasterPw:()=>bankVaultPrompt.current?.(null),
            resetVault,
        } as unknown as BankActions;
        return <><button onClick={()=>bankVaultPrompt.current?.({title:'Device authorization',message:'Unlock here',serverUnlocked:true})}>Open</button><BankSecurityDialogs bank={bank} aiEnabled={false}/></>;
    },
    play:async({canvas,canvasElement,userEvent})=>{
        const open=canvas.getByRole('button',{name:'Open'});
        await userEvent.click(open);
        const input=canvasElement.querySelector<HTMLInputElement>('#masterPwModalInput')!;
        await waitFor(()=>expect(input).toHaveFocus());
        await userEvent.type(input,'invalid{Enter}');
        await waitFor(()=>expect(canvas.getByRole('alert')).toHaveTextContent('Incorrect'));
        await userEvent.clear(input);
        const remember=canvas.getByRole('checkbox');
        await userEvent.click(remember);
        await userEvent.selectOptions(canvas.getByRole('combobox'),'14');
        await userEvent.type(input,'valid{Enter}');
        await waitFor(()=>expect(canvas.queryByRole('dialog')).toBeNull());
        await expect(open).toHaveFocus();
        await userEvent.click(open);
        await expect(canvasElement.querySelector('#masterPwModalInput')).toHaveValue('');
        await expect(canvas.getByRole('checkbox')).not.toBeChecked();
        await expect(canvas.getByRole('combobox')).toHaveValue('14');
        await userEvent.keyboard('{Escape}');
        await waitFor(()=>expect(canvas.queryByRole('dialog')).toBeNull());
        await userEvent.click(open);
        await userEvent.click(await canvas.findByText(fr.bank_sync_reset_vault_link));
        await expect(resetVault).toHaveBeenCalledOnce();
        await waitFor(()=>expect(canvas.queryByRole('dialog')).toBeNull());
    }
};

export const StreamAbort:StoryObj={
    render:()=>{
        const bank={abortSync:()=>bankProgress.current?.(null),cancel2FA:async()=>bankProgress.current?.(null)} as unknown as BankActions;
        return <><button onClick={()=>bankProgress.current?.({title:'Sync progress',message:'Secure channel',percent:60})}>Open</button><BankProgressDialogs bank={bank} aiEnabled={false}/></>;
    },
    play:async({canvas,canvasElement,userEvent})=>{
        const open=canvas.getByRole('button',{name:'Open'});
        await userEvent.click(open);
        await expect(canvas.getByRole('dialog',{name:'Sync progress'})).toHaveTextContent('Secure channel');
        await expect(canvasElement.querySelector<HTMLElement>('#syncProgressBar')?.style.width).toBe('60%');
        await userEvent.click(canvas.getByRole('button',{name:fr.bank_sync_btn_cancel}));
        await waitFor(()=>expect(canvas.queryByRole('dialog')).toBeNull());
        await expect(open).toHaveFocus();
    }
};

