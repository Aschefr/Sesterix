import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import { ReviewQueue } from './ReviewQueue';

export default {
    title: 'Auto-Pilote/Opérations à vérifier',
    component: ReviewQueue,
    args: {
        t: (key) => (fr as Record<string, string>)[key] ?? key,
        date: (value) => value,
        money: (value) => value.toFixed(2) + ' €',
        validate: fn(async () => {}),
        link: fn(async () => {}),
        edit: fn(),
        statement: fn(),
        items: [
            {
                id: 5,
                date_operation: '2026-12-01',
                amount: -35.05,
                type: 'expense_var',
                ai_pending: true,
                bank_amount: -35.05,
                forecast_amount: -36,
                description: 'Courses',
                raw_description: 'CB SUPERMARCHE',
                confidence_score: 79.6,
                candidate_forecasts: [{ id: 23, description: 'Prévision', amount: 36 }],
            },
        ],
    },
} satisfies Meta<typeof ReviewQueue>;

export const AvecPrevision: StoryObj<typeof ReviewQueue> = {
    play: async ({ canvas, args, userEvent }) => {
        await expect(canvas.getByRole('status')).toHaveTextContent(fr.autopilot_review_ai_banner_one);
        const link = () =>
            canvas.queryByRole('button', { name: fr.autopilot_review_btn_link_short }) ??
            canvas.getByRole('button', { name: fr.autopilot_review_btn_link_action });
        await userEvent.click(link());
        await userEvent.click(canvas.getByRole('button', { name: fr.btn_cancel }));
        await expect(args.link).not.toHaveBeenCalled();
        await userEvent.click(link());
        await userEvent.click(canvas.getByRole('button', { name: fr.autopilot_review_btn_link_confirm }));
        await expect(args.link).toHaveBeenCalledWith(5, 23);
        await userEvent.click(canvas.getAllByTitle(fr.autopilot_review_btn_edit)[0]);
        await expect(args.edit).toHaveBeenCalledWith(5);
        await userEvent.click(canvas.getByRole('button', { name: fr.autopilot_review_btn_confirm }));
        await expect(args.validate).toHaveBeenCalledWith(5);
    },
};

export const Vide: StoryObj<typeof ReviewQueue> = {
    args: { items: [] },
    play: async ({ canvas, args, userEvent }) => {
        await userEvent.click(canvas.getByRole('button', { name: fr.autopilot_view_last_statement_btn }));
        await expect(args.statement).toHaveBeenCalledOnce();
    },
};

export const NouvelleSuggestion: StoryObj<typeof ReviewQueue> = {
    render: function RefreshingQueue(args) {
        const [forecastId, setForecastId] = useState(23);
        const items = (args.items ?? []).map((item) => ({
            ...item,
            candidate_forecasts: [{ id: forecastId, description: 'Prévision ' + forecastId, amount: 36 }],
        }));
        return (
            <>
                <button onClick={() => setForecastId(24)}>Actualiser la suggestion</button>
                <ReviewQueue {...args} items={items} />
            </>
        );
    },
    play: async ({ canvas, args, userEvent }) => {
        const link = () =>
            canvas.queryByRole('button', { name: fr.autopilot_review_btn_link_short }) ??
            canvas.getByRole('button', { name: fr.autopilot_review_btn_link_action });
        await userEvent.click(link());
        await expect(canvas.getByRole('button', { name: fr.autopilot_review_btn_link_confirm })).toBeVisible();
        await userEvent.click(canvas.getByRole('button', { name: 'Actualiser la suggestion' }));
        await expect(canvas.queryByRole('button', { name: fr.autopilot_review_btn_link_confirm })).toBeNull();
        await userEvent.click(link());
        await userEvent.click(canvas.getByRole('button', { name: fr.autopilot_review_btn_link_confirm }));
        await expect(args.link).toHaveBeenCalledWith(5, 24);
    },
};

// « Valider les N » : seules les opérations sûres (confiance ≥ 70 %, catégorie proposée, IA terminée) sont envoyées
export const ToutValider: StoryObj<typeof ReviewQueue> = {
    args: {
        validateMany: fn(async () => {}),
        items: [
            { id: 1, date_operation: '2026-12-01', amount: 12, type: 'expense_var', description: 'Boulangerie', category: 'Alimentation', confidence_score: 82 },
            { id: 2, date_operation: '2026-12-02', amount: 30, type: 'expense_var', description: 'Salle de sport', category: 'Sport', confidence_score: 71 },
            { id: 3, date_operation: '2026-12-03', amount: 8, type: 'expense_var', description: 'Achat inconnu', category: 'Divers', confidence_score: 55 },
            { id: 4, date_operation: '2026-12-04', amount: 20, type: 'expense_var', description: 'Sans catégorie', confidence_score: 90 },
            { id: 5, date_operation: '2026-12-05', amount: 15, type: 'expense_var', description: 'En analyse', category: 'Divers', confidence_score: 95, ai_pending: true },
        ],
    },
    play: async ({ canvas, args, userEvent }) => {
        const button = canvas.getByRole('button', { name: fr.autopilot_review_validate_all.replace('{n}', '2') });
        await userEvent.click(button);
        await expect(args.validateMany).toHaveBeenCalledWith([1, 2]);
        await expect(args.validate).not.toHaveBeenCalled();
    },
};

