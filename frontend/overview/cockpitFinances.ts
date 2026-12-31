import {controllerMethods} from '../controllerMethods';
import type {LedgerTransaction} from '../transactions/TransactionRow';
import {lastDayBeforePay} from '../transactions/ledgerPayPeriod';

// Mode organisation : ce que la tuile « Budget engagé » additionne, sur les groupes d'enveloppes dotés d'un montant :
// le dépensé à date (reconciled_expenses), jamais le prévu (expenses le contient), même quand rien n'est encore dépensé
export function orgBudgetTotals(summary?: Record<string, {target: number; reconciled_expenses?: number; expenses?: number} | null>) {
    let target = 0, spent = 0;
    for (const group of Object.values(summary || {})) {
        if (group && group.target > 0) {
            target += group.target;
            spent += group.reconciled_expenses ?? group.expenses ?? 0;
        }
    }
    return {target, spent};
}

type FlowTx = {id?: number|string; type?: string; amount?: number|string; date_operation?: string|null;
    from_account_id?: number|string|null; to_account_id?: number|string|null; reconciliation_date?: string|null;
    is_skipped?: boolean|number; cross_profile_status?: string|null; recurrence_id?: number|null;
    is_monthly?: boolean|number; is_yearly?: boolean|number; attachments?: string|null; check_slip_number?: string|null};
const flowAmount = (tx: FlowTx) => Math.abs(parseFloat(String(tx.amount)) || 0);
const flowCounted = (tx: FlowTx, skipIds?: Set<string>) =>
    !tx.is_skipped && !skipIds?.has(String(tx.id)) && tx.cross_profile_status !== 'pending' && !!tx.date_operation;

/** Sens d'une opération pour le périmètre affiché : sortie, entrée, ou hors périmètre (un virement entre deux comptes
 *  ne compte pas en vue « tous comptes »). Un montant est toujours positif : c'est le type qui dit le sens. */
export function flowInScope(tx: FlowTx, accountId: string | null): 'out' | 'in' | null {
    if (accountId) {
        const from = String(tx.from_account_id) === accountId, to = String(tx.to_account_id) === accountId;
        return from === to ? null : (from ? 'out' : 'in');
    }
    if (tx.from_account_id && tx.to_account_id) return null;
    // Un virement reçu sans compte d'origine est une entrée
    return tx.type === 'income' || (tx.type === 'transfer' && !tx.from_account_id) ? 'in' : 'out';
}

/** Dépenses courantes pointées d'un compte sur une période, hors charges prévues (récurrences) : ce que le reste à
 *  vivre de ce compte a déjà consommé. */
export function reconciledEverydaySpend(txs: FlowTx[], accountId: string, startISO: string, endISO: string, skipIds?: Set<string>) {
    let total = 0;
    for (const tx of txs) {
        if (!flowCounted(tx, skipIds) || !tx.reconciliation_date) continue;
        const day = String(tx.date_operation);
        if (day < startISO || day > endISO || flowInScope(tx, accountId) !== 'out') continue;
        if (tx.type === 'expense_fixed' || tx.is_monthly || tx.is_yearly || tx.recurrence_id) continue;
        total += flowAmount(tx);
    }
    return Math.round(total * 100) / 100;
}

/** Jauge du reste à vivre : la part restante de l'enveloppe initiale (reste à vivre + dépenses courantes déjà
 *  consommées). Une rentrée prévue ne grossit pas l'enveloppe : elle ne fait jamais baisser le pourcentage. */
export function ravEnvelope(rav: number, ravWithIncome: number, consumed: number) {
    const initial = Math.round((rav + consumed) * 100) / 100;
    const part = (value: number) => initial > 0 ? Math.max(0, Math.min(100, Math.round((value / initial) * 100))) : 0;
    return {initial, percent: part(rav), plannedPercent: part(ravWithIncome)};
}

/** Mode organisation, opérations non pointées du périmètre : les dépenses datées d'avant le mois (toujours à
 *  décaisser) et les recettes attendues jusqu'à la fin du mois. */
