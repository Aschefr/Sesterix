import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect} from 'storybook/test';
import {sheetCharts} from './sheetCharts';
import type {SheetChart} from './sheetCharts';
import fr from '../../static/i18n/fr.json';

// Les courbes et les barres des fiches du Cockpit, dessinées à partir d'un écran simulé (valeurs inventées)
export default {title:'Cockpit/Courbes des fiches',render:()=><></>} satisfies Meta;

type Tx = {id:number; type:string; amount:number; date_operation:string; reconciliation_date?:string;
    from_account_id?:number; to_account_id?:number; recurrence_id?:number};
type Screen = Record<string,unknown>;
type Host = {app?:{config?:Record<string,unknown>}; i18n?:unknown; formatCurrency?:unknown};

const iso = (d:Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const now = new Date();
const today = iso(now);
const daysAgo = (n:number) => iso(new Date(now.getFullYear(), now.getMonth(), now.getDate()-n));
const lastMonth = iso(new Date(now.getFullYear(), now.getMonth()-1, 10));
// Barres : 4 mois passés, le mois en cours, le mois projeté
const LAST_MONTH = 3, THIS_MONTH = 4, PROJECTED = 5;

const screen = (over:Screen):Screen => ({
    _stats:{}, _transactions:[], _chartHistory:[], _selectedAccountId:'', _cockpitGaugeContext:{}, _accountsMap:{},
    _forecastSummary:undefined, _forecastAccountKey:'', _simAccountKey(this:Screen) { return String(this._selectedAccountId || ''); },
    _getTodayISO:() => today, _chartBalance:sheetCharts._chartBalance,
    _liquidBalance:(stats:{liquid_net_worth?:number}) => stats.liquid_net_worth || 0, ...over,
});
const chart = (host:Screen, tile:string, period = 'current') =>
    (sheetCharts.sheetChart as (this:unknown,tile:string,period:string,ctx:unknown)=>SheetChart|undefined)
        .call(host,tile,period,document.createElement('canvas').getContext('2d'))!;
const values = (host:Screen, tile:string, period = 'current', dataset = 0) =>
    (chart(host,tile,period).config.data.datasets[dataset].data as (number|null)[]);
const drawn = (data:(number|null)[]) => data.filter((v):v is number => v !== null);

// Mode personnel ou organisation, textes français de l'application, le temps d'un essai
async function mode(org:boolean, run:()=>Promise<void>) {
    const host = window as unknown as Host;
    const before = {app:host.app, i18n:host.i18n, money:host.formatCurrency};
    host.app = {...before.app, config:{...before.app?.config, enable_org_mode:org ? 'true' : 'false'}};
    host.i18n = {t:(key:string) => (fr as Record<string,string>)[key] ?? key};
    host.formatCurrency = (value:number) => `${value.toFixed(2)} €`;
    try { await run(); } finally { host.app = before.app; host.i18n = before.i18n; host.formatCurrency = before.money; }
}

// Comptes inventés : 1 = compte courant (principal), 2 = livret, 9 = prêt
const accounts = {1:{balance:1000,type:'Compte courant'}, 2:{balance:500,type:'Livret'}, 9:{balance:-9000,type:'Prêt / Emprunt'}};
const monthOps:Tx[] = [
    {id:1,type:'income',amount:2000,date_operation:lastMonth,reconciliation_date:lastMonth,to_account_id:1},
    {id:2,type:'expense_fixed',amount:700,date_operation:lastMonth,reconciliation_date:lastMonth,from_account_id:1,recurrence_id:4},
    // Dépense variable rattachée à une récurrence : variable pour le serveur, et comptée une seule fois
    {id:3,type:'expense_var',amount:120,date_operation:lastMonth,reconciliation_date:lastMonth,from_account_id:1,recurrence_id:5},
    // Mensualité : un virement vers le compte de prêt, charge fixe pour le serveur
    {id:4,type:'transfer',amount:300,date_operation:lastMonth,reconciliation_date:lastMonth,from_account_id:1,to_account_id:9},
    // Virement vers le livret : ni recette ni dépense sur « tous comptes »
    {id:5,type:'transfer',amount:50,date_operation:lastMonth,reconciliation_date:lastMonth,from_account_id:1,to_account_id:2},
];

// Barres « Historique & Prévision » : les mois passés se comptent comme la barre « Prévu » du serveur
export const HistoryBarsCountLikeTheForecast:StoryObj = {
    play:async ()=>{
        await mode(false, async () => {
            const all = screen({_transactions:monthOps,_accountsMap:accounts,_stats:{main_account_id:1}});
            await expect(values(all,'next_month_fixed')[LAST_MONTH]).toBe(1000);
            await expect(values(all,'next_month_variable')[LAST_MONTH]).toBe(120);
            await expect(values(all,'next_month_income')[LAST_MONTH]).toBe(2000);
            await expect(values(all,'next_month_remaining')[LAST_MONTH]).toBe(880);
            // Compte courant choisi : tout virement qui en sort est une charge fixe, comme dans sa prévision
            const one = screen({_transactions:monthOps,_accountsMap:accounts,_stats:{main_account_id:1},_selectedAccountId:'1'});
            await expect(values(one,'next_month_fixed')[LAST_MONTH]).toBe(1050);
            await expect(values(one,'next_month_variable')[LAST_MONTH]).toBe(120);
        });
    },
};

// La paie attendue ce mois-ci s'ajoute au mois en cours, sauf si elle y est déjà comme opération prévue ; le mode
// organisation n'a pas de paie
export const ExpectedPayIsCountedOnce:StoryObj = {
    play:async ()=>{
        const stats = {main_account_id:1,next_pay_date:today,next_pay_amount:2000};
        const planned:Tx = {id:6,type:'income',amount:2000,date_operation:today,to_account_id:1,recurrence_id:3};
        await mode(false, async () => {
            await expect(values(screen({_stats:stats}),'next_month_income')[THIS_MONTH]).toBe(2000);
            await expect(values(screen({_stats:stats,_transactions:[planned]}),'next_month_income')[THIS_MONTH]).toBe(2000);
        });
        await mode(true, async () => {
            await expect(values(screen({_stats:stats}),'next_month_income')[THIS_MONTH]).toBe(0);
        });
    },
};

// Pendant un changement de compte, la prévision de l'ancien compte ne se dessine pas dans la barre « Prévu »
export const ForecastOfAnotherAccountIsNotDrawn:StoryObj = {
    play:async ()=>{
        const forecast = {next_month:{projected_income:1500,fixed_charges:600,variable_expenses:400,projected_net:500}};
        await mode(false, async () => {
            const same = screen({_forecastSummary:forecast,_selectedAccountId:'2',_forecastAccountKey:'2'});
            await expect(values(same,'next_month_income')[PROJECTED]).toBe(1500);
            await expect(values(same,'next_month_remaining')[PROJECTED]).toBe(500);
            const other = screen({_forecastSummary:forecast,_selectedAccountId:'2',_forecastAccountKey:''});
            for (const tile of ['next_month_income','next_month_fixed','next_month_variable','next_month_remaining']) {
                await expect(`${tile} ${values(other,tile)[PROJECTED]}`).toBe(`${tile} null`);
            }
        });
    },
};

// Mode organisation : les barres portent les noms des cartes de ce mode
export const BarTitlesFollowTheMode:StoryObj = {
    play:async ()=>{
        await mode(true, async () => {
            await expect(chart(screen({}),'next_month_income').title).toContain(fr.cockpit_org_forecast_income);
            await expect(chart(screen({}),'next_month_fixed').title).toContain(fr.cockpit_org_forecast_fixed);
            await expect(chart(screen({}),'next_month_variable').title).toContain(fr.cockpit_org_forecast_var);
            await expect(chart(screen({}),'next_month_remaining').title).toContain(fr.cockpit_org_forecast_net_result);
        });
        await mode(false, async () => {
            await expect(chart(screen({}),'next_month_fixed').title).toContain(fr.cockpit_forecast_sheet_fixed_title);
        });
    },
};

// Mode organisation : la courbe part du solde pointé et ne remonte le temps qu'avec les opérations pointées. Un
// chèque pas encore débité n'a jamais fait partie de ce solde
export const TreasuryCurveWalksBackOnReconciledOnly:StoryObj = {
    play:async ()=>{
        await mode(true, async () => {
            const host = screen({_stats:{liquid_net_worth:10000},_transactions:[
                {id:1,type:'expense_var',amount:2000,date_operation:daysAgo(5),from_account_id:1},
                {id:2,type:'expense_var',amount:300,date_operation:daysAgo(3),reconciliation_date:daysAgo(2),from_account_id:1},
                {id:3,type:'income',amount:100,date_operation:daysAgo(1),to_account_id:1},
            ] satisfies Tx[]});
            // La fiche « Trésorerie disponible », puis la courbe de solde des autres fiches (« Conformité & Audit »)
            for (const tile of ['rav','audit']) {
                const curve = drawn(values(host,tile,'3m'));
                await expect(`${tile} ${curve[curve.length-1]}`).toBe(`${tile} 10000`);
                await expect(`${tile} ${curve[0]}`).toBe(`${tile} 10300`);
                await expect(`${tile} ${Math.max(...curve)}`).toBe(`${tile} 10300`);
            }
        });
    },
};

// Sans moyenne connue, aucun « Rythme cible » n'est tracé : la fiche ne montre que les dépenses du jour
export const NoTargetPaceWithoutAnAverage:StoryObj = {
    play:async ()=>{
        for (const org of [true,false]) await mode(org, async () => {
            await expect(chart(screen({_cockpitGaugeContext:{dailyRef:0}}),'cadence','3m').config.data.datasets).toHaveLength(1);
            const known = chart(screen({_cockpitGaugeContext:{dailyRef:12}}),'cadence','3m').config.data.datasets;
            await expect(known).toHaveLength(2);
            await expect(known[1].data[0]).toBe(12);
        });
    },
};

// Mode organisation : le plafond du budget ne se trace qu'avec le cumul du serveur, le seul qui se compare à lui ;
// sans budget voté, la courbe porte le nom de sa tuile
export const BudgetCeilingAndTitleFollowTheTile:StoryObj = {
    play:async ()=>{
        await mode(true, async () => {
            const paid:Tx[] = [{id:1,type:'expense_var',amount:999,date_operation:today,reconciliation_date:today,from_account_id:1}];
            const budget = {orgBudgetTarget:7300,orgBudgetYearScope:0};
            for (const period of ['current','quarter','year','3m']) {
                const noCurve = chart(screen({_transactions:paid,_cockpitGaugeContext:budget}),'expenses',period);
                await expect(`${period} ${noCurve.config.data.datasets.length}`).toBe(`${period} 1`);
                const served = chart(screen({_transactions:paid,_cockpitGaugeContext:budget,_stats:{budget_execution:[{date:today,total:400}]}}),'expenses',period);
                await expect(`${period} ${served.config.data.datasets[1]?.data[0]}`).toBe(`${period} 7300`);
                await expect(served.title).toContain(fr.cockpit_chart_title_budget);
            }
            const noBudget = chart(screen({_transactions:paid,_stats:{budget_execution:[]}}),'expenses');
            await expect(noBudget.title).toContain(fr.cockpit_org_disbursed_label);
            await expect(noBudget.title).not.toContain(fr.cockpit_chart_title_budget);
            await expect(noBudget.config.data.datasets).toHaveLength(1);
        });
    },
};

// Mode personnel : le reste à vivre n'existe que pour le compte principal. Avec un autre compte choisi, sa courbe
// remonte quand même avec les opérations du compte principal
export const RestToLiveCurveFollowsTheMainAccount:StoryObj = {
    play:async ()=>{
        await mode(false, async () => {
            const host = screen({_stats:{rest_to_live:400,main_account_id:1},_selectedAccountId:'2',_transactions:[
                {id:1,type:'expense_var',amount:60,date_operation:daysAgo(2),reconciliation_date:daysAgo(2),from_account_id:1},
                {id:2,type:'expense_var',amount:500,date_operation:daysAgo(2),reconciliation_date:daysAgo(2),from_account_id:2},
            ] satisfies Tx[]});
            const curve = drawn(values(host,'rav','30d'));
            await expect(curve[curve.length-1]).toBe(400);
            await expect(curve[0]).toBe(460);
        });
    },
};
