import { envelopeDraftPeriod, mountedBudgetEditors, type PreviewActions, type EditorView, type EnvelopeDraft } from './BudgetEditor';
import {openBulkDialog} from './BudgetDialogs';
import {renderDetailMessage,renderSavings,renderSpending,renderOperationList,type OperationRow,type AllocationInput} from './EnvelopeDetail';
import {renderAccountChoices,renderCategoryChoices,renderSelectedCategories,type OptionGroup} from './EnvelopeChoices';
import {categoryConflicts} from './conflicts';
import {controllerMethods} from '../controllerMethods';
import {errorMessage} from '../banking/vault';
import type {Category} from '../categories/types';
import type {Envelope,budgetRender} from './render';
import {t, tp} from './labels';
import {savingsAfterOverflow} from './envelopeTotals';

interface Operation {date:string|null; description:string; amount:number; is_income:boolean; category:string}
interface Allocation {id:number; account_id?:number; date:string; amount:number; note?:string}
function hostedTotals(allocations:Allocation[]) {
    const totals:Record<string,number> = {};
    for (const allocation of allocations) {
        const key = allocation.account_id ?? 'main';
        totals[key] = (totals[key] || 0) + allocation.amount;
    }
    return totals;
}

// Les plus récentes d'abord ; une opération sans date (enveloppe sans fin, projet) se range en tête, avec les prévues
const newestFirst = (a:{date:string|null}, b:{date:string|null}) => (b.date || '9999').localeCompare(a.date || '9999');
function operationRow(tx:Operation):OperationRow {
    return {date:tx.date,label:tx.description,amount:tx.amount,isIncome:tx.is_income,category:tx.category};
}

interface Action {id:number; action_id?:number; deleted_count:number}
interface PeriodOptions {isProject?:boolean; startDate?:string | null; endDate?:string | null; year?:number | null}
interface Host {
    accounts:NonNullable<Window['app']['accounts']>; budgets:Envelope[]; categories:Category[];
    selectedCategories:string[]; selectedAccountIds:number[]; catAverages:Record<string,{yearly_average:number}>;
    onAccountChange(ids:number[]):void; toggleCategorySelection(name:string,checked:boolean):void;
    getSelectedAccounts():number[]; _showOtherCatTypes?:boolean;
    _currentDetailYear?:number; _currentDetailMonth?:number; _detailArgs?:[number,string,number,number];
    _previewRequest?:{ key: string }; _previewTimer?:number;
    _pendingHighlightName?:string; monthlyMonth:string; yearlyYear:number;
    statusData?:{budgets:Envelope[]}; periodInfo?:{kind:string;start:string;end:string};
    customPeriod?:{enabled:boolean;start:string | null;end:string | null};
    savingsOverflow?:{total_savings:number;overflow_amount:number}; _envGroups?:Record<string,Envelope[]>;
    isPinned(id:number):boolean; loadAutopilotSuggestions?():Promise<void>; loadBudgets():Promise<void>; loadStatus():Promise<void>;
}

function categoryOwners(names:string[]|undefined) {
    return names && tp('bv_form_cat_in',{names:names.join(', ')},'dans {names}');
}

