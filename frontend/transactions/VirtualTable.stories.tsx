import { useLayoutEffect, useRef, useState } from 'react';
import type { StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { VirtualRows, type RowGroups, type VirtualTable } from './VirtualTable';
import { categoryKey, categoryOrder, groupedItems, groupTotal, pendingFirst } from './ledgerGroups';

function ScrollingTable() {
    const table = useRef<VirtualTable<{id:number}> | null>(null);
    useLayoutEffect(() => {
        table.current?.setData(Array.from({length:500}, (_, id) => ({id})));
    }, []);
    return <><button onClick={() => table.current?.reveal(450, 'highlight-flash')}>Afficher l’opération 450</button>
        <button onClick={() => table.current?.setData([])}>Effacer le filtre de test</button>
        <div className="story-scroll" style={{height:180, overflow:'auto'}}><table><VirtualRows id="storyTransactions" control={table} selector=".story-scroll" rowHeight={32} buffer={5}
            empty="Aucune opération" render={(row,_anchor,highlight) => <tr data-id={row.id} className={highlight}><td>Opération {row.id}</td></tr>}/></table></div></>;
}
export default {title:'Opérations/Défilement', component:ScrollingTable,parameters:{privacyExample:'.ledger-group-row'}};
export const LongList: StoryObj<typeof ScrollingTable> = {
    play: async ({canvas, userEvent}) => {
        await expect(await canvas.findByText('Opération 0')).toBeVisible();
        if (window.innerWidth > 1024) await expect(canvas.queryByText('Opération 450')).toBeNull();
        await userEvent.click(canvas.getByText('Afficher l’opération 450'));
        await waitFor(() => expect(canvas.getByText('Opération 450').closest('tr')).toHaveClass('highlight-flash'));
        await userEvent.click(canvas.getByText('Effacer le filtre de test'));
        await expect(canvas.getByText('Aucune opération')).toBeVisible();
    },
};

export const NativeScrollbarAndCleanup: StoryObj<typeof ScrollingTable> = {
    render:function MountedTable() {
        const [visible,setVisible]=useState(true);
        return <><button onClick={()=>setVisible(!visible)}>Changer de vue</button>{visible && <ScrollingTable/>}</>;
    },
    play:async ({canvas,canvasElement,userEvent}) => {
        await expect(await canvas.findByText('Opération 0')).toBeVisible();
        const scroll=canvasElement.querySelector<HTMLElement>('.story-scroll')!;
        const body=scroll.querySelector('tbody')!;
        const removed:EventListenerOrEventListenerObject[]=[];
        const remove=scroll.removeEventListener.bind(scroll);
        scroll.removeEventListener=(type:string,listener:EventListenerOrEventListenerObject,options?:EventListenerOptions|boolean)=>{
            if(type==='scroll') removed.push(listener);
            remove(type,listener,options);
        };
        scroll.scrollTop=scroll.scrollHeight;
        scroll.dispatchEvent(new Event('scroll'));
        await waitFor(()=>expect(canvas.getByText('Opération 499')).toBeInTheDocument());
        await userEvent.click(canvas.getByText('Changer de vue'));
        await expect(body.isConnected).toBe(false);
        await expect(removed).toHaveLength(1);
        await userEvent.click(canvas.getByText('Changer de vue'));
        await expect(await canvas.findByText('Opération 0')).toBeVisible();
    },
};

interface Item { id:number; category:string; type:string; amount:number }
const groupedRows:Item[] = [
    {id:1, category:'Logiciels', type:'expense_var', amount:95.99},
    {id:2, category:'', type:'expense_var', amount:10},
    {id:3, category:'Alimentation', type:'expense_var', amount:0.1},
    {id:4, category:'Logiciels', type:'expense_var', amount:0.2},
    {id:5, category:'Alimentation', type:'income', amount:0.3},
];
function GroupedTable() {
    const table = useRef<VirtualTable<Item> | null>(null);
    const [opened, setOpened] = useState<Record<string, boolean>>({});
    useLayoutEffect(() => { table.current?.setData(groupedRows); }, []);
    const open = (key:string) => opened[key] ?? false;
    const groups:RowGroups<Item> = {
        of:categoryKey, compare:categoryOrder('fr'), open,
        expand:key => setOpened(current => ({...current, [key]:true})),
        header:(key, rows) => <button onClick={() => setOpened(current => ({...current, [key]:!open(key)}))}>
            {(key || 'Sans catégorie') + ' · ' + rows.length + ' · ' + groupTotal(rows).amount.toFixed(2)}</button>,
    };
    return <><button onClick={() => table.current?.reveal(4, 'highlight-flash')}>Afficher l’opération 4</button>
        <table><VirtualRows id="storyGrouped" control={table} groups={groups} empty="Aucune opération"
            render={(row,_anchor,highlight) => <tr data-id={row.id} className={highlight}><td>Opération {row.id}</td></tr>}/></table></>;
}
export const GroupedByCategory: StoryObj<typeof GroupedTable> = {
    render:() => <GroupedTable/>,
    play: async ({canvas, canvasElement, userEvent}) => {
        const headers = () => [...canvasElement.querySelectorAll('tr.ledger-group-row')].map(row => row.textContent);
        // Ordre alphabétique, « Sans catégorie » en dernier ; totaux au centime près (0,30 − 0,10 de recettes nettes)
        await waitFor(() => expect(headers()).toEqual(['Alimentation · 2 · 0.20', 'Logiciels · 2 · 96.19', 'Sans catégorie · 1 · 10.00']));
        await expect(canvas.queryByText('Opération 1')).toBeNull();
        await userEvent.click(canvas.getByRole('button', {name:/^Logiciels/}));
        await expect(canvas.getByText('Opération 1')).toBeVisible();
        await expect(canvas.getByText('Opération 4')).toBeVisible();
        await userEvent.click(canvas.getByRole('button', {name:/^Logiciels/}));
        await expect(canvas.queryByText('Opération 4')).toBeNull();
        // Montrer une opération d'un groupe replié ouvre ce groupe
        await userEvent.click(canvas.getByText('Afficher l’opération 4'));
        await waitFor(() => expect(canvas.getByText('Opération 4').closest('tr')).toHaveClass('highlight-flash'));
    },
};

// « À rapprocher d'abord » : groupes en attente en haut, alphabétique dans chaque partie, « Sans catégorie » en dernier de la sienne
export const PendingGroupsFirst: StoryObj = {
    render:() => {
        const row = (category:string, done:boolean) => ({category, reconciliation_date:done ? '2026-12-02' : null});
        const rows = [row('Alimentation',true), row('Transport',false), row('',false), row('Énergie',true), row('Énergie',false), row('Santé',true)];
        const items = groupedItems(rows, categoryKey, pendingFirst(categoryOrder('fr')), () => false);
        return <ol>{items.map(item => 'group' in item && <li key={item.group}>{item.group || 'Sans catégorie'}</li>)}</ol>;
    },
    play: async ({canvas}) => {
        await expect(canvas.getAllByRole('listitem').map(item => item.textContent)).toEqual(['Énergie', 'Transport', 'Sans catégorie', 'Alimentation', 'Santé']);
    },
};
