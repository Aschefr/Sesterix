import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import { RecurrenceTable } from './RecurrenceTable';

export default { title: 'Écrans/Récurrences/Tableau', component: RecurrenceTable, args: {
    expanded: new Set<number>(), sortBy: 'description', sortOrder: 'asc',
    templates: [{ id: 1, description: 'Train', category: 'Voyages', type: 'expense', frequency: 'monthly',
        totalAnnualAmount: -60, displayAmount: -30, progressPct: 50, reconciledCount: 1, totalCount: 2 }],
    categories: [{ name: 'Voyages', type: 'expense', is_closed: true }, { name: 'Transport', type: 'expense' }, { name: 'Salaire', type: 'income' }],
    money: v => v.toFixed(2) + ' €', t: key => (fr as Record<string,string>)[key] ?? key, toggle: fn(), setSort: fn(),
    colors: () => ({ border: '#e06050', text: 'currentColor', label: 'Dépense' }), changeCategory: fn(),
} } satisfies Meta<typeof RecurrenceTable>;
export const CategorizeAndSort: StoryObj<typeof RecurrenceTable> = {
    play: async ({ canvas, args, userEvent }) => {
        const select = canvas.getByRole('combobox');
        await expect(select).toHaveValue('Voyages');
        await expect(canvas.queryByRole('option', { name: 'Salaire' })).toBeNull();
        await userEvent.selectOptions(select, 'Transport');
        await expect(args.changeCategory).toHaveBeenCalledWith(select, 1);
        await expect(args.toggle).not.toHaveBeenCalled();
        await userEvent.click(canvas.getByRole('columnheader', { name: new RegExp(fr.col_total_annual) }));
        await expect(args.setSort).toHaveBeenCalledWith('annual_total');
        const headers = canvas.getAllByRole('columnheader').filter(header => header.textContent?.trim());
        for (const [index,key] of ['description','category','frequency','status','day','progress','amount'].entries()) {
            await userEvent.click(headers[index]);
            await expect(args.setSort).toHaveBeenLastCalledWith(key);
        }
        await userEvent.click(canvas.getByText('Train'));
        await expect(args.toggle).toHaveBeenCalledWith(1);
    },
};
