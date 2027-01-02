import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect,fn,waitFor,within} from 'storybook/test';
import {InfoSheet,infoSheet} from './InfoSheet';
import {orgBudgetTotals} from './cockpitFinances';
import {sheetCharts} from './sheetCharts';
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

// Mode organisation : la courbe « Budget engagé » suit le cumul du serveur, celui que la tuile additionne (chaque
// enveloppe sur sa propre période), et non toutes les dépenses pointées du compte
export const BudgetCurveEndsOnTheTile:StoryObj<typeof InfoSheet> = {
    play:async ()=>{
        const host = window as Window & {app?:{config?:Record<string,unknown>}};
        const original = host.app;
        const iso = (d:Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
        const now = new Date();
        const today = iso(now), longAgo = iso(new Date(now.getFullYear()-1, 5, 15));
        const controller = {
            _stats:{budget_execution:[{date:longAgo,total:700},{date:today,total:900}]},
            // Une dépense pointée hors de toute enveloppe : elle ne fait pas partie du budget engagé
            _transactions:[{id:1,type:'expense_var',amount:999,date_operation:today,reconciliation_date:today,from_account_id:1}],
            _chartHistory:[], _selectedAccountId:null, _cockpitGaugeContext:{orgBudgetTarget:7300,orgBudgetYearScope:1},
            _getTodayISO:() => today,
        };
        const draw = (period:string) => (sheetCharts.sheetChart as (this:unknown,tile:string,period:string,ctx:unknown)=>SheetChart|undefined)
            .call(controller,'expenses',period,document.createElement('canvas').getContext('2d'))!.config.data.datasets as {data:(number|null)[]}[];
        host.app = {...original, config:{...original?.config, enable_org_mode:'true'}};
        try {
            for (const period of ['current','quarter','year','3m']) {
                const [cumul, ceiling] = draw(period);
                const drawn = cumul.data.filter((v):v is number => v !== null);
                // Ce qui a été engagé avant le premier jour tracé est déjà dans le premier point
                await expect(drawn[0]).toBeGreaterThanOrEqual(700);
                // Le dernier point est aujourd'hui, quelle que soit la durée tracée
                await expect(`${period} ${drawn[drawn.length-1]}`).toBe(`${period} 900`);
                await expect(ceiling.data[0]).toBe(7300);
            }
            // Sans enveloppe dotée, la tuile est « Dépenses décaissées » : sa courbe reste le cumul des dépenses pointées
            controller._stats.budget_execution = [];
            controller._cockpitGaugeContext.orgBudgetTarget = 0;
            const paid = draw('current')[0].data.filter((v):v is number => v !== null);
            await expect(paid[paid.length-1]).toBe(999);
        } finally { host.app = original; }
    },
};

// La tuile « Budget engagé » additionne le dépensé à date des groupes dotés. Un groupe sans dépense mais avec des
// opérations prévues compte 0 : le prévu n'est pas engagé, et la courbe (budget_execution) ne le compte pas non plus
export const BudgetTileCountsWhatIsSpent:StoryObj<typeof InfoSheet> = {
    play:async ()=>{
        await expect(orgBudgetTotals({
            yearly:{target:5000,reconciled_expenses:500,expenses:500},
            monthly:{target:1000,reconciled_expenses:0,expenses:200},
            custom:{target:0,reconciled_expenses:40,expenses:40},
        })).toEqual({target:6000,spent:500});
        await expect(orgBudgetTotals(undefined)).toEqual({target:0,spent:0});
    },
};

// Une ligne peut porter un montant dans son libellé (flouté en mode privé, comme la valeur) et une précision dessous
export const RowWithRateAndDetail:StoryObj<typeof InfoSheet> = {
    play:async ({canvasElement})=>{
        const tile={icon:'🔮',title:'Fin de cycle',value:'410,00 €',valueClass:'',rows:[
            {label:fr.cockpit_sheet_expenses_upcoming,detail:fr.cockpit_projection_dated_detail,value:'-900,00 €'},
            {label:fr.cockpit_projection_usual_row,amount:'30,00 €/j',detail:fr.cockpit_projection_usual_detail.replace('{days}','20'),value:'-600,00 €'},
        ]};
        const page=within(canvasElement.ownerDocument.body);
        infoSheet.current?.show({tile,chart:()=>undefined});
        await waitFor(() => expect(page.getByRole('dialog')).toBeVisible(), {timeout:5000});
        const rate=page.getByText('30,00 €/j');
        await expect(rate).toHaveClass('privacy-blur');
        await expect(rate.parentElement).toHaveTextContent('Rythme de dépenses habituel : 30,00 €/j');
        await expect(page.getByText("Total estimé d'ici la fin de la période (20 j)")).toBeVisible();
        await expect(page.getByText('Planifiées et récurrentes, à leur date')).not.toHaveClass('privacy-blur');
        infoSheet.current?.close();
    },
};
