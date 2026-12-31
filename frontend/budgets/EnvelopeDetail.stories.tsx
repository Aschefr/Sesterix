import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect,fn} from 'storybook/test';
import {AllocationForm,Operations,SpendingDetail} from './EnvelopeDetail';

const money=(amount:number)=>amount.toFixed(2)+' €';
const t=(key:string)=>key;
export default {title:'Budgets/Détail de l’enveloppe',component:AllocationForm,args:{
    accounts:[{id:1,name:'Courant',is_main:true},{id:2,name:'Épargne <A>'},{id:3,name:'Clos',is_closed:true}],
    hosted:{main:5.25,1:10.50,2:4.75},submit:fn(),t,money,
}} satisfies Meta<typeof AllocationForm>;

export const Savings:StoryObj<typeof AllocationForm>={
    play:async({canvas,args,userEvent})=>{
        await expect(canvas.getByRole('option',{name:/15.75 €/})).toHaveValue('');
        await expect(canvas.getByRole('option',{name:/Épargne <A>.*4.75 €/})).toHaveValue('2');
        await expect(canvas.queryByRole('option',{name:/Clos/})).toBeNull();
        await userEvent.selectOptions(canvas.getByRole('combobox'),'2');
        await userEvent.type(canvas.getByRole('spinbutton'),'1.25');
        await userEvent.click(canvas.getByRole('button',{name:'budget_savings_deposit'}));
        await expect(args.submit).toHaveBeenCalledWith(1,{amount:1.25,note:null,account_id:2});
        await userEvent.click(canvas.getByRole('button',{name:'budget_savings_withdrawal'}));
        await expect(args.submit).toHaveBeenCalledWith(-1,{amount:1.25,note:null,account_id:2});
    },
};

const remove=fn();
export const RemoveAllocation:StoryObj<typeof AllocationForm>={
    render:()=><Operations lang="fr-FR" t={t} money={money} items={[
        {date:'2028-03-01',label:'Virement',amount:25.75,isIncome:true,remove},
    ]}/>,
    play:async({canvas,userEvent})=>{
        await userEvent.click(canvas.getByRole('button',{name:'tooltip_delete'}));
        await expect(remove).toHaveBeenCalledOnce();
    },
};

const update=fn(),pin=fn(),lock=fn();
export const Spending:StoryObj<typeof AllocationForm>={
    render:()=><SpendingDetail budget={{id:1,name:'Transport',budget_amount:22.50}} period="Mars"
        gauge={{spent:30,limit:22.5,planned:0,pct:133,plannedPct:0,tone:'over',showPace:false,statusText:'Dépassée',expected:undefined,short:'Dépassée',leftWord:undefined,note:undefined,idle:false}}
        raise={30} pinned={false} update={update} pin={pin} lock={lock} t={t} money={money}/>,
    play:async({canvas,userEvent})=>{
        await userEvent.clear(canvas.getByRole('spinbutton'));
        await userEvent.type(canvas.getByRole('spinbutton'),'25.75');
        await userEvent.tab();
        await expect(update).toHaveBeenCalledWith('25.75');
        await userEvent.click(canvas.getByRole('button',{name:'bv_detail_raise'}));
        await expect(update).toHaveBeenCalledWith(30);
        await userEvent.click(canvas.getByRole('button',{name:'bv_pin'}));
        await expect(pin).toHaveBeenCalledOnce();
        await userEvent.click(canvas.getByRole('button',{name:'bv_detail_lock'}));
        await expect(lock).toHaveBeenCalledOnce();
    },
};
