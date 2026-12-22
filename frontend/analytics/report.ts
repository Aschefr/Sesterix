import {controllerMethods} from '../controllerMethods.ts';
import type {LedgerTransaction} from '../transactions/TransactionRow';
import type {Point, Range, Rhythm} from './balancePlot';
import {analyticsPrintCharts} from './printCharts.ts';

export type Amounts = Record<string,number>;
export interface TypeData {
    grand_total:number; totals_per_cat:Amounts; totals_per_month:Amounts; categories:Record<string,Amounts>;
    annual_by_cat:Record<string,Amounts>; annual_totals_per_year:Amounts; inactive_by_cat?:Record<string,Amounts>; signed?:boolean;
}
export interface ReportData {months:string[];years:string[];by_type:Record<string,TypeData>;inactive_types?:Record<string,TypeData>;transfer_flow?:{in:Amounts;out:Amounts}}
export interface ReportAccount {id:number;name:string;is_closed?:boolean;is_loan?:boolean;balance:number;type:string;color?:string}
export interface ReportOptions {
    months?:string[]; printData?:ReportData; allTx?:LedgerTransaction[]; accountsMap?:Record<number,string>;
    budgetsMap?:Record<number,string>; categoryToBudgetMap?:Record<string,string>; accounts?:ReportAccount[];
    isOrgMode?:boolean; tabMode?:string; selectedYear?:string|null; customStart?:string|null; customEnd?:string|null;
    useCustomRange?:boolean; selectedYearsTotals?:string[]; selectedTypes?:string[]; selectedCats?:string[]; selectedCols?:string[];
    includeInactive?:boolean; includeDetails?:boolean; includePieChart?:boolean; includeBarChart?:boolean; includeSignature?:boolean;
    includeCompteResultatAg?:boolean; includeQuitusAg?:boolean; agDate?:string; titleFontSize?:string; tableFontSize?:string;
    headerTitle?:string; headerLogoB64?:string|null; logoLeft?:boolean; logoRight?:boolean; exportAccIds?:number[]|null;
    typesWithExclusions?:string[]; selectedBalanceIds?:number[]; orderedSectionIds?:string[]; typePageBreaks?:Record<string,boolean>; isSecChecked?(id:string):boolean;
    printTrends?:{history:Point[];range:Range;noLoans:boolean;rhythm:Rhythm|null}|null;
}
interface Host {

