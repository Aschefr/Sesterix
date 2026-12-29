import {suggestionOutlets} from './SuggestionPanel';
import {controllerMethods} from '../controllerMethods';
import {errorMessage} from '../banking/vault';
import {aiEnabled} from './autopilot';

interface Detail {top_descs?:string[]}
interface Raw {
    name?:string; type?:string; category?:string; categories?:string[]; cat_amounts?:Record<string,number>; cat_details?:Record<string,Detail>;
    target_budget_id?: number; target_budget_name?:string; current_amount?:number; suggested_amount?:number; suggested_period?:string;
    period?:string; is_exceptional?:boolean; justification?:string; decision_id?:number; budget_id?:number; entity_id?:number;
    avg_spending?:number; yearly_average?:number|null; monthly_values?:number[]; budget_name?:string; observed_months?:number; additional_amount?:number;
}
interface Category extends Detail {name:string; avg?:number;total_year?:number;suggested_period?:string}
interface ResponseData {
    fixed_categories?:{name:string}[];
    effective_window_months?:number;engine?:string;proposals?:Raw[];unclassified_categories?:(Category|string)[];
    is_fallback?:boolean; regular_salary?:number;already_engaged_monthly?:number;
}
export interface Proposal {
    raw:Raw;name:string;targetId?:number|null;targetName?:string|null;currentAmount:number;categories:string[];
    catAmounts:Record<string,number>;catDetails:Record<string,Detail>;amount:number;original:number;period:string;
    exceptional:boolean;reason:string;decisionId?:number|null;kind:string;selected:boolean;edited:boolean;applied?:boolean;
}
export interface Panel {
    source:'autopilot'|'analysis';windowMonths:number;sensitivity:number;proposals:Proposal[];unclassified:Category[];
    meta:ResponseData|null;engine:string;applying?:boolean;loading?:string|null;error?:string|null;notice?:string|null;aiStart?:number;empty?:string;
}
interface Change {id:number;kind:string;added?:string[];from?:number;to?:number}
interface Host {
    budgets:{id:number;monthly_amount?:number;categories?:string[]}[];autopilotSuggestions:Raw[];
    _sgOpener:Element|null;_sgChanges:{until:number;byId:Record<number,Change>}|null;
    _sgAbort:AbortController|null;_sgMarginOpen:boolean;
    loadBudgets():Promise<void>;loadStatus():Promise<void>;renderStatus():void;loadAutopilotSuggestions():Promise<unknown>;
}
type Params = Record<string,string|number>;
const cents = (value:number) => Math.round(value * 100) / 100;
export const budgetSuggestions = controllerMethods<Host>()({
    sg: null as Panel | null,
    suggestionsOpen:false,

    _sgT(key:string, fallback:string, params?:Params) {
        let s = (window.i18n && window.i18n.t(key)) || fallback;
        for (const [k, v] of Object.entries(params || {})) s = s.split(`{${k}}`).join(String(v));
        return s;
    },

    _sgAiEnabled:aiEnabled,

    _sgMonthly(p:Proposal) {
        let amount = p.amount || 0;
        if (p.kind === 'recalibration') amount -= p.currentAmount || 0;
        return p.period === 'yearly' ? amount / 12 : amount;
    },

    _sgKeep(p:Proposal) {
        return p.selected && (p.categories.length || p.kind === 'recalibration');
    },

    // Proposition du serveur → état local (le brut est gardé pour le recalcul des montants)
    _sgNormalize(raw:Raw):Proposal {
        return {
            raw,
            name: raw.name || (raw.categories || [])[0] || '',
            targetId: raw.target_budget_id || null,
            targetName: raw.target_budget_name || null,
            currentAmount: raw.current_amount || 0,
            categories: [...(raw.categories || [])],
            catAmounts: { ...(raw.cat_amounts || {}) },
            catDetails: raw.cat_details || {},
            amount: cents(raw.suggested_amount || 0),
            original: cents(raw.suggested_amount || 0),
            period: raw.suggested_period || raw.period || 'monthly',
            exceptional: !!raw.is_exceptional,
            reason: raw.justification || '',
            decisionId: raw.decision_id || null,
            kind: raw.target_budget_id ? 'addition' : 'creation',
            selected: true,
            edited: false,
        };
    },

    // Suggestions de l'Auto-Pilote (créations, rattachements, recalibrages) : examinées dans le même panneau
    async openAutopilotSuggestions() {
        if (this.loadAutopilotSuggestions) await this.loadAutopilotSuggestions();
        const items = this.autopilotSuggestions || [];
        const t = (k:string, fb:string, params?:Params) => this._sgT(k, fb, params);
        const proposals = items.map(s => {
            if (s.type === 'recalibration') {
                const up = (s.suggested_amount || 0) > (s.current_amount || 0);
                // Les chiffres qui motivent la proposition : dépense de chaque période, puis moyenne de l'année
                const list = (s.monthly_values?.length ? s.monthly_values : [s.avg_spending || 0]).map(v => formatCurrency(v)).join(', ');
                const n = s.observed_months || 3;
                const year = s.yearly_average != null ? ' ' + t('sg_recalib_year', 'Moyenne sur un an : {avg} par mois.', { avg: formatCurrency(s.yearly_average) }) : '';
                return {
                    raw: s, kind: 'recalibration', name: s.budget_name || s.name || '',
                    targetId: s.budget_id || s.entity_id, targetName: s.budget_name || s.name || '',
                    currentAmount: s.current_amount || 0, categories: [], catAmounts: {}, catDetails: {},
                    amount: cents(s.suggested_amount || 0), original: cents(s.suggested_amount || 0),
                    period: s.period || 'monthly', exceptional: false,
                    reason: up
                        ? t('sg_recalib_up', 'Plafond dépassé sur les {n} dernières périodes ({list}).', { n, list })
                        : t('sg_recalib_down', 'Moins de 60 % du plafond utilisé sur les {n} dernières périodes ({list}).', { n, list }) + year,
                    decisionId: s.decision_id, selected: true, edited: false,
                };
            }
            const cats = (s.categories && s.categories.length) ? [...s.categories] : (s.category ? [s.category] : []);
            if (s.type === 'enrichment') {
                const add = s.additional_amount || 0;
                return this._sgNormalize({
                    name: s.target_budget_name || s.name, target_budget_id: s.target_budget_id,
                    target_budget_name: s.target_budget_name || s.name, current_amount: s.current_amount || 0,
                    categories: cats, cat_amounts: Object.fromEntries(cats.map(c => [c, add])),
                    suggested_amount: add, suggested_period: s.period || 'monthly',
                    justification: '', decision_id: s.decision_id,
                });
            }
            const catAmounts = s.cat_amounts ? { ...s.cat_amounts } : Object.fromEntries(cats.map(c => [c, Math.round(((s.suggested_amount || 0) / cats.length) * 100) / 100]));
            return this._sgNormalize({
                name: (s.name || s.category || cats[0] || '').trim(), categories: cats, cat_amounts: catAmounts,
                cat_details: s.cat_details || {}, suggested_amount: s.suggested_amount,
                suggested_period: s.suggested_period || 'monthly', justification: '', decision_id: s.decision_id,
            });
        });
        await this.openSuggestions(proposals);
    },

    // « Écarter » : l'Auto-Pilote ne la propose plus (mêmes règles que le bandeau)
    async dismissSuggestion(i:number) {
        const p = this.sg?.proposals[i];
        if (!p || !p.decisionId) return;
        try {
            await API.post(`/api/budgets/autopilot/suggestions/${p.decisionId}/dismiss`);
            const index = this.sg?.proposals.indexOf(p) ?? -1;
            if (index >= 0) this.sg?.proposals.splice(index, 1);
            this._sgRender();
            if (this.loadAutopilotSuggestions) await this.loadAutopilotSuggestions();
            this.renderStatus();
        } catch (e) {
            showToast(errorMessage(e) || 'Erreur', 'error');
        }
    },

    // ── Ouverture et fermeture ──

    async openSuggestions(preset:Proposal[] | null = null) {
        if (!suggestionOutlets.has(this)) return;
        this._sgOpener = document.activeElement;
        this.suggestionsOpen = true;
        if (preset) {
            this.sg = { source: 'autopilot', windowMonths: 3, sensitivity: 2, proposals: preset, unclassified: [], meta: null, engine: 'deterministic' };
            this._sgRender();
            return;
        }
        // Un résultat de l'IA déjà obtenu est conservé : il a coûté plusieurs secondes
        if (this.sg && this.sg.source === 'analysis' && this.sg.engine === 'ai' && this.sg.proposals.length) {
            this._sgRender();
            return;
        }
        this.sg = { source: 'analysis', windowMonths: 3, sensitivity: 2, proposals: [], unclassified: [], meta: null, engine: 'deterministic' };
        await this._sgRun('deterministic');
    },

    leaveSuggestions() {
        if (!this.suggestionsOpen) return;
        this.suggestionsOpen = false;
        this._sgCancelAi(true);
        this._sgAbort?.abort();
    },

    closeSuggestions() {
        this.leaveSuggestions();
        suggestionOutlets.get(this)?.(null);
        if (this._sgOpener instanceof HTMLElement && document.contains(this._sgOpener)) this._sgOpener.focus();
        else document.getElementById('bvToolsBtn')?.focus();
    },

    // Changement de profil : rien ne doit survivre d'un profil à l'autre
    resetAiState() {
        this.closeSuggestions();
        this.sg = null;
        this._sgChanges = null;
    },

    // ── Calcul des propositions ──

    async _sgRun(engine:string) {
        const sg = this.sg;
        if (!sg) return;
        sg.loading = engine;
        sg.error = null;
        sg.notice = null;
        sg.aiStart = Date.now();
        this._sgRender();
        const request = new AbortController();
        this._sgAbort = request;
        const lang = (window.i18n?.currentLang || window.i18n?.lang || 'fr') === 'en' ? 'en' : 'fr';
        try {
            const res = await API.post<ResponseData>('/api/budgets/ai_suggest', {
                window_months: sg.windowMonths, lang, outlier_sensitivity: sg.sensitivity, engine,
            }, { signal: request.signal });
            if (this.sg !== sg || request.signal.aborted) return;
            sg.meta = res;
            sg.engine = res.engine || engine;
            sg.windowMonths = res.effective_window_months || sg.windowMonths;
            sg.proposals = (res.proposals || []).map(p => this._sgNormalize(p));
            sg.unclassified = (res.unclassified_categories || []).map(value => typeof value === 'string' ? {name:value} : value);
            if (engine === 'ai' && res.is_fallback) {
                sg.engine = 'deterministic';
                sg.notice = this._sgT('sg_ai_fallback', "L'IA n'a pas répondu de façon exploitable : les propositions viennent du moteur intégré.");
            }
        } catch (e) {
            if (this.sg !== sg || request.signal.aborted || (e instanceof Error && e.name === 'AbortError')) return;
            const msg = errorMessage(e) || '';
            if (/déjà suivies|already tracked|déjà couvertes/i.test(msg)) {
                sg.proposals = [];
                sg.unclassified = [];
                sg.empty = msg;
            } else {
                sg.error = msg || this._sgT('sg_error', 'Le calcul des propositions a échoué.');
            }
        } finally {
            if (this._sgAbort !== request) return;

            this._sgAbort = null;
            if (this.sg === sg) {
                sg.loading = null;
                this._sgRender();
            }
        }
    },

    refineSuggestionsWithAi() {
        if (this.sg && !this.sg.loading) this._sgRun('ai');
    },

    _sgCancelAi(silent = false) {
        if (!this.sg || this.sg.loading !== 'ai') return;
        try { this._sgAbort?.abort(); } catch (e) {}
        API.post('/api/budgets/ai_suggest/cancel').catch(() => {});

        this.sg.loading = null;
        if (!silent) this._sgRender();
    },

    cancelSuggestionsAi() {
        this._sgCancelAi(false);
    },

    setSuggestionWindow(months:string | number) {
        if (!this.sg || this.sg.loading) return;
        this.sg.windowMonths = parseInt(String(months), 10) || 3;
        this._sgRun(this.sg.engine === 'ai' ? 'ai' : 'deterministic');
    },

    // Marge des montants : même calcul côté serveur, sur les propositions telles qu'elles sont
    async setSuggestionMargin(level:number) {
        const sg = this.sg;
        if (!sg || sg.loading || !sg.proposals.length) return;
        sg.sensitivity = level;
        sg.loading = 'amounts';
        this._sgRender();
        try {
            const res = await API.post<ResponseData>('/api/budgets/ai_suggest/recalculate', {
                window_months: sg.windowMonths,
                outlier_sensitivity: level,
                existing_proposals: sg.proposals.map(p => ({ ...p.raw, categories: p.categories, cat_amounts: p.catAmounts, suggested_period: p.period })),
                unclassified_categories: sg.unclassified,
            });
            (res.proposals || []).forEach((raw, i) => {
                const p = sg.proposals[i];
                if (!p) return;
                p.raw = { ...p.raw, ...raw };
                p.catAmounts = { ...(raw.cat_amounts || p.catAmounts) };
                p.original = cents(raw.suggested_amount || 0);
                if (!p.edited) p.amount = p.original;
            });
        } catch (e) {
            sg.error = errorMessage(e) || this._sgT('sg_error', 'Le calcul des propositions a échoué.');
        } finally {
            sg.loading = null;
            this._sgRender();
        }
    },

    resetSuggestionAmounts() {
        if (!this.sg) return;
        this.sg.proposals.forEach(p => { p.amount = p.original; p.edited = false; });
        this._sgRender();
    },

    // ── Modifications d'une proposition ──

    toggleSuggestion(i:number, on:boolean) {
        const p = this.sg?.proposals[i];
        if (!p) return;
        p.selected = !!on;
        this._sgRender();
    },

    renameSuggestion(i:number, value:string) {
        const p = this.sg?.proposals[i];
        if (p && value.trim()) p.name = value.trim();
    },

    setSuggestionAmount(i:number, value:string) {
        const p = this.sg?.proposals[i];
        if (!p) return;
        const v = Math.max(0, parseFloat(String(value).replace(',', '.')) || 0);
        p.amount = cents(v);
        p.edited = p.amount !== p.original;
        this._sgRender();
    },

    removeSuggestionCategory(i:number, cat:string) {
        const sg = this.sg;
        if (!sg) return;
        const p = sg.proposals[i];
        if (!p) return;
        const share = p.catAmounts[cat] || 0;
        p.categories = p.categories.filter(c => c !== cat);
        p.amount = Math.max(0, Math.round((p.amount - share) * 100) / 100);
        p.original = Math.max(0, Math.round((p.original - share) * 100) / 100);
        delete p.catAmounts[cat];
        const d = p.catDetails[cat] || {};
        sg.unclassified.push({
            name: cat,
            avg: p.period === 'yearly' ? share / 12 : share,
            total_year: p.period === 'yearly' ? share : share * 12,
            suggested_period: p.period,
            top_descs: d.top_descs || [],
        });
        if (!p.categories.length) sg.proposals.splice(i, 1);
        this._sgRender();
    },

    assignSuggestionCategory(cat:string, i:string) {
        const sg = this.sg;
        if (!sg) return;
        const p = sg.proposals[parseInt(i, 10)];
        const idx = sg.unclassified.findIndex(u => u.name === cat);
        if (!p || idx < 0) return;
        const u = sg.unclassified[idx];
        const yearly = (u.total_year || 0) || (u.avg || 0) * 12;
        const monthly = u.suggested_period === 'yearly' ? yearly / 12 : (u.avg || 0);
        const share = Math.round((p.period === 'yearly' ? yearly : monthly) * 100) / 100;
        p.categories.push(cat);
        p.catAmounts[cat] = share;
        p.catDetails[cat] = { top_descs: u.top_descs || [] };
        p.amount = Math.round((p.amount + share) * 100) / 100;
        p.original = Math.round((p.original + share) * 100) / 100;
        sg.unclassified.splice(idx, 1);
        this._sgRender();
    },

    // ── Rendu ──

    _sgRender() {
        if (this.suggestionsOpen && this.sg) suggestionOutlets.get(this)?.({
            sg:this.sg,actions:this,isOrg:window.app?.config?.enable_org_mode==='true',ai:this._sgAiEnabled(),
            marginOpen:this._sgMarginOpen,setMarginOpen:open=>{this._sgMarginOpen=open;},
            t:(key,params)=>this._sgT(key,key,params),money:formatCurrency,
        });
    },

    // ── Application ──

    async applySuggestions() {
        const sg = this.sg;
        if (!sg || sg.loading || sg.applying) return;
        const chosen = sg.proposals.filter(p => this._sgKeep(p));
        if (!chosen.length) return;
        sg.applying = true;
        try { await this._applyChosen(sg, chosen); }
        finally {
            sg.applying = false;
            if (this.sg === sg) this._sgRender();
        }
    },

    async _applyChosen(sg:Panel,chosen:Proposal[]) {
        let created = 0, completed = 0, adjusted = 0;
        const failed = [];
        const beforeIds = new Set((this.budgets || []).map(b => b.id));
        const changes:Change[] = [];
        for (const p of chosen) {
            try {
                if (p.decisionId && p.kind !== 'creation') {
                    const b = (this.budgets || []).find(x => x.id === p.targetId);
                    const from = b ? (b.monthly_amount || 0) : p.currentAmount;
                    const to = p.kind === 'recalibration'
                        ? Math.round((p.amount || 0) * 100) / 100
                        : Math.round((from + (p.amount || 0)) * 100) / 100;
                    await API.post(`/api/budgets/autopilot/suggestions/${p.decisionId}/approve`, { custom_amount: to });
                    if (p.targetId != null) changes.push({ id: p.targetId, kind: p.kind === 'recalibration' ? 'adjusted' : 'completed', added: p.kind === 'addition' ? p.categories : [], from, to });
                    if (p.kind === 'recalibration') adjusted++; else completed++;
                } else if (p.decisionId) {
                    const res = await API.post<{budget_id:number;name:string}>(`/api/budgets/autopilot/suggestions/${p.decisionId}/approve`, { custom_amount: p.amount || null });
                    if (res && res.budget_id && p.name && p.name !== res.name) await API.put(`/api/budgets/${res.budget_id}`, { name: p.name });
                    created++;
                } else if (p.targetId) {
                    const b = (this.budgets || []).find(x => x.id === p.targetId);
                    if (!b) throw new Error(this._sgT('bv_ai_target_missing', "L'enveloppe visée n'existe plus."));
                    const categories = [...new Set([...(b.categories || []), ...p.categories])];
                    const amount = Math.round(((b.monthly_amount || 0) + (p.amount || 0)) * 100) / 100;
                    await API.put(`/api/budgets/${b.id}`, { categories, monthly_amount: amount });
                    changes.push({ id: b.id, kind: 'completed', added: p.categories.filter(c => !(b.categories || []).includes(c)), from: b.monthly_amount || 0, to: amount });
                    completed++;
                } else {
                    await API.post('/api/budgets/', {
                        name: p.name, monthly_amount: p.amount || 0, period: p.period,
                        is_project: false, categories: p.categories,
                    });
                    created++;
                }
                p.applied = true;
            } catch (e) {
                failed.push(`${p.targetName || p.name} : ${errorMessage(e) || ''}`);
            }
        }
        sg.proposals = sg.proposals.filter(p => !p.applied);
        await this.loadBudgets();
        (this.budgets || []).filter(b => !beforeIds.has(b.id)).forEach(b => changes.push({ id: b.id, kind: 'created' }));
        // Une enveloppe complétée deux fois garde un seul repère : du plafond de départ au dernier
        const merged:Record<number,Change> = {};
        changes.forEach(c => {
            const m = merged[c.id];
            merged[c.id] = m ? { ...m, to: c.to, added: [...(m.added || []), ...(c.added || [])] } : c;
        });
        this._rememberChanges(Object.values(merged));
        if (this.loadAutopilotSuggestions) await this.loadAutopilotSuggestions();
        await this.loadStatus();
        window.app?.refreshSidebar();

        const parts = [];
        if (created) parts.push(created > 1 ? this._sgT('sg_done_created_many', '{n} enveloppes créées', { n: created }) : this._sgT('sg_done_created_one', '1 enveloppe créée'));
        if (completed) parts.push(completed > 1 ? this._sgT('sg_done_completed_many', '{n} enveloppes complétées', { n: completed }) : this._sgT('sg_done_completed_one', '1 enveloppe complétée'));
        if (adjusted) parts.push(adjusted > 1 ? this._sgT('sg_done_adjusted_many', '{n} plafonds ajustés', { n: adjusted }) : this._sgT('sg_done_adjusted_one', '1 plafond ajusté'));
        if (failed.length) {
            sg.error = this._sgT('sg_apply_failed', 'Certaines propositions n\'ont pas pu être appliquées : {list}', { list: failed.join(' ; ') });
            if (this.sg === sg) this._sgRender();
            if (parts.length) showToast(parts.join(', '), 'success');
            return;
        }
        if (parts.length) showToast(parts.join(', '), 'success');
        if (this.sg !== sg || !this.suggestionsOpen) return;
        this.sg = null;
        this.closeSuggestions();
        this._flashChanges(Object.keys(merged).map(Number));
    },

    // Changements appliqués : repérés sur la page pendant deux minutes, le temps de les vérifier
    _rememberChanges(changes:Change[]) {
        this._sgChanges = changes.length
            ? { until: Date.now() + 120000, byId: Object.fromEntries(changes.map(c => [c.id, c])) }
            : null;
    },

    recentChange(id:number) {
        const c = this._sgChanges;
        return c && Date.now() < c.until ? c.byId[id] || null : null;
    },

    _flashChanges(ids:number[]) {
        const rows = ids.map(id => document.querySelector(`.bv-env[data-budget-id="${id}"]`)).filter((el): el is Element => el !== null);
        rows.forEach(row => {
            const fold = row.closest('details');
            if (fold && !fold.open) fold.open = true;
            row.classList.add('bv-env--flash');
        });
        const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (rows[0]) rows[0].scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    },
});
