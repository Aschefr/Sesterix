import type {Meta, StoryObj} from '@storybook/react-vite';
import {expect, fn} from 'storybook/test';
import {ColumnResizer} from './ColumnResizer';
import {transactionColumnSettings} from './columnPreferences';
import {columnWidths, defaultWidths, draggedWidth, hasCustomWidths, MAX_WIDTH, MIN_WIDTH, parseLedgerLayout, resizeEdge, widthClass, withWidth} from './columnWidths';
import {transactionColumnCss} from './transactionColumnCss';

const commit = fn();
const fit = fn(() => 140);
function Widths() {
    return <><table className="timeline-table" style={{tableLayout: 'fixed', width: 300}}><thead><tr><th style={{width: 100, position: 'relative', padding: 0}}>Catégorie
        <ColumnResizer edge="end" label="Largeur de la colonne Catégorie" hint="" value={100} preview={() => undefined} commit={commit} fit={fit} /></th><th/></tr></thead></table><pre>{transactionColumnCss(transactionColumnSettings({}, null), 'wide', {wide: {cat: 210}})}</pre></>;
}
export default {title: 'Opérations/Largeurs de colonnes', component: Widths} satisfies Meta<typeof Widths>;

export const Rules: StoryObj<typeof Widths> = {
    play: async ({canvas, userEvent}) => {
        // La classe suit la place du tableau ; chaque classe garde ses propres largeurs
        await expect([widthClass(790), widthClass(899), widthClass(900), widthClass(1199), widthClass(1200)]).toEqual(['narrow', 'narrow', 'medium', 'medium', 'wide']);
        await expect(columnWidths('wide', {wide: {cat: 210}, medium: {cat: 150}}).cat).toBe(210);
        await expect(columnWidths('narrow', {wide: {cat: 210}}).cat).toBe(defaultWidths.narrow.cat);
        await expect(defaultWidths.wide.cat).toBeGreaterThan(defaultWidths.narrow.cat);

        // Réglage enregistré : ce qui est illisible, inconnu ou hors bornes est écarté
        await expect(parseLedgerLayout('pas du json')).toEqual({widths: {}});
        await expect(parseLedgerLayout(undefined)).toEqual({widths: {}});
        await expect(parseLedgerLayout(JSON.stringify({cols: {cat: true, inconnue: true, date: 'oui'},
            widths: {wide: {cat: 9999, desc: 300, inconnue: 120, amount: '92'}, geante: {cat: 100}, medium: {budget: 10}}})))
            .toEqual({cols: {cat: true}, widths: {wide: {cat: MAX_WIDTH}, medium: {budget: MIN_WIDTH}}});

        // Une largeur choisie, puis rendue à sa valeur par défaut
        const chosen = withWidth({widths: {}}, 'medium', 'cat', 151.6);
        await expect(chosen.widths).toEqual({medium: {cat: 152}});
        await expect(hasCustomWidths(chosen.widths)).toBe(true);
        await expect(withWidth(chosen, 'medium', 'cat', null).widths).toEqual({});
        await expect(hasCustomWidths({})).toBe(false);

        // La description absorbe la différence : bord droit avant elle, bord gauche après
        const shown = transactionColumnSettings({}, null);
        await expect([resizeEdge('date', shown), resizeEdge('desc', shown), resizeEdge('cat', shown), resizeEdge('budget', shown)]).toEqual(['end', null, 'start', null]);
        await expect(resizeEdge('cat', {...shown, desc: false})).toBe('end');
        await expect([draggedWidth('end', 100, 30), draggedWidth('start', 100, 30), draggedWidth('start', 100, 500)]).toEqual([130, 70, MIN_WIDTH]);

        // La feuille de style porte la largeur choisie et la place minimale du tableau
        const css = canvas.getByText(/timeline-table/).textContent ?? '';
        await expect(css).toContain('.timeline-table .col-cat { width:210px; }');
        await expect(css).toContain('.timeline-table .col-budget { display:none!important; }');
        await expect(css).not.toContain('max-width:1180px');

        // Poignée au clavier : flèches, Entrée (ajuster au contenu), Suppr (largeur par défaut) ; double-clic = ajuster
        // hidden : la poignée n'est montrée qu'au-dessus de 1024 px de large
        const handle = canvas.getByRole('separator', {name: 'Largeur de la colonne Catégorie', hidden: true});
        handle.focus();
        await userEvent.keyboard('{ArrowRight}');
        await expect(commit).toHaveBeenLastCalledWith(112);
        await userEvent.keyboard('{Enter}');
        await expect(commit).toHaveBeenLastCalledWith(140);
        await userEvent.keyboard('{Delete}');
        await expect(commit).toHaveBeenLastCalledWith(null);
        handle.dispatchEvent(new MouseEvent('dblclick', {bubbles: true}));
        await expect(fit).toHaveBeenCalledTimes(2);
    },
};
