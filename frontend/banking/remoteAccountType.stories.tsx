import type {Meta, StoryObj} from '@storybook/react-vite';
import {expect} from 'storybook/test';
import {remoteAccountType} from './remoteAccountType';
import {categoryOptions, savedType} from '../transactions/OperationOptions';

const meta = {title: 'Banque/Type de compte', component: () => <p>Type proposé pour un compte de la banque</p>} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const FromTypeLabelAndBalance: Story = {play: async () => {
    const cases: [string, string, number, string][] = [
        ['Compte courant', 'Compte Cheque', 120, 'Compte courant'], ['Compte courant', 'Compte Cheque', -40, 'Compte courant'],
        ['0', 'Livret Developpement Durable', 10, 'Livret'], ['Compte courant', 'Parts Sociales Region', 60, 'Livret'],
        ['LDDS', 'Compte 2', 5, 'Livret'], ['Livret A', 'Compte 3', 5, 'Livret'], ['PEL', 'Compte 4', 5, 'Livret'],
        ['Compte courant', 'Immobilier Eligible', -50000, 'Prêt / Emprunt'], ['Compte courant', 'SCI Immobilier', 300, 'Compte courant'],
        ['Prêt Immobilier', 'Dossier 12', -9000, 'Prêt / Emprunt'], ['Crédit Consommation', 'Reserve', -200, 'Prêt / Emprunt'],
        ['PEA', 'Plan', 10, 'PEA'], ['Assurance-Vie', 'Contrat', 10, 'Assurance Vie'], ['PERCO', 'Plan', 10, 'PER'],
    ];
    for (const [type, label, balance, expected] of cases) await expect(remoteAccountType({type, label, balance})).toBe(expected);
}};

export const FixedCategoryWithoutRecurrence: Story = {play: async () => {
    const categories = [{id: 1, name: 'Assurances', type: 'expense_fixed'}, {id: 2, name: 'Prêts', type: 'expense_fixed'}, {id: 3, name: 'Courses', type: 'expense_var'}];
    const names = categoryOptions(categories, 'expense_var', 'Assurances', '--', () => true).map(({value}) => value);
    await expect(names).toEqual(['', 'Assurances', 'Courses']);
    await expect(savedType('expense_var', 'Assurances', categories)).toBe('expense_fixed');
    await expect(savedType('expense_var', 'Courses', categories)).toBe('expense_var');
    await expect(savedType('income', 'Assurances', categories)).toBe('income');
}};
