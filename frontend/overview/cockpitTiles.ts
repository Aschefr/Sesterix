import {budgetRows,type SidebarBudgetStats} from '../accounts/SidebarBudgets';
import {mountCompactCards,type CompactCard,type CardBadge} from './CompactCards';
import type {WidgetStatus} from './cockpitAutopilot';
import {mountForecastCards, mountForecastLoading} from './ForecastCards';
import {controllerMethods} from '../controllerMethods';
import {auditCounts,budgetGauge,orgBudgetTotals,orgPendingFlows,ravEnvelope,reconciledEverydaySpend,runwayFigures} from './cockpitFinances';
import type {cockpitFinances, CockpitStats, MonthlyAverages} from './cockpitFinances';
import {mountGaugeCards,type GaugeNote,type InstallmentLink} from './GaugeCards';
import type {LedgerTransaction} from '../transactions/TransactionRow';

import { perDay } from '../locale/punctuation';
interface Installment {id: number; template_id: number; date: string}
interface Installments {items?: Installment[]; count: number; total: number}
interface Stats extends CockpitStats {
    anticipated_recurrences?: {amount:number}[]; main_account_id?: number;
    late_echeances?: Installments; skip_pending_echeances?: Installments & {ids:number[]};
    budget_summary?: Record<string,{target:number;reconciled_expenses?:number;expenses?:number}>;
}
/** Le détail du solde de fin de période, calculé par le serveur : ses lignes s'additionnent au chiffre de la tuile. */
export interface CycleDetail {
    end_date:string; end_balance:number; days_left:number; pointed_balance:number; planned_income:number;
    planned_expenses:number; recurrences_due:number; usual_net:number; points:{date:string; balance:number}[];
}
export interface ForecastMonth {
    month?: string; next_pay_date?: string;
    month_label?: string; period_start?: string; period_end?: string;
    base_variable?: number; base_variable_projected?: number; fixed_charges?: number;
    fixed_expense?: number; income?: number; net_savings?: number;
    optimistic_end_balance?: number; pessimistic_end_balance?: number; projected_end_balance?: number; end_of_cycle_balance?: number | null; detail?: CycleDetail | null;
    projected_income?: number; projected_net?: number; seasonal_pct?: number;
    start_balance?: number; initial_balance?: number; total_expense?: number; total_expenses?: number;
    variable_allocated?: number; variable_expense?: number; variable_expenses?: number;
    savings_transfers?:number; income_pay?:number|null; income_planned?:number|null; income_usual?:number|null;
    pay_month?:string; pay_basis?:{kind:string; year?:number|null}|null; seasonality_mode?:string;
}
interface PendingTransaction {
    date_operation?:string; is_coming?:boolean; _excluded?:boolean; is_dismissed?:boolean; is_auto_dismissed?:boolean;
    is_reconciled?:boolean; matched_db_id?:number; raw_amount?:number|string; amount:number|string;
}
export interface Tile {
    icon:string; title:string; value:string; valueClass:string; badge?:string; badgeClass?:string;
    // amount : un montant dans le libellé (flouté en mode privé) ; detail : une précision sous le libellé
    subtitle?:string; rows:{label:string; amount?:string; detail?:string; value:string; valueClass?:string}[]; text?:string;
    actionBtnText?:string; onActionClick?():void;
}
export interface CockpitTileHost {
    _stats:Stats | null; _selectedAccountId:string; _forecastAccountKey:string | null; _forecastFailedKey:string | null; _simAccountKey():string; _mainAccountIncome(mainId:string):number | null;
    _transactions:(LedgerTransaction & {is_coming?:boolean|number|string;csv_id?:string})[];
    _cachedMonthlyAverages:MonthlyAverages;
    _accountsMap:Record<string,{balance:number;name:string;type?:string}>;
    _pendingData?:{matches_by_tx_id?:Record<number,{is_coming?:boolean}>; accounts?:{account_id:number;transactions:PendingTransaction[]}[]};
    _overdueEcheances:Record<string,Installment[]>; _cachedCockpitTileData:Record<string,Tile>;
    _forecastSummary:{next_month?:ForecastMonth; trajectory_3m?:{months:ForecastMonth[]}; cycle_forecast?:ForecastMonth} | null;
    _cockpitGaugeContext:Record<string,number|string|boolean>;
    showCockpitTileInfo(key:string):void; enableAndOpenSimulator():void;
    _getCockpitUnreconciledCount():number; _apStatus:WidgetStatus|null; showAutopilotPopover():void;
}

function t(key:string, fallback = '') {
    const value = window.i18n.t(key);
    return value && value !== key ? value : fallback;
}

function openForecastSimulator() {
    if (window.OverviewView?.openSimulatorInCockpitMode) {
        window.OverviewView.openSimulatorInCockpitMode();
    } else if (window.app?.loadView) {
        if (typeof ProfileStorage !== 'undefined') ProfileStorage.set('sim_mode', 'recommended');
        window.app.loadView('simulator');
    }
}

