import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect} from 'storybook/test';
import {auditCounts,budgetGauge,flowInScope,orgPendingFlows,ravEnvelope,reconciledEverydaySpend,runwayFigures} from './cockpitFinances';

// Les calculs des tuiles du Cockpit, sans écran : chaque histoire rejoue un cas où un chiffre affiché était faux
const Empty = () => null;
export default {title:'Cockpit/Chiffres des tuiles',component:Empty} satisfies Meta<typeof Empty>;
type Story = StoryObj<typeof Empty>;

// Comptes inventés : 1 = courant (principal), 2 = joint, 3 = livret
const spend = (amount:number,from:number,extra:object = {}) => ({id:amount,type:'expense_var',amount,from_account_id:from,
    date_operation:'2030-03-10',reconciliation_date:'2030-03-11',...extra});

// Une rentrée prévue ne fait pas baisser le pourcentage du reste à vivre (900 restants sur 1 000 : 90 %, pas 36 %)
export const PlannedIncomeNeverLowersTheGauge:Story = {
    play:async ()=>{
        await expect(ravEnvelope(900,900,100)).toEqual({initial:1000,percent:90,plannedPercent:90});
        await expect(ravEnvelope(900,2400,100)).toEqual({initial:1000,percent:90,plannedPercent:100});
        await expect(ravEnvelope(-50,-50,20)).toEqual({initial:-30,percent:0,plannedPercent:0});
    },
};

// L'enveloppe initiale du reste à vivre ne compte que les dépenses courantes du compte principal : 500 dépensés sur un
// compte joint n'y entrent pas, une charge récurrente non plus (elle était déjà déduite avant d'être payée)
export const EnvelopeCountsTheMainAccountOnly:Story = {
    play:async ()=>{
        const txs=[spend(600,1),spend(500,2),spend(80,1,{recurrence_id:7}),spend(45,1,{type:'expense_fixed'}),
            spend(30,1,{reconciliation_date:null}),spend(20,1,{date_operation:'2030-02-27'}),
            spend(120,1,{type:'transfer',to_account_id:3})];
        await expect(reconciledEverydaySpend(txs,'1','2030-03-01','2030-03-31')).toBe(720);
        await expect(reconciledEverydaySpend(txs,'1','2030-03-01','2030-03-31',new Set(['600']))).toBe(120);
    },
};

// Périmètre : un virement entre deux comptes ne compte pas en vue « tous comptes » ; sur un compte, il sort de l'un
// et entre dans l'autre
export const TransfersFollowTheChosenAccount:Story = {
    play:async ()=>{
        const transfer={type:'transfer',amount:1000,from_account_id:3,to_account_id:1};
        await expect(flowInScope(transfer,null)).toBe(null);
        await expect(flowInScope(transfer,'3')).toBe('out');
        await expect(flowInScope(transfer,'1')).toBe('in');
        await expect(flowInScope(transfer,'2')).toBe(null);
        await expect(flowInScope({type:'income',amount:50,to_account_id:1},null)).toBe('in');
        await expect(flowInScope({type:'expense_var',amount:50,from_account_id:1},null)).toBe('out');
    },
};

// Mode organisation : un chèque émis le mois dernier et pas encore débité reste à décaisser ; un virement du livret
// vers le courant n'est pas une recette attendue en vue « tous comptes », et le livret seul n'attend rien
export const TreasuryCountsLateChequesAndRealReceipts:Story = {
    play:async ()=>{
        const pending=(extra:object)=>({id:1,amount:0,date_operation:'2030-03-20',reconciliation_date:null,...extra});
        const txs=[
            pending({id:1,type:'expense_var',amount:2000,from_account_id:1,date_operation:'2030-02-26'}),
            pending({id:2,type:'expense_var',amount:300,from_account_id:1,date_operation:'2030-03-31'}),
            pending({id:3,type:'transfer',amount:1000,from_account_id:3,to_account_id:1}),
            pending({id:4,type:'income',amount:750,to_account_id:1}),
            pending({id:5,type:'income',amount:400,to_account_id:1,date_operation:'2030-04-02'}),
            pending({id:6,type:'income',amount:90,to_account_id:1,is_skipped:true}),
            pending({id:7,type:'expense_var',amount:60,from_account_id:1,date_operation:'2030-02-10',reconciliation_date:'2030-02-12'}),
        ];
        await expect(orgPendingFlows(txs,null,'2030-03-01','2030-03-31')).toEqual({overdueExpenses:2000,expectedIncome:750});
        await expect(orgPendingFlows(txs,'1','2030-03-01','2030-03-31')).toEqual({overdueExpenses:2000,expectedIncome:1750});
        await expect(orgPendingFlows(txs,'3','2030-03-01','2030-03-31')).toEqual({overdueExpenses:0,expectedIncome:0});
    },
};

// Mode organisation : 12 000 dépensés sur 10 000 votés se voit (120 %, rouge, 2 000 de dépassement)
export const BudgetOverspendingShows:Story = {
    play:async ()=>{
        await expect(budgetGauge(12000,10000)).toEqual({percent:120,gaugePercent:100,over:2000,remaining:0,color:'gauge-red'});
        await expect(budgetGauge(9000,10000)).toEqual({percent:90,gaugePercent:90,over:0,remaining:1000,color:'gauge-orange'});
        await expect(budgetGauge(500,10000).color).toBe('gauge-indigo');
    },
};

// Mode organisation : sans aucune charge connue, pas de « 8000 mois » calculé sur une charge inventée de 1 €
export const RunwayNeedsARealCharge:Story = {
    play:async ()=>{
        await expect(runwayFigures(8000,0,0,0)).toEqual({burn:0,months:null});
        await expect(runwayFigures(8000,2000,500,100)).toEqual({burn:2000,months:4});
        await expect(runwayFigures(8000,0,1600,100)).toEqual({burn:1600,months:5});
        await expect(runwayFigures(-200,2000,0,0).months).toBe(0);
    },
};

// Mode organisation : un bordereau de 3 chèques compte pour une remise, et une option désactivée ne compte rien
export const AuditCountsSlipsOnce:Story = {
    play:async ()=>{
        const txs=[
            {type:'income',amount:40,to_account_id:1,check_slip_number:'B-12'},
            {type:'income',amount:55,to_account_id:1,check_slip_number:'B-12'},
            {type:'income',amount:70,to_account_id:1,check_slip_number:'B-12'},
            {type:'income',amount:25,to_account_id:1,check_slip_number:'B-13'},
            {type:'income',amount:10,to_account_id:1,check_slip_number:'B-09',reconciliation_date:'2030-03-02'},
            {type:'expense_var',amount:80,from_account_id:1,reconciliation_date:'2030-03-05'},
            {type:'expense_fixed',amount:90,from_account_id:2,reconciliation_date:'2030-03-05',attachments:'[]'},
            {type:'expense_var',amount:15,from_account_id:1,reconciliation_date:'2030-03-06',attachments:'["facture.pdf"]'},
            {type:'expense_var',amount:33,from_account_id:1},
        ];
        await expect(auditCounts(txs,null,{attachments:true,slips:true})).toEqual({missing:2,slips:2});
        await expect(auditCounts(txs,'1',{attachments:true,slips:true})).toEqual({missing:1,slips:2});
        await expect(auditCounts(txs,null,{attachments:false,slips:false})).toEqual({missing:0,slips:0});
    },
};
