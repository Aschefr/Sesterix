import type {Meta,StoryObj} from '@storybook/react-vite';
import {useState} from 'react';
import {expect,waitFor} from 'storybook/test';
import {BudgetHighlight,highlightBudget,highlightBudgetPeriod} from './BudgetHighlight';

export default {title:'Budgets/Navigation highlight',component:BudgetHighlight,parameters:{privacyExample:'article'}} satisfies Meta<typeof BudgetHighlight>;

export const EnvelopeAndPeriod:StoryObj<typeof BudgetHighlight> = {
    render:function Fixture() {
        const [mounted,setMounted]=useState(true);
        return <><button onClick={()=>highlightBudget(null,'Trav')}>Envelope</button>
            <button onClick={()=>highlightBudgetPeriod('monthly','missing')}>Period</button>
            <button onClick={()=>setMounted(false)}>Unmount</button>
            {mounted && <BudgetHighlight><section data-budget-period="monthly">
                <article data-budget-id="73"><strong>Travel</strong> 125.75 €</article>
            </section></BudgetHighlight>}</>;
    },
    play:async({canvas,canvasElement,userEvent})=>{
        const card=canvasElement.querySelector('article')!;
        const period=canvasElement.querySelector('section')!;
        const active=(el:Element)=>el.getAnimations().find(effect=>effect.effect instanceof KeyframeEffect);
        await userEvent.click(canvas.getByRole('button',{name:'Envelope'}));
        await waitFor(()=>expect(active(card)).toBeDefined());
        const first=active(card)!;
        await userEvent.click(canvas.getByRole('button',{name:'Period'}));
        await waitFor(()=>expect(active(period)).toBeDefined());
        await expect(first.playState).toBe('idle');
        await expect(card).toHaveTextContent('125.75 €');
        const second=active(period)!;
        await userEvent.click(canvas.getByRole('button',{name:'Unmount'}));
        await expect(second.playState).toBe('idle');
    }
};
