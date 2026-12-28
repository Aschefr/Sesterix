import type {Meta, StoryObj} from '@storybook/react-vite';
import {expect, fn, within} from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import {SimilarDialog} from './SimilarDialog';

const cash = (id:number, town:string, amount:number) => ({
    id, date_operation:'2026-11-' + String(id).padStart(2, '0'), amount, type:'expense_var', needs_review:true,
    description:'Argent liquide', raw_description:`RETRAIT ${id}1126 CB****1234 ${town}`, category:'Retraits', account_name:'Compte courant',
});
export default {
    title:'Auto-Pilote/Opérations semblables',
    component:SimilarDialog,
    args:{
        t:key => (fr as Record<string, string>)[key] ?? key, close:fn(), apply:fn(async () => true),
        offer:{description:'Argent liquide', category:'Argent de poche', checked:true,
            items:[cash(12, 'VILLENEUVE', 40), cash(18, 'GRANDBOURG', 60), cash(25, 'MORVANCE', 20)]},
    },
} satisfies Meta<typeof SimilarDialog>;
type Story = StoryObj<typeof SimilarDialog>;

export const Retraits:Story = {
    play:async ({canvas, args, userEvent}) => {
        const dialog = within(canvas.getByRole('dialog', {name:'3 opérations semblables'}));
        await userEvent.click(dialog.getByRole('checkbox', {name:/GRANDBOURG/}));
        await userEvent.click(dialog.getByRole('button', {name:'Appliquer à 2'}));
        await expect(args.apply).toHaveBeenCalledWith([12, 25]);
        await expect(args.close).toHaveBeenCalledOnce();
    },
};

// Chèques, enseignes qui vendent de tout : rien n'est coché, et un nom propre à une opération lui reste
export const ChacuneLaSienne:Story = {
    args:{offer:{description:'Chèque 1234567', category:'Loyer', checked:false,
        items:[{...cash(3, '', 80), description:'Chèque 7654321', raw_description:'CHEQUE 7654321', category:'Dépenses diverses'}]}},
    play:async ({canvas, args, userEvent}) => {
        await expect(canvas.getByText('Garde son nom : Chèque 7654321')).toBeVisible();
        await expect(canvas.getByRole('button', {name:'Appliquer à 0'})).toBeDisabled();
        await userEvent.click(canvas.getByRole('checkbox', {name:/Tout sélectionner/}));
        await expect(canvas.getByRole('button', {name:'Appliquer à 1'})).toBeEnabled();
        await userEvent.click(canvas.getByText(fr.autopilot_similar_skip));
        await expect(args.apply).not.toHaveBeenCalled();
        await expect(args.close).toHaveBeenCalledOnce();
    },
};
