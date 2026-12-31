import type {Meta,StoryObj} from '@storybook/react-vite';
import {useState} from 'react';
import {expect,fn,waitFor} from 'storybook/test';
import {BudgetNotice,BudgetStatus} from './BudgetStatus';

export default {title:'Budgets/Avis de mise à jour',component:BudgetNotice} satisfies Meta<typeof BudgetNotice>;
export const Individual:StoryObj<typeof BudgetNotice> = {
    args:{isOrg:false,dismiss:fn()},
    play:async({canvas,userEvent,args})=>{
        await expect(canvas.getAllByRole('listitem')).toHaveLength(4);
        await userEvent.click(canvas.getByRole('button'));
        await expect(args.dismiss).toHaveBeenCalledOnce();
    },
};
export const FixedChargePersistence:StoryObj<typeof BudgetStatus> = {
    beforeEach:()=>{
        const storage=Object.getOwnPropertyDescriptor(window,'ProfileStorage');
        const currency=Object.getOwnPropertyDescriptor(window,'formatCurrency');
        const values=new Map<string,string>();
        Object.assign(window,{ProfileStorage:{get:(key:string)=>values.get(key),set:(key:string,value:string)=>values.set(key,value)},
            formatCurrency:(value:number)=>value.toFixed(2)+' €'});
        return ()=>{
            for(const [key,descriptor] of [['ProfileStorage',storage],['formatCurrency',currency]] as const) {
                if(descriptor) Object.defineProperty(window,key,descriptor);
                else Reflect.deleteProperty(window,key);
            }
        };
    },
    args:{org:false,empty:false,notice:false,dismiss:fn(),year:2028,yearStep:fn(),sections:[],totals:[],
        fixed:[{id:11,name:'Tram',spent:12.75,budget_amount:24.15}],savings:[],accounts:[],cycle:false,
        hasProposals:false,attention:[],card:b=>({id:b.id,name:b.name,tone:'ok',amount:'12.75 €',limit:'24.15 €',
            status:'OK',pct:53,plannedPct:0,year:2028,month:3}),
        actions:{showDetail:fn(),editBudget:fn(),deleteBudget:fn(),showAllocationForm:fn(),openReviewModalForBudget:fn()}},
    render:function Fixture(args){
        const [version,setVersion]=useState(0);
        return <><button onClick={()=>setVersion(version+1)}>Revenir aux budgets</button><BudgetStatus key={version} {...args}/></>;
    },
    play:async({canvas,canvasElement,userEvent})=>{
        const summary=()=>canvasElement.querySelector('summary')!;
        const figures=()=>summary().querySelector('.bv-total-figures')!.textContent;
        const initial=figures();
        await expect(initial).toContain('11.40 €');
        await expect(initial).toContain('24.15 €');
        await userEvent.click(summary());
        await waitFor(()=>expect(window.ProfileStorage?.get('budget_fixed_open')).toBe('true'));
        await userEvent.click(canvas.getByRole('button',{name:'Revenir aux budgets'}));
        await expect(summary().closest('details')).toHaveAttribute('open');
        await expect(figures()).toBe(initial);
        await userEvent.click(summary());
        await waitFor(()=>expect(window.ProfileStorage?.get('budget_fixed_open')).toBe('false'));
    },
};
export const Organization:StoryObj<typeof BudgetNotice> = {
    args:{isOrg:true,dismiss:fn()},
    play:async({canvas})=>{await expect(canvas.getAllByRole('listitem')).toHaveLength(2);},
};

// Le reste d'abord : total de tête, lignes d'enveloppes, puis celles pas encore entamées ; « À surveiller » nomme les enveloppes
const rows=[{id:21,name:'Courses',spent:80,budget_amount:100},{id:22,name:'Loisirs',spent:0,budget_amount:40},{id:23,name:'Tram',spent:55.5,budget_amount:50}];
const rowCard=(b:typeof rows[number])=>({id:b.id,name:b.name,tone:b.spent>b.budget_amount ? 'over' : 'ok',amount:b.spent.toFixed(2)+' €',limit:b.budget_amount.toFixed(2)+' €',
    status:'Reste',short:b.spent>b.budget_amount ? 'Dépassée de 5.50 €' : 'Reste',pct:b.spent/b.budget_amount*100,plannedPct:0,year:2028,month:3,
    limitValue:b.budget_amount,idle:!b.spent,figure:{id:'story:row:'+b.id,value:b.spent}});
export const RemainingFirst:StoryObj<typeof BudgetStatus> = {
    beforeEach:FixedChargePersistence.beforeEach,
    render:args=><BudgetStatus {...args}/>,
    args:{org:false,empty:false,notice:false,dismiss:fn(),year:2028,yearStep:fn(),cycle:true,pace:40,
        sections:[{period:'monthly',key:'monthly',label:'Dépenses du cycle',list:rows}],totals:[{period:'monthly',key:'all',list:rows,withoutFixed:true}],
        fixed:[],savings:[],accounts:[],hasProposals:false,attention:[{tone:'over',text:'1 dépassée'}],card:b=>rowCard(b as typeof rows[number]),
        watch:[rowCard(rows[2])],
        actions:{showDetail:fn(),editBudget:fn(),deleteBudget:fn(),showAllocationForm:fn(),openReviewModalForBudget:fn()}},
    play:async({canvas,canvasElement,userEvent,args})=>{
        // 190 de plafond, 135.50 dépensés : 54.50 restent
        await expect(canvasElement.querySelector('.bv-hero-figure')!.textContent).toBe('54.50 €');
        await expect(canvasElement.querySelector('[data-budget-period-sub="monthly-all"]')).not.toBeNull();
        const left=(id:number)=>canvasElement.querySelector(`[data-budget-id="${id}"] .bv-row-left`)!.textContent;
        await expect(left(21)).toBe('20.00 €');
        await expect(left(23)).toBe('-5.50 €');
        // L'enveloppe sans dépense passe après le libellé de groupe
        const order=[...canvasElement.querySelectorAll('.bv-env-list > .bv-row, .bv-row-group')].map(node=>node.getAttribute('data-budget-id') ?? 'groupe');
        await expect(order).toEqual(['21','23','groupe','22']);
        await userEvent.click(canvasElement.querySelector('.bv-watch-item')!);
        await expect(args.actions.showDetail).toHaveBeenCalledWith(23,'Tram',2028,3);
        const menu=canvas.getAllByRole('button',{name:/Courses$/})[0];
        await userEvent.click(menu);
        await userEvent.click(canvas.getAllByRole('menuitem')[1]);
        await expect(args.actions.deleteBudget).toHaveBeenCalledWith(21);
        await expect(args.actions.showDetail).toHaveBeenCalledTimes(1);
    },
};
