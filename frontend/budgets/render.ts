import {highlightBudget,highlightBudgetPeriod} from './BudgetHighlight';
import {renderBudgetStatus,type BudgetSection,type TotalGroup} from './BudgetStatus';
import type {EnvelopeActions,EnvelopeCardModel} from './EnvelopeCards';
import type {MonthlyPeriodProps} from './BudgetPeriod';
import {openPreferences} from './BudgetDialogs';
import {controllerMethods} from '../controllerMethods';
import {envelopeTotals, savingsAfterOverflow} from './envelopeTotals';
import {envelopeIcon, SAVINGS_ICON} from './envelopeIcon';

export interface Envelope {
    monthly_amount?: number;
    id:number; name:string; budget_amount?:number; spent_to_date?:number; spent?:number; planned?:number;
    expected_percent?:number; status?:string; is_fixed_charges?:boolean; period?:string; start_date?:string; end_date?:string;
    is_locked?:boolean; icon?:string|null; is_closed?:boolean; is_project?:boolean; envelope_type?:string; categories?:string[]; account_ids?:number[];
    percent_to_date?:number; percent?:number; account_names?:string[]; balance?:number; funded?:number; withdrawn?:number;
}
interface Host extends EnvelopeActions {
    stepMonthly(delta:number):void; stepYearly(delta:number):void; goTodayMonthly():void;
    onCustomPeriodToggle(enabled:boolean):void; onCustomPeriodChange(start:string|null,end:string|null):void;
    accounts: (NonNullable<Window['app']['accounts']>[number] & {is_main?:boolean})[];
    statusData?: {budgets:Envelope[]}; yearlyYear:number; cycleOffset:number;
    periodInfo?:{kind:string;start:string;end:string;days_elapsed:number;days_total:number;days_left:number};
    customPeriod:{enabled:boolean;start:string|null;end:string|null};
    _conflictsFor(query:{id:number; period:string; start?:string;end?:string; accounts:number[]}): Record<string,string[]>;
    recentChange?(id:number): {added?:string[];kind:'created'} | {added?:string[];kind:'adjusted'|'completed';from:number;to:number}|null;
    autopilotSuggestions?:{type:string; budget_id:number; suggested_amount:number}[];
    renderRecommendations():void;
    savingsOverflow?:{total_savings:number; overflow_amount:number}; currentGridFilter:string;
    _envGroups:Record<string,Envelope[]>; _pendingHighlightId:number|null; _pendingHighlightName:string|null;
    _pendingHighlightPeriod:string|null; _pendingHighlightPeriodSub:string|null;
    /** Le résumé des comptes demande le choix des enveloppes à épingler à l'arrivée sur la page */
    _pendingPrefs?:boolean;
}
function groupByAccounts(list:Envelope[]) {
    const groups:Record<string,Envelope[]> = {};
    for (const b of list) {
        const key = b.account_ids?.length ? [...b.account_ids].sort((a,c) => a-c).join(',') : '__global__';
        (groups[key] ??= []).push(b);
    }
    return groups;
}
import {t, tp} from './labels';