    renderTypeTable(type:string, data:TypeData, months:string[], years:string[], showInactive:boolean, forPrint:boolean, fontPx:number, selectedYears:string[]):string;
    _generateSignatureBlockHTML():string;
}
function reportTotals(types?:Record<string,TypeData>) {
    const income = types?.income?.grand_total || 0;
    const expenses = (types?.expense_fixed?.grand_total || 0) + (types?.expense_var?.grand_total || 0);
    return {income,expenses,net:income-expenses};
}
export const analyticsReport = controllerMethods<Host>()({
    _buildReportHTML(options: ReportOptions) {
        const {
            printData,
            allTx = [],
            accountsMap = {},
            budgetsMap = {},
            categoryToBudgetMap = {},
            accounts = [],
            isOrgMode = false,
            tabMode = 'year',
            selectedYear = new Date().getFullYear().toString(),
            customStart = null,
            customEnd = null,
            useCustomRange = false,
            selectedYearsTotals = [],
            selectedTypes = [],
            selectedCats = [],
            selectedCols = [],
            includeInactive = true,
            includeDetails = false,
            includePieChart = true,
            includeBarChart = true,
            includeSignature = false,
            includeCompteResultatAg = false,
            includeQuitusAg = false,
            agDate = '',
            titleFontSize = 'medium',
            tableFontSize = 'medium',
            headerTitle = '',
            headerLogoB64 = null,
            logoLeft = true,
            logoRight = true,
            exportAccIds = null,
            selectedBalanceIds = [],
            orderedSectionIds = [],
            typePageBreaks = {},
            isSecChecked = () => true
        } = options;

        const titleSizeMap: Record<string,string> = { small: '20px', medium: '24px', large: '28px' };
        const tableSizeMap: Record<string,string> = { small: '7.5px', medium: '8.5px', large: '9.5px' };

        const titleSizeVal = titleSizeMap[titleFontSize] || '24px';
        const tableSizeVal = tableSizeMap[tableFontSize] || '8.5px';

        const styleBlock = `
            <style>
                #printContainer, .export-paper-sheet, #exportPaperSheet, .export-paper-page {
                    --bg-surface: #ffffff !important;
                    --bg-surface-elevated: #f8fafc !important;
                    --bg-card: #ffffff !important;
                    --text-main: #0f172a !important;
                    --text-muted: #64748b !important;
                    --border-color: #e2e8f0 !important;
                    --color-income: #10b981 !important;
                    --color-expense: #ef4444 !important;
                    --color-transfer: #6366f1 !important;
                    --print-title-size: ${titleSizeVal};
                    --print-table-size: ${tableSizeVal};
                    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif !important;
                    color: #0f172a !important;
                    background-color: #ffffff !important;
                    height: auto !important;
                    min-height: 1120px !important;
                    flex-shrink: 0 !important;
                }
                #printContainer *, #exportPaperContainer .export-paper-sheet *, .export-paper-page * {
                    --bg-surface: #ffffff !important;
                    --text-main: #0f172a !important;
                    --text-muted: #64748b !important;
                    --border-color: #e2e8f0 !important;
                }
                #printContainer h1, #exportPaperContainer .export-paper-sheet h1,
                #printContainer h2, #exportPaperContainer .export-paper-sheet h2,
                #printContainer h3, #exportPaperContainer .export-paper-sheet h3,
                #printContainer h4, #exportPaperContainer .export-paper-sheet h4,
                #printContainer strong, #exportPaperContainer .export-paper-sheet strong {
                    color: #0f172a !important;
                }
                #printContainer h1, #exportPaperContainer .export-paper-sheet h1 { font-size: var(--print-title-size) !important; }
                #printContainer h2, #exportPaperContainer .export-paper-sheet h2 { font-size: var(--print-title-size) !important; }
                #printContainer h3, #exportPaperContainer .export-paper-sheet h3 { font-size: calc(var(--print-title-size) * 0.8) !important; }
                #printContainer .print-hide, #exportPaperContainer .export-paper-sheet .print-hide {
                    display: none !important;
                }
                #printContainer .year-br, #exportPaperContainer .export-paper-sheet .year-br {
                    display: block;
                }
                #printContainer .year-br::before, #exportPaperContainer .export-paper-sheet .year-br::before {
                    content: none;
                }
                #printContainer .data-table, #exportPaperContainer .export-paper-sheet .data-table {
                    background-color: #ffffff !important;
                    color: #0f172a !important;
                    width: 100% !important;
                    min-width: 0 !important;
                    max-width: 100% !important;
                    table-layout: fixed !important;
                    border-collapse: collapse !important;
                    page-break-inside: auto !important;
                    break-inside: auto !important;
                }
                #printContainer .data-table th, #exportPaperContainer .export-paper-sheet .data-table th {
                    background-color: #f8fafc !important;
                    color: #0f172a !important;
                    border-color: #e2e8f0 !important;
                    padding: 4px 2px !important;
                    font-size: var(--print-table-size) !important;
                    font-weight: 700 !important;
                    line-height: 1.2 !important;
                    box-sizing: border-box !important;
                    overflow: visible !important;
                    text-overflow: clip !important;
                }
                #printContainer .data-table td, #exportPaperContainer .export-paper-sheet .data-table td {
                    color: #0f172a !important;
                    border-color: #f1f5f9 !important;
                    padding: 3px 2px !important;
                    font-size: var(--print-table-size) !important;
                    font-variant-numeric: tabular-nums !important;
                    line-height: 1.2 !important;
                    box-sizing: border-box !important;
                    overflow: visible !important;
                    text-overflow: clip !important;
                }
                #printContainer .data-table th[data-col-type="month"], #exportPaperContainer .export-paper-sheet .data-table th[data-col-type="month"] {
                    min-width: 0 !important;
                    text-align: right !important;
                    padding: 4px 2px !important;
                    font-size: var(--print-table-size) !important;
                    overflow: visible !important;
                    white-space: nowrap !important;
                    text-overflow: clip !important;
                }
                #printContainer .data-table td[data-col-type="month"], #exportPaperContainer .export-paper-sheet .data-table td[data-col-type="month"],
                #printContainer .data-table th[data-col-type="year"], #exportPaperContainer .export-paper-sheet .data-table th[data-col-type="year"],
                #printContainer .data-table td[data-col-type="year"], #exportPaperContainer .export-paper-sheet .data-table td[data-col-type="year"] {
                    min-width: 0 !important;
                    text-align: right !important;
                    padding: 3px 2px !important;
                    font-size: var(--print-table-size) !important;
                    letter-spacing: -0.3px !important;
                    overflow: visible !important;
                    white-space: nowrap !important;
                    text-overflow: clip !important;
                }
                #printContainer .data-table td[data-col-type="month"] span, #exportPaperContainer .export-paper-sheet .data-table td[data-col-type="month"] span,
                #printContainer .data-table td[data-col-type="year"] span, #exportPaperContainer .export-paper-sheet .data-table td[data-col-type="year"] span {
                    font-size: var(--print-table-size) !important;
                    letter-spacing: -0.3px !important;
                    white-space: nowrap !important;
                }
                #printContainer .data-table th[data-col-type="cat"], #exportPaperContainer .export-paper-sheet .data-table th[data-col-type="cat"],
                #printContainer [data-type] .data-table td:first-child, #exportPaperContainer .export-paper-sheet [data-type] .data-table td:first-child {
                    font-size: calc(var(--print-table-size) + 0.5px) !important;
                    font-weight: 600 !important;
                    background-color: #ffffff !important;
                    color: #0f172a !important;
                    box-shadow: none !important;
                    padding: 3px 4px !important;
                    min-width: 0 !important;
                    max-width: none !important;
                    overflow: visible !important;
                    text-overflow: clip !important;
                    white-space: normal !important;
                    overflow-wrap: anywhere !important;
                }
                #printContainer [data-type] > div > span, #exportPaperContainer .export-paper-sheet [data-type] > div > span {
                    font-size: calc(var(--print-table-size) + 3px) !important;
                    color: #0f172a !important;
                }
                #printContainer .analytics-card-title, #exportPaperContainer .export-paper-sheet .analytics-card-title,
                #printContainer .analytics-card-total, #exportPaperContainer .export-paper-sheet .analytics-card-total {
                    color: #0f172a !important;
                }
                #printContainer .export-transactions-detail-block, #exportPaperContainer .export-paper-sheet .export-transactions-detail-block {
                    width: 100% !important;
                    max-width: 100% !important;
                    box-sizing: border-box !important;
                    overflow-x: hidden !important;
                }
                #printContainer .export-tx-table, #exportPaperContainer .export-paper-sheet .export-tx-table {
                    table-layout: fixed !important;
                    width: 100% !important;
                    max-width: 100% !important;
                    border-collapse: collapse !important;
                    box-sizing: border-box !important;
                }
                #printContainer .export-tx-table th, #exportPaperContainer .export-paper-sheet .export-tx-table th {
                    font-size: var(--print-tx-size, 8px) !important;
                    padding: 3px var(--print-tx-pad, 4px) !important;
                    text-align: left !important;
                    background-color: #f8fafc !important;
                    color: #0f172a !important;
                    border-bottom: 1px solid #e2e8f0 !important;
                    box-sizing: border-box !important;
                    overflow: hidden !important;
                    white-space: normal !important;
                    vertical-align: bottom !important;
                    line-height: 1.15 !important;
                }
                #printContainer .export-tx-table td, #exportPaperContainer .export-paper-sheet .export-tx-table td {
                    font-size: var(--print-tx-size, 8px) !important;
                    padding: 2.5px 4px !important;
                    color: #0f172a !important;
                    border-bottom: 1px solid #f1f5f9 !important;
                    box-sizing: border-box !important;
                    overflow: hidden !important;
                    text-overflow: ellipsis !important;
                    white-space: nowrap !important;
                    font-weight: normal !important;
                    width: auto !important;
                    min-width: 0 !important;
                    max-width: none !important;
                }
                #printContainer .export-tx-table td:first-child, #exportPaperContainer .export-paper-sheet .export-tx-table td:first-child {
                    font-size: var(--print-tx-size, 8px) !important;
                    font-weight: normal !important;
                    width: auto !important;
                    min-width: 0 !important;
                    max-width: none !important;
                    padding: 2.5px 4px !important;
                    box-shadow: none !important;
                }
                #printContainer .export-tx-table th.amt, #exportPaperContainer .export-paper-sheet .export-tx-table th.amt,
                #printContainer .export-tx-table td.amt, #exportPaperContainer .export-paper-sheet .export-tx-table td.amt {
                    text-align: right !important;
                    font-variant-numeric: tabular-nums !important;
                }
                .print-page-break-forced {
                    page-break-after: always !important;
                    break-after: page !important;
                    display: block !important;
                }
                .print-page-break-before-forced {
                    page-break-before: always !important;
                    break-before: page !important;
                    display: block !important;
                }
                .print-page-break-auto {
                    page-break-after: auto !important;
                    break-after: auto !important;
                }
                /* Un titre de tableau reste avec son tableau */
                #printContainer .analytics-card-header {
                    break-after: avoid !important;
                    page-break-after: avoid !important;
                }
                #printContainer [data-type], #exportPaperContainer .export-paper-sheet [data-type] {
                    display: block !important;
                    page-break-inside: auto !important;
                    break-inside: auto !important;
                }
                #printContainer .data-table, #exportPaperContainer .export-paper-sheet .data-table {
                    min-width: 0 !important;
                    page-break-inside: auto !important;
                    break-inside: auto !important;
                }
                #printContainer .data-table tr, #exportPaperContainer .export-paper-sheet .data-table tr {
                    page-break-inside: avoid !important;
                    break-inside: avoid !important;
                }
                .app-toast, .toast, [class*="toast"] {
                    display: none !important;
                    visibility: hidden !important;
                }
                @media print {
                    #printContainer {
                        min-height: 0 !important;
                    }
                    .export-paper-sheet, #exportPaperSheet, .export-paper-page {
                        background-image: none !important;
                        box-shadow: none !important;
                        margin: 0 !important;
                        padding: 0 !important;
                        border-radius: 0 !important;
                        min-height: 0 !important;
                        height: auto !important;
                        page-break-after: always !important;
                        break-after: page !important;
                    }
                    .export-paper-sheet:last-child, #exportPaperSheet:last-child, .export-paper-page:last-child {
                        page-break-after: auto !important;
                        break-after: auto !important;
                    }
                    .export-page-header-indicator, .no-print {
                        display: none !important;
                    }
                }
            </style>
        `;

        const periodLabel = useCustomRange
            ? `${window.i18n.t('export_org_fiscal_year_label') || 'Exercice'} : ${formatDate(customStart)} — ${formatDate(customEnd)}`
            : `${window.i18n.t('export_org_fiscal_year_label') || 'Exercice'} ${selectedYear}`;

        let orgHeaderBlockHtml = '';
        if (isOrgMode && (headerTitle || headerLogoB64)) {
            const logoHtml = headerLogoB64
                ? `<img src="${headerLogoB64}" style="max-height:75px;max-width:180px;object-fit:contain;">`
                : `<span style="width:80px;"></span>`;
            const leftLogo = (headerLogoB64 && logoLeft) ? logoHtml : `<span style="min-width:80px;"></span>`;
            const rightLogo = (headerLogoB64 && logoRight) ? logoHtml : `<span style="min-width:80px;"></span>`;
            orgHeaderBlockHtml = `
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:24px;padding-bottom:16px;border-bottom:2px solid var(--border-color);gap:12px;">
                ${leftLogo}
                <div style="flex:1;text-align:center;">
                    <h1 style="font-size:22px;font-weight:800;margin:0 0 4px 0;color:var(--text-main);letter-spacing:-0.5px;">${window.escapeHtml(headerTitle || window.i18n.t('export_preset_annual') || 'Bilan Financier Annuel')}</h1>
                    <div style="font-size:12px;color:var(--text-muted);font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">${periodLabel}</div>
                </div>
                ${rightLogo}
            </div>`;
        }

        const { months, years, by_type } = printData || {};
        const revYears = (years || []).slice().reverse();

        // 1. Compte de résultat AG
        const compteResultatHtml = (isOrgMode && includeCompteResultatAg) ? this._generateCompteResultatAgHTML(options) : '';

        // 2. KPIs
        const {income:printTotalIncome, expenses:printTotalExpense, net:printNetResult} = reportTotals(by_type);
        const kpiCardsHtml = `
        <div style="display:flex; gap:12px; margin-bottom:20px; flex-wrap:wrap; page-break-inside:avoid;">
            <div style="flex:1; min-width:140px; background:#f0fdf4; border:1px solid rgba(16,185,129,0.3); border-radius:8px; padding:10px 14px;">
                <div style="font-size:10px; font-weight:700; text-transform:uppercase; color:#10b981;">${window.i18n.t('type_income') || 'Recettes'}</div>
                <div style="font-size:16px; font-weight:800; color:#10b981; margin-top:2px;">${formatCurrency(printTotalIncome)}</div>
            </div>
            <div style="flex:1; min-width:140px; background:#fef2f2; border:1px solid rgba(239,68,68,0.3); border-radius:8px; padding:10px 14px;">
                <div data-kpi-label="expense" style="font-size:10px; font-weight:700; text-transform:uppercase; color:#ef4444;">${window.i18n.t('export_kpi_expenses') || 'Dépenses'}</div>
                <div style="font-size:16px; font-weight:800; color:#ef4444; margin-top:2px;">${formatCurrency(printTotalExpense)}</div>
            </div>
            <div style="flex:1; min-width:140px; background:#eef2ff; border:1px solid rgba(99,102,241,0.3); border-radius:8px; padding:10px 14px;">
                <div data-kpi-label="net" style="font-size:10px; font-weight:700; text-transform:uppercase; color:#4f46e5;">${window.i18n.t('export_kpi_net') || 'Résultat net'}</div>
                <div style="font-size:16px; font-weight:800; color:${printNetResult >= 0 ? '#10b981' : '#ef4444'}; margin-top:2px;">${formatCurrency(printNetResult)}</div>
            </div>
        </div>`;

        // 3. Graphiques (analytics_print_charts.js) : répartition comme à l'écran (barres ou anneau), mois, solde, moyennes
        const PC = analyticsPrintCharts;
        let pieSvg = '';
        let barSvg = '';
        if (includePieChart && PC) {
            const pieCatList: {name:string;amount:number}[] = [];
            ['expense_fixed', 'expense_var'].forEach(tKey => {
                if (by_type && by_type[tKey] && by_type[tKey].totals_per_cat) {
                    Object.entries(by_type[tKey].totals_per_cat).forEach(([cName, cTotal]) => {
                        if (cTotal && cTotal > 0 && (!selectedCats.length || selectedCats.includes(cName))) {
                            pieCatList.push({ name: cName, amount: cTotal });
                        }
                    });
                }
            });
            pieCatList.sort((a, b) => b.amount - a.amount);
            pieSvg = PC.breakdownHTML(pieCatList, window.AnalyticsCharts ? window.AnalyticsCharts._style() : 'bars');
        }
        if (includeBarChart && PC) {
            const incomeByMonth: Amounts = {};
            const expenseByMonth: Amounts = {};
            (months || []).forEach(m => {
                incomeByMonth[m] = (by_type?.income?.totals_per_month?.[m]) || 0;
                expenseByMonth[m] = ((by_type?.expense_fixed?.totals_per_month?.[m]) || 0) + ((by_type?.expense_var?.totals_per_month?.[m]) || 0);
            });
            barSvg = PC.monthlyHTML(months || [], incomeByMonth, expenseByMonth, printData && printData.transfer_flow);
        }
        const trends = options.printTrends;
        const balanceChartHtml = PC && trends && isSecChecked('balance_chart')
            ? PC.balanceHTML(trends.history, trends.range, ProfileStorage.get('analytics_balance_compare') === '1', trends.noLoans) : '';
        const rhythmHtml = PC && trends && isSecChecked('rhythm') ? PC.rhythmHTML(trends.rhythm) : '';

        // 4. Balances table
        let balancesHtml = '';
        const activeAccounts = (accounts || []).filter(a => !a.is_closed);
        const balanceAccounts = activeAccounts.filter(a =>
            (!selectedBalanceIds.length || selectedBalanceIds.includes(a.id))
            && (!exportAccIds || !exportAccIds.length || exportAccIds.includes(a.id)));
        if (balanceAccounts.length > 0) {
            const totalBalance = balanceAccounts.reduce((sum, a) => sum + (a.balance || 0), 0);
            const balanceRows = balanceAccounts.map(a => {
                const c = /^#[0-9a-f]{3,8}$/i.test(a.color || '') ? a.color : '#3366ff';
                return `<tr>
                    <td style="padding:6px 12px;border-bottom:1px solid #eee;"><span style="color:${c};font-weight:600;">● ${window.escapeHtml(a.name)}</span></td>
                    <td style="padding:6px 12px;border-bottom:1px solid #eee;color:var(--text-muted);">${window.escapeHtml(a.type)}</td>
                    <td style="padding:6px 12px;border-bottom:1px solid #eee;text-align:right;font-weight:600;">${formatCurrency(a.balance)}</td>
                </tr>`;
            }).join('');

            balancesHtml = `
            <div data-export-balances style="margin-bottom:24px;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;page-break-inside:avoid;background:#ffffff;">
                <div style="background:#f8fafc;padding:10px 16px;border-bottom:1px solid #e2e8f0;">
                    <strong style="font-size:13px;color:#0f172a;">${window.i18n.t('export_balance_title') || 'Situation des comptes'}</strong>
                    <span style="float:right;font-size:11px;color:#64748b;">${new Date().toLocaleDateString(window.i18n.currentLang === 'en' ? 'en-US' : 'fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}</span>
                </div>
                <table style="width:100%;border-collapse:collapse;font-size:12px;background:#ffffff;">
                    <thead><tr style="background:#f8fafc;">
                         <th style="text-align:left;padding:6px 12px;border-bottom:1px solid #e2e8f0;color:#64748b;">${window.i18n.t('acc_th_name')}</th>
                        <th style="text-align:left;padding:6px 12px;border-bottom:1px solid #e2e8f0;color:#64748b;">${window.i18n.t('acc_th_type')}</th>
                        <th style="text-align:right;padding:6px 12px;border-bottom:1px solid #e2e8f0;color:#64748b;">${window.i18n.t('export_balance_current') || 'Solde actuel'}</th>
                    </tr></thead>
                    <tbody>${balanceRows}</tbody>
                    <tfoot><tr style="font-weight:700;background:#f8fafc;">
                        <td colspan="2" style="padding:8px 12px;border-top:2px solid #e2e8f0;color:#0f172a;">Total</td>
                        <td style="text-align:right;padding:8px 12px;border-top:2px solid #e2e8f0;color:#0f172a;">${formatCurrency(totalBalance)}</td>
                    </tr></tfoot>
                </table>
            </div>`;
        }

        // 5. Type tables
        const typeTableItems: {hasBreakBefore:boolean;html:string}[] = [];

        const reportTable = (type:string,data:TypeData) => {
            const categories = Object.fromEntries(Object.entries(data.categories).filter(([name]) => selectedCats.includes(name)));
            const inactive = Object.entries(data.inactive_by_cat || {}).filter(([name]) =>
                includeInactive && (!options.typesWithExclusions?.includes(type) || selectedCats.includes(name)));
            const visibleMonths = (months || []).filter(month => tabMode !== 'year' || month.slice(0,4) === selectedYear);
            return this.renderTypeTable(type,{...data,categories,inactive_by_cat:Object.fromEntries(inactive)},
                visibleMonths,revYears,includeInactive,true,parseFloat(tableSizeVal),selectedYearsTotals);
        };

        if (by_type) {
            const typeEntries = Object.entries(by_type).filter(([txType]) => selectedTypes.includes(txType));
            typeEntries.forEach(([txType, typeData], idx) => {
                const isFirst = idx === 0;
                const isLast = idx === typeEntries.length - 1;
                const hasTypeBreakBefore = !!typePageBreaks[txType];
                const extraSpacing = (!hasTypeBreakBefore && !isLast) ? '<br><br>' : '';
                typeTableItems.push({
                    hasBreakBefore: hasTypeBreakBefore && !isFirst,
                    html: `<div class="${hasTypeBreakBefore && !isFirst ? 'print-page-break-before-forced' : 'print-page-break-auto'}">` + reportTable(txType,typeData) + '</div>' + extraSpacing
                });
            });
        }
        if (includeInactive && printData && printData.inactive_types) {
            Object.entries(printData.inactive_types).forEach(([txType, typeData]) => {
                typeTableItems.push({
                    hasBreakBefore: false,
                    html: '<br><br><div class="print-page-break-auto">' + reportTable(txType,typeData) + '</div>'
                });
            });
        }

        // 6. Transactions list
        let txHtml = '';
        if (includeDetails) {
            let filteredTx = (allTx || []).filter(tx => {
                if (tx.is_skipped) return false;
                const dateStr = tx.date_operation || '';
                const yr = dateStr.split('-')[0];
                if (useCustomRange) {
                    const txDate = dateStr.substring(0, 10);
                    if ((customStart && txDate < customStart) || (customEnd && txDate > customEnd)) return false;
                } else {
                    if (yr !== selectedYear) return false;
                }
                if (!selectedTypes.includes(tx.type)) return false;
                if (exportAccIds && exportAccIds.length > 0) {
                    if (![tx.from_account_id,tx.to_account_id].some(id => id !== undefined && exportAccIds.includes(id))) return false;
                }
                let catMatches = false;
                if (tx.category && selectedCats.includes(tx.category)) catMatches = true;
                if (!tx.category && (selectedCats.includes('Sans catégorie') || selectedCats.includes('Uncategorized') || selectedCats.includes('—') || selectedCats.includes(''))) catMatches = true;
                if (!catMatches) return false;
                return true;
            });

            filteredTx.sort((a, b) => Date.parse(b.date_operation) - Date.parse(a.date_operation));

            if (filteredTx.length > 0) {
                const colWeightMap:Record<string,number> = {
                    dateSaisie: 9,
                    date: 9,
                    desc: 24,
                    type: 11,
                    cat: 14,
                    amount: 11,
                    recon: 11,
                    budget: 12,
                    depuis: 10,
                    vers: 10,
                    recurrence: 11,
                    slip: 11,
                    attachments: 9
                };
                const totalWeight = selectedCols.reduce((sum, col) => sum + (colWeightMap[col] || 10), 0) || 1;
                const getWidthPct = (col:string) => (((colWeightMap[col] || 10) / totalWeight) * 100).toFixed(1) + '%';

                let ths = '';
                if (selectedCols.includes('dateSaisie')) ths += `<th data-col="dateSaisie" style="width:${getWidthPct('dateSaisie')};text-align:left;padding:3px 4px;">${window.i18n.t('col_date_entry')}</th>`;
                if (selectedCols.includes('date')) ths += `<th data-col="date" style="width:${getWidthPct('date')};text-align:left;padding:3px 4px;">${window.i18n.t('col_date_op')}</th>`;
                if (selectedCols.includes('desc')) ths += `<th data-col="desc" style="width:${getWidthPct('desc')};text-align:left;padding:3px 4px;">${window.i18n.t('col_description')}</th>`;
                if (selectedCols.includes('type')) ths += `<th data-col="type" style="width:${getWidthPct('type')};text-align:left;padding:3px 4px;">${window.i18n.t('col_type')}</th>`;
                if (selectedCols.includes('cat')) ths += `<th data-col="cat" style="width:${getWidthPct('cat')};text-align:left;padding:3px 4px;">${window.i18n.t('col_category')}</th>`;
                if (selectedCols.includes('amount')) ths += `<th data-col="amount" class="amt" style="width:${getWidthPct('amount')};text-align:right;padding:3px 4px;">${window.i18n.t('col_amount')}</th>`;
                if (selectedCols.includes('recon')) ths += `<th data-col="recon" style="width:${getWidthPct('recon')};text-align:left;padding:3px 4px;">${window.i18n.t('col_reconciled')}</th>`;
                if (selectedCols.includes('budget')) ths += `<th data-col="budget" style="width:${getWidthPct('budget')};text-align:left;padding:3px 4px;">${window.i18n.t('col_envelope')}</th>`;
                if (selectedCols.includes('depuis')) ths += `<th data-col="depuis" style="width:${getWidthPct('depuis')};text-align:left;padding:3px 4px;">${window.i18n.t('col_from')}</th>`;
                if (selectedCols.includes('vers')) ths += `<th data-col="vers" style="width:${getWidthPct('vers')};text-align:left;padding:3px 4px;">${window.i18n.t('col_to')}</th>`;
                if (selectedCols.includes('recurrence')) ths += `<th data-col="recurrence" style="width:${getWidthPct('recurrence')};text-align:center;padding:3px 2px;">${window.i18n.t('col_recurrence')}</th>`;
                if (selectedCols.includes('slip')) ths += `<th data-col="slip" style="width:${getWidthPct('slip')};text-align:left;padding:3px 4px;">${window.i18n.t('col_slip')}</th>`;
                if (selectedCols.includes('attachments')) ths += `<th data-col="attachments" style="width:${getWidthPct('attachments')};text-align:center;padding:3px 2px;">${window.i18n.t('col_attachments')}</th>`;

                let trs = filteredTx.map(tx => {
                    let tds = '';
                    if (selectedCols.includes('dateSaisie')) tds += `<td style="padding:2.5px 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${formatDate(tx.date_saisie)}</td>`;
                    if (selectedCols.includes('date')) tds += `<td style="padding:2.5px 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${formatDate(tx.date_operation)}</td>`;
                    if (selectedCols.includes('desc')) {
                        const descEsc = escapeHtml(tx.description || '');
                        tds += `<td title="${descEsc}" style="padding:2.5px 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${descEsc}</td>`;
                    }
                    if (selectedCols.includes('type')) tds += `<td style="padding:2.5px 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${window.app.getTypeLabel(tx.type)}</td>`;
                    if (selectedCols.includes('cat')) {
                        const catEsc = escapeHtml(tx.category || '-');
                        tds += `<td title="${catEsc}" style="padding:2.5px 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${catEsc}</td>`;
                    }

                    if (selectedCols.includes('amount')) {
                        const amountColor = tx.type === 'income' ? '#16a34a' : (tx.type === 'transfer' ? '#6366f1' : '#0f172a');
                        tds += `<td class="amt" style="text-align:right;color:${amountColor};font-weight:700;padding:2.5px 4px;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${formatCurrency(tx.amount)}</td>`;
                    }

                    if (selectedCols.includes('recon')) tds += `<td style="padding:2.5px 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${formatDate(tx.reconciliation_date) || '-'}</td>`;
                    if (selectedCols.includes('budget')) {
                        const bName = (tx.budget_id && budgetsMap[tx.budget_id]) ? budgetsMap[tx.budget_id] : (tx.category && categoryToBudgetMap[tx.category]) ? categoryToBudgetMap[tx.category] : null;
                        const bNameEsc = escapeHtml(bName || '-');
                        tds += `<td title="${bNameEsc}" style="padding:2.5px 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${bNameEsc}</td>`;
                    }
                    if (selectedCols.includes('depuis')) tds += `<td style="padding:2.5px 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(tx.from_account_id ? accountsMap[tx.from_account_id] || '' : '')}</td>`;
                    if (selectedCols.includes('vers')) tds += `<td style="padding:2.5px 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(tx.to_account_id ? accountsMap[tx.to_account_id] || '' : '')}</td>`;
                    if (selectedCols.includes('recurrence')) tds += `<td style="text-align:center;padding:2.5px 2px;">${tx.recurrence_id || tx.is_monthly || tx.is_yearly ? '🔄' : '-'}</td>`;
                    if (selectedCols.includes('slip')) tds += `<td style="padding:2.5px 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(tx.slip_number || '-')}</td>`;
                    if (selectedCols.includes('attachments')) tds += `<td style="text-align:center;padding:2.5px 2px;">${tx.attachments ? '📎' : '-'}</td>`;

                    return `<tr>${tds}</tr>`;
                }).join('');

                txHtml = `
                <div class="export-transactions-detail-block" style="margin-top:20px;margin-bottom:20px;">
                    <div style="font-size:12px;font-weight:700;text-transform:uppercase;color:#0f172a;margin-bottom:8px;border-bottom:1px solid #e2e8f0;padding-bottom:4px;">
                        📑 ${window.i18n.t('export_sec_transactions_list') || 'Détail des opérations'} (${filteredTx.length})
                    </div>
                    <table class="data-table export-tx-table" style="--print-tx-size:${selectedCols.length >= 10 ? 6.5 : selectedCols.length >= 8 ? 7 : 8}px;--print-tx-pad:${selectedCols.length >= 10 ? 2 : 4}px;width:100%; border-collapse:collapse; font-size:8px;">
                        <thead><tr style="background:#f8fafc; color:#0f172a;">${ths}</tr></thead>
                        <tbody>${trs}</tbody>
                    </table>
                </div>`;
            } else {
                txHtml = `
                <div class="export-transactions-detail-block" style="margin-top:20px;margin-bottom:20px;">
                    <div style="font-size:12px;font-weight:700;text-transform:uppercase;color:#0f172a;margin-bottom:8px;border-bottom:1px solid #e2e8f0;padding-bottom:4px;">
                        📑 ${window.i18n.t('export_sec_transactions_list') || 'Détail des opérations'} (0)
                    </div>
                    <div style="font-size:11px;color:#64748b;font-style:italic;padding:8px 0;">${window.i18n.t('export_no_transactions') || 'Aucune opération trouvée pour les filtres sélectionnés.'}</div>
                </div>`;
            }
        }

        // 7. Quitus & Signature
        const quitusHtml = (isOrgMode && includeQuitusAg) ? this._generateQuitusAgHTML(options) : '';
        const signatureHtml = (includeSignature && !includeQuitusAg) ? this._generateSignatureBlockHTML() : '';

        // Assemblage en pages A4 discrètes
        let docHeader = '';
        if (!isOrgMode || !isSecChecked('header') || !orgHeaderBlockHtml) {
            docHeader = `<h2 style="margin-bottom: 20px;">${window.i18n.t('analytics_title')}</h2>`;
        }

        const pages: string[][] = [];
        let currentPageBlocks: string[] = [];

        const startNewPage = () => {
            if (currentPageBlocks.length > 0) {
                pages.push(currentPageBlocks);
                currentPageBlocks = [];
            }
        };

        // Header et titre sur la première page
        if (isOrgMode && isSecChecked('header') && orgHeaderBlockHtml) {
            currentPageBlocks.push(orgHeaderBlockHtml);
        } else if (docHeader) {
            currentPageBlocks.push(docHeader);
        }

        orderedSectionIds.forEach(secId => {
            if (secId.startsWith('page_break_')) {
                startNewPage();
                return;
            }
            if (!isSecChecked(secId)) return;
            if (secId === 'header') return; // Déjà placé en haut de la page 1

            if (secId === 'compte_resultat_ag' && compteResultatHtml) {
                currentPageBlocks.push(compteResultatHtml);
            } else if (secId === 'kpi' && kpiCardsHtml) {
                currentPageBlocks.push(kpiCardsHtml);
            } else if (secId === 'pie_chart' && pieSvg) {
                currentPageBlocks.push(`<div style="margin-bottom:20px;">${pieSvg}</div>`);
            } else if (secId === 'bar_chart' && barSvg) {
                currentPageBlocks.push(`<div style="margin-bottom:20px;">${barSvg}</div>`);
            } else if (secId === 'balance_chart' && balanceChartHtml) {
                currentPageBlocks.push(`<div style="margin-bottom:20px;">${balanceChartHtml}</div>`);
            } else if (secId === 'rhythm' && rhythmHtml) {
                currentPageBlocks.push(`<div style="margin-bottom:20px;">${rhythmHtml}</div>`);
            } else if (secId === 'balances' && balancesHtml) {
                currentPageBlocks.push(balancesHtml);
            } else if (secId === 'type_tables' && typeTableItems.length > 0) {
                typeTableItems.forEach(item => {
                    if (item.hasBreakBefore) {
                        startNewPage();
                    }
                    currentPageBlocks.push(item.html);
                });
            } else if (secId === 'transactions_list' && txHtml) {
                currentPageBlocks.push(txHtml);
            } else if (secId === 'quitus_ag' && quitusHtml) {
                currentPageBlocks.push(quitusHtml);
            } else if (secId === 'signature' && signatureHtml) {
                currentPageBlocks.push(signatureHtml);
            }
        });

        startNewPage();
        if (pages.length === 0) {
            pages.push(['<div style="color:#64748b;font-style:italic;padding:20px;text-align:center;">' + (window.i18n.t('export_no_section') || 'Aucune section sélectionnée') + '</div>']);
        }

        const totalPages = pages.length;
        const pagesHtml = pages.map((pBlocks, idx) => {
            const pageNum = idx + 1;
            const headerLabel = (window.i18n.t('export_page_header_title') || 'Début de page {page} / {total}')
                .replace('{page}', String(pageNum))
                .replace('{total}', String(totalPages));
            const footerLabel = (window.i18n.t('export_page_footer_title') || 'Fin de page {page} / {total}')
                .replace('{page}', String(pageNum))
                .replace('{total}', String(totalPages));
            const a4FormatLabel = window.i18n.t('export_page_a4_format') || 'Format A4 • Portrait (210 × 297 mm)';

            return `
            <div class="export-paper-sheet" data-page-index="${pageNum}">
                <!-- Début de page A4 -->
                <div class="export-page-header-indicator no-print">
                    <div class="export-page-header-pill">
                        <span class="export-page-num-badge">📄 ${headerLabel}</span>
                    </div>
                    <div class="export-page-format-badge">
                        <span>${a4FormatLabel}</span>
                    </div>
                </div>

                <!-- Contenu de la page -->
                <div class="export-page-content-wrapper">
                    ${pBlocks.join('')}
                </div>

                <!-- Fin de page A4 -->
                <div class="export-page-footer-indicator no-print">
                    <div class="export-page-footer-line"></div>
                    <div class="export-page-footer-bar">
                        <span class="export-page-footer-text">📑 Sesterix • ${footerLabel}</span>
                        <span class="export-page-footer-cut-tag">Fin de feuille A4 ✂️</span>
                    </div>
                </div>
            </div>`;
        }).join('');

        return styleBlock + pagesHtml;
    },

    _generateCompteResultatAgHTML(options: ReportOptions) {
        const { printData, selectedCats, accounts, selectedBalanceIds, exportAccIds, months, customStart, customEnd, selectedYear, useCustomRange } = options;
        const by_type = printData?.by_type;
        if (!by_type) return '';

        const incomeCats = by_type.income?.totals_per_cat || {};
        const incomeEntries = Object.entries(incomeCats)
            .filter(([cat]) => !selectedCats || selectedCats.includes(cat))
            .sort((a, b) => b[1] - a[1]);
        const totalOperatingIncome = incomeEntries.reduce((sum, [, amt]) => sum + amt, 0);

        const expenseEntries: [string,number][] = [];
        ['expense_fixed', 'expense_var'].forEach(tKey => {
            if (by_type[tKey]?.totals_per_cat) {
                Object.entries(by_type[tKey].totals_per_cat).forEach(([cat, amt]) => {
                    if (!selectedCats || selectedCats.includes(cat)) {
                        expenseEntries.push([cat, amt]);
                    }
                });
            }
        });
        expenseEntries.sort((a, b) => b[1] - a[1]);
        const totalOperatingExpense = expenseEntries.reduce((sum, [, amt]) => sum + amt, 0);

        const netResult = totalOperatingIncome - totalOperatingExpense;
        const isSurplus = netResult >= 0;
        const statusLabel = isSurplus ? (window.i18n.t('export_org_surplus') || 'EXCÉDENT') : (window.i18n.t('export_org_deficit') || 'DÉFICIT');
        const netResultColor = isSurplus ? '#10b981' : '#ef4444';

        const activeAccounts = (accounts || []).filter(a => !a.is_closed && !a.is_loan
            && (!selectedBalanceIds || !selectedBalanceIds.length || selectedBalanceIds.includes(a.id))
            && (!exportAccIds || !exportAccIds.length || exportAccIds.includes(a.id)));
        const totalCash = activeAccounts.reduce((sum, a) => sum + (a.balance || 0), 0);
        const numMonths = (months && months.length > 0) ? months.length : 12;
        const avgMonthlyExpense = totalOperatingExpense / numMonths;
        const runwayMonths = avgMonthlyExpense > 0 ? (totalCash / avgMonthlyExpense).toFixed(1) : '∞';

        const periodLabel = useCustomRange
            ? (window.i18n.t('export_org_fiscal_year_period') || 'Exercice du {start} au {end}').replace('{start}', formatDate(customStart)).replace('{end}', formatDate(customEnd))
            : `${window.i18n.t('export_org_fiscal_year_label') || 'Exercice'} ${selectedYear}`;

        const incomeRowsHtml = incomeEntries.length > 0
            ? incomeEntries.map(([cat, amt]) => {
                const pct = totalOperatingIncome > 0 ? ((amt / totalOperatingIncome) * 100).toFixed(1) : '0.0';
                return `<tr>
                    <td style="padding:4px 6px;border-bottom:1px solid #f1f5f9;font-weight:500;color:#0f172a;">${window.escapeHtml(cat)}</td>
                    <td style="padding:4px 6px;border-bottom:1px solid #f1f5f9;text-align:right;color:#10b981;font-weight:600;">${formatCurrency(amt)} <span style="font-size:9px;color:#94a3b8;font-weight:400;">(${pct}%)</span></td>
                </tr>`;
            }).join('')
            : `<tr><td colspan="2" style="padding:8px;text-align:center;color:#94a3b8;font-style:italic;">${window.i18n.t('export_org_no_income') || 'Aucune recette sur la période'}</td></tr>`;

        const expenseRowsHtml = expenseEntries.length > 0
            ? expenseEntries.map(([cat, amt]) => {
                const pct = totalOperatingExpense > 0 ? ((amt / totalOperatingExpense) * 100).toFixed(1) : '0.0';
                return `<tr>
                    <td style="padding:4px 6px;border-bottom:1px solid #f1f5f9;font-weight:500;color:#0f172a;">${window.escapeHtml(cat)}</td>
                    <td style="padding:4px 6px;border-bottom:1px solid #f1f5f9;text-align:right;color:#ef4444;font-weight:600;">${formatCurrency(amt)} <span style="font-size:9px;color:#94a3b8;font-weight:400;">(${pct}%)</span></td>
                </tr>`;
            }).join('')
            : `<tr><td colspan="2" style="padding:8px;text-align:center;color:#94a3b8;font-style:italic;">${window.i18n.t('export_org_no_expense') || 'Aucune dépense sur la période'}</td></tr>`;

        return `
        <div style="margin-bottom:24px; border:1px solid #e2e8f0; border-radius:10px; overflow:hidden; page-break-inside:avoid; background:#ffffff;">
            <div style="background:#f8fafc; padding:10px 16px; border-bottom:1px solid #e2e8f0; display:flex; justify-content:space-between; align-items:center;">
                <strong style="font-size:12px; text-transform:uppercase; letter-spacing:0.5px; color:#0f172a;">📊 ${window.i18n.t('export_org_statement_title') || 'COMPTE DE RÉSULTAT SIMPLIFIÉ'}</strong>
                <span style="font-size:11px; font-weight:700; color:#4f46e5;">${periodLabel}</span>
            </div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:0;">
                <div style="padding:12px 14px; border-right:1px solid #e2e8f0;">
                    <div style="font-size:11px; font-weight:700; color:#10b981; margin-bottom:8px; border-bottom:1px solid rgba(16,185,129,0.2); padding-bottom:4px; text-transform:uppercase;">
                        ${window.i18n.t('export_org_operating_income') || "PRODUITS D'EXPLOITATION (RECETTES)"}
                    </div>
                    <table style="width:100%; border-collapse:collapse; font-size:11px; background:#ffffff;">
                        <tbody>${incomeRowsHtml}</tbody>
                        <tfoot>
                            <tr style="font-weight:700; border-top:1px solid #e2e8f0; background:#f0fdf4;">
                                <td style="padding:6px; color:#0f172a;">${window.i18n.t('export_org_total_income') || 'Total Produits'}</td>
                                <td style="text-align:right; padding:6px; color:#10b981;">${formatCurrency(totalOperatingIncome)}</td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
                <div style="padding:12px 14px;">
                    <div style="font-size:11px; font-weight:700; color:#ef4444; margin-bottom:8px; border-bottom:1px solid rgba(239,68,68,0.2); padding-bottom:4px; text-transform:uppercase;">
                        ${window.i18n.t('export_org_operating_expense') || "CHARGES D'EXPLOITATION (DÉPENSES)"}
                    </div>
                    <table style="width:100%; border-collapse:collapse; font-size:11px; background:#ffffff;">
                        <tbody>${expenseRowsHtml}</tbody>
                        <tfoot>
                            <tr style="font-weight:700; border-top:1px solid #e2e8f0; background:#fef2f2;">
                                <td style="padding:6px; color:#0f172a;">${window.i18n.t('export_org_total_expense') || 'Total Charges'}</td>
                                <td style="text-align:right; padding:6px; color:#ef4444;">${formatCurrency(totalOperatingExpense)}</td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
            </div>
            <div style="background:#f8fafc; padding:10px 16px; border-top:1px solid #e2e8f0; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;">
                <div>
                    <span style="font-size:11px; font-weight:700; text-transform:uppercase; color:#0f172a;">${(window.i18n.t('export_org_surplus_deficit') || "RÉSULTAT NET D'EXERCICE ({status})").replace('{status}', statusLabel)} : </span>
                    <span style="font-size:15px; font-weight:800; color:${netResultColor}; margin-left:6px;">${formatCurrency(netResult)}</span>
                </div>
                <div style="font-size:11px; color:#64748b; display:flex; gap:16px;">
                    <span>${window.i18n.t('export_org_runway_metric') || 'Réserve opérationnelle'} : <strong style="color:#0f172a;">${(window.i18n.t('export_org_runway_months') || '{count} mois').replace('{count}', runwayMonths)}</strong></span>
                    <span>${window.i18n.t('export_org_available_cash') || 'Trésorerie disponible'} : <strong data-export-cash style="color:#0f172a;">${formatCurrency(totalCash)}</strong></span>
                </div>
            </div>
        </div>`;
    },

    _generateQuitusAgHTML(options: ReportOptions) {
        const { agDate, printData } = options;
        const by_type = printData?.by_type;
        const {net:netResult} = reportTotals(by_type);
        const isSurplus = netResult >= 0;
        const netFormatted = formatCurrency(Math.abs(netResult));
        const treasurerStatement = isSurplus
            ? (window.i18n.t('export_org_treasurer_surplus') || 'Arrêté sincère et conforme faisant apparaître un excédent net de {amount}.')
            : (window.i18n.t('export_org_treasurer_deficit') || 'Arrêté sincère et conforme faisant apparaître un déficit net de {amount}.');

        return `
        <div style="margin-top:24px; padding:16px 20px; border:1px solid #e2e8f0; border-radius:10px; background:#f8fafc; page-break-inside:avoid;">
            <div style="font-size:12px; font-weight:700; text-transform:uppercase; color:#0f172a; margin-bottom:8px; border-bottom:1px solid #e2e8f0; padding-bottom:4px;">
                ✍️ ${window.i18n.t('export_sec_quitus_ag') || 'Certification & Quitus d\'Assemblée Générale'}
            </div>
            <p style="font-size:11px; color:#64748b; line-height:1.5; margin:0 0 16px 0;">
                ${window.i18n.t('export_org_quitus_text') || 'Le présent rapport financier a été certifié conforme aux comptes et écritures de Sesterix et soumis à l\'approbation de l\'Assemblée Générale Ordinaire.'}
                ${agDate ? ` — <strong style="color:#0f172a;">${(window.i18n.t('export_org_ag_of') || 'Assemblée Générale du {date}').replace('{date}', formatDate(agDate))}</strong>.` : ''}
            </p>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:20px;">
                <div style="border:1px dashed #cbd5e1; border-radius:8px; padding:12px; background:#fff;">
                    <div style="font-size:11px; font-weight:700; color:#0f172a; margin-bottom:4px;">
                        ${window.i18n.t('export_org_sign_treasurer') || 'Le / La Trésorier(e)'}
                    </div>
                    <div style="font-size:10px; color:#64748b; margin-bottom:30px;">
                        ${treasurerStatement.replace('{amount}', `<strong style="color:#0f172a;">${netFormatted}</strong>`)}
                    </div>
                    <div style="border-top:1px dotted #cbd5e1; padding-top:4px; font-size:10px; color:#94a3b8; display:flex; justify-content:space-between;">
                        <span>${window.i18n.t('export_org_date_signature') || 'Date & Signature'}</span>
                    </div>
                </div>
                <div style="border:1px dashed #cbd5e1; border-radius:8px; padding:12px; background:#fff;">
                    <div style="font-size:11px; font-weight:700; color:#0f172a; margin-bottom:4px;">
                        ${window.i18n.t('export_org_sign_president') || 'Le / La Président(e)'}
                    </div>
                    <div style="font-size:10px; color:#64748b; margin-bottom:30px;">
                        ${window.i18n.t('export_org_president_statement') || 'Quitus approuvé et accordé par l\'Assemblée Générale pour l\'exercice clos.'}
                    </div>
                    <div style="border-top:1px dotted #cbd5e1; padding-top:4px; font-size:10px; color:#94a3b8; display:flex; justify-content:space-between;">
                        <span>${window.i18n.t('export_org_date_signature') || 'Date & Signature'}</span>
                    </div>
                </div>
            </div>
        </div>`;
    },

});