export function orgPendingFlows(txs: FlowTx[], accountId: string | null, monthStartISO: string, monthEndISO: string, skipIds?: Set<string>) {
    let overdueExpenses = 0, expectedIncome = 0;
    for (const tx of txs) {
        if (!flowCounted(tx, skipIds) || tx.reconciliation_date) continue;
        const day = String(tx.date_operation), flow = flowInScope(tx, accountId);
        if (flow === 'out' && day < monthStartISO) overdueExpenses += flowAmount(tx);
        if (flow === 'in' && day <= monthEndISO) expectedIncome += flowAmount(tx);
    }
    return {overdueExpenses: Math.round(overdueExpenses * 100) / 100, expectedIncome: Math.round(expectedIncome * 100) / 100};
}

/** Mode organisation : consommation du budget voté. La jauge s'arrête à 100, le pourcentage annoncé non : un
 *  dépassement se voit. */
export function budgetGauge(spent: number, target: number) {
    const percent = target > 0 ? Math.round((spent / target) * 100) : 0;
    const over = Math.max(0, Math.round((spent - target) * 100) / 100);
    return {percent, gaugePercent: Math.min(100, percent), over, remaining: Math.max(0, Math.round((target - spent) * 100) / 100),
        color: over > 0 ? 'gauge-red' : (percent >= 85 ? 'gauge-orange' : 'gauge-indigo')};
}

/** Mode organisation : mois de charges couverts par la trésorerie disponible. Sans aucune charge connue, pas de
 *  chiffre (jamais une charge inventée). */
export function runwayFigures(available: number, monthlyAverage: number, plannedThisMonth: number, paidThisMonth: number) {
    const burn = monthlyAverage > 0 ? monthlyAverage : (plannedThisMonth > 0 ? plannedThisMonth : paidThisMonth);
    return burn > 0 ? {burn, months: Math.max(0, available / burn)} : {burn: 0, months: null};
}

/** Mode organisation : dépenses pointées sans pièce jointe et bordereaux de remise de chèques non encaissés (un
 *  bordereau compte une fois, quel que soit son nombre de chèques). */
export function auditCounts(txs: FlowTx[], accountId: string | null, enabled: {attachments: boolean; slips: boolean}) {
    let missing = 0;
    const slips = new Set<string>();
    for (const tx of txs) {
        if (tx.is_skipped || tx.type === 'transfer') continue;
        const isExpense = String(tx.type || '').startsWith('expense') && (!accountId || String(tx.from_account_id) === accountId);
        const hasAttachment = !!tx.attachments && tx.attachments !== '[]';
        if (enabled.attachments && isExpense && tx.reconciliation_date && !hasAttachment) missing++;
        if (enabled.slips && tx.check_slip_number && !tx.reconciliation_date) slips.add(String(tx.check_slip_number));
    }
    return {missing, slips: slips.size};
}

export interface CockpitStats {
    // Mode organisation : cumul « Budget engagé » jour par jour, celui que la tuile additionne
    budget_execution?: {date: string; total: number}[] | null;
    recent_history?: boolean; history_months?: number; next_pay_date?: string;
    overdraft_warning?: {covered_by_income?: boolean; planned_income_before_risk?: number;
        planned_income_total?: number; date: string; projected_balance: number};
    rest_to_live: number; rest_to_live_with_income?: number; rest_to_live_per_day?: number; unreconciled_income?: number;
    // Périodes de paie du serveur (la plus récente d'abord), les mêmes que Budgets et le Journal
    pay_periods?: {start:string; end:string; days_total:number; days_elapsed:number; days_left:number}[];
    main_account_id?: number; liquid_net_worth?: number; net_worth?: number;
    skip_pending_echeances?: {ids: number[]};
}
export interface MonthlyAverages {
    income: number; fixed: number; variable: number; dailyIncome?: number; dailyFixed?: number;
    dailyVar?: number; dailyVarClean?: number; nbDays?: number; _serverComputed?: boolean;
}
interface CockpitHost {
    _transactions: (LedgerTransaction & {is_salary?: boolean})[];
    _accountsMap: Record<string, {balance?: number}>;
    _selectedAccountId: string; _statsLookback: string; _cachedMonthlyAverages: MonthlyAverages;
    _overdueEcheances?: Record<string, {id: number; template_id: number; date: string}[]>;
}

// Fenêtre des opérations pointées chargées par le Cockpit (overview_window du serveur)
const LOADED_DAYS = 60;

