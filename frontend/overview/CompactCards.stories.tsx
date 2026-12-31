import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { CompactCards, type CompactCard } from './CompactCards';
import type { WidgetStatus } from './cockpitAutopilot';

const openCard = fn();
const cards: CompactCard[] = [
    {
        id: 'projection', icon: '🔮', title: 'Projection', value: '−12,45 €', color: 'text-red', subtitle: 'Fin du cycle',
        badge: { className: 'badge-danger', label: 'Risque' }, open: openCard
    },
    { id: 'dashboard', icon: '📋', title: 'À rapprocher', value: 3, subtitle: 'opérations en attente', open: openCard },
];
const meta = { title: 'Overview/Compact cards', component: CompactCards, args: { cards } } satisfies Meta<typeof CompactCards>;
export default meta;
export const LockedBadge: StoryObj<typeof CompactCards> = {
    args: {
        pilot: {
            status: { is_enabled: true, vault_unlocked: false, bank_auto_sync_enabled: true, threshold: 85 } as WidgetStatus,
            t: (_, fallback) => fallback, open: fn()
        }
    },
    play: async ({ canvas, userEvent, args }) => {
        const badge = canvas.getByRole('button', { name: /Déverrouiller le coffre/ });
        await userEvent.click(badge);
        await expect(args.pilot?.open).toHaveBeenCalledWith(true);
        await expect(openCard).not.toHaveBeenCalled();
        const projection = canvas.getByRole('button', { name: 'Projection' });
        projection.focus();
        await userEvent.keyboard('{Enter}');
        await expect(openCard).toHaveBeenCalledTimes(1);
        await userEvent.keyboard(' ');
        await userEvent.click(projection);
        await expect(openCard).toHaveBeenCalledTimes(3);
    },
};
const installments = fn();
export const TodoInstallments: StoryObj<typeof CompactCards> = {
    args: { todo: { overdue: [{ group: 'late', text: 'En retard', title: 'Voir les échéances' }], installments } },
    play: async ({ canvas, userEvent }) => {
        await expect(canvas.getByRole('button', { name: /À rapprocher/ })).toBeInTheDocument();
        await userEvent.click(canvas.getByRole('button', { name: /En retard/ }));
        await expect(installments).toHaveBeenCalledWith('late');
    },
};
const openEnvelopes = fn();
export const TodoOverEnvelopes: StoryObj<typeof CompactCards> = {
    args: { todo: { overdue: [], installments, envelopes: { count: 2, title: 'Enveloppes dépassées', sub: 'Dont Sorties : 12,50 € de trop', open: openEnvelopes } } },
    play: async ({ canvas, userEvent }) => {
        const row = canvas.getByRole('button', { name: /Enveloppes dépassées/ });
        await expect(row).toHaveTextContent('Dont Sorties');
        await expect(canvas.getAllByRole('button', { name: /dépassée/ })).toHaveLength(1);
        await userEvent.click(row);
        await expect(openEnvelopes).toHaveBeenCalledTimes(1);
    },
};
export const AccountBalance: StoryObj<typeof CompactCards> = {
    args: { cards: [{ id: 'accounts', icon: '🏦', title: 'Solde (Club <local>)', value: '0,01 €', subtitle: 'Solde actuel du compte', open: fn() }] },
    play: async ({ canvas, userEvent, args }) => {
        await userEvent.click(canvas.getByRole('button', { name: 'Solde (Club <local>)' }));
        await expect(args.cards[0].open).toHaveBeenCalledTimes(1);
    },
};
