import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect,fn} from 'storybook/test';
import {AllocationProvider,EnvelopeCard} from './EnvelopeCards';
import {envelopeIcon} from './envelopeIcon';

export default {title:'Budgets/Cartes',component:EnvelopeCard} satisfies Meta<typeof EnvelopeCard>;
const actions={showDetail:fn(),editBudget:fn(),deleteBudget:fn(),showAllocationForm:fn(),openReviewModalForBudget:fn()};
const card={id:17,name:"Livret d'épargne <A>",year:2028,month:2,tone:'near',amount:'90,00 €',limit:'100,00 €',
    status:'Reste 10,00 €',pct:90,plannedPct:25,pace:80,categories:['École','Tram <A>'],added:['Tram <A>'],suggestion:'120,00 €'};
export const SpendingActions:StoryObj<typeof EnvelopeCard> = {
    args:{card,actions},
    play:async({canvas,userEvent,args})=>{
        await expect(canvas.getByText('Tram <A>').tagName).toBe('MARK');
        const article=canvas.getByRole('article');
        article.focus();
        await userEvent.keyboard('{Enter}');
        await expect(args.actions.showDetail).toHaveBeenCalledWith(17,"Livret d'épargne <A>",2028,2);
        await userEvent.click(canvas.getByRole('button',{name:'120,00 €'}));
        await expect(args.actions.openReviewModalForBudget).toHaveBeenCalledWith(17);
        await expect(args.actions.showDetail).toHaveBeenCalledTimes(1);
        // Icône : le mot reconnu le plus à gauche du nom, sinon les catégories, sinon le portefeuille
        await expect(envelopeIcon('Voyages et Cadeaux')).toBe('airplane-tilt');
        await expect(envelopeIcon('Électronique et Loisirs Tech')).toBe('laptop');
        await expect(envelopeIcon('Enveloppe 3',['Tram','Essence'])).toBe('car');
        await expect(envelopeIcon('Enveloppe 3')).toBe('wallet');
        // Choisie à la main, elle passe devant le nom ; inconnue, elle laisse la main à la déduction
        await expect(envelopeIcon('Voyages et Cadeaux',[],'gift')).toBe('gift');
        await expect(envelopeIcon('Voyages et Cadeaux',[],'inconnue')).toBe('airplane-tilt');
        // Tirelire : le cochon quand le nom ne dit rien, sinon la même déduction
        await expect(envelopeIcon('Enveloppe 3',[],null,'piggy-bank')).toBe('piggy-bank');
        await expect(envelopeIcon('Vacances au ski',[],null,'piggy-bank')).toBe('airplane-tilt');
    },
};
export const ManageSavings:StoryObj<typeof EnvelopeCard> = {
    args:{card:{...card,savings:true,suggestion:undefined,icon:'piggy-bank'},actions},
    play:async({canvas,canvasElement,args,userEvent})=>{
        await expect(canvasElement.querySelector('.bv-env-head--ico > .bv-row-ico use')?.getAttribute('href')).toBe('#ni-piggy-bank');
        const [allocate,,remove]=canvas.getAllByRole('button');
        await userEvent.click(allocate);
        await expect(args.actions.showAllocationForm).toHaveBeenCalledWith(17);
        await userEvent.click(remove);
        await expect(args.actions.deleteBudget).toHaveBeenCalledWith(17);
        await expect(args.actions.showDetail).not.toHaveBeenCalled();
    },
};
const postAllocation=fn(async()=>true);
export const InlineSavings:StoryObj<typeof EnvelopeCard> = {
    args:{card:{...card,savings:true,suggestion:undefined},actions:{...actions,showAllocationForm:fn(async()=>({
        accounts:[{id:7,name:'Livret'}],hosted:{},money:(n:number)=>n.toFixed(2)+' €',t:(key:string)=>key,submit:postAllocation,
    }))}},
    render:args=><AllocationProvider><EnvelopeCard {...args}/></AllocationProvider>,
    play:async({args,canvas,userEvent})=>{
        await userEvent.click(canvas.getAllByRole('button')[0]);
        const amount=await canvas.findByRole('spinbutton');
        await expect(amount).toHaveFocus();
        await userEvent.type(amount,'24.15');
        await userEvent.type(canvas.getByRole('textbox'),'Tram');
        await userEvent.click(canvas.getByRole('button',{name:/budget_savings_deposit/}));
        await expect(postAllocation).toHaveBeenCalledWith(1,{amount:24.15,note:'Tram',account_id:null});
        await expect(canvas.queryByRole('spinbutton')).toBeNull();
        await expect(args.actions.showDetail).not.toHaveBeenCalled();
    },
};
export const ClosedSavings:StoryObj<typeof EnvelopeCard> = {
    args:{card:{...card,savings:true,closed:true,suggestion:undefined},actions},
    play:async({canvas,userEvent,args})=>{
        await expect(canvas.getAllByRole('button')).toHaveLength(2);
        await userEvent.click(canvas.getAllByRole('button')[0]);
        await expect(args.actions.editBudget).toHaveBeenCalledWith(17);
    },
};