export const LiaisonADelier: StoryObj<typeof ReviewQueue> = {
    args: {
        unlink: fn(async () => {}),
        items: [
            {
                id: 7,
                date_operation: '2026-12-19',
                amount: 8.4,
                type: 'expense_fixed',
                bank_amount: 8.4,
                forecast_amount: 64,
                description: 'Abonnement Annuel',
                raw_description: 'BOUTIQUE EN LIGNE SA',
                confidence_score: 70,
                unlink_decision_id: 41,
                unlink_manual: false,
            },
        ],
    },
    play: async ({ canvas, args, userEvent }) => {
        // Une liaison proposée se refuse là où elle est montrée, comme « Délier » dans le journal
        await userEvent.click(canvas.getAllByRole('button', { name: fr.autopilot_feed_btn_unlink })[0]);
        await expect(args.unlink).toHaveBeenCalledWith(41, false);
        await expect(args.validate).not.toHaveBeenCalled();
    },
};

export const AnnonceDunAutreMontant: StoryObj<typeof ReviewQueue> = {
    args: {
        items: [
            {
                id: 8,
                date_operation: '2026-12-20',
                amount: 14.99,
                type: 'expense_fixed',
                bank_amount: 20.99,
                forecast_amount: 14.99,
                description: 'Forfait Mobile',
                raw_description: 'PRLV FORFAIT MOBILE',
                confidence_score: 83,
            },
        ],
    },
    play: async ({ canvasElement, canvas }) => {
        // Le montant de la banque en gros (celui que la validation applique), le montant prévu dessous
        const text = canvasElement.textContent ?? '';
        await expect(text).toContain('20.99 €');
        await expect(canvas.getAllByText(fr.autopilot_review_forecast_was.replace('{forecast}', '14.99 €')).length).toBeGreaterThan(0);
    },
};

export const SansLiaisonPasDeDelier: StoryObj<typeof ReviewQueue> = {
    args: { unlink: fn(async () => {}) },
    play: async ({ canvas }) => {
        await expect(canvas.queryByRole('button', { name: fr.autopilot_feed_btn_unlink })).toBeNull();
    },
};

// Premier relevé sans IA : les opérations semblables tiennent sur une ligne, validée ou corrigée d'un coup
const shop = (id: number, key: string, name: string, category = 'Courses') => ({
    id, date_operation: '2026-12-' + String(id % 28 + 1).padStart(2, '0'), amount: 10, type: 'expense_var', similar_key: key,
    description: name, raw_description: 'CB ' + name.toUpperCase(), category, confidence_score: 60,
});
export const OperationsSemblables: StoryObj<typeof ReviewQueue> = {
    args: {
        validateMany: fn(async () => {}),
        items: [
            shop(1, 'expense:ACME', 'Acme Sport', 'Sport'), shop(2, 'expense:ACME', 'Acme Sport', 'Sport'),
            ...Array.from({ length: 5 }, (_, i) => shop(10 + i, 'expense:FRESHMART', 'FreshMart Ville' + i, i ? 'Courses' : 'Divers')),
            ...Array.from({ length: 60 }, (_, i) => shop(100 + i, 'expense:SEUL' + i, 'Commerce ' + i)),
        ],
    },
    play: async ({ canvas, args, userEvent }) => {
        const groups = canvas.getAllByRole('button', { name: /opérations semblables/ });
        await expect(groups).toHaveLength(2);
        await expect(groups[0]).toHaveTextContent(/^FreshMart5 opérations/);
        await expect(groups[0].closest('.ap-review-group')).toHaveTextContent('2 catégories');
        await expect(canvas.getAllByRole('button', { name: fr.autopilot_review_btn_confirm })).toHaveLength(50);
        await userEvent.click(groups[1]);
        await expect(canvas.getAllByRole('button', { name: fr.autopilot_review_btn_confirm })).toHaveLength(52);
        await userEvent.click(canvas.getByRole('button', { name: /^Valider les 5$/ }));
        await expect(args.validateMany).toHaveBeenCalledWith([10, 11, 12, 13, 14], false);
        await userEvent.click(canvas.getAllByRole('button', { name: fr.autopilot_review_btn_edit })[0]);
        await expect(args.edit).toHaveBeenCalledWith(10);
        await userEvent.click(canvas.getByRole('button', { name: /10 opérations de plus/ }));
        await expect(canvas.queryByRole('button', { name: /de plus/ })).toBeNull();
    },
};