export const cockpitTiles = controllerMethods<CockpitTileHost & typeof cockpitFinances>()({
    _renderCockpit() {
        const gaugesContainer = document.getElementById('ovCockpitGauges');
        const cardsContainer = document.getElementById('ovCockpitCards');
        if (!gaugesContainer || !cardsContainer) return;

        const stats = this._stats;
        if (!stats) return;

        const tp = (key:string, params:Record<string,number|string>, fallback = '') => (window.i18n.tp ? window.i18n.tp(key, params) : null) || fallback;

        // ── Cycle calculation (Pay-cycle or calendar month) ──
        const today = new Date();
        const todayISO = this._getTodayISO(today);
        let cycleDayLabel;
        const isOrgMode = window.app?.config?.enable_org_mode === 'true' || window.app?.config?.enable_org_mode === true;
        // Période en cours : celle du serveur (du jour de paie à la veille de la suivante, comme le reste à vivre,
        // Budgets et le Journal) ; mode organisation ou sans paie connue : mois calendaire
        const payPeriod = !isOrgMode ? stats.pay_periods?.[0] : undefined;
        let cycleStartISO: string, cycleEndISO: string, totalCycleDays: number, elapsedDays: number, remainingDays: number;
        if (payPeriod) {
            ({start: cycleStartISO, end: cycleEndISO, days_total: totalCycleDays, days_elapsed: elapsedDays, days_left: remainingDays} = payPeriod);
        } else {
            const cycleStart = new Date(today.getFullYear(), today.getMonth(), 1);
            const cycleEnd = new Date(today.getFullYear(), today.getMonth() + 1, 0);
            cycleStartISO = this._getTodayISO(cycleStart);
            cycleEndISO = this._getTodayISO(cycleEnd);
            totalCycleDays = cycleEnd.getDate();
            elapsedDays = today.getDate();
            remainingDays = totalCycleDays - elapsedDays;
        }

        cycleDayLabel = tp('cockpit_cycle_day', { current: elapsedDays, total: totalCycleDays }, `Jour ${elapsedDays}/${totalCycleDays}`);
        const cycleDetailText = tp('cockpit_cycle_remaining', { days: remainingDays },
            `${remainingDays} jour${remainingDays > 1 ? 's' : ''} restant${remainingDays > 1 ? 's' : ''}`);


        // ── Scan des transactions du cycle pour les dépenses fixes/variables ──
        const accIdStr = this._selectedAccountId ? String(this._selectedAccountId) : null;
        let cycleReconciledExpenses = 0;
        let cycleComingExpenses = 0;
        let cyclePlannedExpenses = 0;
        let cycleReconciledVarExpenses = 0;
        // Cadence : dépenses réellement engagées (rapprochées, paiements carte « à venir » et
        // dépenses saisies déjà passées), sans attendre le rapprochement
        let cycleSpentExpenses = 0;
        let cycleSpentVarExpenses = 0;

        const pendingMatches = this._pendingData?.matches_by_tx_id || window.BankSyncView?.pendingMatches || {};
        const matchedTxIds = new Set();
        const skipPendingIds = this._skipPendingIds(stats);

        const isLoan = (id?: number | string | null) => !!id && this._accountsMap?.[String(id)]?.type === 'Prêt / Emprunt';
        for (const tx of (this._transactions || [])) {
            if (tx.is_skipped) continue;
            if (skipPendingIds.has(String(tx.id))) continue;
            if (tx.cross_profile_status === 'pending') continue;
            if (!tx.date_operation) continue;
            if (tx.date_operation < cycleStartISO || tx.date_operation > cycleEndISO) continue;

            if (accIdStr) {
                const isFrom = String(tx.from_account_id) === accIdStr;
                const isTo = String(tx.to_account_id) === accIdStr;
                if (!isFrom) continue;
                if (isTo) continue;
            } else {
                // Un virement entre deux comptes n'est pas une dépense, sauf l'échéance versée au compte du prêt
                // (comme pour le simulateur, les courbes et « Le point »)
                if (tx.from_account_id && tx.to_account_id && !(isLoan(tx.to_account_id) && !isLoan(tx.from_account_id))) continue;
                if (tx.type === 'income' || (!tx.type && tx.amount > 0)) continue;
                // Virement reçu sans compte d'origine : une entrée, comme sur les courbes
                if (tx.type === 'transfer' && !tx.from_account_id) continue;
            }

            const amt = Math.abs(parseFloat(String(tx.amount)) || 0);
            if (amt <= 0) continue;

            const isFixed = tx.type === 'expense_fixed' || tx.is_monthly || tx.is_yearly || !!tx.recurrence_id;
            const match = pendingMatches[tx.id];
            if (match) {
                matchedTxIds.add(tx.id);
            }
            const isComing = (match && match.is_coming) ||
                             tx.is_coming === true || tx.is_coming === 1 || tx.is_coming === 'true' ||
                             (tx.csv_id && String(tx.csv_id).startsWith('woob_coming_'));

            if (tx.reconciliation_date || isComing || tx.date_operation <= todayISO) {
                cycleSpentExpenses += amt;
                // Vie courante : la même définition que la moyenne de référence du serveur (tout sauf les charges
                // fixes, une récurrence classée en dépense variable comprise ; jamais un virement entre deux comptes)
                if (tx.type !== 'expense_fixed' && !(tx.from_account_id && tx.to_account_id)) cycleSpentVarExpenses += amt;
            }

            if (tx.reconciliation_date) {
                cycleReconciledExpenses += amt;
                if (!isFixed) {
                    cycleReconciledVarExpenses += amt;
                }
            } else if (isComing) {
                cycleComingExpenses += amt;
            } else {
                cyclePlannedExpenses += amt;
            }
        }

        // Intégrer également les dépenses "À venir" bancaires non encore créées/rattachées en base (ghosts à venir)
        if (this._pendingData?.accounts && Array.isArray(this._pendingData.accounts)) {
            for (const acc of this._pendingData.accounts) {
                if (accIdStr && String(acc.account_id) !== accIdStr) continue;
                for (const g of (acc.transactions || [])) {
                    if (!g.is_coming) continue;
                    if (g._excluded || g.is_dismissed || g.is_auto_dismissed) continue;
                    if (g.is_reconciled && g.matched_db_id && matchedTxIds.has(g.matched_db_id)) continue;

                    const gDate = g.date_operation ? String(g.date_operation).substring(0, 10) : '';
                    if (gDate && (gDate < cycleStartISO || gDate > cycleEndISO)) continue;

                    const rawAmt = parseFloat(String(g.raw_amount !== undefined ? g.raw_amount : g.amount)) || 0;
                    if (rawAmt < 0) {
                        cycleComingExpenses += Math.abs(rawAmt);
                    }
                }
            }
        }

        // Les charges anticipées et l'alerte de découvert sont calculées pour le compte principal : elles ne
        // s'ajoutent pas aux chiffres d'un autre compte
        const onMainScope = !accIdStr || !stats.main_account_id || accIdStr === String(stats.main_account_id);
        const overdraft = onMainScope ? stats.overdraft_warning : undefined;
        if (onMainScope && stats.anticipated_recurrences && Array.isArray(stats.anticipated_recurrences)) {
            for (const cand of stats.anticipated_recurrences) {
                const cAmt = Math.abs(parseFloat(String(cand.amount)) || 0);
                if (cAmt > 0) {
                    cyclePlannedExpenses += cAmt;
                }
            }
        }

        // ── Gauge 1: Reste à vivre (% de l'enveloppe initiale du cycle) & Rentrées prévues (Mode Personnel)
        //             OU Trésorerie Nette Disponible & Capacité d'Engagement (Mode Organisation) ──
        let ravLabel = t('cockpit_rav_label', 'Reste à vivre');
        let ravAmount = 0;
        let ravPercent = 0;
        let plannedPercent = 0;
        let ravRef = 0;
        let ravDetailText = '';
        let ravIncomePending = false;
        let gaugeTooltip = '';
        let plannedTooltip = '';
        let plannedSub:GaugeNote|undefined;
        let showPlannedArc = false;
        let ravColorClass = 'gauge-green';
        let plannedVariant = 'planned-green';
        let ravProvisional:GaugeNote|undefined;
        const links:InstallmentLink[]=[];

        // Variables Mode Organisation spécifiques
        let orgGrossBalance = this._liquidBalance(stats);
        if (accIdStr && this._accountsMap[this._selectedAccountId]) {
            orgGrossBalance = this._accountsMap[this._selectedAccountId].balance || 0;
        }
        // Mode organisation : une dépense non pointée datée d'avant le mois reste à décaisser (la fin de mois la compte
        // aussi), et les recettes attendues sont celles du périmètre affiché jusqu'à la fin du mois
        const orgPending = isOrgMode
            ? orgPendingFlows(this._transactions || [], accIdStr, cycleStartISO, cycleEndISO, skipPendingIds)
            : {overdueExpenses: 0, expectedIncome: 0};
        const orgEngagedExpenses = Math.round((cyclePlannedExpenses + cycleComingExpenses + orgPending.overdueExpenses) * 100) / 100;
        const orgAvailableTreasury = Math.round((orgGrossBalance - orgEngagedExpenses) * 100) / 100;
        const orgPlannedIncome = isOrgMode ? orgPending.expectedIncome : (stats.unreconciled_income ?? 0);
        // Reste à vivre : ce que le compte principal a déjà consommé de son enveloppe
        let ravConsumed = cycleReconciledVarExpenses;
        let orgBudgetPercent = 0, orgBudgetOver = 0;
        const orgAvailableWithIncome = Math.round((orgAvailableTreasury + orgPlannedIncome) * 100) / 100;

        if (isOrgMode) {
            // ── Mode Organisation : Trésorerie Disponible (Capacité d'Engagement) ──
            ravLabel = t('cockpit_org_treasury_available_label', 'Trésorerie disponible');
            ravAmount = orgAvailableTreasury;
            ravRef = orgGrossBalance;

            if (orgGrossBalance > 0) {
                ravPercent = Math.max(0, Math.min(100, Math.round((orgAvailableTreasury / orgGrossBalance) * 100)));
                plannedPercent = Math.max(0, Math.min(100, Math.round((orgAvailableWithIncome / orgGrossBalance) * 100)));
                ravDetailText = tp('cockpit_org_treasury_detail', { total: formatCurrency(orgGrossBalance) }, `sur ${formatCurrency(orgGrossBalance)} de trésorerie brute`);
            } else {
                ravPercent = 0;
                plannedPercent = 0;
                ravDetailText = t('cockpit_org_treasury_deficit', 'Trésorerie en tension négative');
            }

            if (orgPlannedIncome > 0) {
                plannedTooltip = tp('cockpit_org_treasury_planned_tooltip', {
                    income: formatCurrency(orgPlannedIncome),
                    total: formatCurrency(orgAvailableWithIncome)
                }, `Trésorerie disponible avec rentrées attendues : ${formatCurrency(orgAvailableWithIncome)}`);
                gaugeTooltip = tp('cockpit_org_treasury_tooltip', {
                    available: formatCurrency(orgAvailableTreasury),
                    percent: ravPercent,
                    total: formatCurrency(orgGrossBalance)
                }, `Trésorerie nette disponible : ${formatCurrency(orgAvailableTreasury)} (${ravPercent}%). Solde brut consolidé : ${formatCurrency(orgGrossBalance)}.`);
                const subText = tp('cockpit_org_treasury_planned_income', {
                    income: formatCurrency(orgPlannedIncome),
                    total: formatCurrency(orgAvailableWithIncome)
                }, `+${formatCurrency(orgPlannedIncome)} attendus (→ ${formatCurrency(orgAvailableWithIncome)})`);
                plannedSub={title:plannedTooltip,text:subText};
            } else {
                gaugeTooltip = tp('cockpit_org_treasury_tooltip', {
                    available: formatCurrency(orgAvailableTreasury),
                    percent: ravPercent,
                    total: formatCurrency(orgGrossBalance)
                }, `Trésorerie nette disponible : ${formatCurrency(orgAvailableTreasury)} (${ravPercent}%). Solde brut consolidé : ${formatCurrency(orgGrossBalance)}.`);
            }

            showPlannedArc = orgPlannedIncome > 0 && orgAvailableWithIncome > orgAvailableTreasury;
            plannedVariant = orgAvailableWithIncome >= 0 ? 'planned-green' : (plannedPercent >= 20 ? 'planned-orange' : 'planned-red');
            ravColorClass = orgAvailableTreasury < 0 ? 'gauge-red' : (ravPercent < 30 ? 'gauge-orange' : 'gauge-green');
        } else {
            // ── Mode Personnel : Reste à vivre ──
            const ravInfo = this._getRestToLiveInfo(stats);
            const rav = ravInfo.rav;
            const plannedInc = ravInfo.plannedInc;
            const ravWithInc = ravInfo.ravWithInc;
            ravAmount = rav;
            // Le reste à vivre est celui du compte principal, quel que soit le compte affiché : son enveloppe initiale
            // ne compte que les dépenses courantes de ce compte, et la tuile le dit quand un autre compte est choisi
            const mainAccId = stats.main_account_id ? String(stats.main_account_id) : accIdStr;
            if (mainAccId) ravConsumed = reconciledEverydaySpend(this._transactions || [], mainAccId, cycleStartISO, cycleEndISO, skipPendingIds);
            if (!onMainScope) ravLabel = t('cockpit_rav_label_main', 'Reste à vivre (compte principal)');

            if (stats.next_pay_date) {
                const envelope = ravEnvelope(rav, ravWithInc, ravConsumed);
                ravRef = envelope.initial;

                if (ravRef > 0) {
                    ravPercent = envelope.percent;
                    plannedPercent = envelope.plannedPercent;
                    ravDetailText = tp('cockpit_rav_detail_initial', { initial: formatCurrency(ravRef) }, `sur ${formatCurrency(ravRef)} de reste à vivre initial`);
                } else {
                    ravPercent = 0;
                    plannedPercent = 0;
                    ravDetailText = t('cockpit_rav_deficit', 'Enveloppe initiale en déficit');
                }

                if (plannedInc > 0) {
                    plannedTooltip = tp('overview_rav_planned_income_tooltip', { income: formatCurrency(plannedInc), total: formatCurrency(ravWithInc) }, `Reste à vivre avec encaissement des recettes prévues (+${formatCurrency(plannedInc)}) : ${formatCurrency(ravWithInc)}`);
                    gaugeTooltip = tp('cockpit_rav_gauge_tooltip_initial_planned', {
                        rav: formatCurrency(rav),
                        percent: ravPercent,
                        income: formatCurrency(plannedInc),
                        total: formatCurrency(ravWithInc),
                        planned_percent: plannedPercent,
                        initial: formatCurrency(ravRef),
                        consumed: formatCurrency(ravConsumed)
                    }, `Reste à vivre : ${formatCurrency(rav)} (${ravPercent}%). Rentrées prévues : +${formatCurrency(plannedInc)} (soit ${formatCurrency(ravWithInc)}, ${plannedPercent}%). Enveloppe initiale : ${formatCurrency(ravRef)} (dépenses variables consommées : ${formatCurrency(cycleReconciledVarExpenses)}).`);
                } else {
                    gaugeTooltip = tp('cockpit_rav_gauge_tooltip_initial', {
                        rav: formatCurrency(rav),
                        percent: ravPercent,
                        initial: formatCurrency(ravRef),
                        consumed: formatCurrency(ravConsumed)
                    }, `Reste à vivre : ${formatCurrency(rav)} sur ${formatCurrency(ravRef)} initial (${ravPercent}%). Dépenses variables consommées : ${formatCurrency(ravConsumed)}.`);
                }
            } else {
                // Le reste à vivre est celui du compte principal : ses revenus, pas ceux du compte affiché ni de tous les comptes
                const mainShown = !stats.main_account_id || accIdStr === String(stats.main_account_id);
                const mainIncome = mainShown ? (this._cachedMonthlyAverages?.income || 0) : this._mainAccountIncome(String(stats.main_account_id));
                // Revenus du compte principal pas encore reçus : ni « 0 % » ni « pas de revenus », le chiffre arrive
                ravIncomePending = mainIncome === null;
                const avgIncome = mainIncome || 0;
                ravRef = avgIncome;
                ravPercent = avgIncome > 0 ? Math.max(0, Math.min(100, Math.round((rav / avgIncome) * 100))) : 0;
                plannedPercent = avgIncome > 0 ? Math.max(0, Math.min(100, Math.round((ravWithInc / avgIncome) * 100))) : 0;
                ravDetailText = ravIncomePending ? '…' : avgIncome > 0
                    ? (tp('cockpit_rav_detail', { income: formatCurrency(avgIncome) }, `sur ${formatCurrency(avgIncome)} de revenus`))
                    : (t('cockpit_no_income_data', 'Pas de données de revenus'));
                if (plannedInc > 0) {
                    plannedTooltip = tp('overview_rav_planned_income_tooltip', { income: formatCurrency(plannedInc), total: formatCurrency(ravWithInc) }, `Reste à vivre avec encaissement des recettes prévues (+${formatCurrency(plannedInc)}) : ${formatCurrency(ravWithInc)}`);
                    gaugeTooltip = tp('cockpit_rav_gauge_tooltip', {
                        rav: formatCurrency(rav),
                        percent: ravPercent,
                        income: formatCurrency(plannedInc),
                        total: formatCurrency(ravWithInc),
                        planned_percent: plannedPercent
                    }, `Reste à vivre : ${formatCurrency(rav)} (${ravPercent}%). Rentrées prévues non validées : +${formatCurrency(plannedInc)} (soit jusqu'à ${formatCurrency(ravWithInc)}, ${plannedPercent}%).`);
                } else {
                    gaugeTooltip = ravDetailText;
                }
            }

            if (ravPercent < 20) ravColorClass = 'gauge-red';
            else if (ravPercent < 50) ravColorClass = 'gauge-orange';
            else ravColorClass = 'gauge-green';
            if (ravIncomePending) ravColorClass = 'gauge-provisional';

            // Premier relevé : des charges régulières ne sont pas encore connues, le chiffre est sans doute trop haut
            const tip = this._provisionalTip(stats);
            if (tip) {
                // Orange et rouge restent : le chiffre réel est sans doute encore plus bas. Seul le vert rassure à tort.
                if (ravColorClass === 'gauge-green') ravColorClass = 'gauge-provisional';
                ravProvisional={title:tip,text:`⏳ ${t('cockpit_rav_provisional')}`};
                gaugeTooltip = `${gaugeTooltip} ${tip}`.trim();
            }

            // Échéances récurrentes passées et non prélevées : encore déduites (en retard) ou plus déduites (saut en attente)
            const lateEch = stats.late_echeances || {count:0,total:0,items:[]};
            const skipEch = stats.skip_pending_echeances || {count:0,total:0,items:[]};
            this._overdueEcheances = { late: lateEch.items || [], skip: skipEch.items || [] };
            const addLink=(group:'late'|'skip',tipKey:string,textKey:string,ech:Installments)=>{
                if(ech.total>0) links.push({group,title:tp(tipKey,{count:ech.count}),text:tp(textKey,{amount:formatCurrency(ech.total)})});
            };
            addLink('late','cockpit_rav_late_echeances_tip','cockpit_rav_late_echeances',lateEch);
            addLink('skip','cockpit_rav_skip_pending_tip','cockpit_rav_skip_pending',skipEch);

            showPlannedArc = plannedInc > 0 && plannedPercent > ravPercent;
            plannedVariant = ravWithInc >= 0 ? 'planned-green' : (plannedPercent >= 20 ? 'planned-orange' : 'planned-red');

            if (plannedInc > 0) {
                const subText = tp('overview_rav_planned_income', { income: formatCurrency(plannedInc), total: formatCurrency(ravWithInc) }, `+${formatCurrency(plannedInc)} prévus (→ ${formatCurrency(ravWithInc)})`);
                plannedSub={title:plannedTooltip,text:subText};
            }
        }

        // ── Gauge 2: Dépenses prévues rapprochées & Opérations à venir (Mode Personnel)
        //             OU Exécution Budgétaire / Décaissements (Mode Organisation) ──
        const totalCycleExpenses = cycleReconciledExpenses + cycleComingExpenses + cyclePlannedExpenses;
        const engagedExpenses = cycleReconciledExpenses + cycleComingExpenses;
        const remainingToDebit = cycleComingExpenses + cyclePlannedExpenses;
        let expensesLabel = t('cockpit_expenses_reconciled_label', 'Dépenses pointées');
        let expensesAmount = cycleReconciledExpenses;
        let expensesPercent = 0;
        let expensesComingPercent = 0;
        let showComingArc = false;
        let expensesColorClass = 'gauge-indigo';
        let expensesTooltip = '';
        let expensesComingSub:GaugeNote|undefined;
        let expensesDetailText = '';
        let expensesSubText = '';

        const {target: orgBudgetTarget, spent: orgBudgetSpent} = isOrgMode ? orgBudgetTotals(stats.budget_summary) : {target: 0, spent: 0};

        if (isOrgMode) {
            if (orgBudgetTarget > 0) {
                expensesLabel = t('cockpit_org_budget_exec_label', 'Budget engagé');
                expensesAmount = orgBudgetSpent;
                // La jauge s'arrête à 100 ; le pourcentage annoncé, lui, montre un dépassement
                const budget = budgetGauge(orgBudgetSpent, orgBudgetTarget);
                expensesPercent = budget.gaugePercent;
                orgBudgetPercent = budget.percent;
                orgBudgetOver = budget.over;
                expensesDetailText = tp('cockpit_org_budget_exec_detail', {
                    spent: formatCurrency(orgBudgetSpent),
                    total: formatCurrency(orgBudgetTarget),
                    percent: budget.percent
                }, `${formatCurrency(orgBudgetSpent)} sur ${formatCurrency(orgBudgetTarget)} alloués (${budget.percent}%)`);
                expensesSubText = tp('cockpit_org_budget_exec_sub', { remaining: remainingDays }, `Exercice en cours • 📅 ${remainingDays}j`);
                const budgetParams = {spent: formatCurrency(orgBudgetSpent), total: formatCurrency(orgBudgetTarget), percent: budget.percent};
                expensesTooltip = budget.over > 0
                    ? tp('cockpit_org_budget_exec_tooltip_over', {...budgetParams, over: formatCurrency(budget.over)},
                        `Budget dépassé : ${budgetParams.spent} consommés sur ${budgetParams.total} votés (${budget.percent}%), soit ${formatCurrency(budget.over)} de dépassement.`)
                    : tp('cockpit_org_budget_exec_tooltip', {...budgetParams, remaining: formatCurrency(budget.remaining)},
                        `Consommation budgétaire : ${budgetParams.spent} sur ${budgetParams.total} votés (${budget.percent}%). Reste ${formatCurrency(budget.remaining)} disponibles.`);
                expensesColorClass = budget.color;
            } else {
                expensesLabel = t('cockpit_org_disbursed_label', 'Dépenses décaissées');
                expensesAmount = cycleReconciledExpenses;
                if (totalCycleExpenses > 0) {
                    expensesPercent = Math.min(100, Math.round((cycleReconciledExpenses / totalCycleExpenses) * 100));
                    expensesComingPercent = Math.min(100, Math.round((engagedExpenses / totalCycleExpenses) * 100));
                } else {
                    expensesPercent = 0;
                    expensesComingPercent = 0;
                }
                showComingArc = cycleComingExpenses > 0 && expensesComingPercent > expensesPercent;
                expensesDetailText = remainingToDebit > 0
                    ? tp('cockpit_org_disbursed_detail', { disbursed: formatCurrency(cycleReconciledExpenses), total: formatCurrency(totalCycleExpenses) }, `${formatCurrency(cycleReconciledExpenses)} sur ${formatCurrency(totalCycleExpenses)} prévus`)
                    : (totalCycleExpenses > 0 ? t('cockpit_expenses_all_reconciled', 'Toutes dépenses prévues pointées') : t('cockpit_expenses_none', 'Aucune dépense sur la période'));
                expensesSubText = remainingToDebit > 0
                    ? `${tp('cockpit_expenses_remaining_planned', { remaining: formatCurrency(remainingToDebit) }, `Reste ${formatCurrency(remainingToDebit)} à venir`)} • 📅 ${remainingDays}j`
                    : `📅 ${cycleDetailText} (${cycleDayLabel})`;
                expensesTooltip = tp('cockpit_org_disbursed_tooltip', {
                    disbursed: formatCurrency(cycleReconciledExpenses),
                    percent: expensesPercent,
                    coming: formatCurrency(cycleComingExpenses),
                    engaged_percent: expensesComingPercent,
                    total: formatCurrency(totalCycleExpenses)
                }, `Dépenses décaissées : ${formatCurrency(cycleReconciledExpenses)} (${expensesPercent}%). Opérations engagées à venir : +${formatCurrency(cycleComingExpenses)} (soit ${expensesComingPercent}%). Total prévu : ${formatCurrency(totalCycleExpenses)}.`);
                if (cycleComingExpenses > 0) {
                    const comingSubText = tp('cockpit_org_disbursed_coming_sub', {
                        coming: formatCurrency(cycleComingExpenses),
                        total: formatCurrency(engagedExpenses)
                    }, `+${formatCurrency(cycleComingExpenses)} engagés (→ ${formatCurrency(engagedExpenses)})`);
                    expensesComingSub={title:expensesTooltip,text:comingSubText};
                }
                if (expensesPercent >= 90) expensesColorClass = 'gauge-green';
                else if (expensesPercent >= 50 || totalCycleExpenses <= 0) expensesColorClass = 'gauge-indigo';
                else expensesColorClass = 'gauge-purple';
            }
        } else {
            // Mode Personnel
            if (totalCycleExpenses > 0) {
                expensesPercent = Math.min(100, Math.round((cycleReconciledExpenses / totalCycleExpenses) * 100));
                expensesComingPercent = Math.min(100, Math.round((engagedExpenses / totalCycleExpenses) * 100));
            } else {
                expensesPercent = 0;
                expensesComingPercent = 0;
            }
            if (expensesPercent >= 90) expensesColorClass = 'gauge-green';
            else if (expensesPercent >= 50 || totalCycleExpenses <= 0) expensesColorClass = 'gauge-indigo';
            else expensesColorClass = 'gauge-purple';

            showComingArc = cycleComingExpenses > 0 && expensesComingPercent > expensesPercent;
            if (cycleComingExpenses > 0) {
                expensesTooltip = tp('cockpit_expenses_coming_tooltip', {
                    reconciled: formatCurrency(cycleReconciledExpenses),
                    percent: expensesPercent,
                    coming: formatCurrency(cycleComingExpenses),
                    engaged_percent: expensesComingPercent,
                    total: formatCurrency(totalCycleExpenses),
                    remaining: formatCurrency(remainingToDebit)
                }, `Dépenses pointées : ${formatCurrency(cycleReconciledExpenses)} (${expensesPercent}%). Opérations à venir annoncées : +${formatCurrency(cycleComingExpenses)} (soit ${expensesComingPercent}% engagés). Total prévu : ${formatCurrency(totalCycleExpenses)}. Reste ${formatCurrency(cyclePlannedExpenses)} à débiter.`);
                const comingSubText = tp('overview_expenses_coming_sub', {
                    coming: formatCurrency(cycleComingExpenses),
                    total: formatCurrency(engagedExpenses)
                }, `+${formatCurrency(cycleComingExpenses)} à venir (→ ${formatCurrency(engagedExpenses)})`);
                expensesComingSub={title:expensesTooltip,text:comingSubText};
            } else {
                expensesTooltip = tp('cockpit_expenses_gauge_tooltip', {
                    reconciled: formatCurrency(cycleReconciledExpenses),
                    total: formatCurrency(totalCycleExpenses),
                    percent: expensesPercent,
                    remaining: formatCurrency(cyclePlannedExpenses)
                }, `${formatCurrency(cycleReconciledExpenses)} pointés sur ${formatCurrency(totalCycleExpenses)} prévus (${expensesPercent}%). Reste ${formatCurrency(cyclePlannedExpenses)} à débiter.`);
            }

            expensesDetailText = remainingToDebit > 0
                ? tp('cockpit_expenses_reconciled_detail', { reconciled: formatCurrency(cycleReconciledExpenses), total: formatCurrency(totalCycleExpenses) }, `${formatCurrency(cycleReconciledExpenses)} sur ${formatCurrency(totalCycleExpenses)} prévus`)
                : (totalCycleExpenses > 0 ? t('cockpit_expenses_all_reconciled', 'Toutes dépenses prévues pointées') : t('cockpit_expenses_none', 'Aucune dépense sur la période'));
            expensesSubText = remainingToDebit > 0
                ? `${tp('cockpit_expenses_remaining_planned', { remaining: formatCurrency(remainingToDebit) }, `Reste ${formatCurrency(remainingToDebit)} à venir`)} • 📅 ${remainingDays}j`
                : `📅 ${cycleDetailText} (${cycleDayLabel})`;
        }

        // ── Gauge 3: Cadence Budgétaire (Mode Personnel) OU Runway / Réserve en Mois (Mode Organisation) ──
        const cadenceLabel = isOrgMode ? t('cockpit_org_runway_label', 'Réserve (Runway)') : t('cockpit_cadence_label', 'Cadence');
        let cadenceRatio = 1.0;
        let cadenceColorClass = 'cadence-blue';
        let cadenceStatusClass = 'status-blue';
        let cadenceStatusText = t('cockpit_cadence_on_track', 'Dans les clous');
        let cadenceSubText = '';
        let cadenceDetailText = '';
        let cadenceCycleText = '';
        let cadenceTooltip = '';
        let dailySpent = 0;
        let dailyRef = 0;
        let needleAngle = -90;
        let cadenceCenterAmount = '';
        let cadenceCenterSub = '';
        let analogLabels = null;
        let cadenceProvisional:GaugeNote|undefined;

        let runwayMonths = 0;
        let runwayMonthsStr = '0.0';
        let monthlyBurn = 0;

        if (isOrgMode) {
            // Mode Organisation : Réserve Opérationnelle (Runway en Mois)
            const avgFixed = this._cachedMonthlyAverages?.fixed || 0;
            const avgVar = this._cachedMonthlyAverages?.variable || 0;
            const runway = runwayFigures(ravAmount, avgFixed + avgVar, totalCycleExpenses, cycleReconciledExpenses);
            monthlyBurn = runway.burn;

            // Le rythme cible de la fiche : les charges moyennes par jour (sans moyenne connue, la fiche garde son repli)
            dailyRef = (avgFixed + avgVar) / (365.25 / 12);
            runwayMonths = runway.months ?? 0;
            if (runwayMonths <= 0) {
                needleAngle = -90;
            } else if (runwayMonths <= 4.5) {
                const theta = (runwayMonths / 4.5) * 90;
                needleAngle = Math.max(-90, Math.min(0, theta - 90));
            } else {
                const theta = 90 + Math.min(1, (runwayMonths - 4.5) / 7.5) * 90;
                needleAngle = Math.max(0, Math.min(90, theta - 90));
            }

            if (runwayMonths < 2.0) {
                cadenceColorClass = 'cadence-red';
                cadenceStatusClass = 'status-red';
                cadenceStatusText = t('cockpit_org_runway_critical', 'Tension critique');
            } else if (runwayMonths < 3.0) {
                cadenceColorClass = 'cadence-orange';
                cadenceStatusClass = 'status-orange';
                cadenceStatusText = t('cockpit_org_runway_tight', 'Trésorerie serrée');
            } else if (runwayMonths <= 6.0) {
                cadenceColorClass = 'cadence-green';
                cadenceStatusClass = 'status-green';
                cadenceStatusText = t('cockpit_org_runway_safe', 'Périmètre sécurisé');
            } else {
                cadenceColorClass = 'cadence-blue';
                cadenceStatusClass = 'status-blue';
                cadenceStatusText = t('cockpit_org_runway_strong', 'Réserve confortable');
            }

            cadenceSubText = t('cockpit_org_runway_sub', 'Autonomie financière');
            cadenceCycleText = `📅 ${cycleDetailText} (${cycleDayLabel})`;
            if (runway.months === null) {
                // Aucune charge connue : pas de nombre de mois, ni d'alerte tirée de rien
                cadenceColorClass = 'cadence-blue';
                cadenceStatusClass = 'status-blue';
                cadenceStatusText = t('cockpit_org_runway_unknown', 'Pas encore de charges connues');
                runwayMonthsStr = '—';
                cadenceTooltip = t('cockpit_org_runway_unknown_tooltip', 'La réserve se calcule dès qu\'une première charge est enregistrée.');
            } else {
                runwayMonthsStr = runwayMonths >= 10 ? Math.round(runwayMonths).toString()
                    : runwayMonths.toLocaleString(window.i18n?.lang === 'en' ? 'en-US' : 'fr-FR', {minimumFractionDigits: 1, maximumFractionDigits: 1});
                cadenceCenterSub = tp('cockpit_org_runway_charges', { charges: formatCurrency(monthlyBurn) }, `Charges : ${formatCurrency(monthlyBurn)}/mois`);
                cadenceTooltip = tp('cockpit_org_runway_tooltip', {
                    months: runwayMonthsStr,
                    status: cadenceStatusText,
                    charges: formatCurrency(monthlyBurn)
                }, `Autonomie financière : ${runwayMonthsStr} mois de charges couverts (${cadenceStatusText}). Charges mensuelles moyennes : ${formatCurrency(monthlyBurn)}/mois.`);
            }
            cadenceCenterAmount = runwayMonthsStr;

            analogLabels = {
                zero: t('cockpit_org_runway_scale_zero', '0m'),
                avg: t('cockpit_org_runway_scale_mid', '3-6m'),
                max: t('cockpit_org_runway_scale_max', '12m+'),
                isRunway: true
            };
        } else {
            // Mode Personnel : avec cycle de paye, vie courante seule (charges fixes exclues) ;
            // sans cycle de paye, toutes les dépenses du mois
            const withPayCycle = !!stats.next_pay_date;
            const spent = withPayCycle ? cycleSpentVarExpenses : cycleSpentExpenses;
            const effectiveDays = Math.max(1, elapsedDays);
            dailySpent = spent / effectiveDays;
            if (withPayCycle) {
                const cleanDaily = this._cachedMonthlyAverages?.dailyVarClean ?? 0;
                dailyRef = cleanDaily > 0
                    ? cleanDaily
                    : (totalCycleExpenses / Math.max(1, totalCycleDays));
            } else {
                const avgDailyExp = (this._cachedMonthlyAverages?.dailyFixed || 0) + (this._cachedMonthlyAverages?.dailyVar || 0);
                dailyRef = avgDailyExp > 0 ? avgDailyExp : (totalCycleExpenses / Math.max(1, totalCycleDays));
            }
            // Sans dépense ni historique il n'y a pas de moyenne : aucune n'est inventée
            cadenceRatio = elapsedDays === 0 || dailyRef <= 0 ? 0.0 : dailySpent / dailyRef;
            if (cadenceRatio > 0) {
                const theta = dailySpent <= dailyRef
                    ? (dailySpent / dailyRef) * 90
                    : 90 + Math.min(1, (dailySpent - dailyRef) / dailyRef) * 90;
                needleAngle = Math.max(-90, Math.min(90, theta - 90));
            } else {
                needleAngle = -90;
            }

            // Moins de 3 jours ou aucune dépense : pas de verdict tiré de quasiment aucune donnée
            const CADENCE_MIN_DAYS = 3;
            const diffPercent = Math.round(Math.abs(cadenceRatio - 1.0) * 100);
            if (elapsedDays < CADENCE_MIN_DAYS || spent === 0 || dailyRef <= 0) {
                cadenceColorClass = 'cadence-blue';
                cadenceStatusClass = 'status-blue';
                cadenceStatusText = t('cockpit_cadence_warming', 'Pas encore assez de recul');
                cadenceSubText = spent === 0
                    ? t('cockpit_cadence_sub_no_spend', 'Aucune dépense courante depuis le début du cycle')
                    : tp('cockpit_cadence_sub_warming', { days: CADENCE_MIN_DAYS }, `Verdict à partir du jour ${CADENCE_MIN_DAYS} du cycle`);
            } else if (cadenceRatio <= 0.90) {
                cadenceColorClass = 'cadence-green';
                cadenceStatusClass = 'status-green';
                cadenceStatusText = t('cockpit_cadence_steady', 'Rythme maîtrisé');
                cadenceSubText = tp('cockpit_cadence_sub_under', { diff: diffPercent }, `-${diffPercent}% sous la moyenne`);
            } else if (cadenceRatio <= 1.10) {
                cadenceColorClass = 'cadence-blue';
                cadenceStatusClass = 'status-blue';
                cadenceStatusText = t('cockpit_cadence_on_track', 'Dans les clous');
                cadenceSubText = t('cockpit_cadence_sub_aligned', 'Dépenses alignées sur le cycle');
            } else if (cadenceRatio <= 1.30) {
                cadenceColorClass = 'cadence-orange';
                cadenceStatusClass = 'status-orange';
                cadenceStatusText = t('cockpit_cadence_moderate', 'Cadence soutenue');
                cadenceSubText = tp('cockpit_cadence_sub_over', { diff: diffPercent }, `+${diffPercent}% au-dessus du rythme`);
            } else {
                cadenceColorClass = 'cadence-red';
                cadenceStatusClass = 'status-red';
                cadenceStatusText = t('cockpit_cadence_high', 'Surconsommation');
                cadenceSubText = tp('cockpit_cadence_sub_over', { diff: diffPercent }, `+${diffPercent}% au-dessus du rythme`);
            }

            // Historique court : une moyenne tirée de quelques semaines ne permet pas de juger. L'écart reste affiché,
            // sans couleur d'alerte ni de félicitation.
            const cadenceTip = this._provisionalTip(stats);
            if (cadenceTip && elapsedDays >= CADENCE_MIN_DAYS && spent !== 0 && dailyRef > 0) {
                cadenceColorClass = 'cadence-blue';
                cadenceStatusClass = 'status-blue';
                cadenceStatusText = t('cockpit_cadence_provisional');
                cadenceProvisional={title:cadenceTip,text:`⏳ ${t('cockpit_cadence_provisional_note')}`};
            }

            cadenceDetailText = dailyRef > 0 ? tp('cockpit_cadence_avg_ref', { avg: formatCurrency(dailyRef) }, `(Moyenne : ${formatCurrency(dailyRef)}/j)`) : '';
            cadenceCycleText = withPayCycle
                ? tp('cockpit_cadence_sub_cycle', { current: elapsedDays, total: totalCycleDays, totalSpent: formatCurrency(spent) }, `${formatCurrency(spent)} vie courante au j. ${elapsedDays}/${totalCycleDays}`)
                : `📅 ${cycleDetailText} (${cycleDayLabel})`;
            cadenceTooltip = dailyRef <= 0 ? cadenceSubText : tp('cockpit_cadence_gauge_tooltip_analog', { dailySpent: formatCurrency(dailySpent), dailyRef: formatCurrency(dailyRef), status: cadenceStatusText, days: elapsedDays, s: elapsedDays > 1 ? 's' : '', totalSpent: formatCurrency(spent) }, `Cadence journalière : ${formatCurrency(dailySpent)}/j (Moyenne propre : ${formatCurrency(dailyRef)}/j — ${cadenceStatusText}). Dépenses courantes : ${formatCurrency(spent)} sur ${elapsedDays} jours.`);

            if (cadenceProvisional) cadenceTooltip = `${cadenceTooltip} ${this._provisionalTip(stats)}`;

            cadenceCenterAmount = formatCurrency(dailySpent);
            cadenceCenterSub = cadenceDetailText;
        }

        // Grand Reste à vivre : le montant par jour calculé par le serveur (le même que « Le point » et l'assistant),
        // absent quand il n'y a plus de reste à vivre
        let ravUntil:string|undefined;
        const ravPerDay = Number(stats.rest_to_live_per_day || 0);
        if (!isOrgMode && stats.next_pay_date && ravPerDay > 0) {
            const payISO = String(stats.next_pay_date).slice(0, 10);
            const payDay = new Date(`${payISO}T12:00:00`).toLocaleDateString(window.i18n?.lang === 'en' ? 'en-GB' : 'fr-FR', { day: 'numeric', month: 'short' });
            // Arrondi à l'unité, comme la phrase du point
            const perDay = formatCurrency(Math.round(ravPerDay)).replace(/[.,]00(?=\D*$)/, '');
            // Paie attendue aujourd'hui ou déjà passée : plus de « jusqu'à » ni de montant par jour (il n'y a plus de jour à couvrir)
            ravUntil = payISO > todayISO
                ? tp('sx_rav_until_pay', { date: payDay, perDay }, `jusqu'à la paie du ${payDay}, soit ${perDay} par jour`)
                : tp('sx_rav_pay_expected', { date: payDay }, `paie attendue le ${payDay}`);
        }
        const expensesScope = !isOrgMode && remainingToDebit > 0 && totalCycleExpenses > 0
            ? tp('sx_of_planned', { total: formatCurrency(totalCycleExpenses) }, `sur ${formatCurrency(totalCycleExpenses)} prévus`) : undefined;

        // « Dernier chiffre vu » : un identifiant par montant, compte affiché et cycle compris (un nouveau cycle repart sans écart)
        const seenScope = (isOrgMode ? 'org:' : '') + (accIdStr ?? 'all') + ':' + cycleStartISO;
        mountGaugeCards(gaugesContainer,{
            rav:{color:ravColorClass,label:ravLabel,tooltip:gaugeTooltip,percent:ravPercent,amount:formatCurrency(ravAmount),
                negative:ravAmount<0,detail:ravDetailText,privateDetail:ravRef>0,planned:showPlannedArc?plannedPercent:null,
                withIncome:t('cockpit_rav_with_income', 'avec rentrées'),
                variant:plannedVariant,plannedTitle:plannedTooltip,note:plannedSub,provisional:ravProvisional,links,
                until:ravUntil,day:cycleDayLabel,figure:{id:'cockpit:rav:'+seenScope,value:ravAmount}},
            expenses:{color:expensesColorClass,label:expensesLabel,tooltip:expensesTooltip,percent:expensesPercent,
                amount:formatCurrency(expensesAmount),detail:expensesDetailText,sub:expensesSubText,scope:expensesScope,privateDetail:remainingToDebit>0,
                planned:showComingArc?expensesComingPercent:null,variant:'planned-purple',plannedTitle:expensesTooltip,note:expensesComingSub,
                figure:{id:'cockpit:expenses:'+seenScope,value:expensesAmount}},
            cadence:{color:cadenceColorClass,label:cadenceLabel,tooltip:cadenceTooltip,angle:needleAngle,labels:analogLabels,
                amount:cadenceCenterAmount,unit:isOrgMode?(monthlyBurn>0?t('cockpit_org_runway_unit','\u00a0mois'):''):perDay(),center:cadenceCenterSub,
                status:cadenceStatusText,statusClass:cadenceStatusClass,detail:cadenceSubText,
                cycle:cadenceCycleText,privateCycle:!isOrgMode && !!stats.next_pay_date,provisional:cadenceProvisional},
            open:key=>this.showCockpitTileInfo(key),installments:group=>this.openOverdueEcheances(group),
        });

        // ── Build Cards HTML ──
        // Card 1: Projection Fin de Cycle / Fin de Mois
        // Le chiffre de la tuile : le solde prévu la veille de la paie (fin de mois sans paie), dépenses courantes
        // comprises, sur le compte affiché ; le même que Le point, que la courbe à son enregistrement et que le repère
        // de rythme. En mode personnel son détail vient du serveur avec lui et s'additionne à ce chiffre.
        const proj = this._calculateProjection(stats);
        const cycle = this._forecastAccountKey === this._simAccountKey() ? this._forecastSummary?.cycle_forecast : undefined;
        const simEnd = cycle?.end_of_cycle_balance;
        const cycleDetail = cycle?.detail || null;
        const projReady = typeof simEnd === 'number';
        const projAmount = projReady ? simEnd : 0;
        const provisionalTip = this._provisionalTip(stats);
        this._renderHealthBadge(stats, projReady && projAmount < 0);
        const projColorClass = !projReady ? 'text-main' : (projAmount < 0 ? 'text-red' : (provisionalTip ? 'text-main' : 'text-green'));
        const projTitle = proj.titleText || (proj.hasPayCycle ? t('cockpit_projection_cycle_title', 'Fin de cycle') : t('cockpit_projection_title', 'Projection'));
        // La date annoncée est celle du calcul : la veille de la paie, sinon le dernier jour compté (paie en retard,
        // période ramenée au mois)
        const cycleEnd = cycleDetail ? new Date(`${cycleDetail.end_date}T12:00:00`) : null;
        const afterEnd = cycleEnd ? new Date(cycleEnd.getFullYear(), cycleEnd.getMonth(), cycleEnd.getDate() + 1) : null;
        const dayAfterEnd = afterEnd ? `${afterEnd.getFullYear()}-${String(afterEnd.getMonth() + 1).padStart(2, '0')}-${String(afterEnd.getDate()).padStart(2, '0')}` : '';
        const endsBeforePay = !cycleEnd || dayAfterEnd === String(stats.next_pay_date || '').slice(0, 10);
        const endMonth = cycleEnd ? cycleEnd.toLocaleDateString(window.i18n?.lang === 'en' ? 'en-US' : 'fr-FR', { month: 'long' }) : proj.monthName;
        const endDay = cycleEnd ? cycleEnd.getDate() : proj.dayNum;
        const projDate = endsBeforePay
            ? (window.i18n?.lang === 'en' ? `${proj.monthName} ${proj.dayNum}` : `${proj.dayNum} ${proj.monthName}`)
            : (window.i18n?.lang === 'en' ? `${endMonth} ${endDay}` : `${endDay} ${endMonth}`);
        const projSubText = proj.hasPayCycle && endsBeforePay
            ? tp('cockpit_projection_sim_sub_cycle', { date: projDate }, `Veille de la paie du ${projDate}`)
            : tp('cockpit_projection_sim_sub_month', { date: projDate }, `Au ${projDate}`);
        const projValue = projReady ? formatCurrency(projAmount) : '…';

        let candidateSum = 0;
        if (onMainScope && stats.anticipated_recurrences && Array.isArray(stats.anticipated_recurrences)) {
            candidateSum = stats.anticipated_recurrences.reduce((sum, cand) => sum + (Math.abs(parseFloat(String(cand.amount))) || 0), 0);
        }
        candidateSum = Math.round(candidateSum * 100) / 100;


        let projectionBadge:CardBadge|undefined;
        if (overdraft) {
            if (overdraft.covered_by_income) {
                projectionBadge={className:'badge-warning',label:t('cockpit_vigilance_badge', '⏳ Vigilance'),title:t('cockpit_vigilance_tooltip', 'Tension de trésorerie temporaire absorbée par les rentrées prévues')};
            } else {
                projectionBadge={className:'badge-danger',label:t('cockpit_overdraft_badge', '⚠️ Risque'),title:t('cockpit_overdraft_tooltip', 'Risque de découvert sans rentrées supplémentaires')};
            }
        } else if (provisionalTip) {
            projectionBadge={className:'badge-warning',label:t('cockpit_provisional_badge'),title:provisionalTip};
        }

        // Cache tile information for mobile / click info sheets
        const netProjAmount = Math.round((proj.projectedEnd - candidateSum) * 100) / 100;
        // Mode organisation : la fin de mois du simulateur, détaillée par ses propres montants (les dépenses courantes
        // sont le reste, pour que la somme tombe juste)
        const orgStart = cycle?.initial_balance;
        const orgMonthRows = isOrgMode && projReady && typeof orgStart === 'number' ? (() => {
            const income = cycle?.projected_income || 0, fixed = cycle?.fixed_charges || 0;
            const current = Math.round((orgStart + income - fixed - projAmount) * 100) / 100;
            return [
                { label: t('cockpit_sheet_balance_reconciled', 'Solde actuel pointé'), value: formatCurrency(orgStart) },
                { label: t('cockpit_sheet_income_upcoming', 'Recettes à venir'), value: `+${formatCurrency(income)}`, valueClass: 'text-green' },
                ...(fixed >= 0.005 ? [
                    { label: t('cockpit_org_projection_fixed_row', 'Charges de structure à venir'), value: `-${formatCurrency(fixed)}`, valueClass: 'text-red' }
                ] : []),
                { label: t('cockpit_org_projection_current_row', 'Dépenses courantes, prévues et estimées'),
                  value: `${current < 0 ? '+' : '-'}${formatCurrency(Math.abs(current))}`, valueClass: current < 0 ? 'text-green' : 'text-red' },
                { label: t('cockpit_org_projection_total_row', 'Solde prévu en fin de mois'), value: projValue, valueClass: projColorClass }
            ];
        })() : null;

        // Détection conformité & pièces jointes / remises de chèques pour mode organisation
        const enableAttach = window.app?.config?.enable_attachments === 'true';
        const enableSlips = window.app?.config?.enable_check_slips === 'true';
        // Rien à contrôler quand les deux options sont désactivées : la tuile ne dit pas « à jour » pour autant
        const auditEnabled = enableAttach || enableSlips;
        const {missing: missingAttachmentsCount, slips: pendingCheckSlipsCount} =
            auditCounts(this._transactions || [], accIdStr, {attachments: enableAttach, slips: enableSlips});
        const slipsText = tp('cockpit_org_audit_pending_slips', { count: pendingCheckSlipsCount, s: pendingCheckSlipsCount > 1 ? 's' : '' }, `${pendingCheckSlipsCount} remises en attente`);

        const auditCardTitle = t('cockpit_org_audit_title', 'Conformité & Audit');
        let auditBadge:CardBadge|undefined;
        const auditValue = missingAttachmentsCount > 0 ? String(missingAttachmentsCount) : (pendingCheckSlipsCount > 0 ? String(pendingCheckSlipsCount) : (auditEnabled ? '0' : '—'));
        let auditSubText = '';

        if (missingAttachmentsCount > 0) {
            auditBadge={className:'badge-warning',label:`⚠️ ${tp('cockpit_org_audit_missing_docs_short', { count: missingAttachmentsCount }, tp('cockpit_sheet_audit_missing_value', { count: missingAttachmentsCount }, `${missingAttachmentsCount} sans justificatif`))}`};
            auditSubText = tp('cockpit_org_audit_missing_docs', { count: missingAttachmentsCount, s: missingAttachmentsCount > 1 ? 's' : '' }, `${missingAttachmentsCount} justificatif${missingAttachmentsCount > 1 ? 's' : ''} manquant${missingAttachmentsCount > 1 ? 's' : ''}`);
        } else if (pendingCheckSlipsCount > 0) {
            auditBadge={className:'badge-info',label:`📋 ${tp('cockpit_org_audit_pending_slips', { count: pendingCheckSlipsCount, s: pendingCheckSlipsCount > 1 ? 's' : '' }, `${pendingCheckSlipsCount} chèques`)}`};
            auditSubText = slipsText;
        } else if (!auditEnabled) {
            auditSubText = t('cockpit_org_audit_disabled', 'Pièces jointes et remises de chèques désactivées');
        } else {
            auditBadge={className:'badge-success',label:`✨ ${t('cockpit_org_audit_ok', 'Comptabilité à jour')}`};
            auditSubText = t('cockpit_org_audit_ok', 'Comptabilité à jour');
        }

        const auditTooltip = tp('cockpit_org_audit_tooltip', {
            missing: missingAttachmentsCount,
            slips: pendingCheckSlipsCount
        }, `Audit comptable : ${missingAttachmentsCount} opération(s) sans justificatif attaché, ${pendingCheckSlipsCount} bordereau(x) de chèques en attente.`);

        if (isOrgMode) {
            this._cachedCockpitTileData = {
                rav: {
                    icon: '🏦',
                    title: t('cockpit_org_sheet_treasury_title', 'Trésorerie Nette & Capacité d\'Engagement'),
                    value: formatCurrency(orgAvailableTreasury),
                    valueClass: orgAvailableTreasury < 0 ? 'text-red' : 'text-green',
                    badge: `${ravPercent}%`,
                    badgeClass: ravColorClass,
                    subtitle: ravDetailText,
                    rows: [
                        { label: t('cockpit_org_sheet_treasury_gross', 'Trésorerie brute consolidée'), value: formatCurrency(orgGrossBalance) },
                        { label: t('cockpit_org_sheet_treasury_engaged', 'Engagements & Dépenses à décaisser'), value: `-${formatCurrency(orgEngagedExpenses)}`, valueClass: 'text-red' },
                        ...(orgPlannedIncome > 0 ? [
                            { label: t('cockpit_org_sheet_treasury_expected', 'Subventions & Recettes attendues'), value: `+${formatCurrency(orgPlannedIncome)}`, valueClass: 'text-green' },
                            { label: t('cockpit_sheet_treasury_with_income', 'Trésorerie disponible avec rentrées'), value: formatCurrency(orgAvailableWithIncome), valueClass: 'text-green' }
                        ] : []),
                        { label: t('cockpit_sheet_treasury_net_now', 'Trésorerie nette disponible immédiate'), value: formatCurrency(orgAvailableTreasury), valueClass: orgAvailableTreasury < 0 ? 'text-red' : 'text-green' }
                    ],
                    text: gaugeTooltip
                },
                expenses: {
                    icon: '📊',
                    title: orgBudgetTarget > 0 ? t('cockpit_org_sheet_budget_title', 'Exécution budgétaire') : expensesLabel,
                    value: formatCurrency(expensesAmount),
                    valueClass: 'text-main',
                    badge: `${orgBudgetTarget > 0 ? orgBudgetPercent : expensesPercent}%`,
                    badgeClass: expensesColorClass,
                    subtitle: expensesDetailText,
                    rows: orgBudgetTarget > 0 ? [
                        { label: t('cockpit_org_sheet_budget_consumed', 'Dépenses imputées à date'), value: formatCurrency(orgBudgetSpent) },
                        { label: t('cockpit_org_sheet_budget_total', 'Budget total voté / alloué'), value: formatCurrency(orgBudgetTarget) },
                        orgBudgetOver > 0
                            ? { label: t('cockpit_org_sheet_budget_over', 'Dépassement du budget'), value: `-${formatCurrency(orgBudgetOver)}`, valueClass: 'text-red' }
                            : { label: t('cockpit_org_sheet_budget_remaining', 'Solde budgétaire disponible'), value: formatCurrency(Math.max(0, orgBudgetTarget - orgBudgetSpent)), valueClass: 'text-green' },
                        { label: t('cockpit_sheet_days_left_month', 'Jours restants dans le mois'), value: tp('cockpit_sheet_days_value', { days: remainingDays }, `${remainingDays} j`) }
                    ] : [
                        { label: t('cockpit_sheet_paid_out', 'Dépenses décaissées (débitées)'), value: formatCurrency(cycleReconciledExpenses) },
                        ...(cycleComingExpenses > 0 ? [
                            { label: t('cockpit_sheet_committed_upcoming', 'Opérations engagées à venir'), value: `+${formatCurrency(cycleComingExpenses)}`, valueClass: 'text-purple' },
                            { label: t('cockpit_sheet_total_committed', 'Total engagé'), value: formatCurrency(cycleReconciledExpenses + cycleComingExpenses) }
                        ] : []),
                        { label: t('cockpit_sheet_planned_left', 'Dépenses prévues restantes'), value: formatCurrency(cyclePlannedExpenses) },
                        { label: t('cockpit_sheet_total_planned_period', 'Total prévu sur la période'), value: formatCurrency(totalCycleExpenses) }
                    ],
                    text: expensesTooltip
                },
                cadence: {
                    icon: '🛡️',
                    title: t('cockpit_org_sheet_runway_title', 'Réserve Opérationnelle & Autonomie'),
                    value: monthlyBurn > 0 ? tp('cockpit_sheet_months_value', { months: runwayMonthsStr }, `${runwayMonthsStr} mois`) : '—',
                    valueClass: 'text-main',
                    badge: cadenceStatusText,
                    badgeClass: cadenceStatusClass,
                    subtitle: [cadenceSubText, cadenceCenterSub].filter(Boolean).join(' • '),
                    rows: [
                        { label: t('cockpit_sheet_reserve_status', 'Statut de la réserve'), value: cadenceStatusText },
                        ...(monthlyBurn > 0 ? [
                            { label: t('cockpit_org_sheet_runway_months', 'Mois de fonctionnement couverts'), value: tp('cockpit_sheet_months_value', { months: runwayMonthsStr }, `${runwayMonthsStr} mois`) },
                            { label: t('cockpit_org_sheet_runway_burn', 'Charges mensuelles moyennes'), value: `${formatCurrency(monthlyBurn)}${t('cockpit_org_per_month', '/mois')}` }
                        ] : []),
                        { label: t('cockpit_sheet_treasury_net', 'Trésorerie nette disponible'), value: formatCurrency(orgAvailableTreasury) },
                        { label: t('cockpit_org_sheet_runway_recom', 'Recommandation (3 à 6 mois)'), value: t('cockpit_sheet_runway_recom_value', '3 - 6 mois') }
                    ],
                    text: cadenceTooltip
                },
                audit: {
                    icon: '🧾',
                    title: t('cockpit_org_sheet_audit_title', 'Audit Comptable & Pièces Justificatives'),
                    value: missingAttachmentsCount > 0 ? tp('cockpit_sheet_audit_missing_value', { count: missingAttachmentsCount }, `${missingAttachmentsCount} sans justificatif`)
                        : (pendingCheckSlipsCount > 0 ? slipsText : (auditEnabled ? t('cockpit_org_audit_ok', 'Comptabilité à jour') : '—')),
                    valueClass: missingAttachmentsCount > 0 ? 'text-orange' : (pendingCheckSlipsCount > 0 || !auditEnabled ? 'text-main' : 'text-green'),
                    // Des remises en attente ne sont pas « conformes », et rien n'est contrôlé quand tout est désactivé
                    badge: missingAttachmentsCount > 0 ? '⚠️ ' + t('cockpit_sheet_audit_check', 'À vérifier')
                        : (pendingCheckSlipsCount > 0 ? '📋 ' + t('cockpit_sheet_audit_pending_badge', 'En attente')
                            : (auditEnabled ? '✨ ' + t('cockpit_sheet_audit_ok_badge', 'Conforme') : t('cockpit_sheet_audit_off_badge', 'Désactivé'))),
                    badgeClass: missingAttachmentsCount > 0 ? 'badge-warning' : (pendingCheckSlipsCount > 0 ? 'badge-info' : (auditEnabled ? 'badge-success' : 'badge-secondary')),
                    subtitle: auditSubText,
                    rows: [
                        ...(enableAttach ? [{ label: t('cockpit_org_sheet_audit_missing', 'Opérations sans pièce jointe'), value: `${missingAttachmentsCount}`, valueClass: missingAttachmentsCount > 0 ? 'text-red' : 'text-green' }] : []),
                        ...(enableSlips ? [{ label: t('cockpit_org_sheet_audit_slips', 'Bordereaux de chèques non encaissés'), value: `${pendingCheckSlipsCount}` }] : [])
                    ],
                    text: auditTooltip + '\n\n' + t('cockpit_org_sheet_audit_tip', '💡 Rattacher les factures acquittées et les justificatifs facilite le bilan et le contrôle des comptes.'),
                    actionBtnText: t('cockpit_org_sheet_audit_click_action', 'Ouvrir l\'Historique'),
                    onActionClick: () => {
                        if (window.AllOperationsView) window.AllOperationsView.pendingFilter = {
                            backToView: 'overview'
                        };
                        window.app.loadView('all_operations');
                    }
                },
                projection: {
                    icon: '🔮',
                    title: projTitle,
                    value: projValue,
                    valueClass: projColorClass,
                    badge: overdraft ? (overdraft.covered_by_income ? `⏳ ${t('cockpit_vigilance_badge', 'Vigilance')}` : `⚠️ ${t('cockpit_overdraft_badge', 'Risque')}`) : (projAmount < 0 ? `⚠️ ${t('cockpit_sheet_badge_deficit', 'Déficit')}` : (provisionalTip ? t('cockpit_provisional_badge') : `✨ ${t('cockpit_sheet_badge_positive', 'Positif')}`)),
                    badgeClass: overdraft ? (overdraft.covered_by_income ? 'badge-warning' : 'badge-danger') : (projAmount < 0 ? 'badge-danger' : (provisionalTip ? 'badge-warning' : 'badge-success')),
                    subtitle: projSubText,
                    // Du solde du jour au chiffre de la tuile, avec les montants de la projection du serveur : la dernière
                    // ligne est la somme des autres. Sans elle (pas encore arrivée) : les opérations prévues seules.
                    rows: orgMonthRows || [
                        { label: t('cockpit_projection_sim_row', 'Prévision, dépenses courantes estimées comprises'), value: projValue, valueClass: projColorClass },
                        { label: t('cockpit_sheet_balance_reconciled', 'Solde actuel pointé'), value: formatCurrency(proj.baseBalance) },
                        { label: t('cockpit_sheet_income_upcoming', 'Recettes à venir'), value: `+${formatCurrency(proj.incomingSum)}`, valueClass: 'text-green' },
                        { label: t('cockpit_sheet_expenses_upcoming', 'Dépenses à venir'), value: `-${formatCurrency(proj.outgoingSum)}`, valueClass: 'text-red' },
                        { label: t('cockpit_projection_ops_row', 'Solde avec les opérations prévues seules'), value: formatCurrency(proj.projectedEnd) },
                        ...(candidateSum > 0 ? [
                            { label: t('cockpit_sheet_recurring_expected', 'Charges récurrentes anticipées'), value: `-${formatCurrency(candidateSum)}` },
                            { label: t('cockpit_sheet_net_after_recurring', 'Net prévisionnel après récurrences'), value: formatCurrency(netProjAmount), valueClass: 'text-main' }
                        ] : [])
                    ],
                    text: (orgMonthRows ? t('cockpit_org_projection_detail_text') : proj.tooltipText) + (overdraft && overdraft.covered_by_income ? `\n\n${window.i18n.tp('overview_projection_dip_note', { amount: formatCurrency(overdraft.projected_balance), date: window.formatDate(overdraft.date), income: formatCurrency(overdraft.planned_income_before_risk || overdraft.planned_income_total || 0) })}` : '')
                        + (provisionalTip ? `\n\n${provisionalTip}` : '')
                }
            };
        } else {
            // Mode Personnel
            this._cachedCockpitTileData = {
                rav: {
                    icon: '💰',
                    title: ravLabel,
                    value: formatCurrency(ravAmount),
                    valueClass: ravAmount < 0 ? 'text-red' : 'text-green',
                    badge: (orgPlannedIncome > 0) ? `${ravPercent}% (${plannedPercent}% ${t('cockpit_rav_with_income', 'avec rentrées')})` : `${ravPercent}%`,
                    badgeClass: ravColorClass,
                    subtitle: ravDetailText,
                    rows: [
                        { label: t('cockpit_sheet_rav_gross', 'Reste à vivre brut actuel'), value: formatCurrency(ravAmount) },
                        ...((orgPlannedIncome > 0) ? [
                            { label: t('cockpit_sheet_income_planned_unreconciled', 'Rentrées prévues non pointées'), value: `+${formatCurrency(orgPlannedIncome)}`, valueClass: 'text-green' },
                            { label: t('cockpit_sheet_rav_with_income', 'Reste à vivre avec rentrées'), value: formatCurrency(ravAmount + orgPlannedIncome), valueClass: 'text-green' }
                        ] : []),
                        { label: t('cockpit_sheet_cycle_initial', 'Enveloppe initiale du cycle'), value: formatCurrency(ravRef) },
                        { label: t('cockpit_sheet_everyday_spent', 'Dépenses courantes consommées'), value: formatCurrency(ravConsumed) }
                    ],
                    text: gaugeTooltip
                },
                expenses: {
                    icon: '💳',
                    title: t('cockpit_expenses_reconciled_label', 'Dépenses pointées'),
                    value: formatCurrency(cycleReconciledExpenses),
                    valueClass: 'text-main',
                    badge: cycleComingExpenses > 0 ? `${expensesPercent}% (${expensesComingPercent}% engagés)` : `${expensesPercent}%`,
                    badgeClass: expensesColorClass,
                    subtitle: expensesDetailText,
                    rows: [
                        { label: t('cockpit_sheet_reconciled_debited', 'Dépenses pointées (débitées)'), value: formatCurrency(cycleReconciledExpenses) },
                        ...(cycleComingExpenses > 0 ? [
                            { label: t('cockpit_expenses_coming_tile_row', 'Opérations à venir annoncées'), value: `+${formatCurrency(cycleComingExpenses)}`, valueClass: 'text-purple' },
                            { label: t('cockpit_sheet_total_committed_detail', 'Total engagé (pointé + à venir)'), value: formatCurrency(engagedExpenses), valueClass: 'text-main' }
                        ] : []),
                        { label: t('cockpit_sheet_planned_left_unannounced', 'Dépenses prévues restantes non annoncées'), value: formatCurrency(cyclePlannedExpenses) },
                        { label: t('cockpit_sheet_total_planned_cycle', 'Total prévu sur le cycle'), value: formatCurrency(totalCycleExpenses) },
                        { label: t('cockpit_sheet_days_left_cycle', 'Jours restants dans le cycle'), value: tp('cockpit_sheet_days_value', { days: remainingDays }, `${remainingDays} j`) }
                    ],
                    text: expensesTooltip
                },
                cadence: {
                    icon: '⏱️',
                    title: t('cockpit_cadence_label', 'Cadence'),
                    value: `${formatCurrency(dailySpent)}${perDay()}`,
                    valueClass: 'text-main',
                    badge: cadenceStatusText,
                    badgeClass: cadenceStatusClass,
                    subtitle: [cadenceSubText, cadenceDetailText].filter(Boolean).join(' • '),
                    rows: [
                        { label: t('cockpit_sheet_pace_status', 'Statut du rythme'), value: cadenceStatusText },
                        { label: t('cockpit_sheet_daily_spent', 'Dépenses journalières constatées'), value: `${formatCurrency(dailySpent)}${perDay()}` },
                        { label: t('cockpit_sheet_daily_ref', 'Moyenne propre de référence'), value: dailyRef > 0 ? `${formatCurrency(dailyRef)}${perDay()}` : '—' },
                        { label: t('cockpit_sheet_everyday_cumulated', 'Dépenses courantes cumulées'), value: formatCurrency(stats.next_pay_date ? cycleSpentVarExpenses : cycleSpentExpenses) },
                        { label: t('cockpit_sheet_cycle_progress', 'Avancement du cycle'), value: tp('cockpit_sheet_cycle_progress_value', { current: elapsedDays, total: totalCycleDays }, `${elapsedDays} / ${totalCycleDays} jours`) }
                    ],
                    text: cadenceTooltip
                },
                projection: {
                    icon: '🔮',
                    title: projTitle,
                    value: projValue,
                    valueClass: projColorClass,
                    badge: overdraft ? (overdraft.covered_by_income ? `⏳ ${t('cockpit_vigilance_badge', 'Vigilance')}` : `⚠️ ${t('cockpit_overdraft_badge', 'Risque')}`) : (projAmount < 0 ? `⚠️ ${t('cockpit_sheet_badge_deficit', 'Déficit')}` : (provisionalTip ? t('cockpit_provisional_badge') : `✨ ${t('cockpit_sheet_badge_positive', 'Positif')}`)),
                    badgeClass: overdraft ? (overdraft.covered_by_income ? 'badge-warning' : 'badge-danger') : (projAmount < 0 ? 'badge-danger' : (provisionalTip ? 'badge-warning' : 'badge-success')),
                    subtitle: projSubText,
                    // Du solde pointé au chiffre annoncé : chaque ligne est dans le calcul, la dernière est leur somme
                    rows: cycleDetail ? [
                        { label: t('cockpit_sheet_balance_reconciled', 'Solde actuel pointé'), value: formatCurrency(cycleDetail.pointed_balance) },
                        { label: t('cockpit_sheet_income_upcoming', 'Recettes à venir'), detail: t('cockpit_projection_dated_detail', 'Planifiées et récurrentes, à leur date'),
                          value: `+${formatCurrency(cycleDetail.planned_income)}`, valueClass: 'text-green' },
                        { label: t('cockpit_sheet_expenses_upcoming', 'Dépenses à venir'), detail: t('cockpit_projection_dated_detail', 'Planifiées et récurrentes, à leur date'),
                          value: `-${formatCurrency(cycleDetail.planned_expenses)}`, valueClass: 'text-red' },
                        ...(cycleDetail.recurrences_due > 0 ? [
                            { label: t('cockpit_projection_recurrences_row', 'Récurrences à venir, pas encore inscrites'), value: `-${formatCurrency(cycleDetail.recurrences_due)}`, valueClass: 'text-red' }
                        ] : []),
                        ...(cycleDetail.usual_net ? [
                            // Le rythme par jour, puis ce qu'il donne sur les jours restants : c'est ce total qui entre dans le calcul
                            { label: t(cycleDetail.usual_net > 0 ? 'cockpit_projection_usual_row_income' : 'cockpit_projection_usual_row', 'Rythme de dépenses habituel :'),
                              amount: cycleDetail.days_left > 0 ? tp('cockpit_projection_usual_rate', { amount: formatCurrency(Math.abs(cycleDetail.usual_net) / cycleDetail.days_left) }) : undefined,
                              detail: tp('cockpit_projection_usual_detail', { days: cycleDetail.days_left }, `Total estimé d'ici la fin de la période (${cycleDetail.days_left} j)`),
                              value: `${cycleDetail.usual_net > 0 ? '+' : ''}${formatCurrency(cycleDetail.usual_net)}`, valueClass: cycleDetail.usual_net > 0 ? 'text-green' : 'text-red' }
                        ] : []),
                        { label: t('cockpit_projection_total_row', 'Solde prévu en fin de période'), value: projValue, valueClass: projColorClass }
                    ] : [
                        // Prévision du serveur pas arrivée (ou serveur d'une version précédente) : les opérations prévues seules
                        { label: t('cockpit_sheet_balance_reconciled', 'Solde actuel pointé'), value: formatCurrency(proj.baseBalance) },
                        { label: t('cockpit_sheet_income_upcoming', 'Recettes à venir'), value: `+${formatCurrency(proj.incomingSum)}`, valueClass: 'text-green' },
                        { label: t('cockpit_sheet_expenses_upcoming', 'Dépenses à venir'), value: `-${formatCurrency(proj.outgoingSum)}`, valueClass: 'text-red' },
                        { label: t('cockpit_projection_ops_row', 'Solde avec les opérations prévues seules'), value: formatCurrency(proj.projectedEnd) }
                    ],
                    text: (cycleDetail ? t('cockpit_projection_detail_text') : proj.tooltipText) + (overdraft && overdraft.covered_by_income ? `\n\n${window.i18n.tp('overview_projection_dip_note', { amount: formatCurrency(overdraft.projected_balance), date: window.formatDate(overdraft.date), income: formatCurrency(overdraft.planned_income_before_risk || overdraft.planned_income_total || 0) })}` : '')
                        + (provisionalTip ? `\n\n${provisionalTip}` : '')
                }
            };
        }

        this._cockpitGaugeContext = {
            totalCycleExpenses,
            ravRef,
            ravAmount,
            dailyRef,
            dailySpent,
            cycleReconciledVarExpenses,
            cycleReconciledExpenses,
            cycleComingExpenses,
            cyclePlannedExpenses,
            cycleStartISO,
            cycleEndISO,
            isOrgMode,
            orgGrossBalance: typeof orgGrossBalance !== 'undefined' ? orgGrossBalance : 0,
            orgAvailableTreasury: typeof orgAvailableTreasury !== 'undefined' ? orgAvailableTreasury : 0,
            orgBudgetTarget: typeof orgBudgetTarget !== 'undefined' ? orgBudgetTarget : 0,
            // Aucune enveloppe mensuelle dans le budget engagé : il se lit sur l'exercice (courbe et plafond de la fiche)
            orgBudgetYearScope: isOrgMode && orgBudgetTarget > 0 && !((stats.budget_summary?.monthly?.target || 0) > 0) ? 1 : 0,
            orgBudgetSpent: typeof orgBudgetSpent !== 'undefined' ? orgBudgetSpent : 0
        };

        // Card 3: Operations to reconcile
        const unreconciledCount = this._getCockpitUnreconciledCount();

        // L'infobulle explique le chiffre de la tuile. L'ancien texte annonçait un autre « solde projeté », celui des
        // opérations prévues seules
        const projTooltip = orgMonthRows ? t('cockpit_org_projection_detail_text')
            : (projReady && cycleDetail ? t('cockpit_projection_detail_text') : (projReady ? '' : proj.tooltipText));
        const projection:CompactCard={id:'projection',icon:'🔮',title:projTitle,tooltip:projTooltip,
            value:projValue,color:projColorClass,subtitle:projSubText,badge:projectionBadge,
            figure:projReady ? {id:'cockpit:projection:'+seenScope,value:projAmount} : undefined,
            open:()=>this.showCockpitTileInfo('projection')};
        const reconcile:CompactCard={id:'dashboard',icon:'📋',title:t('cockpit_reconcile_title','À rapprocher'),
            tooltip:t('nav_dashboard','Dashboard'),value:unreconciledCount,subtitle:t('cockpit_reconcile_sub','opérations en attente'),
            open:()=>window.app.loadView('dashboard')};
        const pilot={status:this._apStatus,t,open:(locked:boolean)=>{
            if(locked && typeof window.BankSyncView?.unlockVaultManually==='function') window.BankSyncView.unlockVaultManually();
            else this.showAutopilotPopover();
        }};
        let envLabels:Record<string,string>={};
        try { envLabels=JSON.parse(String(window.app?.config?.budget_sidebar_labels || '{}')) || {}; } catch { /* libellés par défaut */ }
        const envRows=budgetRows(stats as unknown as SidebarBudgetStats,envLabels,{t,money:formatCurrency,
            budget:id=>void window.app.scrollToBudget(id),section:(period,key)=>void window.app.scrollToBudgetSection(period,key)});
        const envelopes={title:t('sb_envelopes','Enveloppes'),rows:[...envRows.pinned,...envRows.totals].slice(0,4)};
        // Enveloppes dépassées : une seule ligne. Une seule enveloppe : elle est nommée et le clic la montre
        const over=(stats as unknown as SidebarBudgetStats).budget_over;
        const overText=(key:string,fallback:string)=>(t(key,fallback)).split('{name}').join(over?.name ?? '').split('{amount}').join(formatCurrency(over?.amount ?? 0));
        const overRow=over ? {count:over.count>1 ? over.count : 0,
            title:over.count>1 ? t('sx_todo_env_over_many','Enveloppes dépassées') : t('sx_todo_env_over_one','Enveloppe dépassée'),
            sub:over.count>1 ? overText('sx_todo_env_over_worst','Dont {name} : {amount} de trop') : overText('sx_todo_env_over_single','{name} : {amount} de trop'),
            open:()=>{ if(over.count>1) window.app.loadView('budgets'); else void window.app.scrollToBudget(over.id); }} : undefined;
        const todo={overdue:links,installments:(group:'late'|'skip')=>this.openOverdueEcheances(group),envelopes:overRow};
        if(isOrgMode) {
            const audit:CompactCard={id:'audit',icon:'🧾',title:auditCardTitle,tooltip:auditTooltip,value:auditValue,
                subtitle:auditSubText,badge:auditBadge,open:()=>this.showCockpitTileInfo('audit')};
            mountCompactCards(cardsContainer,{cards:[projection,audit,reconcile],pilot,todo,envelopes});
        } else {
            const account=this._selectedAccountId ? this._accountsMap[this._selectedAccountId] : null;
            const balance:CompactCard={id:'accounts',icon:'🏦',
                title:account ? t('overview_balance','Solde')+' ('+account.name+')' : t('overview_net_worth','Patrimoine net'),
                value:formatCurrency((account ? account.balance : stats.net_worth) || 0),
                figure:{id:'cockpit:balance:'+(accIdStr ?? 'all'),value:Number((account ? account.balance : stats.net_worth) || 0)},
                subtitle:account ? t('cockpit_networth_sub_account','Solde actuel du compte') : t('cockpit_networth_sub','Tous comptes et livrets'),
                open:()=>window.app.loadView('accounts')};
            mountCompactCards(cardsContainer,{cards:[balance,projection,reconcile],pilot,todo,envelopes});
        }

        this._renderCockpitForecast();

    },

    _renderCockpitForecast() {
        const tp = (key:string, params:Record<string,number|string>, fallback = '') => (window.i18n.tp ? window.i18n.tp(key, params) : null) || fallback;
        const container = document.getElementById('ovCockpitForecast');
        if (!container) return;

        // La prévision reçue pour un autre compte n'est pas affichée : attente, le temps que celle du compte choisi arrive
        const data = this._forecastAccountKey === this._simAccountKey() ? this._forecastSummary : null;
        if (!data) {
            mountForecastLoading(container, this._forecastFailedKey === this._simAccountKey());
            return;
        }

        const isOrgMode = window.app?.config?.enable_org_mode === 'true';


        const nm = data.next_month || (data.trajectory_3m?.months?.[1]) || (data.cycle_forecast) || {};
        const monthLabel = nm.month_label || t('cockpit_forecast_next_month_title', 'Mois prochain');
        // Mode personnel : la prochaine période de paie (ses dates en badge) ; mode organisation : le mois prochain
        const byPeriod = !isOrgMode && !!nm.period_start;
        const endBalLabel = byPeriod ? t('cockpit_forecast_period_end_balance', 'Solde estimé en fin de période') : t('cockpit_forecast_next_month_end_balance', 'Solde fin de mois estimé');
        const shortDay = (iso?:string) => new Date(`${iso}T12:00:00`).toLocaleDateString(window.i18n?.lang === 'en' ? 'en-GB' : 'fr-FR', { day: 'numeric', month: 'short' });
        const forecastTitleKey = byPeriod ? 'cockpit_forecast_next_period_title' : 'cockpit_forecast_next_month_title';
        const forecastTitle = byPeriod ? t('cockpit_forecast_next_period_title', 'Cap sur la prochaine période') : t('cockpit_forecast_next_month_title', 'Cap sur le mois prochain');
        const forecastBadge = byPeriod
            ? t('cockpit_forecast_period_dates', 'Du {start} au {end}').replace('{start}', shortDay(nm.period_start)).replace('{end}', shortDay(nm.period_end))
            : monthLabel;
        const incomeVal = Number(nm.projected_income ?? nm.income ?? 0);
        const fixedVal = Number(nm.fixed_charges ?? nm.fixed_expense ?? 0);
        // Montant à retrancher : signe « - » seulement s'il y a quelque chose (jamais « -0,00 € »)
        const neg = (v: number) => (v > 0 ? '-' : '') + formatCurrency(v);
        const varVal = Number(nm.variable_expenses ?? nm.variable_expense ?? nm.variable_allocated ?? 0);
        const baseVarVal = Number(nm.base_variable ?? nm.base_variable_projected ?? varVal);
        const totalExpVal = Number(nm.total_expenses ?? nm.total_expense ?? (fixedVal + varVal));
        const netVal = Number(nm.projected_net ?? nm.net_savings ?? 0);
        const startBalVal = nm.start_balance !== undefined ? Number(nm.start_balance) : null;
        const endBalVal = nm.projected_end_balance !== undefined ? Number(nm.projected_end_balance) : null;
        const optimisticEnd = nm.optimistic_end_balance !== undefined ? Number(nm.optimistic_end_balance) : null;
        const pessimisticEnd = nm.pessimistic_end_balance !== undefined ? Number(nm.pessimistic_end_balance) : null;
        const seasonalPct = Number(nm.seasonal_pct || 0);
        const seasonOff = nm.seasonality_mode === 'disabled';
        // Argent mis de côté sur la période (virements planifiés vers un autre compte à soi) : hors charges fixes,
        // la marge se lit avant lui
        const savingsVal = Number(nm.savings_transfers || 0);
        // Fiches de détail : la période quand la carte parle de période, sinon le mois projeté
        const refLabel = byPeriod ? t('cockpit_forecast_sheet_ref_period', 'Période') : t('cockpit_forecast_sheet_ref_month', 'Mois de projection');
        const refValue = byPeriod ? forecastBadge : monthLabel;
        // Nombre de jours de la période ou du mois projeté, pour la cadence journalière équivalente
        const monthMatch = /^(\d{4})-(\d{2})/.exec(String(nm.month || ''));
        const forecastDays = byPeriod && nm.period_end
            ? Math.max(1, Math.round((Date.parse(`${nm.period_end}T12:00:00`) - Date.parse(`${nm.period_start}T12:00:00`)) / 86400000) + 1)
            : (monthMatch ? new Date(Number(monthMatch[1]), Number(monthMatch[2]), 0).getDate() : 365.25 / 12);

        let seasonBadge: {kind:string; text:string};
        const seasonTooltip = seasonOff
            ? t('cockpit_forecast_seasonality_off_tooltip', 'Les dépenses variables sont une moyenne mensuelle. La saisonnalité s\'active dans le Simulateur.')
            : t('cockpit_forecast_seasonality_tooltip', 'Modèle de saisonnalité calculé à partir de vos historiques mensuels et des tendances réelles.');
        if (seasonOff) {
            seasonBadge = {kind:'neutral', text:t('cockpit_forecast_seasonality_off', 'Saisonnalité désactivée')};
        } else if (seasonalPct > 0) {
            const tagStr = t('cockpit_forecast_seasonality_tag_high', 'Saisonnalité : +{pct}%').replace('{pct}', String(seasonalPct));
            seasonBadge = {kind:'high', text:'🍂 ' + tagStr};
        } else if (seasonalPct < 0) {
            const tagStr = t('cockpit_forecast_seasonality_tag_low', 'Saisonnalité : {pct}%').replace('{pct}', String(seasonalPct));
            seasonBadge = {kind:'low', text:'🌱 ' + tagStr};
        } else {
            const tagStr = t('cockpit_forecast_seasonality_tag_neutral', 'Saisonnalité neutre');
            seasonBadge = {kind:'neutral', text:'⚖️ ' + tagStr};
        }

        const isSimEnabled = !window.app?.config || (window.app.config.enable_simulator !== 'false' && window.app.config.enable_simulator !== false);
        const simBtnText = isSimEnabled
            ? t('cockpit_forecast_open_simulator', 'Accéder au Simulateur')
            : t('cockpit_forecast_enable_and_open_simulator', 'Activer et accéder au Simulateur');


        const incomeLabel = isOrgMode ? t('cockpit_org_forecast_income', 'Recettes & Subventions') : t('cockpit_forecast_next_month_income', 'Recettes prévues');
        const incomeHint = isOrgMode ? t('cockpit_org_forecast_income_hint', 'Subventions & rentrées attendues') : t('cockpit_forecast_next_month_income_hint', 'Salaires & rentrées attendus');
        const incomeTooltip = isOrgMode ? t('cockpit_org_forecast_income_tooltip', 'Total des subventions, cotisations et rentrées attendues pour le mois prochain.') : t('cockpit_forecast_next_month_income_tooltip', 'Total des salaires et rentrées prévisibles pour le mois prochain selon vos récurrences et votre historique.');

        const fixedLabel = isOrgMode ? t('cockpit_org_forecast_fixed', 'Charges de structure') : t('cockpit_forecast_next_month_fixed', 'Charges fixes prévues');
        const fixedHint = isOrgMode ? t('cockpit_org_forecast_fixed_hint', 'Loyer, contrats, charges récurrentes') : t('cockpit_forecast_next_month_fixed_hint', 'Loyer, crédits, abonnements');
        const fixedTooltip = isOrgMode ? t('cockpit_org_forecast_fixed_tooltip', 'Charges fixes de structure récurrentes (loyer, contrats, assurances, prestations).') : t('cockpit_forecast_next_month_fixed_tooltip', 'Total des charges récurrentes engagées (loyer, abonnements, mensualités, factures).');

        const varLabel = isOrgMode ? t('cockpit_org_forecast_var', 'Dépenses courantes') : t('cockpit_forecast_next_month_variable', 'Dépenses variables estimées');
        const varHint = isOrgMode ? t('cockpit_org_forecast_var_hint', 'Activités & fonctionnement courant')
            : seasonOff ? t('cockpit_forecast_next_month_variable_hint_flat', 'Vie courante (moyenne mensuelle)') : t('cockpit_forecast_next_month_variable_hint', 'Vie courante (saisonnalité incluse)');
        const varTooltip = isOrgMode ? t('cockpit_org_forecast_variable_tooltip', 'Estimation des dépenses courantes de fonctionnement et projets selon le rythme moyen et la saisonnalité.')
            : seasonOff ? t('cockpit_forecast_next_month_variable_tooltip_flat', 'Estimation des dépenses courantes variables : la moyenne mensuelle de votre historique, hors achats exceptionnels.')
            : t('cockpit_forecast_next_month_variable_tooltip', 'Estimation des dépenses courantes variables basée sur votre rythme moyen et la saisonnalité du mois.');

        const netLabel = isOrgMode ? t('cockpit_org_forecast_net_result', 'Résultat net estimé') : t('cockpit_forecast_next_month_remaining', 'Marge nette estimée');
        const netHint = isOrgMode ? t('cockpit_org_forecast_net_hint', 'Excédent ou besoin prévisionnel')
            : savingsVal > 0 ? tp('cockpit_forecast_remaining_hint_savings', {amount: formatCurrency(savingsVal)}, `Avant ${formatCurrency(savingsVal)} mis de côté`)
            : t('cockpit_forecast_next_month_remaining_hint', 'Marge nette prévisionnelle');
        const netTooltip = isOrgMode ? t('cockpit_org_forecast_net_tooltip', 'Résultat net estimé (Recettes - Charges de structure - Dépenses courantes) pour le mois prochain.') : t('cockpit_forecast_next_month_remaining_tooltip', 'Capacité d\'épargne ou marge disponible nette en fin de mois (Recettes - Fixes - Variables).');

        // Mémorisation des données des fiches de détail (Modale Info Sheet)
        if (!this._cachedCockpitTileData) this._cachedCockpitTileData = {};

        const coveragePct = (totalExpVal > 0) ? Math.round((incomeVal / totalExpVal) * 100) : 100;
        const fixedPct = (incomeVal > 0) ? Math.round((fixedVal / incomeVal) * 100) : 0;
        const remainingAfterFixed = incomeVal - fixedVal;
        const seasonDiff = Math.round((varVal - baseVarVal) * 100) / 100;

        // Détail des recettes (mode personnel) : la paie attendue et d'où elle vient, le planifié, les rentrées habituelles
        const payBasis = nm.pay_basis;
        const payRef = payBasis?.kind === 'same_month' && payBasis.year && /^\d{4}-\d{2}$/.test(String(nm.pay_month || ''))
            ? new Date(payBasis.year, Number(String(nm.pay_month).slice(5)) - 1, 15).toLocaleDateString(window.i18n?.lang === 'en' ? 'en-GB' : 'fr-FR', { month: 'long', year: 'numeric' })
            : '';
        const payLabel = payRef ? tp('cockpit_forecast_sheet_pay_same_month', {month: payRef}, `Paie attendue (comme en ${payRef})`)
            : payBasis?.kind === 'median' ? t('cockpit_forecast_sheet_pay_median', 'Paie attendue (médiane des paies connues)')
            : payBasis?.kind === 'override' ? t('cockpit_forecast_sheet_pay_override', 'Paie attendue (montant saisi)')
            : t('cockpit_forecast_sheet_pay', 'Paie attendue');
        const incomeParts = isOrgMode ? [] : ([
            [payLabel, nm.income_pay],
            [t('cockpit_forecast_sheet_income_planned', 'Recettes planifiées'), nm.income_planned],
            [t('cockpit_forecast_sheet_income_usual', 'Autres rentrées habituelles'), nm.income_usual],
        ] as [string, number | null | undefined][]).filter(([, v]) => Math.abs(Number(v || 0)) >= 0.01)
            .map(([label, v]) => ({ label, value: `+${formatCurrency(Number(v))}` }));

        // 1. Recettes prévues
        this._cachedCockpitTileData['next_month_income'] = {
            icon: '📥',
            title: isOrgMode ? t('cockpit_org_forecast_income', 'Recettes & Subventions') : t('cockpit_forecast_sheet_income_title', 'Recettes prévues'),
            value: `+${formatCurrency(incomeVal)}`,
            valueClass: 'text-green',
            badge: refValue,
            badgeClass: 'badge-success',
            subtitle: `${incomeHint} • ${refValue}`,
            rows: [
                { label: refLabel, value: refValue },
                { label: isOrgMode ? t('cockpit_org_forecast_income', 'Subventions & cotisations attendues') : t('cockpit_forecast_next_month_income', 'Recettes et salaires prévus'), value: `+${formatCurrency(incomeVal)}`, valueClass: 'text-green' },
                ...incomeParts,
                ...(startBalVal !== null ? [
                    { label: byPeriod ? t('cockpit_forecast_period_start_balance', 'Solde estimé en début de période') : t('cockpit_forecast_sheet_start_balance', 'Solde estimé début de mois'), value: formatCurrency(startBalVal) }
                ] : []),
                { label: byPeriod ? t('cockpit_forecast_sheet_coverage_period', 'Couverture des dépenses de la période') : t('cockpit_forecast_sheet_coverage_pct', 'Couverture des dépenses du mois'), value: `${coveragePct}%`, valueClass: coveragePct >= 100 ? 'text-green' : 'text-orange' }
            ],
            text: isOrgMode
                ? t('cockpit_org_forecast_income_tooltip', 'Total des subventions, cotisations et rentrées attendues pour le mois prochain.')
                : t('cockpit_forecast_next_month_income_tooltip', 'Total des salaires et rentrées prévisibles pour le mois prochain selon vos récurrences et votre historique.'),
            actionBtnText: t('cockpit_forecast_open_simulator', 'Accéder au Simulateur'),
            onActionClick: openForecastSimulator
        };

        // 2. Charges fixes prévues
        this._cachedCockpitTileData['next_month_fixed'] = {
            icon: '📌',
            title: isOrgMode ? t('cockpit_org_forecast_fixed', 'Charges de structure') : t('cockpit_forecast_sheet_fixed_title', 'Charges fixes prévues'),
            value: neg(fixedVal),
            valueClass: 'text-main',
            badge: tp('cockpit_sheet_fixed_share', { pct: fixedPct }, `${fixedPct}% des recettes`),
            badgeClass: fixedPct > 70 ? 'badge-warning' : 'badge-secondary',
            subtitle: `${fixedHint} • ${refValue}`,
            rows: [
                { label: refLabel, value: refValue },
                { label: isOrgMode ? t('cockpit_org_forecast_fixed', 'Charges de structure prévues') : t('cockpit_forecast_next_month_fixed', 'Charges fixes engagées'), value: neg(fixedVal), valueClass: 'text-red' },
                { label: byPeriod ? t('cockpit_forecast_sheet_fixed_share_period', 'Poids sur les recettes de la période') : t('cockpit_forecast_sheet_fixed_share', 'Poids sur les recettes du mois'), value: `${fixedPct}%` },
                { label: t('cockpit_forecast_sheet_rem_after_fixed', 'Marge après charges fixes'), value: `${remainingAfterFixed >= 0 ? '+' : ''}${formatCurrency(remainingAfterFixed)}`, valueClass: remainingAfterFixed >= 0 ? 'text-green' : 'text-red' }
            ],
            text: isOrgMode
                ? t('cockpit_org_forecast_fixed_tooltip', 'Charges fixes de structure récurrentes (loyer, contrats, assurances, prestations).')
                : t('cockpit_forecast_next_month_fixed_tooltip', 'Total des charges récurrentes engagées (loyer, abonnements, mensualités, factures).'),
            actionBtnText: t('cockpit_forecast_open_simulator', 'Accéder au Simulateur'),
            onActionClick: openForecastSimulator
        };

        // 3. Dépenses variables estimées
        this._cachedCockpitTileData['next_month_variable'] = {
            icon: '🛒',
            title: isOrgMode ? t('cockpit_org_forecast_var', 'Dépenses courantes') : t('cockpit_forecast_sheet_variable_title', 'Dépenses variables estimées'),
            value: neg(varVal),
            valueClass: 'text-main',
            badge: seasonalPct !== 0 ? (seasonalPct > 0 ? `🍂 +${seasonalPct}%` : `🌱 ${seasonalPct}%`) : `⚖️ Neutre`,
            badgeClass: seasonalPct > 0 ? 'badge-warning' : (seasonalPct < 0 ? 'badge-success' : 'badge-secondary'),
            subtitle: `${varHint} • ${refValue}`,
            rows: [
                { label: refLabel, value: refValue },
                { label: varLabel, value: neg(varVal), valueClass: 'text-main' },
                ...(baseVarVal && Math.abs(baseVarVal - varVal) > 0.01 ? [
                    { label: t('cockpit_forecast_sheet_base_var', 'Base moyenne (hors saisonnalité)'), value: formatCurrency(baseVarVal) },
                    { label: t('cockpit_forecast_sheet_season_impact', 'Impact saisonnier estimé'), value: `${seasonDiff > 0 ? '+' : ''}${formatCurrency(seasonDiff)} (${seasonalPct > 0 ? '+' : ''}${seasonalPct}%)`, valueClass: seasonalPct > 0 ? 'text-orange' : 'text-green' }
                ] : []),
                { label: t('cockpit_forecast_sheet_daily_budget', 'Cadence journalière équivalente'), value: `~${formatCurrency(varVal / forecastDays)}${perDay()}` }
            ],
            text: isOrgMode
                ? t('cockpit_org_forecast_variable_tooltip', 'Estimation des dépenses courantes de fonctionnement et projets selon le rythme moyen et la saisonnalité.')
                : t('cockpit_forecast_next_month_variable_tooltip', 'Estimation des dépenses courantes variables basée sur votre rythme moyen et la saisonnalité du mois.'),
            actionBtnText: t('cockpit_forecast_open_simulator', 'Accéder au Simulateur'),
            onActionClick: openForecastSimulator
        };

        // 4. Reste à vivre / Résultat net
        this._cachedCockpitTileData['next_month_remaining'] = {
            icon: '💰',
            title: isOrgMode ? t('cockpit_org_forecast_net_result', 'Résultat net estimé') : t('cockpit_forecast_sheet_remaining_title', 'Marge nette estimée'),
            value: `${netVal >= 0 ? '+' : ''}${formatCurrency(netVal)}`,
            valueClass: netVal >= 0 ? 'text-green' : 'text-red',
            badge: netVal >= 0 ? '✨ ' + (isOrgMode ? t('cockpit_sheet_badge_surplus', 'Excédent') : t('cockpit_sheet_badge_saving', 'Épargne')) : '⚠️ ' + (isOrgMode ? t('cockpit_sheet_badge_need', 'Besoin') : t('cockpit_sheet_badge_deficit', 'Déficit')),
            badgeClass: netVal >= 0 ? 'badge-success' : 'badge-danger',
            subtitle: `${netHint} • ${refValue}`,
            rows: [
                { label: refLabel, value: refValue },
                { label: isOrgMode ? t('cockpit_org_forecast_income', 'Recettes prévues') : t('cockpit_forecast_next_month_income', 'Recettes prévues'), value: `+${formatCurrency(incomeVal)}`, valueClass: 'text-green' },
                { label: isOrgMode ? t('cockpit_org_forecast_fixed', 'Charges de structure') : t('cockpit_forecast_next_month_fixed', 'Charges fixes'), value: neg(fixedVal), valueClass: 'text-red' },
                { label: t('cockpit_forecast_sheet_rem_after_fixed', 'Marge après charges fixes (disponible)'), value: `${formatCurrency(remainingAfterFixed)}`, valueClass: remainingAfterFixed >= 0 ? 'text-main' : 'text-red' },
                { label: isOrgMode ? t('cockpit_org_forecast_var', 'Dépenses courantes') : t('cockpit_forecast_next_month_variable', 'Dépenses variables'), value: neg(varVal), valueClass: 'text-red' },
                { label: isOrgMode ? t('cockpit_org_forecast_net_result', 'Résultat net estimé') : t('cockpit_forecast_next_month_remaining', 'Marge nette estimée'), value: `${netVal >= 0 ? '+' : ''}${formatCurrency(netVal)}`, valueClass: netVal >= 0 ? 'text-green' : 'text-red' },
                ...(savingsVal > 0 ? [
                    { label: t('cockpit_forecast_sheet_savings', 'Épargne planifiée (virements vers vos autres comptes)'), value: neg(savingsVal) },
                    { label: t('cockpit_forecast_sheet_account_change', 'Variation du compte'), value: `${netVal - savingsVal >= 0 ? '+' : ''}${formatCurrency(netVal - savingsVal)}`, valueClass: netVal - savingsVal >= 0 ? 'text-main' : 'text-red' }
                ] : []),
                ...(endBalVal !== null ? [
                    { label: endBalLabel, value: formatCurrency(endBalVal), valueClass: endBalVal >= 0 ? 'text-main' : 'text-red' }
                ] : []),
                ...(optimisticEnd !== null && pessimisticEnd !== null ? [
                    { label: t('cockpit_forecast_sheet_confidence_range', 'Fourchette réaliste (min / max)'), value: `${formatCurrency(pessimisticEnd)} → ${formatCurrency(optimisticEnd)}` }
                ] : [])
            ],
            text: isOrgMode
                ? t('cockpit_org_forecast_net_tooltip', 'Résultat net estimé (Recettes - Charges de structure - Dépenses courantes) pour le mois prochain.')
                : t('cockpit_forecast_next_month_remaining_tooltip', 'Capacité d\'épargne ou marge disponible nette en fin de mois (Recettes - Fixes - Variables).'),
            actionBtnText: t('cockpit_forecast_open_simulator', 'Accéder au Simulateur'),
            onActionClick: openForecastSimulator
        };

        mountForecastCards(container, {
            titleKey:forecastTitleKey, title:forecastTitle, byPeriod, badge:forecastBadge,
            monthHint:byPeriod ? t('cockpit_forecast_period_month_tip', 'Opérations planifiées comptées sur ces dates ; rentrées et dépenses habituelles estimées pour un mois') : '',
            seasonBadge, seasonTooltip, simulatorLabel:simBtnText, simulatorEnabled:isSimEnabled,
            openSimulator:isSimEnabled ? openForecastSimulator : () => this.enableAndOpenSimulator(),
        }, [
            {key:'income', icon:'📥', label:incomeLabel, hint:incomeHint, tooltip:incomeTooltip, value:(incomeVal > 0 ? '+' : '') + formatCurrency(incomeVal), color:'text-green'},
            {key:'fixed', icon:'📌', label:fixedLabel, hint:fixedHint, tooltip:fixedTooltip, value:neg(fixedVal), color:'text-main'},
            {key:'variable', icon:'🛒', label:varLabel, hint:varHint, tooltip:varTooltip, value:neg(varVal), color:'text-main'},
            {key:'remaining', icon:'💰', label:netLabel, hint:netHint, tooltip:netTooltip, value:(netVal >= 0 ? '+' : '') + formatCurrency(netVal),
                color:netVal >= 0 ? 'text-green' : 'text-red',
                balance:endBalVal !== null ? {label:endBalLabel, short:t('cockpit_forecast_end_balance_short', 'solde final'), value:formatCurrency(endBalVal)} : undefined},
        ], key => this.showCockpitTileInfo('next_month_' + key));
    },
});
