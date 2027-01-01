import {importDialogState} from '../import/importDialogState';
import {BankLoading,useBankAction} from '../banking/useBankAction';
import {JournalPendingOperations, type JournalPending} from '../banking/PendingOperations';
import {VirtualRows, type VirtualTable} from './VirtualTable';
import {TransactionRow, type LedgerTransaction, type RowServices} from './TransactionRow';
import {useLedgerFilters} from './useLedgerFilters';
import type {LedgerFilterControl, LedgerFilterValues} from './ledgerFilterValues';
import type {CSSProperties, ReactNode, Ref} from 'react';
import {BackgroundSyncButton} from '../banking/BackgroundSyncButton';
import { CategoryFilter } from './CategoryFilter';
import type { HistoryFilterChoices } from './historyFilterChoices';
import { TransactionTotals, type Totals } from './TransactionTotals';
import { transactionColumnCss } from './transactionColumnCss';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { PayPeriod, type PayPeriodData, type PeriodDirection } from './PayPeriod';
import { TransactionColumns, transactionColumns, type ColumnsProps } from './TransactionColumns';
import {LineIcon} from '../layout/LineIcon';
import {openPurchaseCaptures} from '../chat/PurchaseCaptureDialog';
import {useCaptureDrop} from '../chat/useCaptureDrop';
import {LedgerDisplayMenu} from './LedgerDisplayMenu';
import {categoryKey, categoryOrder, groupDone, groupTotal, pendingFirst} from './ledgerGroups';
import {isOrgPeriod, orgPeriodChoices, orgPeriodRange} from './orgPeriod';
import type {RowGroups} from './VirtualTable';
import {createLedgerSelection, SelectAll, SelectGroup, SelectionBar, type BulkKind} from './ledgerSelection';
import {isSortColumn, nextSort, sortChoices, sortDirection} from './ledgerSort';
import {openOverlay} from '../layout/systemBack';
import {ColumnResizer, naturalWidth} from './ColumnResizer';
import {clampWidth, columnWidths, resizeEdge, widthClass, withWidth, type WidthClass} from './columnWidths';
import type {Column} from './columnPreferences';

export interface TransactionsProps extends ColumnsProps {
    filterControl?:Ref<LedgerFilterControl>;
    tableControl?:Ref<VirtualTable<LedgerTransaction>>;
    rowServices?:RowServices;
    pending?:JournalPending|null;
    categoryFilter?: { items:string[]; selected:string[]; change(selected:string[]):void; matches(value:string, query:string):boolean };
    filterCount?: number;
    filterChoices?: HistoryFilterChoices;
    payPeriod?: PayPeriodData | null; formatDate(value: string): string;
    totals?: Totals; money(value: number): string;
    drilldown: boolean; periodOpen: boolean;
    // Regroupement par catégorie et état replié par défaut des groupes, retenus par vue
    grouping?: Grouping;
    actions: {
        grouping?(value: Grouping): void;
        // « Non-rapproché avant paie » basculé à la main : seul ce geste est retenu, pas le raccourci du panneau des comptes
        unreconciled?(value: boolean): void;
        navigatePeriod(direction: PeriodDirection): void; skipPeriod(): void;
        back(): void; pending(anchor: HTMLElement): void; period(open:boolean): void;
        importFile(): void; sync(): void; automations(): void; add(): void;
        filter(): void; changePeriod(): void; resetCategories(): void;
        // Historique : même catégorie ou même nom pour les opérations cochées
        bulkEdit?(kind: BulkKind, rows: LedgerTransaction[], anchor: HTMLElement, done: () => void): void;
    };
}

export interface Grouping { enabled: boolean; collapsed: boolean; pendingFirst?: boolean }

