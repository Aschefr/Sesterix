import type {Meta, StoryObj} from '@storybook/react-vite';
import {expect} from 'storybook/test';
import {PrivateText, blurAmounts, splitAmounts} from './privateText';

export default {title: 'Commun/Montants du mode privé', component: PrivateText} satisfies Meta<typeof PrivateText>;

const amounts = (text: string) => splitAmounts(text).filter((_, i) => i % 2);

export const OnlyAmounts: StoryObj<typeof PrivateText> = {
    args: {text: 'Écart de −1 234,56 € le 12/11/2026, 3 opérations (16,50 %), version 1.23.4, reste $1,250.75.'},
    play: async ({canvasElement}) => {
        const hidden = Array.from(canvasElement.querySelectorAll('.privacy-blur'), node => node.textContent);
        await expect(hidden).toEqual(['−1 234,56 €', '$1,250.75']);
        await expect(canvasElement).toHaveTextContent('Écart de −1 234,56 € le 12/11/2026, 3 opérations (16,50 %), version 1.23.4, reste $1,250.75.');
        await expect(amounts('300 € puis 12.75 et 1\u202f850,00\u00a0€')).toEqual(['300 €', '12.75', '1\u202f850,00\u00a0€']);
        await expect(amounts('En 2026 : 45 CHF')).toEqual(['45 CHF']);
        await expect(amounts('Don de 1000 EUROS, puis 30 euros')).toEqual(['1000 EUROS', '30 euros']);
        await expect(amounts('Semaine 12, 4 comptes, modèle de 7.50 Go')).toEqual([]);
    },
};

/** Dans du HTML, seuls les textes sont touchés : un attribut qui contient un montant reste intact. */
export const InsideHtml: StoryObj<typeof PrivateText> = {
    args: {text: ''},
    play: async () => {
        await expect(blurAmounts('<p>Reste <strong>30,25 €</strong></p>')).toBe('<p>Reste <strong><span class="privacy-blur">30,25 €</span></strong></p>');
        const link = '<a title="&gt; 12,50 € onclick=x" href="#a">Courses</a>';
        const box = document.createElement('div');
        box.innerHTML = blurAmounts(link + ' 9,99 €');
        await expect(box.querySelector('a')!.title).toBe('> 12,50 € onclick=x');
        await expect(box.querySelectorAll('.privacy-blur')).toHaveLength(1);
        await expect(blurAmounts('<em>Aucun montant</em>')).toBe('<em>Aucun montant</em>');
    },
};