export const cockpitFinances = controllerMethods<CockpitHost>()({
    _getTodayISO(d = new Date()) {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    },

    _getEndOfMonthISO(d = new Date()) {
        const y = d.getFullYear();
        const m = d.getMonth();
        const lastDay = new Date(y, m + 1, 0).getDate();
        return `${y}-${String(m + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    },

    _provisionalTip(stats: CockpitStats) {
        if (!stats || !stats.recent_history) return '';
        const t = window.i18n.t.bind(window.i18n);
        const n = stats.history_months || 0;
        const months = n === 0 ? t('cockpit_history_months_0') : n === 1 ? t('cockpit_history_months_1')
            : t('cockpit_history_months_n').replace('{n}', String(n));
        return t('cockpit_rav_provisional_tip').replace('{months}', months);
    },

    // forecastDeficit : la prévision de fin de période du compte affiché est négative (connue à l'arrivée de la prévision)
    _renderHealthBadge(stats: CockpitStats, forecastDeficit = false) {
        const chosen = String(this._selectedAccountId || '');
        window.app.mountedScreen?.updateHealth?.({
            stats, forecastDeficit, provisionalTip:this._provisionalTip(stats),
            otherAccount: !!chosen && !!stats?.main_account_id && chosen !== String(stats.main_account_id),
            organization:window.app.config.enable_org_mode === 'true',
        });
    },

    // Le reste à vivre et ses rentrées prévues sont ceux du compte principal, quel que soit le compte affiché : y
    // ajouter les rentrées d'un autre compte comptait deux fois un virement entre les deux
    _getRestToLiveInfo(stats: CockpitStats) {
        if (!stats) return { rav: 0, plannedInc: 0, ravWithInc: 0 };
        const rav = stats.rest_to_live || 0;
        const plannedInc = stats.unreconciled_income || 0;
        const ravWithInc = (stats.rest_to_live_with_income !== undefined) ? stats.rest_to_live_with_income : (rav + plannedInc);
        return { rav, plannedInc, ravWithInc };
    },

    // Lignes « en retard » / « en attente de saut » : la page Récurrences, sur l'année de la plus ancienne,
    // avec ces récurrences dépliées et ces échéances mises en évidence
    openOverdueEcheances(group: string) {
        const items = (this._overdueEcheances && this._overdueEcheances[group]) || [];
        if (!items.length || !window.RecurrenceView || !window.app) return;
        const dates = items.map(i => i.date).sort();
        window.RecurrenceView._pendingFocus = {
            year: parseInt(dates[0].substring(0, 4), 10),
            templateIds: [...new Set(items.map(i => i.template_id))],
            txIds: items.map(i => i.id),
            backToView: 'overview',
        };
        window.app.loadView('recurrences');
    },

    // Échéances dont le délai de saut est écoulé : le serveur ne les déduit plus, les vues non plus
    _skipPendingIds(stats: CockpitStats) {
        return new Set(((stats && stats.skip_pending_echeances && stats.skip_pending_echeances.ids) || []).map(String));
    },

    _liquidBalance(stats: CockpitStats) {
        if (!stats) return 0;
        if (stats.liquid_net_worth !== undefined && stats.liquid_net_worth !== null) return stats.liquid_net_worth;
        return stats.net_worth !== undefined ? stats.net_worth : 0;
    },

    _calculateProjection(stats: CockpitStats) {
        const isOrgMode = window.app?.config?.enable_org_mode === 'true' || window.app?.config?.enable_org_mode === true;
        const hasPayCycle = !isOrgMode && !!(stats && stats.next_pay_date);
        const isEn = window.i18n.lang === 'en';
        const today = new Date();
        const todayISO = this._getTodayISO(today);

        let cutoffDate: string;
        let dayNum = 0;
        let monthName = '';
        let titleKey = 'overview_projection_title';
        let titleText = '';
        let subText = '';

        if (hasPayCycle) {
            cutoffDate = lastDayBeforePay(stats.next_pay_date!, today);
            const parts = cutoffDate.split('-');
            const targetDateObj = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
            dayNum = parseInt(parts[2], 10);
            monthName = targetDateObj.toLocaleDateString(isEn ? 'en-US' : 'fr-FR', { month: 'long' });
            titleKey = 'overview_projection_cycle_title';
            titleText = window.i18n.t('overview_projection_cycle_title') || (isEn ? 'End of Cycle Forecast' : 'Projection Fin de Cycle');
            const prefix = window.i18n.t('overview_projection_cycle_sub') || (isEn ? 'Forecast balance as of' : 'Solde prévisionnel au');
            subText = isEn ? `${prefix} ${monthName} ${dayNum}` : `${prefix} ${dayNum} ${monthName}`;
        } else {
            cutoffDate = this._getEndOfMonthISO(today);
            const y = today.getFullYear();
            const m = today.getMonth();
            const lastDayDate = new Date(y, m + 1, 0);
            dayNum = lastDayDate.getDate();
            monthName = today.toLocaleDateString(isEn ? 'en-US' : 'fr-FR', { month: 'long' });
            titleKey = 'overview_projection_title';
            titleText = window.i18n.t('overview_projection_title') || (isEn ? 'End of Month Forecast' : 'Projection Fin de Mois');
            if (isOrgMode) {
                const prefix = window.i18n.t('overview_org_forecast_sub') || (isEn ? 'Forecast organisation balance as of' : 'Solde prévisionnel de l\'organisation au');
                subText = isEn ? `${prefix} ${monthName} ${dayNum}` : `${prefix} ${dayNum} ${monthName}`;
            } else if (isEn) {
                subText = `Forecast balance as of ${monthName} ${dayNum}`;
            } else {
                subText = `Solde prévisionnel au ${dayNum} ${monthName}`;
            }
        }

        // Tous comptes : la trésorerie (comptes et livrets), sans le capital restant dû des prêts
        let baseBalance = this._liquidBalance(stats);
        if (this._selectedAccountId && this._accountsMap[this._selectedAccountId]) {
            baseBalance = this._accountsMap[this._selectedAccountId].balance || 0;
        }

        const accIdStr = this._selectedAccountId ? String(this._selectedAccountId) : null;
        const skipPendingIds = this._skipPendingIds(stats);
        const upcomingTxs = (this._transactions || []).filter(tx => {
            if (tx.reconciliation_date || tx.is_skipped) return false;
            if (skipPendingIds.has(String(tx.id))) return false;
            if (tx.cross_profile_status === 'pending') return false;
            if (!tx.date_operation) return false;

            // En cycle de paye : on projette avant la nouvelle paye (ou jusqu'au jour de paye hors salaire)
            if (hasPayCycle) {
                if (tx.date_operation > cutoffDate) return false;
                if (tx.date_operation >= stats.next_pay_date! && (tx.is_salary || (tx.type === 'income' && tx.amount >= 1000))) return false;
            } else {
                if (tx.date_operation > cutoffDate) return false;
            }

            if (accIdStr) {
                return String(tx.from_account_id) === accIdStr || String(tx.to_account_id) === accIdStr;
            }
            return true;
        });

        let projDiff = 0;
        let incomingSum = 0;
        let outgoingSum = 0;
        // Mouvement de chaque jour, pour la courbe de la fiche : une opération déjà passée mais pas pointée compte aujourd'hui
        const dailyFlows: Record<string, number> = {};
        const addFlow = (dateStr: string, delta: number) => {
            const day = dateStr && dateStr > todayISO ? dateStr : todayISO;
            dailyFlows[day] = (dailyFlows[day] || 0) + delta;
        };

        upcomingTxs.forEach(tx => {
            const amt = Math.abs(parseFloat(String(tx.amount)) || 0);
            const before = projDiff;
            if (accIdStr) {
                const isTo = String(tx.to_account_id) === accIdStr;
                const isFrom = String(tx.from_account_id) === accIdStr;
                if (isTo && !isFrom) {
                    projDiff += amt;
                    incomingSum += amt;
                } else if (isFrom && !isTo) {
                    projDiff -= amt;
                    outgoingSum += amt;
                } else if (!isTo && !isFrom) {
                    if (tx.type === 'income') {
                        projDiff += amt;
                        incomingSum += amt;
                    } else {
                        projDiff -= amt;
                        outgoingSum += amt;
                    }
                }
            } else {
                const isTransfer = tx.from_account_id && tx.to_account_id;
                if (!isTransfer) {
                    if (tx.to_account_id && !tx.from_account_id) {
                        projDiff += amt;
                        incomingSum += amt;
                    } else if (tx.from_account_id && !tx.to_account_id) {
                        projDiff -= amt;
                        outgoingSum += amt;
                    } else if (tx.type === 'income') {
                        projDiff += amt;
                        incomingSum += amt;
                    } else {
                        projDiff -= amt;
                        outgoingSum += amt;
                    }
                }
            }
            if (projDiff !== before) addFlow(String(tx.date_operation).substring(0, 10), projDiff - before);
        });

        // Opérations fantômes de la synchronisation bancaire (non encore validées)
        let ghosts = (window.BankSyncView && window.BankSyncView.ghostTransactions) || [];
        if (accIdStr) {
            ghosts = ghosts.filter(g => String(g.account_id) === accIdStr);
        }
        ghosts.forEach(g => {
            const gDate = (g.date_operation ? String(g.date_operation).substring(0, 10) : '') || todayISO;
            if (gDate <= cutoffDate) {
                const raw = typeof g.raw_amount !== 'undefined' ? parseFloat(String(g.raw_amount)) : (parseFloat(String(g.amount)) || 0);
                projDiff += raw;
                if (raw > 0) incomingSum += raw;
                else outgoingSum += Math.abs(raw);
                addFlow(gDate, raw);
            }
        });

        const projectedEnd = Math.round((baseBalance + projDiff) * 100) / 100;
        const targetDateLabel = isEn ? `${monthName} ${dayNum}` : `${dayNum} ${monthName}`;

        let tooltipText = '';
        if (projDiff === 0) {
            tooltipText = isEn
                ? `No pending transactions up to ${targetDateLabel}. Balance remains ${formatCurrency(baseBalance)}.`
                : `Aucune opération prévue d'ici le ${targetDateLabel}. Le solde reste à ${formatCurrency(baseBalance)}.`;
        } else {
            const incStr = incomingSum > 0 ? `+${formatCurrency(incomingSum)}` : '';
            const expStr = outgoingSum > 0 ? `-${formatCurrency(outgoingSum)}` : '';
            const parts = [incStr, expStr].filter(Boolean).join(', ');
            tooltipText = isEn
                ? `Current: ${formatCurrency(baseBalance)} | Planned (${parts}) → Projected: ${formatCurrency(projectedEnd)}`
                : `Solde actuel : ${formatCurrency(baseBalance)} | Prévues (${parts}) → Solde projeté : ${formatCurrency(projectedEnd)}`;
        }

        return {
            baseBalance,
            projDiff,
            projectedEnd,
            dailyFlows,
            incomingSum,
            outgoingSum,
            upcomingCount: upcomingTxs.length + ghosts.length,
            cutoffDate,
            dayNum,
            monthName,
            titleKey,
            titleText,
            subText,
            hasPayCycle,
            tooltipText
        };
    },

    _winsorize(values: number[], sensitivity = 2) {
        if (!values || values.length < 3) return { regular: values || [], outliers: [], excess: 0 };
        const sensitivityMap: Record<number, [number, number]> = {
            1: [1.5, 100.0],
            2: [2.0, 150.0],
            3: [2.5, 200.0],
            4: [3.5, 500.0],
            5: [999.0, 999999.0]
        };
        const [multFactor, minThresh] = sensitivityMap[sensitivity] || [2.0, 150.0];
        if (sensitivity >= 5) return { regular: [...values], outliers: [], excess: 0 };

        const sorted = [...values].sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        const med = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
        if (med <= 0) return { regular: [...values], outliers: [], excess: 0 };

        const threshold = Math.max(multFactor * med, minThresh);
        const regular = [];
        const outliers = [];
        let excess = 0;

        for (const v of values) {
            if (v > threshold) {
                outliers.push(v);
                regular.push(threshold);
                excess += (v - threshold);
            } else {
                regular.push(v);
            }
        }
        return { regular, outliers, excess, threshold };
    },

    _calculateAverages() {
        // Si les moyennes ont déjà été calculées côté serveur (/api/stats/rhythm),
        // on préserve cette vérité sans écraser avec un sous-ensemble partiel d'opérations
        if (this._cachedMonthlyAverages && this._cachedMonthlyAverages._serverComputed) {
            return;
        }

        const transactions = this._transactions || [];
        const lookback = this._statsLookback || '6m';
        const accIdStr = this._selectedAccountId ? String(this._selectedAccountId) : null;

        const today = new Date();
        const todayISO = this._getTodayISO(today);

        // Calcul de la date de début selon le lookback
        let startDateISO = null;
        let nbDays = 180; // défaut 6 mois

        const windows: Record<string, number> = {'1w': 7, '1m': 30, '3m': 90, '6m': 180, '12m': 365};
        if (Object.hasOwn(windows, lookback)) {
            nbDays = windows[lookback];
            const start = new Date(today);
            start.setDate(start.getDate() - nbDays);
            startDateISO = this._getTodayISO(start);
        } else if (lookback === 'all') {
            startDateISO = '1900-01-01';
        }
        // Ce repli ne dispose que des opérations pointées des 60 derniers jours (les non pointées, elles, peuvent être
        // bien plus anciennes) : la moyenne se calcule sur cette fenêtre, pas sur 6 mois dont 4 seraient vides
        const loaded = new Date(today);
        loaded.setDate(loaded.getDate() - LOADED_DAYS);
        const loadedISO = this._getTodayISO(loaded);
        if (!startDateISO || startDateISO < loadedISO) startDateISO = loadedISO;
        nbDays = Math.min(nbDays, LOADED_DAYS);

        // Filtrer les transactions
        let totalIncome = 0;
        let totalFixed = 0;
        let totalVar = 0;
        let earliestDate = null;
        const varAmounts = [];

        for (const tx of transactions) {
            if (tx.is_skipped) continue;
            const txDate = (tx.date_operation || '').substring(0, 10);
            if (!txDate) continue;
            if (txDate > todayISO) continue; // Uniquement le passé / réalisé jusqu'à aujourd'hui

            const fromMatch = accIdStr ? String(tx.from_account_id) === accIdStr : false;
            const toMatch = accIdStr ? String(tx.to_account_id) === accIdStr : false;
            if (accIdStr && !fromMatch && !toMatch) continue;

            const isInternalTransfer = tx.from_account_id && tx.to_account_id;
            if (!accIdStr && isInternalTransfer) continue;

            // Ancienneté du compte : lue sur tout ce qui est chargé, avant le tri par période
            if (!earliestDate || txDate < earliestDate) {
                earliestDate = txDate;
            }
            if (startDateISO && txDate < startDateISO) continue;

            const amt = Math.abs(tx.amount || 0);

            if (accIdStr) {
                if (fromMatch && toMatch) {
                    continue;
                } else if (toMatch) {
                    totalIncome += amt;
                } else if (fromMatch) {
                    if (tx.type === 'expense_fixed') {
                        totalFixed += amt;
                    } else {
                        totalVar += amt;
                        varAmounts.push(amt);
                    }
                }
            } else {
                if (tx.type === 'income') {
                    totalIncome += amt;
                } else if (tx.type === 'expense_fixed') {
                    totalFixed += amt;
                } else if (tx.type === 'expense_var') {
                    totalVar += amt;
                    varAmounts.push(amt);
                } else if (tx.type !== 'transfer') {
                    totalVar += amt;
                    varAmounts.push(amt);
                }
            }
        }

        // Historique plus court que la fenêtre : diviser par les jours réellement couverts (même règle que le serveur)
        if (earliestDate) {
            const covered = Math.floor((Date.parse(todayISO) - Date.parse(earliestDate)) / (1000 * 60 * 60 * 24)) + 1;
            nbDays = Math.max(1, Math.min(nbDays, covered));
        }

        const dailyIncome = totalIncome / nbDays;
        const dailyFixed = totalFixed / nbDays;
        const dailyVar = totalVar / nbDays;

        // Calcul de la moyenne journalière propre (sans les pics / dépenses exceptionnelles)
        const winsorized = this._winsorize(varAmounts, 2);
        const totalVarClean = (winsorized.regular || []).reduce((a, b) => a + b, 0);
        const dailyVarClean = nbDays > 0 ? (totalVarClean / nbDays) : dailyVar;

        const daysInMonth = 365.25 / 12;
        this._cachedMonthlyAverages = {
            income: dailyIncome * daysInMonth,
            fixed: dailyFixed * daysInMonth,
            variable: dailyVar * daysInMonth,
            dailyIncome,
            dailyFixed,
            dailyVar,
            dailyVarClean,
            nbDays
        };
    },
});
