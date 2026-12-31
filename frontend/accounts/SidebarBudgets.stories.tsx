import type {Meta, StoryObj} from '@storybook/react-vite';
import {expect, fn} from 'storybook/test';
import {SidebarBudgets, budgetRows, type SidebarBudgetStats} from './SidebarBudgets';

const actions = {budget:fn(), section:fn(), pin:fn(), t:(_key:string, fallback:string) => fallback, money:(n:number) => n.toFixed(2)};
const stats:SidebarBudgetStats = {
    budget_pinned:[{id:4,name:'Alimentation',spent_to_date:31.07,budget_amount:50,planned:5},
        {id:5,name:'Sorties',spent_to_date:62.5,budget_amount:50,status:'over',icon:'gift'}],
    budget_summary:{monthly:{accounts:{"L'équipe":{target:100,expenses:95,reconciled_expenses:90,account_names:["L'équipe & Cie"]}}}},
    savings_details:[{id:6,name:'Vacances',goal:300,balance:150},{id:7,name:'Clôturé',is_closed:true}],
};
export default {
    title:'Navigation/Enveloppes latérales', component:SidebarBudgets,
    args:{stats,actions,rows:budgetRows(stats,{'env:4':'Courses'},actions)},
} satisfies Meta<typeof SidebarBudgets>;

export const AccountsAndSavings:StoryObj<typeof SidebarBudgets> = {
    play:async ({canvas,userEvent,args}) => {
        await expect(canvas.getAllByRole('button')).toHaveLength(4);
        // Le chiffre mis en avant est le reste, négatif quand l'enveloppe est dépassée ; l'icône vient du nom ou du choix
        const food=canvas.getByRole('button',{name:/Courses/}), outings=canvas.getByRole('button',{name:/Sorties/});
        await expect(food.querySelector('.sb-env-left')).toHaveTextContent('reste18.93');
        await expect(food.querySelector('.sb-env-ico use')?.getAttribute('href')).toBe('#ni-shopping-cart');
        await expect(outings.querySelector('.sb-env-left')).toHaveTextContent('reste-12.50');
        await expect(outings.querySelector('.sb-env-ico use')?.getAttribute('href')).toBe('#ni-gift');
        // Un total n'a pas d'icône, une tirelire en a une
        await expect(canvas.getByRole('button',{name:/équipe/}).querySelector('.sb-env-ico')).toBeNull();
        await expect(canvas.getByRole('button',{name:/Vacances/}).querySelector('.sb-env-ico use')?.getAttribute('href')).toBe('#ni-airplane-tilt');
        await expect(canvas.queryByRole('button',{name:'Épingler une enveloppe'})).toBeNull();
        await userEvent.click(canvas.getByRole('button',{name:/Courses/}));
        await expect(args.actions.budget).toHaveBeenCalledWith(4);
        await userEvent.click(canvas.getByRole('button',{name:/équipe/}));
        await expect(args.actions.section).toHaveBeenCalledWith('monthly',"L'équipe");
        await userEvent.click(canvas.getByRole('button',{name:/Vacances/}));
        await expect(args.actions.budget).toHaveBeenCalledWith(6);
    },
};
// Rien d'épinglé : une ligne invite à choisir les enveloppes à garder sous les yeux
const unpinned:SidebarBudgetStats = {...stats,budget_pinned:[]};
export const NothingPinned:StoryObj<typeof SidebarBudgets> = {
    args:{stats:unpinned,rows:budgetRows(unpinned,{},actions)},
    play:async ({canvas,userEvent,args}) => {
        await userEvent.click(canvas.getByRole('button',{name:'Épingler une enveloppe'}));
        await expect(args.actions.pin).toHaveBeenCalledTimes(1);
    },
};