export const budgetRender = controllerMethods<Host>()({
    // État d'une enveloppe de dépenses : mêmes chiffres et mêmes mots sur la carte et dans sa fenêtre
    _envGauge(b: Envelope) {
        const isOrg = window.app?.config?.enable_org_mode === 'true';
        const isCurrentPeriod = b.period === 'yearly'
            ? this.yearlyYear === new Date().getFullYear()
            : !this.customPeriod?.enabled && (this.cycleOffset || 0) === 0;
        const todayIso = new Date().toISOString().slice(0, 10);
        const { limit, spent, planned, pct, plannedPct } = envelopeTotals([b]);
        const status = b.status || 'ok';
        const fixed = !isOrg && b.is_fixed_charges;
        const ended = b.period === 'custom' && b.end_date && b.end_date < todayIso;
        const tone = (fixed && status === 'ok') || (ended && status !== 'over') ? 'fixed' : status;
        const remaining = limit - spent;
        // Même règle que le serveur : pas de repère de rythme avant 15 % de la période
        const showPace = b.expected_percent !== null && b.expected_percent !== undefined && b.expected_percent >= 15 && !fixed && isCurrentPeriod;

        let statusText;
        const empty = status === 'near' && remaining <= 0.5, over = status === 'over';
        const closed = !!ended && !over;
        if (over) {
            statusText = tp('bv_status_over', { amount: formatCurrency(spent - limit) }, 'Dépassée de {amount}');
        } else if (empty) {
            statusText = t('bv_status_empty', 'Épuisée');
        } else {
            statusText = tp('bv_status_left', { amount: formatCurrency(Math.max(remaining, 0)) }, 'Reste {amount}');
        }
        // Ligne d'enveloppe : le reste est le chiffre principal, les précisions passent sous la barre
        const ahead = status === 'ahead' ? t('bv_status_ahead', 'En avance sur le rythme') : '';
        const plannedText = planned > 0.005 ? tp('bv_planned', { amount: formatCurrency(planned) }, '{amount} prévus') : '';
        const short = closed ? t('bv_status_ended', 'Terminée') : ahead || statusText;
        if (ahead) statusText = `${ahead} · ${statusText}`;
        if (plannedText) statusText += ` · ${plannedText}`;
        if (closed) statusText = t('bv_status_ended', 'Terminée');
        return { limit, spent, planned, pct, plannedPct, tone, showPace, statusText, expected: b.expected_percent, short,
            leftWord: closed ? statusText : empty ? t('bv_status_empty', 'Épuisée') : undefined,
            note: closed ? undefined : [ahead, plannedText].filter(Boolean).join(' · ') || undefined,
            idle: spent < 0.005 && planned < 0.005 && !ended };
    },

    // Enveloppe héritée d'une version précédente : sans catégorie, ou catégorie suivie aussi ailleurs
    _envIssue(b: Envelope) {
        if (b.is_closed || b.is_project || (b.envelope_type || 'spending') !== 'spending') return null;
        const cats = b.categories || [];
        if (!cats.length) return t('bv_env_no_cats', 'Aucune catégorie : cette enveloppe ne suit aucune dépense.');
        const owners = this._conflictsFor({ id: b.id, period: b.period || 'monthly', start: b.start_date, end: b.end_date, accounts: b.account_ids || [] });
        const shared = cats.filter(c => owners[c]);
        if (!shared.length) return null;
        if (shared.length > 1) return t('bv_env_shared_many', '{count} catégories sont aussi suivies ailleurs : leurs dépenses comptent deux fois.').split('{count}').join(String(shared.length));
        return t('bv_env_shared_one', '« {category} » est aussi suivie par {names} : ses dépenses comptent deux fois.')
            .split('{category}').join(shared[0]).split('{names}').join(owners[shared[0]].join(', '));
    },

    // Préférences d'affichage (propres au profil, enregistrées côté serveur)
    _budgetPrefs() {
        const cfg = window.app?.config || {};
        let pinned:number[] = [];
        try { pinned = JSON.parse(String(cfg.budget_pinned_ids || '[]')).map(Number).filter(Boolean); } catch (e) { pinned = []; }
        let labels:Record<string,string> = {};
        try { labels = JSON.parse(String(cfg.budget_sidebar_labels || '{}')) || {}; } catch (e) { labels = {}; }
        return {
            pinned,
            labels,
            sidebarTotals: cfg.budget_sidebar_totals !== 'false',
            excludeFixed: cfg.budget_totals_exclude_fixed !== 'false',
        };
    },

    async saveBudgetPrefs(patch:Record<string,string>, { keepNames = false } = {}) {
        try {
            await API.post('/api/config/', patch);
            if (window.app) window.app.config = { ...(window.app.config || {}), ...patch };
            this.renderStatus();
            await window.app?.refreshSidebar();
            // La liste des noms suit ce que montre la barre latérale (épinglage, totaux affichés ou non)
            if (!keepNames) document.dispatchEvent(new Event('budget-sidebar-items-changed'));
        } catch (e) {
            showInlineMessage(window.i18n.t('title_error'), e instanceof Error ? e.message : String(e));
        }
    },

    async setSidebarLabel(key:string, value:string) {
        const labels = { ...this._budgetPrefs().labels };
        const v = (value || '').trim();
        if (v) labels[key] = v; else delete labels[key];
        await this.saveBudgetPrefs({ budget_sidebar_labels: JSON.stringify(labels) }, { keepNames: true });
    },

    isPinned(id:number) {
        return this._budgetPrefs().pinned.includes(id);
    },

    async togglePin(id:number) {
        const pinned = this._budgetPrefs().pinned;
        const next = pinned.includes(id) ? pinned.filter(x => x !== id) : [...pinned, id];
        await this.saveBudgetPrefs({ budget_pinned_ids: JSON.stringify(next) });
    },

    openDisplayPrefs() {
        const isOrg = window.app?.config?.enable_org_mode === 'true';
        const prefs = this._budgetPrefs();
        const periodName:Record<string,string> = { monthly: t('period_monthly', 'Mensuel'), yearly: t('period_yearly', 'Annuel'),
            custom: t('budget_period_custom', 'Datée'), indefinite: t('period_undefined', 'Indéfini') };
        const envs = (this.statusData?.budgets || [])
            .filter(b => (b.envelope_type || 'spending') !== 'savings' && !b.is_closed)
            .sort((a, b) => {
                const pa = prefs.pinned.indexOf(a.id), pb = prefs.pinned.indexOf(b.id);
                if (pa !== -1 || pb !== -1) return (pa === -1 ? 1e9 : pa) - (pb === -1 ? 1e9 : pb);
                return a.name.localeCompare(b.name);
            });
        openPreferences({...prefs,org:isOrg,envs,periods:periodName,
            names:()=>({items:window.app?.sidebarBudgetItems || [],labels:this._budgetPrefs().labels}),
            pin:id=>this.togglePin(id),save:(key,checked)=>this.saveBudgetPrefs({[key]:String(checked)}),
            rename:(key,value)=>this.setSidebarLabel(key,value)});
    },

    renderStatus() {
        const container = document.getElementById('budgetStatusContainer');
        const lang = (window.i18n?.lang || 'fr') === 'en' ? 'en-US' : 'fr-FR';
        const fmtDay = (iso?:string|null) => iso ? new Date(iso + 'T00:00:00').toLocaleDateString(lang, { day: 'numeric', month: 'short' }) : '';
        const fmtDate = (iso?:string|null) => iso ? new Date(iso + 'T00:00:00').toLocaleDateString(lang, { day: '2-digit', month: '2-digit', year: 'numeric' }) : '?';
        const isOrg = window.app?.config?.enable_org_mode === 'true';
        const all = this.statusData?.budgets || [];
        const period = this.periodInfo || null;
        const isCurrentPeriod = !this.customPeriod.enabled && (this.cycleOffset || 0) === 0;
        const isMonthly = (b:Envelope) => !b.period || b.period === 'monthly';

        // ── Tri par urgence : dépassées, proches de la limite, en avance sur le rythme, puis le reste ──
        const rank:Record<string,number> = { over: 0, near: 1, ahead: 2, ok: 3 };
        const todayIso = new Date().toISOString().slice(0, 10);
        const isEnded = (b:Envelope) => b.period === 'custom' && b.end_date && b.end_date < todayIso;
        const byUrgency = (a:Envelope,b:Envelope) => (Number(!!isEnded(a)) - Number(!!isEnded(b)))
            || (rank[a.status ?? 'ok'] ?? 3) - (rank[b.status ?? 'ok'] ?? 3)
            || (b.percent_to_date ?? b.percent ?? 0) - (a.percent_to_date ?? a.percent ?? 0);
        const spending = all.filter(b => (b.envelope_type || 'spending') !== 'savings');
        const savingsBudgets = all.filter(b => (b.envelope_type || 'spending') === 'savings');
        const isFixed = (b:Envelope) => !isOrg && b.is_fixed_charges;
        const groups = {
            cycle: spending.filter(b => !b.is_project && isMonthly(b) && !isFixed(b)).sort(byUrgency),
            yearly: spending.filter(b => !b.is_project && b.period === 'yearly' && !isFixed(b)).sort(byUrgency),
            dated: spending.filter(b => !b.is_project && b.period === 'custom').sort(byUrgency),
            fixed: spending.filter(b => !b.is_project && isFixed(b) && (isMonthly(b) || b.period === 'yearly')).sort(byUrgency),
            long: spending.filter(b => !b.is_project && b.period === 'indefinite').sort(byUrgency),
            projects: spending.filter(b => b.is_project).sort(byUrgency),
        };
        this._envGroups = { ...groups, savings: savingsBudgets };

        // ── Barre de période (enveloppes mensuelles : cycle de paie ou mois) ──
        const hasMonthly = groups.cycle.length > 0 || groups.fixed.some(isMonthly);
        let month:MonthlyPeriodProps | undefined;
        if (hasMonthly && period) {
            const isCycle = period.kind === 'cycle';
            const title = this.customPeriod.enabled
                ? tp('bv_dated_range', { start: fmtDate(this.customPeriod.start), end: fmtDate(this.customPeriod.end) }, 'Du {start} au {end}')
                : isCycle
                    ? tp('bv_period_cycle', { start: fmtDay(period.start), end: fmtDay(period.end) }, 'Cycle du {start} au {end}')
                    : new Date(period.start + 'T00:00:00').toLocaleDateString(lang, { month: 'long', year: 'numeric' });
            let sub = '';
            if (!this.customPeriod.enabled && isCurrentPeriod) {
                sub = tp('bv_period_day', { day: period.days_elapsed, total: period.days_total }, 'Jour {day} sur {total}') + ' · '
                    + tp(isCycle ? 'bv_period_days_to_pay' : 'bv_period_days_to_end', { days: period.days_left },
                         isCycle ? '{days} j avant la paie' : '{days} j avant la fin du mois');
            } else if (!this.customPeriod.enabled) {
                sub = t('bv_period_past', 'Période terminée');
            }
            month = {title,sub,current:isCurrentPeriod,custom:this.customPeriod,
                step:delta=>this.stepMonthly(delta),today:()=>this.goTodayMonthly(),
                toggle:enabled=>this.onCustomPeriodToggle(enabled),dates:(start,end)=>this.onCustomPeriodChange(start,end)};
        }

        // ── Synthèse des points d'attention ──
        const isThisYear = this.yearlyYear === new Date().getFullYear();
        const watched = [...groups.cycle, ...groups.yearly, ...groups.dated.filter(b => !isEnded(b)),
                         ...groups.fixed, ...groups.projects].filter(b => b.period !== 'yearly' || isThisYear);
        const count = (s:string) => watched.filter(b => b.status === s).length;
        const nOver = count('over'), nNear = count('near'), nAhead = count('ahead');
        const plural = (n:number,one:string,many:string) => (n > 1 ? many : one).split('{count}').join(String(n));
        const attnParts = [];
        if (nOver) attnParts.push({tone:'over',text:plural(nOver, t('bv_attn_over_one', '{count} enveloppe dépassée'), t('bv_attn_over_many', '{count} enveloppes dépassées'))});
        if (nNear) attnParts.push({tone:'near',text:plural(nNear, t('bv_attn_near_one', '{count} proche de la limite'), t('bv_attn_near_many', '{count} proches de la limite'))});
        if (nAhead) attnParts.push({tone:'ahead',text:plural(nAhead, t('bv_attn_ahead_one', '{count} en avance sur le rythme'), t('bv_attn_ahead_many', '{count} en avance sur le rythme'))});
        const nIssues = spending.filter(b => this._envIssue(b)).length;
        if (nIssues) attnParts.push({tone:'near',text:plural(nIssues, t('bv_attn_check_one', '{count} enveloppe à vérifier'), t('bv_attn_check_many', '{count} enveloppes à vérifier'))});
        // ── Totaux par période : mêmes regroupements et mêmes chiffres que la barre latérale ──
        const prefs = this._budgetPrefs();
        const excludeFixed = prefs.excludeFixed && !isOrg;
        const totalGroups: TotalGroup[] = [];
        for (const p of ['monthly', 'yearly', 'indefinite', 'custom']) {
            const inPeriod = spending.filter(b => (b.period || 'monthly') === p);
            const list = excludeFixed ? inPeriod.filter(b => !(groups.fixed.includes(b))) : inPeriod;
            if (!list.length) continue;
            const withoutFixed = list.length < inPeriod.length;
            const byAcc = groupByAccounts(list);
            for (const [key, sub] of Object.entries(byAcc)) totalGroups.push({ period: p, key, list: sub, withoutFixed });
        }
        // « Dernier chiffre vu » : la période fait partie de l'identifiant, un nouveau cycle repart sans écart
        const seenPeriod = (p?:string) => p === 'yearly' ? String(this.yearlyYear) : (!p || p === 'monthly') ? `${period?.start ?? ''}~${period?.end ?? ''}` : 'all';
        const spendingCard = (b:Envelope):EnvelopeCardModel => {
            const gauge = this._envGauge(b);
            const change = this.recentChange?.(b.id);
            const suggestion = this.autopilotSuggestions?.find(s=>s.type !== 'creation' && s.budget_id === b.id);
            return {id:b.id,name:b.name,tone:gauge.tone,closed:b.is_closed,locked:b.is_locked,pinned:prefs.pinned.includes(b.id),
                amount:formatCurrency(gauge.spent),limit:formatCurrency(gauge.limit),status:gauge.statusText,
                meta:b.period==='custom' ? tp('bv_dated_range',{start:fmtDate(b.start_date),end:fmtDate(b.end_date)},'Du {start} au {end}') : undefined,
                figure:{id:`budget:env:${b.id}:${seenPeriod(b.period)}`,value:gauge.spent},
                limitValue:gauge.limit,leftWord:gauge.leftWord,note:gauge.note,short:gauge.short,idle:gauge.idle,icon:envelopeIcon(b.name,b.categories,b.icon),
                categories:b.categories,added:change?.added,pct:gauge.pct,plannedPct:gauge.plannedPct,pace:gauge.showPace ? gauge.expected : undefined,
                change:!change ? undefined : change.kind==='created' ? t('bv_change_created','Nouvelle enveloppe') :
                    change.kind==='adjusted' ? tp('bv_change_adjusted',{from:formatCurrency(change.from),to:formatCurrency(change.to)},'Plafond ajusté : {from} → {to}') :
                    tp('bv_change_completed',{from:formatCurrency(change.from),to:formatCurrency(change.to)},'Complétée : plafond {from} → {to}'),
                issue:this._envIssue(b),suggestion:suggestion ? tp('bv_sugg',{amount:formatCurrency(suggestion.suggested_amount)},'Plafond proposé : {amount}') : undefined,
                year:b.period==='yearly' ? this.yearlyYear : (period ? Number(period.start.slice(0,4)) : new Date().getFullYear()),
                month:period ? Number(period.start.slice(5,7)) : new Date().getMonth()+1};
        };
        const sections:BudgetSection[]=[];
        function add(period:string,label:string,list:Envelope[],key=period,accountKey?:string) {
            if (list.length) sections.push({period,key,label,list,accountKey});
        }
        if (isOrg) {
            const byAccount=groupByAccounts([...groups.cycle,...groups.yearly,...groups.dated].sort(byUrgency));
            for(const [key,list] of Object.entries(byAccount)) {
                add('org',t('budget_summary_global','Toutes les enveloppes'),list,'org-'+key,key==='__global__'?undefined:key);
            }
        } else {
            add('monthly',period?.kind==='cycle' ? t('bv_section_cycle','Dépenses du cycle') : t('bv_section_month','Dépenses du mois'),groups.cycle);
            add('yearly',t('bv_section_yearly','Enveloppes annuelles'),groups.yearly);
            add('custom',t('bv_section_dated','Enveloppes datées'),groups.dated);
        }
        add('indefinite',t('bv_section_long','Suivis long terme'),groups.long);
        add('projects',t('bv_section_projects','Projets'),groups.projects);
        if (container) {
            renderBudgetStatus(container,{org:isOrg,empty:all.length===0,notice:window.app?.config?.budget_update_notice==='true',
                dismiss:()=>this.saveBudgetPrefs({budget_update_notice:'false'}),month,year:this.yearlyYear,
                yearStep:delta=>this.stepYearly(delta),sections,totals:totalGroups,fixed:groups.fixed,
                savings:savingsBudgets.map(b=>this._savingsCard(b)),accounts:this.accounts || [],cycle:period?.kind==='cycle',
                hasProposals:!!this.autopilotSuggestions?.some(s=>s.type==='creation'),attention:attnParts,card:spendingCard,actions:this,
                seenPeriod,
                watch:watched.filter(b=>b.status==='over' || b.status==='near' || b.status==='ahead').sort(byUrgency).map(spendingCard),
                issues:nIssues ? plural(nIssues, t('bv_attn_check_one', '{count} enveloppe à vérifier'), t('bv_attn_check_many', '{count} enveloppes à vérifier')) : undefined,
                pace:period && isCurrentPeriod && period.days_total > 0 ? Math.min(100, period.days_elapsed / period.days_total * 100) : undefined});
            this.renderRecommendations();
        }

        if (this._pendingHighlightId || this._pendingHighlightName) {
            const hid = this._pendingHighlightId;
            const name = this._pendingHighlightName;
            this._pendingHighlightId = null;
            this._pendingHighlightName = null;
            requestAnimationFrame(() => this._highlightBudget(hid, name));
        } else if (this._pendingHighlightPeriod || this._pendingHighlightPeriodSub) {
            const p = this._pendingHighlightPeriod;
            const sub = this._pendingHighlightPeriodSub;
            this._pendingHighlightPeriod = null;
            this._pendingHighlightPeriodSub = null;
            requestAnimationFrame(() => this._highlightSection(p, sub));
        }
        if (this._pendingPrefs && this.statusData) {
            this._pendingPrefs = false;
            this.openDisplayPrefs();
        }

    },

    _savingsCard(b:Envelope):EnvelopeCardModel {
        const balance = b.balance || 0;
        const goal = b.budget_amount || 0;
        const funded = b.funded || 0;
        const withdrawn = b.withdrawn || 0;
        const {effective:effectiveBalance} = savingsAfterOverflow(balance, b.is_closed ? undefined : this.savingsOverflow);
        const pct = goal > 0 ? Math.min((effectiveBalance / goal) * 100, 100) : 0;
        const goalReached = balance >= goal && goal > 0;
        const now = new Date();
        return {id:b.id,name:b.name,savings:true,closed:b.is_closed,tone:goalReached ? 'near' : 'ok',icon:envelopeIcon(b.name,[],b.icon,SAVINGS_ICON),
            year:now.getFullYear(),month:now.getMonth()+1,pct,plannedPct:0,amount:formatCurrency(effectiveBalance),limit:formatCurrency(goal),
            meta:formatCurrency(funded)+' '+t('budget_savings_funded','versés')+(withdrawn>0 ? ' · '+formatCurrency(withdrawn)+' '+t('budget_savings_withdrawn','retirés') : ''),
            status:goalReached ? t('budget_savings_goal_reached','Objectif atteint') :
                formatCurrency(Math.max(goal-balance,0))+' '+t('budget_savings_remaining','restants')};
    },

    _highlightByName(budgetName:string) {
        this._highlightBudget(null, budgetName);
    },

    _highlightBudget: highlightBudget,
    _highlightSection: highlightBudgetPeriod,

    setGridFilter(filter:string) {
        this.currentGridFilter = filter;
        this.renderStatus();
    }
});