const monthButton = { padding: '0 6px', fontSize: 11, height: 26, lineHeight: 1, borderRadius: 6, border: '1px solid var(--border-color)', background: 'var(--bg-surface)', cursor: 'pointer' };
const dateInput = { minWidth: 110, height: 36, fontSize: 12, padding: '2px 6px', borderRadius: 10 };
function Filters({ view, t, config, actions, filterCount = 0, filterChoices, categoryFilter, filterControl, draft, groups, regroup, select }: TransactionsProps & {draft:ReturnType<typeof useLedgerFilters>; groups:Grouping; regroup(value:Grouping):void; select?:ReactNode}) {
    const {values,update} = draft;
    function change(patch:Partial<LedgerFilterValues>) {
        update(patch);
        actions.filter();
    }
    const journal = view === 'timeline';
    const [open, setOpen] = useState(false);
    const pillLabel = (icon: string, key: string) => <span className="filter-pill-label"><LineIcon name={icon} /> <span>{t(key)}</span></span>;
    const months = filterChoices?.years.flatMap(([, group]) => group.map(option => option.value)) ?? [];
    const monthIndex = months.indexOf(values.month);
    const organisation = String(config.enable_org_mode) === 'true';
    function changePeriod(patch:Partial<LedgerFilterValues>) {
        update(patch.period === 'current' ? {...patch, periodIndex:0} : patch);
        actions.changePeriod();
    }
    const monthNav = (delta: number) => <button id={delta < 0 ? 'historyMonthPrevBtn' : 'historyMonthNextBtn'} className="btn btn-secondary" style={{...monthButton, display:monthIndex >= 0 && months[monthIndex-delta] ? 'inline-block' : 'none'}} onClick={() => change({month:months[monthIndex-delta]})}
        title={t(delta < 0 ? 'transaction_prev_month' : 'transaction_next_month')}><LineIcon name={delta < 0 ? 'caret-left' : 'caret-right'}/></button>;
    return <div id={view + 'FilterBar'} className={'view-filter-bar' + (open ? ' mobile-filters-open' : '')} style={{ marginBottom: 0 }}>
        <div className="view-filter-group">
            <input id={view + 'Search'} className="inline-input" placeholder={t('ph_search')} value={values.query} onChange={event=>change({query:event.currentTarget.value})} style={{ minWidth: 140, maxWidth: journal ? 200 : 180, height: 36, fontSize: 12.5, padding: '0 10px', borderRadius: 10 }} />
            <button type="button" className="btn btn-secondary mobile-filters-toggle" onClick={() => setOpen(!open)} aria-expanded={open}><span>{t('label_filters')}</span> <span className="mobile-filters-count" hidden={!filterCount}>{filterCount}</span></button>
            <div className="filter-pill" style={journal ? undefined : { padding: '0 6px 0 10px' }}>{pillLabel('calendar-blank','budget_label_period')}
                {journal ? organisation ? <select className="filter-pill-select" id="timelineOrgPeriod" value={values.range} style={{ minWidth:120 }}
                    onChange={event => {
                        const range = event.currentTarget.value;
                        // « Dates précises » part des bornes de la période affichée jusque-là
                        const previous = isOrgPeriod(values.range) ? orgPeriodRange(values.range) : null;
                        changePeriod(range === 'custom' && previous ? {range, ...previous} : {range});
                    }}>
                    {orgPeriodChoices.map(key => <option key={key} value={key}>{t('filter_org_period_' + key)}</option>)}
                </select> : <select className="filter-pill-select" id="timelineReconciledPeriod" value={values.period} style={{ minWidth:120 }} onChange={event => changePeriod({period:event.currentTarget.value})}>
                    {['current','plus_5','plus_15','plus_30','all'].map(key => <option key={key} value={key}>{t('filter_period_' + key)}</option>)}
                </select> : <>{monthNav(-1)}<select className="filter-pill-select" id="historyMonthFilter" value={values.month} style={{ minWidth: 115 }} onChange={event => change({month:event.currentTarget.value})}><option value="">{t('filter_all_months')}</option>
                    {filterChoices?.years.map(([year, months]) => <optgroup key={year} label={year}>
                        {months.map(month => <option key={month.value} value={month.value}>{month.label}</option>)}
                    </optgroup>)}
                </select>{monthNav(1)}</>}
            </div>
            {journal && <div id="timelineDateRange" style={{ display: organisation && values.range === 'custom' ? 'flex' : 'none', alignItems: 'center', gap: 4 }}>
                <input id="timelineStartDate" className="inline-input" type="date" value={values.start} style={dateInput} onChange={event => changePeriod({start:event.currentTarget.value})} />
                <span style={{ color: 'var(--text-muted)', fontSize: 11, fontWeight: 500 }}>{t('filter_range_to')}</span>
                <input id="timelineEndDate" className="inline-input" type="date" value={values.end} style={dateInput} onChange={event => changePeriod({end:event.currentTarget.value})} />
            </div>}
            <div className="filter-pill">{pillLabel('tag','col_type')}<select id={view + 'TypeFilter'} value={values.type} className="filter-pill-select" style={{ minWidth: journal ? 100 : 110 }} onChange={event=>change({type:event.currentTarget.value})}>
                <option value="">{t('filter_all_types')}</option>
                {['expense_fixed','expense_var','income','transfer'].map(key => <option key={key} value={key}>{t('type_' + key)}</option>)}
            </select></div>
            {!journal && <div className="filter-pill">{pillLabel('bank','label_account')}<select id="historyAccountFilter" value={values.account} className="filter-pill-select" style={{ minWidth: 120 }} onChange={event => change({account:event.currentTarget.value})}><option value="">{t('filter_all_accounts')}</option>
                {filterChoices?.accounts.map(account => <option key={account.value} value={account.value}>{account.label}</option>)}
            </select></div>}
            {!journal && <div className="filter-pill ledger-sort-pill">{pillLabel('list-magnifying-glass','ledger_sort_by')}<select id="historySort" value={sortChoices.includes(values.sort) ? values.sort : ''} className="filter-pill-select" onChange={event => change({sort:event.currentTarget.value})}>
                {sortChoices.map(choice => <option key={choice} value={choice}>{t('ledger_sort_' + (choice || 'date:desc').replace(':', '_'))}</option>)}
            </select></div>}
            {categoryFilter && <CategoryFilter id={view + 'CategoryFilter'} journal={journal} t={t} {...categoryFilter}
                selected={filterControl ? values.categories : categoryFilter.selected}
                change={categories => {update({categories});categoryFilter.change(categories);}}/>}
            <button className="btn btn-secondary" style={{ padding: '0 8px', fontSize: 13, borderRadius: 8, height: 36, lineHeight: '36px', minHeight: 36 }} onClick={actions.resetCategories} title={t('filter_reset_categories')}>↺</button>
        </div>
        <div className="view-filter-toggles ledger-display-tools">
            {select}
            {groups.enabled && <button type="button" id={view + 'GroupsFold'} className="btn btn-secondary ledger-groups-fold"
                title={t(groups.collapsed ? 'ledger_groups_expand_all' : 'ledger_groups_collapse_all')} aria-label={t(groups.collapsed ? 'ledger_groups_expand_all' : 'ledger_groups_collapse_all')}
                onClick={() => regroup({...groups, collapsed:!groups.collapsed})}><LineIcon name={groups.collapsed ? 'caret-down' : 'caret-right'} /></button>}
            <LedgerDisplayMenu label={t('filter_display')} options={[
                {id:view + 'GroupFilter', label:t('filter_group_by_category'), tooltip:t('tooltip_filter_group_by_category'), checked:groups.enabled, active:groups.enabled,
                    change:enabled => regroup({...groups, enabled}),
                    choice:{label:t('ledger_group_order'), value:groups.pendingFirst ? 'pending' : 'alpha', change:value => regroup({...groups, pendingFirst:value === 'pending'}),
                        options:[{value:'alpha', label:t('ledger_group_order_alpha')}, {value:'pending', label:t('ledger_group_order_pending')}]}},
                ...journal && organisation ? [{id:'timelineLateFilter', label:t('filter_late_reconciliations'), tooltip:t('tooltip_filter_late_reconciliations'),
                    checked:values.late, active:!values.late, change:(late:boolean) => changePeriod({late})}] : [],
                ...journal && organisation ? [] : [{id:view + 'UnreconciledFilter', label:t('filter_unreconciled_before_pay'), tooltip:t('tooltip_filter_unreconciled'),
                    checked:values.unreconciled, active:values.unreconciled, change:(unreconciled:boolean) => {actions.unreconciled?.(unreconciled); change({unreconciled});}}],
                ...config.enable_attachments === 'true' ? [{id:view + 'AttachmentFilter', label:t('filter_attachments'), tooltip:t('tooltip_filter_attachments'),
                    checked:values.attachments, active:values.attachments, change:(attachments:boolean) => change({attachments})}] : [],
            ]} />
        </div>
    </div>;
}