export const budgetModals = controllerMethods<Host & Pick<typeof budgetRender,'_envGauge' | 'togglePin'>>()({
    categoryQuery:'',
    renderAccountCheckboxes(selected?:number[]) {
        const container = document.getElementById('budgetAccountCheckboxes');
        const closed = new Set(this.accounts?.filter(a=>a.is_closed).map(a=>a.id));
        this.selectedAccountIds = (selected ?? this.selectedAccountIds ?? []).filter(id=>!closed.has(id));
        if (!container || !this.accounts) return;
        renderAccountChoices(container,{accounts:this.accounts,selected:this.selectedAccountIds,change:ids=>this.onAccountChange(ids)});
    },

    // Catégories qu'une autre enveloppe ouverte suit déjà sur une période (et des comptes) qui recoupent
    // ceux du formulaire : même règle que le serveur, qui refuserait l'enregistrement (double comptage)
    _catConflicts() {
        const isOrg = window.app?.config?.enable_org_mode === 'true';
        const draft = mountedBudgetEditors.get(this)?.draft();
        return this._conflictsFor({
            id: draft?.id ?? 0,
            period: envelopeDraftPeriod(draft),
            start: draft?.startDate,
            end: draft?.endDate,
            accounts: isOrg ? this.getSelectedAccounts() : [],
        });
    },

    _conflictsFor(query: Parameters<typeof categoryConflicts>[1]) {
        return categoryConflicts(this.budgets || [], query);
    },

    renderCatCheckboxes(selected: string[] = [],search?:string) {
        const term = search ?? this.categoryQuery;
        this.categoryQuery = term;
        const container = document.getElementById('budgetCatCheckboxes');
        if (!container) return;
        const period = envelopeDraftPeriod(mountedBudgetEditors.get(this)?.draft());
        const taken = this._catConflicts();

        // Dépenses d'abord ; revenus, neutres et autres repliés tant qu'on ne les cherche pas ;
        // les catégories déjà suivies ailleurs sont rassemblées à part, en fin de liste
        const order = ['expense_var', 'expense_fixed', 'income', 'neutral', 'other'];
        const isSpendType = (type:string) => type === 'expense_var' || type === 'expense_fixed';
        const visible = (this.categories || []).filter(c => !term || window.permissiveMatch(c.name, term));
        const groups:Record<string,Category[]> = {};
        const takenList = [];
        for (const c of visible) {
            if (taken[c.name]) { takenList.push(c); continue; }
            const key = order.includes(c.type) ? c.type : 'other';
            (groups[key] = groups[key] || []).push(c);
        }
        const showOthers = this._showOtherCatTypes || !!term
            || selected.some(n => { const c = (this.categories || []).find(x => x.name === n); return c && !isSpendType(c.type); });
        const avgFor = (name:string) => {
            const a = this.catAverages?.[name]?.yearly_average || 0;
            return period === 'yearly' ? a * 12 : a;
        };
        const unit = period === 'yearly' ? t('bv_form_per_year', '/an') : t('bv_form_per_month', '/mois');
        const options=(cats:Category[])=>cats.map(c=>{
            const avg=avgFor(c.name);
            return {name:c.name,checked:selected.includes(c.name),owners:categoryOwners(taken[c.name]),average:avg>0 ? formatCurrency(avg)+unit : undefined};
        });
        const choices:OptionGroup[]=[];
        let hidden=0;
        for (const key of order) {
            const cats=groups[key] || [];
            if (!cats.length) continue;
            if (!isSpendType(key) && !showOthers) {hidden+=cats.length;continue;}
            choices.push({title:key==='other' ? t('budget_cat_other','Autres') : window.app.getTypeLabel(key),options:options(cats)});
        }
        if (takenList.length) {
            takenList.sort((a,b)=>taken[a.name][0].localeCompare(taken[b.name][0]) || a.name.localeCompare(b.name));
            choices.push({title:t('bv_form_cat_taken','Déjà suivies par une autre enveloppe'),options:options(takenList),taken:true});
        }
        renderCategoryChoices(container,{
            groups:choices,more:hidden ? tp('bv_form_cat_more',{count:hidden},'Afficher les revenus et autres catégories ({count})') : '',
            empty:t('bv_form_cat_no_match','Aucune catégorie ne correspond.'),takenHint:window.i18n.t('bv_form_cat_taken_hint'),
            showMore:()=>{this._showOtherCatTypes=true;this.renderCatCheckboxes(this.selectedCategories);},
            change:(name,checked)=>this.toggleCategorySelection(name,checked),
        });
        this.renderSelectedCats();
    },

    // Catégories choisies en tête du sélecteur, avec leur dépense habituelle pour fixer le plafond
    renderSelectedCats() {
        const box = document.getElementById('budgetCatSelected');
        if (!box) return;
        const sel = this.selectedCategories || [];
        if (mountedBudgetEditors.get(this)?.draft()) this._schedulePreview();
        const taken = sel.length ? this._catConflicts() : {};
        const period = envelopeDraftPeriod(mountedBudgetEditors.get(this)?.draft());
        // Une catégorie de recettes (remboursement, aide) vient en déduction des dépenses
        const isIncomeCat = (n:string) => (this.categories || []).find(c => c.name === n)?.type === 'income';
        const monthly = sel.reduce((s, n) => s + (isIncomeCat(n) ? -1 : 1) * (this.catAverages?.[n]?.yearly_average || 0), 0);
        const avg = period === 'yearly' ? monthly * 12 : monthly;
        const canUse = avg > 0 && (period === 'monthly' || period === 'yearly');
        const avgText = t(period === 'yearly' ? 'bv_form_cat_avg_year' : 'bv_form_cat_avg_month',
            period === 'yearly' ? 'Dépense habituelle : ~{amount} par an' : 'Dépense habituelle : ~{amount} par mois').split('{amount}').join(formatCurrency(avg));
        renderSelectedCategories(box,{
            chips:sel.map(name=>({name,owners:categoryOwners(taken[name]),removeLabel:tp('bv_form_cat_remove',{name},'Retirer {name}')})),
            hint:window.i18n.t('bv_form_cat_required'),average:avg>0 ? avgText : '',averageHint:window.i18n.t('bv_form_cat_avg_hint'),
            useLabel:window.i18n.t('bv_form_use_avg'),useAverage:canUse ? ()=>this.useCatAverage(Math.round(avg*100)/100) : undefined,
            remove:name=>this.removeSelectedCat(name),
        });
    },

    // Libellé de la période dont on montre les opérations (détail et aperçu du formulaire)
    _envPeriodLabel(period:string, { isProject = false, startDate = null, endDate = null, year = null }: PeriodOptions = {}) {
        const lang = (window.i18n?.currentLang || 'fr') === 'en' ? 'en-US' : 'fr-FR';
        const fmtDay = (iso:string | null) => iso ? new Date(iso + 'T00:00:00').toLocaleDateString(lang, { day: 'numeric', month: 'short' }) : '';
        const fmtDate = (iso:string | null) => iso ? new Date(iso + 'T00:00:00').toLocaleDateString(lang, { day: '2-digit', month: '2-digit', year: 'numeric' }) : '?';
        const range = (s:string | null, e:string | null) => t('bv_dated_range', 'Du {start} au {end}').split('{start}').join(fmtDate(s)).split('{end}').join(fmtDate(e));
        if (isProject) return t('bv_form_type_project', 'Projet');
        if (!period || period === 'monthly') {
            const p = this.periodInfo;
            if (this.customPeriod?.enabled) return range(this.customPeriod.start, this.customPeriod.end);
            if (p?.kind === 'cycle') return t('bv_period_cycle', 'Cycle du {start} au {end}').split('{start}').join(fmtDay(p.start)).split('{end}').join(fmtDay(p.end));
            return p ? new Date(p.start + 'T00:00:00').toLocaleDateString(lang, { month: 'long', year: 'numeric' }) : '';
        }
        if (period === 'yearly') return t('bv_detail_year', 'Année {year}').split('{year}').join(String(year || new Date().getFullYear()));
        if (period === 'custom') return range(startDate, endDate);
        return t('bv_detail_all_time', 'Toutes périodes');
    },

    invalidateEditorPreview() {
        clearTimeout(this._previewTimer);
        this._previewRequest = undefined;
        mountedBudgetEditors.get(this)?.setLoading(false);
    },

    cancelEditorRequests() {
        this.invalidateEditorPreview();
        this._detailArgs = undefined;
        this._currentDetailYear = undefined;
        this._currentDetailMonth = undefined;
    },

    // Aperçu du formulaire : opérations que suivraient les catégories cochées, mis à jour à chaque changement
    _schedulePreview() {
        clearTimeout(this._previewTimer);
        this._previewTimer = window.setTimeout(() => this._renderFormPreview(), 250);
    },

    // Projet et tirelire : opérations rattachées à la main (et dépôts / retraits), ou comment les rattacher
    async _renderLinkedPreview(editor:PreviewActions, draft:EnvelopeDraft) {
        const isSavings = draft.type === 'savings';
        const editId = draft.id;
        const key = `linked:${isSavings ? 'savings' : 'project'}:${editId}`;
        if (key === this._previewRequest?.key) return;
        const request = this._previewRequest = { key };
        const title = t(isSavings ? 'bv_form_preview_savings_title' : 'bv_form_preview_project_title');
        const help = t(isSavings ? 'bv_form_preview_savings_how' : 'bv_form_preview_project_how');
        if (!editId) {
            editor.setLoading(false);
            editor.setPreview({title,help,empty:t(isSavings ? 'bv_form_preview_savings_new' : 'bv_form_preview_project_new')});
            return;
        }
        editor.setLoading(true);
        let txs:Operation[] = [], allocs:Allocation[] = [];
        try {
            [txs, allocs] = await Promise.all([
                API.get<Operation[]>(`/api/budgets/${editId}/transactions`),
                isSavings ? API.get<Allocation[]>(`/api/budgets/${editId}/allocations`).catch(() => []) : Promise.resolve([]),
            ]);
        } catch (e) {
            if (request === this._previewRequest) editor.setPreview({title,error:t('title_error')+' : '+errorMessage(e)});
            return;
        } finally {
            if (request === this._previewRequest) editor.setLoading(false);
        }
        if (request !== this._previewRequest) return;
        const items:OperationRow[] = txs.map(operationRow);
        for (const a of allocs) {
            const note = a.note || (a.amount > 0 ? t('budget_savings_deposit', 'Dépôt') : t('budget_savings_withdrawal', 'Retrait'));
            items.push({ date: a.date, label: note, amount: a.amount, isIncome: a.amount > 0, sign: '−' });
        }
        items.sort(newestFirst);
        if (!items.length) {
            editor.setPreview({title,help,empty:t('bv_form_preview_none_linked')});
            return;
        }
        // Projet : ce qui a été dépensé ; tirelire : ce qui y est mis de côté
        const net = items.reduce((sum, it) => sum + (it.isIncome ? 1 : -1) * Math.abs(it.amount), 0);
        const total = isSavings ? net : -net;
        const count = t(items.length > 1 ? 'bv_form_preview_count_many' : 'bv_form_preview_count_one', items.length > 1 ? '{count} opérations' : '{count} opération').split('{count}').join(String(items.length));
        editor.setPreview({title,total,count,items:items.slice(0,150)});
    },

    async _renderFormPreview() {
        const editor = mountedBudgetEditors.get(this);
        const draft = editor?.draft();
        if (!editor || !draft) return;
        if (draft.type !== 'category') return this._renderLinkedPreview(editor, draft);
        const cats = [...(this.selectedCategories || [])];
        const { period, startDate, endDate } = draft;
        const isOrg = window.app?.config?.enable_org_mode === 'true';
        const accIds = isOrg ? this.getSelectedAccounts() : [];
        const p = this.periodInfo;
        const year = period === 'yearly' ? this.yearlyYear : (this._currentDetailYear || (p ? parseInt(p.start.slice(0, 4)) : new Date().getFullYear()));
        const month = this._currentDetailMonth || (p ? parseInt(p.start.slice(5, 7)) : new Date().getMonth() + 1);

        const params = new URLSearchParams({period, year:String(year), month:String(month)});
        cats.forEach(c => params.append('categories', c));
        accIds.forEach(a => params.append('account_ids', String(a)));
        if (period === 'monthly') {
            const s = this.customPeriod?.enabled ? this.customPeriod.start : p?.start;
            const e = this.customPeriod?.enabled ? this.customPeriod.end : p?.end;
            if (s && e) { params.set('date_start', s); params.set('date_end', e); }
        } else if (period === 'custom' && startDate && endDate) {
            params.set('start_date', startDate); params.set('end_date', endDate);
        }
        const key = params.toString();
        if (key === this._previewRequest?.key) return;
        const request = this._previewRequest = { key };

        const heading = {title:t('bv_form_preview_title'),period:this._envPeriodLabel(period,{startDate,endDate,year})};
        if (!cats.length || (period === 'custom' && !(startDate && endDate))) {
            editor.setLoading(false);
            editor.setPreview({...heading,empty:t(!cats.length ? 'bv_form_preview_empty' : 'bv_form_preview_dates')});
            return;
        }
        editor.setLoading(true);
        let txs;
        try {
            txs = await API.get<Operation[]>(`/api/budgets/preview_transactions?${key}`);
        } catch (e) {
            if (request === this._previewRequest) editor.setPreview({...heading,error:t('title_error')+' : '+errorMessage(e)});
            return;
        } finally {
            if (request === this._previewRequest) editor.setLoading(false);
        }
        if (request !== this._previewRequest) return;

        // Opérations des catégories ajoutées depuis l'ouverture du formulaire : repérées par un liseré
        const editId = draft.id;
        const saved = editId ? ((this.budgets || []).find(b => b.id === editId)?.categories || []) : null;
        const total = txs.reduce((s, tx) => s + (tx.is_income ? -Math.abs(tx.amount) : Math.abs(tx.amount)), 0);
        const MAX = 150;
        const items = txs.slice(0, MAX).map(tx => ({
            ...operationRow(tx),
            added: !!saved && !saved.includes(tx.category),
        }));
        const count = t(txs.length > 1 ? 'bv_form_preview_count_many' : 'bv_form_preview_count_one', txs.length > 1 ? '{count} opérations' : '{count} opération').split('{count}').join(String(txs.length));
        editor.setPreview({...heading,items,total,count:txs.length ? count : undefined,
            empty:txs.length ? undefined : t('bv_form_preview_none'),legend:items.some(it=>it.added),
            more:txs.length > MAX ? tp('bv_form_preview_more',{count:txs.length-MAX}) : undefined});
    },

    removeSelectedCat(name:string) {
        this.selectedCategories = (this.selectedCategories || []).filter(c => c !== name);
        this.renderCatCheckboxes(this.selectedCategories);
    },

    useCatAverage(value:number) {
        mountedBudgetEditors.get(this)?.changeAmount(value.toFixed(2));
    },

    async showDetail(budgetId:number, budgetName:string, year:number, month:number) {
        const editor = mountedBudgetEditors.get(this);
        const graph = document.getElementById('budgetDetailGraph');
        const list = document.getElementById('budgetDetailList');
        if (!editor || !graph || !list) return;

        this._currentDetailYear = year;
        this._currentDetailMonth = month;
        const request = this._detailArgs = [budgetId, budgetName, year, month] as [number,string,number,number];
        const isRefresh = editor.view().mode !== 'closed' && graph.dataset.budgetId === String(budgetId);
        if (!isRefresh) {
            renderDetailMessage(graph,t('budget_loading'));
            renderDetailMessage(list);
        }
        graph.dataset.budgetId = String(budgetId);
        editor.show({ mode: 'detail', detail: { id: budgetId, title: budgetName } });

        try {
            const budget = this.statusData?.budgets.find(b => b.id === budgetId);
            const isSavings = (budget?.envelope_type || 'spending') === 'savings';
            // Enveloppe mensuelle : opérations de la période affichée (cycle de paie ou période personnalisée)
            let txUrl = `/api/budgets/${budgetId}/transactions?year=${year}&month=${month}`;
            const isMonthlyEnv = budget && !budget.is_project && (!budget.period || budget.period === 'monthly');
            if (isMonthlyEnv && this.customPeriod?.enabled && this.customPeriod.start && this.customPeriod.end) {
                txUrl += `&date_start=${this.customPeriod.start}&date_end=${this.customPeriod.end}`;
            } else if (isMonthlyEnv && this.periodInfo) {
                txUrl += `&date_start=${this.periodInfo.start}&date_end=${this.periodInfo.end}`;
            }
            const txs = await API.get<Operation[]>(txUrl);

            if (this._detailArgs !== request) return;
            if (isSavings) {
                let allocs:Allocation[] = [];
                try { allocs = await API.get<Allocation[]>(`/api/budgets/${budgetId}/allocations`); } catch(e) {}

                const funded = budget?.funded || 0;
                const withdrawn = budget?.withdrawn || 0;
                const balance = budget?.balance || 0;
                const goal = budget?.budget_amount || 0;

                const {effective:effectiveBalance} = savingsAfterOverflow(balance, budget?.is_closed ? undefined : this.savingsOverflow);
                if (this._detailArgs !== request) return;
                renderSavings(graph,{balance,effective:effectiveBalance,goal,funded,withdrawn,accounts:this.accounts || [],
                    hosted:hostedTotals(allocs),submit:(sign,input)=>this.addAllocationFromDetail(budgetId,sign,budgetName,year,month,input)});
                const items = txs.map(operationRow);
                for (const a of allocs) {
                    const acc = this.accounts?.find(ac => ac.id === a.account_id);
                    const note = a.note || (a.amount > 0 ? t('budget_savings_deposit', 'Dépôt') : t('budget_savings_withdrawal', 'Retrait'));
                    items.push({
                        date: a.date, amount: a.amount, isIncome: a.amount > 0, sign: '−',
                        label:note,account:acc,remove:()=>this.deleteAllocation(budgetId,a.id,budgetName,year,month),
                    });
                }
                items.sort(newestFirst);
                renderOperationList(list,items);
                return;
            }

            // Résumé : la même jauge et les mêmes mots que la carte de l'enveloppe
            const gauge = budget ? this._envGauge(budget) : null;
            const period = budget?.period || 'monthly';
            const periodLabel = this._envPeriodLabel(period, { isProject: budget?.is_project, startDate: budget?.start_date, endDate: budget?.end_date, year });
            const committed = budget?.spent || 0;
            renderSpending(graph,budget && gauge ? {budget,gauge,period:periodLabel,pinned:this.isPinned(budgetId),
                raise:committed-(budget.budget_amount || 0)>0.009 ? committed : undefined,
                update:value=>this.updateAmount(budgetId,value).then(()=>this.refreshDetail()),
                pin:()=>this.togglePin(budgetId).then(()=>this.refreshDetail()),
                lock:()=>this.toggleLock(budgetId).then(()=>this.refreshDetail())} : null);
            renderOperationList(list,txs.map(operationRow).sort(newestFirst));
        } catch(e) {
            if (this._detailArgs === request) renderDetailMessage(graph,t('title_error')+' : '+errorMessage(e),true);
        }
    },

    refreshDetail() {
        if (this._detailArgs && mountedBudgetEditors.get(this)?.view().mode === 'detail') {
            return this.showDetail(...this._detailArgs);
        }
    },

    _openForm(initial: EnvelopeDraft, existing?: Envelope, returnTo?: { id: number; title: string }) {
        const editor = mountedBudgetEditors.get(this);
        if (!editor) return;
        if (!returnTo) this.cancelEditorRequests();
        editor.show({ mode: 'form', initial, returnTo });
        this.renderAccountCheckboxes(existing?.account_ids || []);
        this.categoryQuery = '';
        this._showOtherCatTypes = false;
        this.selectedCategories = [...(existing?.categories || [])];
        this.renderCatCheckboxes(this.selectedCategories);
    },

    showAddForm() {
        this._openForm({
            id: null, name: '', amount: '', type: 'category', period: 'monthly',
            startDate: '', endDate: '', locked: false, closed: false, icon: '',
        });
    },

    closeUnifiedModal() {
        mountedBudgetEditors.get(this)?.show({ mode: 'closed' });
    },

    showEditSection() {
        const view = mountedBudgetEditors.get(this)?.view();
        if (view?.mode === 'detail') this.editBudget(view.detail.id, view.detail);
    },

    editBudget(id:number, returnTo?: { id: number; title: string }) {
        const budget = this.budgets.find(item => item.id === id);
        if (!budget) return;
        this._openForm({
            id, name: budget.name, amount: Number(budget.monthly_amount || 0).toFixed(2),
            type: budget.is_project ? 'project' : budget.envelope_type === 'savings' ? 'savings' : 'category',
            period: budget.period || 'monthly', startDate: budget.start_date || '', endDate: budget.end_date || '',
            locked: !!budget.is_locked, closed: !!budget.is_closed, icon: budget.icon || '',
        }, budget, returnTo);
    },

    async saveForm() {
        const editor = mountedBudgetEditors.get(this);
        const view = editor?.view();
        const draft = editor?.draft();
        if (!editor || view?.mode !== 'form' || !draft) return;
        const id = draft.id;
        const name = draft.name.trim();
        const amount = parseFloat(draft.amount);
        const isSavings = draft.type === 'savings';
        const isProject = draft.type === 'project';
        const period = envelopeDraftPeriod(draft);
        const categories = (isProject || isSavings) ? [] : this.selectedCategories;

        if (!name) return showInlineMessage(window.i18n.t('title_info'), window.i18n.t('budget_name_required'));
        // Sans catégorie, une enveloppe de dépenses ne suivrait rien
        if (!isProject && !isSavings && !categories.length) {
            return showInlineMessage(window.i18n.t('title_info'), window.i18n.t('bv_form_cat_required') || "Choisissez au moins une catégorie : sans catégorie, l'enveloppe ne suit aucune dépense.");
        }
        if (isNaN(amount) || amount < 0) return showInlineMessage(window.i18n.t('title_info'), window.i18n.t('msg_invalid_amount'));

        const startDate = period === 'custom' ? (draft.startDate || null) : null;
        const endDate = period === 'custom' ? (draft.endDate || null) : null;
        if (period === 'custom' && (!startDate || !endDate)) return showInlineMessage(window.i18n.t('title_info'), window.i18n.t('budget_custom_dates_required') || 'Please select start and end dates.');

        const envelope_type = isSavings ? 'savings' : 'spending';
        const account_ids = window.app?.config?.enable_org_mode === 'true' ? this.getSelectedAccounts() : null;
        const isLocked = draft.locked;
        const payload = { name, monthly_amount: amount, period, is_project: isProject, categories, start_date: startDate, end_date: endDate, account_ids, envelope_type, is_locked: isLocked, icon: draft.icon };

        try {
            let savedId = id;
            let actionId = null;
            if (id) {
                const res = await API.put<Action>(`/api/budgets/${id}`, payload);
                actionId = res.action_id;
            } else {
                const res = await API.post<Action>('/api/budgets/', payload);
                savedId = res.id;
                actionId = res.action_id;
            }

            if (!id) this._pendingHighlightName = name;

            // Fermer l'éditeur dès la confirmation, sauf pour une édition depuis le détail.
            const isCurrent = (expected: EditorView) => mountedBudgetEditors.get(this) === editor && editor.view() === expected;
            let updatedDetail: EditorView | undefined;
            if (isCurrent(view)) {
                if (view.returnTo && savedId) {
                    updatedDetail = { mode: 'detail', detail: { id: savedId, title: name } };
                    editor.show(updatedDetail);
                } else this.closeUnifiedModal();
            }

            const toastMsg = id ? window.i18n.t('msg_envelope_updated') : window.i18n.t('msg_envelope_created');
            showUndoToast(toastMsg, actionId, () => this.loadBudgets().then(() => this.loadStatus()));

            // Parallélisation des rechargements en tâche de fond (Promise.all)
            const refreshJobs = [
                this.loadBudgets(),
                this.loadStatus()
            ];
            if (window.app && typeof window.app.refreshSidebar === 'function') {
                refreshJobs.push(window.app.refreshSidebar());
            }
            await Promise.all(refreshJobs);

            if (updatedDetail && savedId && isCurrent(updatedDetail)) {
                const y = this._currentDetailYear;
                const m = this._currentDetailMonth;
                if (y && m) await this.showDetail(savedId, name, y, m);
            }
        } catch(e) {
            showToast(errorMessage(e) || window.i18n.t('budget_ai_create_fail'), 'error', 5000);
        }
    },

    async updateAmount(id:number, val:string | number) {
        const amount = parseFloat(String(val));
        if (isNaN(amount) || amount < 0) return;
        try {
            const res = await API.put<Action>(`/api/budgets/${id}`, { monthly_amount: amount });
            await this.loadStatus();
            window.app.refreshSidebar();
            if (res && res.action_id) {
                showUndoToast(window.i18n.t('msg_envelope_updated'), res.action_id, () => this.loadBudgets().then(() => this.loadStatus()));
            }
        } catch(e) {
            showInlineMessage(window.i18n.t('title_info'), window.i18n.tp('msg_update_error', {error: errorMessage(e)}));
        }
    },

    async toggleClose(id:number) {
        const b = this.budgets.find(x => x.id === id);
        if (!b) return;
        const action = b.is_closed ? window.i18n.t('budget_reopen_action') : window.i18n.t('budget_close_action');
        if (!await showInlineConfirm(window.i18n.t('title_confirmation'), window.i18n.tp('budget_confirm_toggle', {action}))) return;
        try {
            const res = await API.put<Action>(`/api/budgets/${id}`, { is_closed: !b.is_closed });
            await this.loadBudgets();
            await this.loadStatus();
            window.app.refreshSidebar();
            showUndoToast(window.i18n.t('msg_envelope_updated'), res.action_id, () => this.loadBudgets().then(() => this.loadStatus()));
        } catch(e) {
            showInlineMessage(window.i18n.t('title_error'), errorMessage(e));
        }
    },

    async toggleLock(id:number) {
        const b = this.budgets.find(x => x.id === id);
        if (!b) return;
        const newLocked = !b.is_locked;
        try {
            const res = await API.put<Action>(`/api/budgets/${id}`, { is_locked: newLocked });
            await this.loadBudgets();
            await this.loadStatus();
            window.app.refreshSidebar();
            const toastMsg = newLocked
                ? (window.i18n.t('budget_locked_toast') || 'Enveloppe verrouillée (exclue du recalibrage automatique)')
                : (window.i18n.t('budget_unlocked_toast') || 'Enveloppe déverrouillée (éligible au recalibrage automatique)');
            showUndoToast(toastMsg, res.action_id, () => this.loadBudgets().then(() => this.loadStatus()));
        } catch(e) {
            showInlineMessage(window.i18n.t('title_error'), errorMessage(e));
        }
    },

    async deleteBudget(id:number) {
        if (!await showInlineConfirm(window.i18n.t('title_deletion'), window.i18n.t('confirm_delete_envelope'))) return;
        try {
            const res = await API.del<Action>(`/api/budgets/${id}`);
            await this.loadBudgets();
            if (typeof this.loadAutopilotSuggestions === 'function') {
                await this.loadAutopilotSuggestions();
            }
            await this.loadStatus();
            window.app.refreshSidebar();
            showUndoToast(window.i18n.t('msg_envelope_deleted') || 'Budget supprimé', res.action_id, () => Promise.all([this.loadBudgets(), this.loadAutopilotSuggestions ? this.loadAutopilotSuggestions() : Promise.resolve()]).then(() => this.loadStatus()));
        } catch(e) {
            showInlineMessage(window.i18n.t('title_info'), errorMessage(e));
        }
    },

    async showAllocationForm(budgetId:number) {
        let allocations:Allocation[] = [];
        try { allocations = await API.get<Allocation[]>(`/api/budgets/${budgetId}/allocations`); } catch {}
        return {accounts:this.accounts || [],hosted:hostedTotals(allocations),t:(key:string)=>t(key),money:formatCurrency,
            submit:(sign:1|-1,input:AllocationInput)=>this.addAllocation(budgetId,sign,input)};
    },

    async addAllocation(budgetId:number, sign:number, {amount,note,account_id}:AllocationInput) {
        try {
            const res = await API.post<Action>(`/api/budgets/${budgetId}/allocations`, {
                amount: amount * sign,
                note,
                date: new Date().toISOString().split('T')[0],
                account_id,
            });
            await this.loadStatus();
            window.app.refreshSidebar();
            const toastMsg = sign > 0 ? `↑ ${formatCurrency(amount)} ${window.i18n.t('budget_savings_deposit').toLowerCase()}` : `↓ ${formatCurrency(amount)} ${window.i18n.t('budget_savings_withdrawal').toLowerCase()}`;
            showUndoToast(toastMsg, res.action_id, () => this.loadStatus());
            return true;
        } catch(e) {
            showInlineMessage(window.i18n.t('title_error'), errorMessage(e));
            return false;
        }
    },

    async breakPiggyBank(id:number) {
        if (!await showInlineConfirm('🔨 ' + window.i18n.t('budget_savings_break_action'), window.i18n.t('budget_savings_break_confirm'))) return;
        try {
            await API.put(`/api/budgets/${id}`, { is_closed: true });
            await this.loadBudgets();
            await this.loadStatus();
            window.app.refreshSidebar();
            showToast('🏦 ' + window.i18n.t('budget_savings_broken'), 'success', 4000);
        } catch(e) {
            showInlineMessage(window.i18n.t('title_error'), errorMessage(e));
        }
    },

    async deleteAllocation(budgetId:number, allocId:number, budgetName:string, year:number, month:number) {
        try {
            const res = await API.del<Action>(`/api/budgets/${budgetId}/allocations/${allocId}`);
            await this.loadStatus();
            window.app.refreshSidebar();
            await this.showDetail(budgetId, budgetName, year, month);
            showUndoToast(window.i18n.t('msg_allocation_deleted') || 'Allocation supprimée', res.action_id, () => this.loadStatus().then(() => this.showDetail(budgetId, budgetName, year, month)));
        } catch(e) {
            showInlineMessage(window.i18n.t('title_error'), errorMessage(e));
        }
    },

    async addAllocationFromDetail(budgetId:number, sign:number, budgetName:string, year:number, month:number, {amount,note,account_id}:AllocationInput) {
        const request = this._detailArgs;
        try {
            await API.post(`/api/budgets/${budgetId}/allocations`, {
                amount: amount * sign,
                note,
                date: new Date().toISOString().split('T')[0],
                account_id,
            });
            await this.loadStatus();
            window.app.refreshSidebar();
            showToast(sign > 0 ? `↑ ${formatCurrency(amount)} ${window.i18n.t('budget_savings_deposit').toLowerCase()}` : `↓ ${formatCurrency(amount)} ${window.i18n.t('budget_savings_withdrawal').toLowerCase()}`, 'success');
            if (this._detailArgs === request) await this.showDetail(budgetId, budgetName, year, month);
            return true;
        } catch(e) {
            showInlineMessage(window.i18n.t('title_error'), errorMessage(e));
            return false;
        }
    },

    // Suppression groupée : un choix par groupe de la page, rien de coché au départ, le total sur le bouton
    openBulkDelete() {
        const g = this._envGroups || {};
        const groups = ([
            ['cycle', this.periodInfo?.kind === 'cycle' ? t('bv_section_cycle', 'Dépenses du cycle') : t('bv_section_month', 'Dépenses du mois'), g.cycle],
            ['yearly', t('bv_section_yearly', 'Enveloppes annuelles'), g.yearly],
            ['fixed', t('bv_section_fixed', 'Charges prévues'), g.fixed],
            ['dated', t('bv_section_dated', 'Enveloppes datées'), g.dated],
            ['long', t('bv_section_long', 'Suivis long terme'), g.long],
            ['projects', t('bv_section_projects', 'Projets'), g.projects],
            ['savings', t('budget_savings_section', 'Tirelires'), g.savings],
        ] as [string,string,Envelope[]][]).filter(([, , list]) => list && list.length);
        openBulkDialog(groups,async(ids,close)=>{
            try {
                const res = await API.post<Action>('/api/budgets/bulk_delete', { budget_ids: ids });
                close();
                await this._reloadAfterBulkDelete();
                const n = res.deleted_count;
                const msg = (n > 1 ? t('bv_bulk_done_many', '{count} enveloppes supprimées') : t('bv_bulk_done_one', '{count} enveloppe supprimée')).split('{count}').join(String(n));
                showUndoToast(msg, res.action_id, () => this._reloadAfterBulkDelete());
            } catch (err) {
                showInlineMessage(t('title_error', 'Erreur'), errorMessage(err));
            }
        });
    },

    async _reloadAfterBulkDelete() {
        await this.loadBudgets();
        if (typeof this.loadAutopilotSuggestions === 'function') await this.loadAutopilotSuggestions();
        await this.loadStatus();
        window.app.refreshSidebar();
    }
});
