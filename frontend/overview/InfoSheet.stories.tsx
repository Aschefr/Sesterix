import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect,fn,waitFor,within} from 'storybook/test';
import {InfoSheet,infoSheet} from './InfoSheet';
import type {SheetChart} from './sheetCharts';
import fr from '../../static/i18n/fr.json';
export default {title:'Cockpit/Détail des indicateurs',component:InfoSheet,args:{t:key=>(fr as Record<string,string>)[key] ?? key}} satisfies Meta<typeof InfoSheet>;

export const NavigationAndDismissal:StoryObj<typeof InfoSheet> = {
    play:async ({canvasElement,userEvent})=>{
        const action=fn(), destroy=fn();
        const host = window as Window & {Chart?:unknown};
        const original = host.Chart;
        host.Chart = class { destroy=destroy; };
        const chart = (period:string):SheetChart => ({
            title:period, periods:[{key:'current',label:'Cycle'}, {key:'30d',label:'30 jours'}],
            config:{type:'line',data:{labels:['01'],datasets:[{data:[102.17]}]}},
        });
        const sheet={tile:{icon:'💰',title:'Marge',value:'−49,73 €',valueClass:'text-red',
            rows:[{label:'Compte <local>',value:'102,17 €'}],actionBtnText:'Simulateur',onActionClick:action},chart};
        const page=within(canvasElement.ownerDocument.body);
        try {
            for (const method of ['escape','action','backdrop','close']) {
                infoSheet.current?.show(sheet);
                await waitFor(() => expect(page.getByRole('dialog')).toBeVisible(), {timeout:5000});
                await expect(page.getByText('102,17 €')).toBeVisible();
                await userEvent.click(page.getByRole('button',{name:'30 jours'}));
                await expect(page.getByText('30d')).toBeVisible();
                if (method==='escape') await userEvent.keyboard('{Escape}');
                else if (method==='action') await userEvent.click(page.getByRole('button',{name:/Simulateur/}));
                else if (method==='backdrop') await userEvent.click(canvasElement.ownerDocument.getElementById('ovCockpitInfoSheetOverlay')!);
                else await userEvent.click(canvasElement.ownerDocument.getElementById('ovSheetCloseBtn')!);
                await waitFor(() => expect(page.queryByRole('dialog')).toBeNull());
            }
            await expect(action).toHaveBeenCalledOnce();
            await expect(destroy).toHaveBeenCalledTimes(8);
        } finally { host.Chart=original; }
    },
};

// Une fiche peut s'ouvrir sur une autre durée que la période en cours, et se redessine quand des opérations plus
// anciennes arrivent après son ouverture
export const OpeningPeriodAndRefresh:StoryObj<typeof InfoSheet> = {
    play:async ({canvasElement})=>{
        const host = window as Window & {Chart?:unknown};
        const original = host.Chart;
        host.Chart = class { destroy(){} };
        let history = 'sans historique';
        const chart = (period:string):SheetChart => ({
            title:`${period} ${history}`, periods:[{key:'current',label:'Ce mois'}, {key:'year',label:'Exercice'}],
            config:{type:'line',data:{labels:['01'],datasets:[{data:[102.17]}]}},
        });
        const tile={icon:'📊',title:'Budget',value:'102,17 €',valueClass:'',rows:[]};
        const page=within(canvasElement.ownerDocument.body);
        try {
            infoSheet.current?.show({tile,period:'year',chart});
            await waitFor(() => expect(page.getByText('year sans historique')).toBeVisible(), {timeout:5000});
            await expect(page.getByRole('button',{name:'Exercice'})).toHaveAttribute('aria-pressed','true');
            history = 'avec historique';
            infoSheet.current?.refresh();
            await waitFor(() => expect(page.getByText('year avec historique')).toBeVisible());
            infoSheet.current?.close();
            // Sans durée demandée : la période en cours, comme avant
            infoSheet.current?.show({tile,chart});
            await waitFor(() => expect(page.getByText('current avec historique')).toBeVisible());
            infoSheet.current?.close();
        } finally { host.Chart=original; }
    },
};