// En-tête d'un groupe : nom de la catégorie, nombre d'opérations et total ; un clic replie ou déplie.
// Le texte est grisé quand tout le groupe est rapproché
export function GroupHeader({label, rows, open, toggle, t, money}: {label:string; rows:LedgerTransaction[]; open:boolean; toggle():void; t(key:string):string; money(value:number):string}) {
    const total = groupTotal(rows);
    const color = total.kind === 'income' || (total.kind === 'net' && total.amount > 0) ? 'var(--color-income)'
        : total.kind === 'transfer' ? 'var(--color-transfer)' : total.kind === 'net' && total.amount < 0 ? 'var(--color-expense)' : undefined;
    return <button type="button" className={'ledger-group-toggle' + (groupDone(rows) ? ' ledger-group-done' : '')} aria-expanded={open} onClick={toggle}>
        <LineIcon name={open ? 'caret-down' : 'caret-right'} />
        <span className="ledger-group-name">{label}</span>
        <span className="ledger-group-count">{t(rows.length > 1 ? 'ledger_group_count' : 'ledger_group_count_one').replaceAll('{count}', String(rows.length))}</span>
        <span className="ledger-group-total privacy-blur" style={{color}}>{money(total.amount)}</span>
    </button>;
}

export function TransactionsScreen(props: TransactionsProps) {
    const {launcher}=useSyncExternalStore(importDialogState.subscribe,importDialogState.read);
    const { view, drilldown, actions, t } = props;
    const review=useBankAction('pending-review');
    const [periodOpen,setPeriodOpen]=useState(props.periodOpen);
    const draft=useLedgerFilters(props.filterControl);
    const journal = view === 'timeline';
    const [groups, setGroups] = useState<Grouping>(() => props.grouping ?? {enabled:false, collapsed:false});
    // Groupes ouverts ou fermés à la main depuis l'arrivée sur la vue ; « Tout replier / déplier » les remet à l'état par défaut
    const [opened, setOpened] = useState<Record<string, boolean>>({});
    function regroup(value: Grouping) {
        if (value.collapsed !== groups.collapsed) setOpened({});
        setGroups(value);
        actions.grouping?.(value);
    }
    const {money} = props;
    const [selection] = useState(createLedgerSelection);
    const [selecting, setSelecting] = useState(false);
    const canSelect = !journal && !!actions.bulkEdit;
    function stopSelecting() {
        selection.clear();
        setSelecting(false);
    }
    // Ordinateur : dans la barre de filtres ; téléphone : dans le menu « ⋯ »
    const selectButton = (place: string, id?: string) => canSelect && <button type="button" id={id} className={'btn btn-secondary ' + place} aria-pressed={selecting}
        title={t('ledger_select_hint')} onClick={() => selecting ? stopSelecting() : setSelecting(true)}>
        <LineIcon name="check-circle" /> <span>{t('ledger_select')}</span></button>;
    useEffect(() => {
        if (!selecting) return;
        // Échap sort de la sélection, sauf quand il ferme d'abord une fenêtre ou la liste des catégories
        const escape = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !openOverlay() && !document.getElementById('categoryPickerPopover')) stopSelecting();
        };
        window.addEventListener('keydown', escape, true);
        return () => window.removeEventListener('keydown', escape, true);
    }, [selecting]);
    const rowGroups = useMemo<RowGroups<LedgerTransaction> | undefined>(() => {
        if (!groups.enabled) return undefined;
        const open = (key: string) => opened[key] ?? !groups.collapsed;
        const alphabetical = categoryOrder(document.documentElement.lang || 'fr');
        return {
            of: categoryKey, compare: groups.pendingFirst ? pendingFirst(alphabetical) : alphabetical, open,
            expand: key => setOpened(current => ({...current, [key]: true})),
            header: (key, rows) => {
                const head = <GroupHeader label={key || t('uncategorized')} rows={rows} open={open(key)} t={t} money={money}
                    toggle={() => setOpened(current => ({...current, [key]: !open(key)}))} />;
                return selecting ? <div className="ledger-group-select"><SelectGroup name={key || t('uncategorized')} rows={rows} selection={selection} t={t}/>{head}</div> : head;
            },
        };
    }, [groups, opened, t, money, selecting, selection]);
    const [actionsOpen, setActionsOpen] = useState(false);
    const actionsTrigger = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (!actionsOpen) return;
        const dismiss = (event: MouseEvent) => {
            if (event.target instanceof Node && !actionsTrigger.current?.contains(event.target)) setActionsOpen(false);
        };
        // Échap ferme le menu : c'est aussi le chemin du retour système (systemBack)
        const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setActionsOpen(false); };
        document.addEventListener('click', dismiss, true);
        document.addEventListener('keydown', escape);
        return () => {
            document.removeEventListener('click', dismiss, true);
            document.removeEventListener('keydown', escape);
        };
    }, [actionsOpen]);
    const [columnsOpen, setColumnsOpen] = useState(false);
    // Présentation téléphone du Journal jusqu'à 1024 px (tablette comprise), comme les cartes de VirtualTable
    const [mobile, setMobile] = useState(() => matchMedia('(max-width: 1024px)').matches);
    useEffect(() => {
        const query = matchMedia('(max-width: 1024px)');
        const resize = () => setMobile(query.matches);
        query.addEventListener('change', resize);
        return () => query.removeEventListener('change', resize);
    }, []);
    const header = useRef<HTMLDivElement>(null);
    const [stickyTop, setStickyTop] = useState<number>();
    useEffect(() => {
        const element = header.current;
        if (!element) return;
        const desktop = matchMedia('(min-width: 1025px)');
        const measure = () => {
            const top = parseFloat(getComputedStyle(element).top) || 0;
            setStickyTop(Math.max(0, Math.floor(element.offsetHeight + top) - 2));
        };
        const observer = new ResizeObserver(measure);
        const sync = () => {
            observer.disconnect();
            if (desktop.matches) {
                measure();
                observer.observe(element);
            } else {
                setStickyTop(undefined);
            }
        };
        sync();
        desktop.addEventListener('change', sync);
        return () => {
            observer.disconnect();
            desktop.removeEventListener('change', sync);
        };
    }, []);
    // Largeurs de colonnes : la classe suit la place dont dispose le tableau (fenêtre, résumé des comptes ouvert ou non)
    const tableBox = useRef<HTMLDivElement>(null);
    const columnStyle = useRef<HTMLStyleElement>(null);
    const [widthCls, setWidthCls] = useState<WidthClass>('medium');
    useLayoutEffect(() => {
        const box = tableBox.current;
        if (!box) return;
        const measure = () => { if (box.clientWidth) setWidthCls(widthClass(box.clientWidth)); };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(box);
        return () => observer.disconnect();
    }, []);
    const columnCss = transactionColumnCss(props.settings, widthCls, props.widths);
    // Pendant le glissement, seule la feuille de style change : les lignes ne sont pas redessinées
    function previewWidth(column: Column, px: number | null) {
        if (columnStyle.current) columnStyle.current.textContent = px === null ? columnCss
            : transactionColumnCss(props.settings, widthCls, withWidth({widths: props.widths ?? {}}, widthCls, column, px).widths);
    }
    function fitWidth(column: Column) {
        const cells = tableBox.current?.querySelectorAll<HTMLElement>('th.col-' + column + ', tbody tr[data-id] > td.col-' + column);
        let natural = 0;
        cells?.forEach(cell => { natural = Math.max(natural, naturalWidth(cell)); });
        return natural ? clampWidth(Math.ceil(natural) + 2) : null;
    }
    const resizer = (key: string) => {
        const column = key as Column;
        const edge = props.resize ? resizeEdge(column, props.settings) : null;
        return edge && <ColumnResizer edge={edge} label={t('cols_resize_label').replace('{column}', t(transactionColumns[column]))} hint={t('cols_resize_hint')} value={columnWidths(widthCls, props.widths)[column]}
            preview={px => previewWidth(column, px)} commit={px => props.resize?.(widthCls, column, px)} fit={() => fitWidth(column)} />;
    };
    const captureDrop=useCaptureDrop(journal,t('capture_link_drop_journal'));
    const pendingItems=(props.pending?.header.fresh ?? 0)+(props.pending?.header.confirmed ?? 0);
    const pendingCount=pendingItems || (props.pending?.difference ? '!' : '');
    const pendingLabel=t(!pendingItems && props.pending?.difference ? 'bank_sync_balance_diff' : 'bank_sync_pending_badge_short');
    const widget = journal && props.payPeriod && <div id="timelinePaycheckWidget" className={periodOpen ? 'mobile-period-open' : undefined}>
        <PayPeriod data={props.payPeriod} t={t} money={props.money} formatDate={props.formatDate} navigate={direction=>{
            const index=draft.values.periodIndex;
            draft.update({periodIndex:direction==='current' ? 0 : Math.max(0,index+(direction==='prev' ? 1 : -1))});
            actions.navigatePeriod(direction);
        }} skip={actions.skipPeriod}/>
    </div>;
    return <>
        {captureDrop}
        <style id={view + 'ColsStyle'} ref={columnStyle}>{columnCss}</style>
        <TransactionColumns {...props} open={columnsOpen} onClose={() => setColumnsOpen(false)} />
        <div ref={header} id={view + 'Header'} className={'view-header-sticky-container' + (actionsOpen ? ' mobile-actions-open' : '') + (pendingCount ? ' has-pending' : '')}>
            <div className="view-header-bar" style={{ position: 'static', margin: 0, padding: '0 0 10px 0' }}>
                <div className="view-header-title-group"><h2 className="view-header-title"><LineIcon name={journal ? 'notebook' : 'list-magnifying-glass'} size={20} className="view-title-ico" /> <span>{t(journal ? 'nav_timeline' : 'nav_history')}</span></h2>
                    {journal ? <>
                        <button id="btnMobilePendingSync" className={'btn btn-gold btn-sm mobile-pending-sync-btn' + (pendingCount ? ' active' : '')} title={t('bank_sync_pending_review_tooltip')} disabled={review.pending} onClick={e => {const anchor=e.currentTarget;void review.run(()=>actions.pending(anchor));}}>
                            {review.pending?<BankLoading label={t('loading')}/>:<><LineIcon name="clipboard-text" /> <span id="btnMobilePendingSyncLabel">{pendingLabel}</span> <span id="btnMobilePendingSyncCount" className="badge" style={{ background: 'rgba(0,0,0,0.3)', color: '#fff', padding: '1px 6px', borderRadius: 10, fontSize: 11, display:pendingCount ? 'inline-block' : undefined }}>{pendingCount || '0'}</span></>}
                        </button>
                        <button id="btnMobilePeriodToggle" hidden={!props.payPeriod} className={'btn btn-secondary btn-sm mobile-period-toggle' + (periodOpen ? ' is-open' : '')} aria-controls="timelinePaycheckWidget" aria-expanded={periodOpen} onClick={()=>{setPeriodOpen(!periodOpen);actions.period(!periodOpen);}}><LineIcon name="calendar-blank" /> <span>{t('label_period')}</span></button>
                    </> : <button id="btnHistoryBackToAnalytics" className={'btn btn-secondary toolbar-btn' + (drilldown ? ' visible' : '')} style={{ display: drilldown ? 'inline-flex' : 'none', alignItems: 'center', gap: 6, fontSize: 12.5, height: 34, borderRadius: 8, padding: '0 12px', fontWeight: 600, cursor: 'pointer' }} title={t('btn_back')} onClick={actions.back}><span><LineIcon name="caret-left"/></span> <span>{t('btn_back')}</span></button>}
                    <button className="btn btn-primary btn-sm sx-header-add" aria-label={t('btn_add_operation')} onClick={actions.add}><LineIcon name="plus" /> <span>{t('overview_operation_short')}</span></button>
                    <button className="btn btn-secondary btn-sm mobile-actions-toggle" ref={actionsTrigger} aria-expanded={actionsOpen} aria-label={t('label_more_actions')} title={t('label_more_actions')} onClick={() => setActionsOpen(!actionsOpen)}>⋯</button>
                </div>
                <div className="view-header-toolbar" role={actionsOpen ? 'menu' : undefined}>
                    {journal && <button id="btnTimelinePendingMenu" className="btn btn-secondary toolbar-btn mobile-pending-menu-item" disabled={review.pending} onClick={event => {const anchor=event.currentTarget;void review.run(()=>actions.pending(anchor));}} title={t('bank_sync_pending_review_tooltip')}>{review.pending?<BankLoading label={t('loading')}/>:<><LineIcon name="clipboard-text" /> <span className="pending-menu-label">{pendingLabel}</span> <span className="pending-menu-count badge" hidden={!pendingCount}>{pendingCount || '0'}</span></>}</button>}
                    {selectButton('toolbar-btn ledger-select-phone', 'btnHistorySelect')}
                    <button className="btn btn-secondary toolbar-btn" data-i18n="btn_columns" onClick={() => setColumnsOpen(true)}>{t('btn_columns')}</button>
                    <button id="btnImportStatement" className={'btn btn-secondary toolbar-btn'+(launcher==='idle' ? '' : ' btn-ai-'+launcher)} onClick={actions.importFile}><LineIcon name="upload-simple" /> <span data-i18n="btn_import_statement">{t('btn_import_statement')}</span></button>
                    {journal && <button id="btnTimelineCaptures" className="btn btn-secondary toolbar-btn" title={t('capture_link_intro')} onClick={()=>openPurchaseCaptures()}><LineIcon name="receipt" /> <span>{t('capture_link_title')}</span></button>}
                    <BackgroundSyncButton id={journal ? 'btnTimelineBgSync' : 'btnHistoryBgSync'}
                        className="btn btn-secondary toolbar-btn" t={t} run={actions.sync} />
                    <button id={journal ? 'btnTimelineAutomations' : 'btnOperationsAutomations'} className="btn btn-secondary toolbar-btn" title={t('op_automations_title')} onClick={actions.automations}><LineIcon name="steering-wheel" /> <span>{t('op_automations_btn')}</span></button>
                    <button className="btn btn-primary toolbar-btn mobile-fab" aria-label={t('btn_add_operation')} onClick={actions.add}><LineIcon name="plus" /> <span data-i18n="btn_add_operation">{t('btn_add_operation')}</span></button>
                </div>
            </div>
            <Filters {...props} draft={draft} groups={groups} regroup={regroup} select={selectButton('ledger-select-desktop')} />
            {journal && <div id="timelineGhostBox" style={{display:props.pending ? 'block':'none',marginTop:10}}>
                <div id="ghostRowsBox">{props.pending && <JournalPendingOperations key={props.pending.generation} pending={props.pending} t={t}/>}</div>
            </div>}
            {mobile && widget}
        </div>
        <div ref={tableBox} className="timeline-table-container" style={{ paddingBottom: 20 }}><table className={'data-table timeline-table mobile-card-table' + (selecting ? ' is-selecting' : '')} style={stickyTop === undefined ? undefined : {'--sticky-top':stickyTop + 'px'} as CSSProperties}>
            <thead><tr><th className="col-marker" />{selecting && <th className="col-select"><SelectAll selection={selection} t={t}/></th>}{Object.entries(transactionColumns).map(([key,label]) => !journal && isSortColumn(key)
                ? <th key={key} className={'col-' + key} aria-sort={sortDirection(draft.values.sort, key)}>
                    <button type="button" className="ledger-sort" title={t('ledger_sort_hint')} onClick={() => { draft.update({sort:nextSort(draft.values.sort, key)}); actions.filter(); }}>
                        <span data-i18n={label}>{t(label)}</span><LineIcon name="caret-down" size={12}/></button>{resizer(key)}</th>
                : <th key={key} className={'col-' + key} style={{ textAlign: key === 'recon' ? 'center' : undefined }}><span data-i18n={label}>{t(label)}</span>{resizer(key)}</th>)}
                <th className="col-actions" data-i18n="th_actions" style={{ textAlign: 'right' }}>{t('th_actions')}</th></tr></thead>
            {props.tableControl && props.rowServices ? <VirtualRows control={props.tableControl} groups={rowGroups} columns={Object.keys(transactionColumns).length + 2 + Number(selecting)}
                onRows={canSelect ? selection.setRows : undefined}
                id={journal ? 'timelineBody' : 'allOperationsBody'} empty={t(journal ? 'msg_no_operations_month' : 'msg_no_operations_period')}
                render={(tx,anchor,highlight) => <TransactionRow tx={tx} anchor={anchor} highlight={highlight} s={props.rowServices!} selection={selecting ? selection : undefined}/>}
                /> : <tbody id={journal ? 'timelineBody' : 'allOperationsBody'} />}
        </table></div>
        {journal ? !mobile && widget : <div id="historyTotalsFooter" className="view-footer" style={{ position: 'sticky', bottom: -32, margin: '0 -32px -32px -32px', background: 'var(--bg-surface)', padding: '12px 32px 32px', borderTop: '2px solid var(--border-color)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', boxShadow: '0 -4px 10px rgba(0,0,0,0.1)', zIndex: 50, fontWeight: 500 }}>{selecting ? <SelectionBar selection={selection} t={t} money={money} close={stopSelecting}
            edit={(kind, anchor) => actions.bulkEdit?.(kind, selection.chosen(), anchor, () => selection.clear())} /> : props.totals && <TransactionTotals totals={props.totals} t={t} money={props.money} />}</div>}
    </>;
}
