import type {Meta, StoryObj} from '@storybook/react-vite';
import {expect} from 'storybook/test';
import {analyticsPrintCharts} from './printCharts';

const categories = Array.from({length: 15}, (_, i) => ({name: 'Poste ' + (i + 1), amount: 15 - i}));
function PrintBreakdown({style}: {style: 'bars' | 'ring'}) {
    return <section dangerouslySetInnerHTML={{__html: analyticsPrintCharts.breakdownHTML(categories, style)}} />;
}

const meta = {
    // Dans l'application, ces graphiques vivent dans l'aperçu du rapport, flouté en bloc.
    parameters: {privacyExample: '*'},
    title: 'Synthèse/Export imprimable',
    component: PrintBreakdown,
    beforeEach() {
        const previous = Object.getOwnPropertyDescriptor(window, 'formatCurrency');
        const formatter = new Intl.NumberFormat('fr-FR', {style: 'currency', currency: 'EUR'});
        Object.defineProperty(window, 'formatCurrency', {configurable: true, value: formatter.format});
        return () => {
            if (previous) Object.defineProperty(window, 'formatCurrency', previous);
            else Reflect.deleteProperty(window, 'formatCurrency');
        };
    },
} satisfies Meta<typeof PrintBreakdown>;
export default meta;
type Story = StoryObj<typeof meta>;

export const RankedExpenses: Story = {
    args: {style: 'bars'},
    play: async ({canvas, canvasElement}) => {
        await expect(canvas.getByText('Poste 1', {exact: true})).toBeVisible();
        await expect(canvas.getByText('12,5 %')).toBeVisible();
        await expect(canvasElement.querySelector('svg')).toBeNull();
    },
};

export const GroupedRing: Story = {
    args: {style: 'ring'},
    play: async ({canvas, canvasElement}) => {
        await expect(canvasElement.querySelectorAll('svg path')).toHaveLength(13);
        await expect(canvas.getByText('Autres (3)')).toBeVisible();
        await expect(canvas.getByText(/Poste 15/)).toBeVisible();
    },
};
