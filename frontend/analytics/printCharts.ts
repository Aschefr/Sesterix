// analytics_print_charts.js — Graphiques de l'export PDF de la Synthèse : répartition des dépenses (barres ou anneau,
// comme à l'écran), recettes et dépenses par mois (avec les transferts d'un compte filtré), évolution du solde et
// moyennes. Couleurs fixes pour le papier (fond blanc), mêmes 12 couleurs que les graphiques de la page.
import {balancePath, plotScale, sampledBalance, type AnalyticsAccount, type Point, type Range, type Rhythm} from './balancePlot.ts';
import type {ExportPeriod} from './ExportDialog';
import {analyticsTrends} from './trends.ts';
import { percentSign } from '../locale/punctuation.ts';
type Amounts = Record<string,number>;
interface Category {name:string; amount:number}
interface Slice extends Category {color:string; members?:Category[]}
interface ExportView {
    selectedYear:number|null; _exportAccountIds?:number[]|null; reconciled:string; _cachedAccounts?:AnalyticsAccount[];
    _cachedPrintTrends: {history:Point[]; rhythm:Rhythm | null; noLoans:boolean; range:Range} | null;
}
export const analyticsPrintCharts = {
    COLORS: ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948', '#0892a5', '#a0652d', '#3c4fa0', '#7f9a00'],
    OTHER: '#a3a9b3',
    INCOME: '#10b981',
    EXPENSE: '#ef4444',
    TRANSFER_IN: '#94dfc6',   // recettes éclaircies (45 % sur blanc)
    TRANSFER_OUT: '#f8abab',  // dépenses éclaircies
    MAX_ROWS: 12,

    _t(key:string, fallback:string) {
        const v = window.i18n && window.i18n.t(key);
        return v && v !== key ? v : fallback;
    },
    _esc(s:string) { return window.escapeHtml ? window.escapeHtml(String(s)) : String(s); },
    _lang() { return (window.i18n && window.i18n.currentLang === 'en') ? 'en-US' : 'fr-FR'; },
    _pct(v:number, total:number) { return (v / total * 100).toLocaleString(this._lang(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + percentSign(); },
    _month(mk:string) {
        const [y, m] = mk.split('-').map(Number);
        return new Date(y, m - 1, 1).toLocaleDateString(this._lang(), { month: 'short', year: '2-digit' });
    },
    _card(title:string, legend:string, body:string) {
        return `
        <div style="background:#ffffff; padding:16px; border-radius:10px; border:1px solid #e2e8f0; margin-bottom:16px; page-break-inside:avoid;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:10px; border-bottom:1px solid #e2e8f0; padding-bottom:4px;">
                <span style="font-size:12px; font-weight:700; text-transform:uppercase; color:#64748b;">${title}</span>
                ${legend ? `<div style="display:flex; gap:12px; flex-wrap:wrap; font-size:11px; font-weight:600; color:#0f172a;">${legend}</div>` : ''}
            </div>
            ${body}
        </div>`;
    },
    _swatch(color:string, label:string, dashed = false) {
        return `<span style="display:inline-flex; align-items:center; gap:5px;"><span style="display:inline-block; width:10px; height:${dashed ? 3 : 10}px; border-radius:${dashed ? 2 : 3}px; background:${color};"></span>${label}</span>`;
    },

    // ── Répartition des dépenses ──────────────────────────────────────────

    // 12 catégories en couleur, les suivantes regroupées dans « Autres », nommées en clair sous le graphique
    _groups(cats:Category[]) {
        const sorted = (cats || []).filter(c => c.amount > 0).sort((a, b) => b.amount - a.amount);
        const keep = sorted.length > this.MAX_ROWS + 1 ? sorted.slice(0, this.MAX_ROWS) : sorted;
        const rest = sorted.slice(keep.length);
        const total = sorted.reduce((s, c) => s + c.amount, 0);
        const items: Slice[] = keep.map((c, i) => ({ ...c, color: this.COLORS[i] }));
        if (rest.length) items.push({
            name: `${this._t('analytics_chart_other', 'Autres')} (${rest.length})`,
            amount: rest.reduce((s, c) => s + c.amount, 0), color: this.OTHER, members: rest,
        });
        return { items, total, rest };
    },

    breakdownHTML(cats:Category[], style = 'bars') {
        const { items, total, rest } = this._groups(cats);
        if (!(total > 0)) return '';
        const title = this._t('print_chart_expenses_breakdown', 'Répartition des dépenses');
        const others = rest.length ? `
            <div style="margin-top:10px; font-size:10px; line-height:1.45; color:#64748b;">
                <b style="color:#0f172a;">${this._esc(this._t('analytics_chart_other', 'Autres'))} :</b>
                ${rest.map(c => `${this._esc(c.name)} ${formatCurrency(c.amount)}`).join(' · ')}
            </div>` : '';
        const row = (c:Slice) => `
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:11px; margin-bottom:4px;">
                <span style="display:flex; align-items:center; gap:6px; min-width:0;">
                    <span style="display:inline-block; width:10px; height:10px; border-radius:3px; background:${c.color}; flex-shrink:0;"></span>
                    <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:500; color:#0f172a;">${this._esc(c.name)}</span>
                </span>
                <span style="font-weight:600; white-space:nowrap; color:#0f172a;">${formatCurrency(c.amount)} <span style="color:#64748b; font-weight:500;">${this._pct(c.amount, total)}</span></span>
            </div>`;
        if (style === 'ring') {
            const body = `
                <div style="display:flex; align-items:center; gap:20px;">
                    <svg width="180" height="180" viewBox="0 0 200 200" style="flex-shrink:0;">${this._ringPaths(items, total)}</svg>
                    <div style="flex:1; min-width:0;">${items.map(row).join('')}</div>
                </div>${others}`;
            return this._card(title, '', body);
        }
        const max = Math.max(...items.map(c => c.amount));
        const bars = items.map(c => `
            <div style="display:grid; grid-template-columns:minmax(0,1.1fr) minmax(0,1.4fr) auto auto; align-items:center; gap:10px; font-size:11px; padding:3px 0;">
                <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:500; color:#0f172a;">${this._esc(c.name)}</span>
                <span style="display:block; height:7px; border-radius:4px; background:#f1f5f9; overflow:hidden;">
                    <span style="display:block; height:100%; border-radius:4px; width:${Math.min(100, Math.max(0.5, c.amount / max * 100)).toFixed(2)}%; background:${c.color};"></span>
                </span>
                <span style="font-weight:600; white-space:nowrap; text-align:right; color:#0f172a;">${formatCurrency(c.amount)}</span>
                <span style="white-space:nowrap; text-align:right; color:#64748b; min-width:44px;">${this._pct(c.amount, total)}</span>
            </div>`).join('');
        return this._card(title, '', bars + others);
    },

    _ringPaths(items:Slice[], total:number) {
        const cx = 100, cy = 100, rO = 88, rI = 52;
        if (items.length === 1) {
            return `<path fill="${items[0].color}" fill-rule="evenodd" d="M ${cx - rO} ${cy} a ${rO} ${rO} 0 1 0 ${rO * 2} 0 a ${rO} ${rO} 0 1 0 ${-rO * 2} 0 Z M ${cx - rI} ${cy} a ${rI} ${rI} 0 1 1 ${rI * 2} 0 a ${rI} ${rI} 0 1 1 ${-rI * 2} 0 Z"></path>`;
        }
        let a = -Math.PI / 2;
        const pt = (r:number, ang:number) => `${(cx + r * Math.cos(ang)).toFixed(2)} ${(cy + r * Math.sin(ang)).toFixed(2)}`;
        return items.map(c => {
            const sweep = c.amount / total * 2 * Math.PI;
            const b = a + sweep;
            const large = sweep > Math.PI ? 1 : 0;
            const d = `M ${pt(rO, a)} A ${rO} ${rO} 0 ${large} 1 ${pt(rO, b)} L ${pt(rI, b)} A ${rI} ${rI} 0 ${large} 0 ${pt(rI, a)} Z`;
            a = b;
            return `<path d="${d}" fill="${c.color}" stroke="#ffffff" stroke-width="2"></path>`;
        }).join('');
    },

    // ── Recettes et dépenses par mois (entrées et sorties d'un compte filtré) ──

    monthlyHTML(months:string[], income:Amounts, expense:Amounts, flow?: {in:Amounts; out:Amounts} | null) {
        if (!months || !months.length) return '';
        const tin = (flow && flow.in) || {}, tout = (flow && flow.out) || {};
        const withFlow = months.some(m => tin[m] || tout[m]);
        const max = Math.max(...months.map(m => Math.max((income[m] || 0) + (tin[m] || 0), (expense[m] || 0) + (tout[m] || 0))), 1);
        const W = 580, H = 170, padL = 8, padR = 8, padT = 10, padB = 22;
        const plotW = W - padL - padR, plotH = H - padT - padB;
        const slot = plotW / months.length;
        const bw = Math.max(3, Math.min(16, (slot - 6) / 2));
        const y = plotScale(0, max, padT + plotH, padT);
        const every = Math.max(1, Math.ceil(44 / slot));
        const col = (x:number, v:number, t:number, base:string, top:string) => {
            let out = '';
            if (v > 0) out += `<rect x="${x.toFixed(1)}" y="${y(v).toFixed(1)}" width="${bw.toFixed(1)}" height="${(y(0) - y(v)).toFixed(1)}" fill="${base}" rx="${t > 0 ? 0 : 2}"></rect>`;
            if (t > 0) {
                const b = v > 0 ? y(v) - 1.5 : y(0);
                const h = Math.max(1, b - y(v + t));
                out += `<rect x="${x.toFixed(1)}" y="${(b - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" fill="${top}" rx="2"></rect>`;
            }
            return out;
        };
        const parts = months.map((m, i) => {
            const cx = padL + slot * i + slot / 2;
            const label = i % every === 0 ? `<text x="${cx.toFixed(1)}" y="${H - 6}" font-size="10" fill="#64748b" text-anchor="middle">${this._month(m)}</text>` : '';
            return col(cx - bw - 1, income[m] || 0, tin[m] || 0, this.INCOME, this.TRANSFER_IN)
                 + col(cx + 1, expense[m] || 0, tout[m] || 0, this.EXPENSE, this.TRANSFER_OUT) + label;
        }).join('');
        const legend = [
            this._swatch(this.INCOME, this._t('type_income', 'Recettes')),
            withFlow ? this._swatch(this.TRANSFER_IN, this._t('analytics_chart_transfer_in', 'Transferts reçus')) : '',
            this._swatch(this.EXPENSE, this._t('export_kpi_expenses', 'Dépenses')),
            withFlow ? this._swatch(this.TRANSFER_OUT, this._t('analytics_chart_transfer_out', 'Transferts envoyés')) : '',
        ].join('');
        const title = withFlow ? this._t('analytics_chart_flow', 'Entrées et sorties par mois')
            : this._t('print_chart_monthly_compare', 'Comparatif mensuel recettes vs dépenses');
        return this._card(title, legend, `
            <svg width="100%" height="${H}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="overflow:visible;">
                <line x1="${padL}" x2="${W - padR}" y1="${y(0)}" y2="${y(0)}" stroke="#cbd5e1" stroke-width="1"></line>
                ${parts}
            </svg>`);
    },

    // ── Évolution du solde ────────────────────────────────────────────────

    balanceHTML(history:Point[], range:Range, compare:boolean, noLoans = false) {
        const T = analyticsTrends;
        if (!T || !history || !history.length) return '';
        const {list} = T.balanceSeries(history, range, compare, [this.COLORS[0], this.OTHER, this.COLORS[3]]);
        if (!list.length || !list[0].points.some(p => p.balance !== null)) return '';
        const {idx, lo, hi} = sampledBalance(list, 300);
        const ticks = T._rangeTicks(lo, hi, 4);
        const W = 580, H = 190, padL = 56, padR = 8, padT = 8, padB = 22;
        const plotW = W - padL - padR, plotH = H - padT - padB;
        const y0 = ticks[0], y1 = ticks[ticks.length - 1];
        const x = plotScale(0, idx.length - 1, padL, padL + plotW);
        const y = plotScale(y0, y1, padT + plotH, padT);
        const C = window.AnalyticsCharts;
        const compact = (v:number) => (v < 0 ? '−' : '') + (C ? C._compact(Math.abs(v)) : String(Math.round(Math.abs(v))));
        const grid = ticks.map(v => `
            <line x1="${padL}" x2="${W - padR}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="${v === 0 ? '#94a3b8' : '#e2e8f0'}" stroke-width="1"></line>
            <text x="${padL - 6}" y="${(y(v) + 3.5).toFixed(1)}" font-size="9.5" fill="#64748b" text-anchor="end">${compact(v)}</text>`).join('');
        const pts = list[0].points;
        let lastMk: string | null = null, lastX = -1e9;
        const labels = idx.map((i, j) => {
            const mk = pts[i].date.slice(0, 7);
            if (mk === lastMk) return '';
            lastMk = mk;
            if (x(j) - lastX < 46 || x(j) + 18 > W) return '';
            lastX = x(j);
            return `<text x="${x(j).toFixed(1)}" y="${H - 6}" font-size="10" fill="#64748b" text-anchor="middle">${this._month(mk)}</text>`;
        }).join('');
        const lines = list.slice().reverse().map(s => {
            const d = balancePath(s.points, idx, x, y);
            return d ? `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="1.8" stroke-linejoin="round" ${s.k ? 'stroke-dasharray="5 4"' : ''}></path>` : '';
        }).join('');
        const legend = list.length > 1 ? list.map(s => this._swatch(s.color, this._esc(s.label), s.k > 0)).join('') : '';
        const rows = list.map(s => {
            const v = s.points.filter((p): p is Point & {balance:number} => p.balance !== null);
            if (!v.length) return '';
            const a = v[0].balance, b = v[v.length - 1].balance, d = b - a;
            const td = 'padding:4px 8px; border-top:1px solid #e2e8f0; text-align:right; white-space:nowrap;';
            return `<tr>
                <td style="${td} text-align:left; font-weight:600;">${list.length > 1 ? this._swatch(s.color, this._esc(s.label), s.k > 0) : this._esc(s.label)}</td>
                <td style="${td}">${formatCurrency(a)}</td>
                <td style="${td}">${formatCurrency(b)}</td>
                <td style="${td} font-weight:600;">${d > 0 ? '+' : ''}${formatCurrency(d)}</td>
            </tr>`;
        }).join('');
        const th = 'padding:4px 8px; text-align:right; color:#64748b; font-weight:600;';
        const table = `
            <table style="width:100%; border-collapse:collapse; font-size:10.5px; margin-top:8px; color:#0f172a;">
                <thead><tr>
                    <th style="${th} text-align:left;">${this._t('analytics_balance_col_period', 'Période')}</th>
                    <th style="${th}">${this._t('analytics_balance_col_start', 'Début')}</th>
                    <th style="${th}">${this._t('analytics_balance_col_end', 'Fin')}</th>
                    <th style="${th}">${this._t('trends_th_variation', 'Variation')}</th>
                </tr></thead>
                <tbody>${rows}</tbody>
            </table>`;
        const scope = noLoans ? `<div style="font-size:10.5px; color:#64748b; margin:-4px 0 6px;">${this._esc(this._t('analytics_balance_no_loans', 'Comptes et livrets, sans les prêts'))}</div>` : '';
        return this._card(this._t('analytics_chart_balance', 'Évolution du solde'), legend, `${scope}
            <svg width="100%" height="${H}" viewBox="0 0 ${W} ${H}" style="overflow:visible;">${grid}${lines}${labels}</svg>${table}`);
    },

    // ── Moyennes et rythme ────────────────────────────────────────────────

    rhythmHTML(r:Rhythm | null) {
        if (!r) return '';
        const unit = this._t('unit_per_month', '/ mois');
        const net = r.income - r.fixed - r.variable;
        const tile = (label:string, v:number, signed = false) => `
            <div style="flex:1 1 120px; padding:10px 12px; border-radius:8px; background:#f8fafc; border:1px solid #e2e8f0;">
                <div style="font-size:10.5px; color:#64748b;">${label}</div>
                <div style="font-size:14px; font-weight:700; color:#0f172a; margin-top:2px; white-space:nowrap;">${signed && v > 0 ? '+' : ''}${formatCurrency(v)} <span style="font-size:10px; font-weight:500; color:#64748b;">${this._esc(unit)}</span></div>
            </div>`;
        const basis = r.nbDays ? (window.i18n && window.i18n.tp
            ? window.i18n.tp('analytics_rhythm_basis', { n: r.nbDays }, `Moyennes sur ${r.nbDays} jours de la période choisie`)
            : `Moyennes sur ${r.nbDays} jours de la période choisie`) : '';
        return this._card(this._t('analytics_chart_rhythm', 'Moyennes et rythme'), '', `
            <div style="display:flex; gap:10px; flex-wrap:wrap;">
                ${tile(this._t('overview_rhythm_income', 'Revenus'), r.income)}
                ${tile(this._t('overview_rhythm_fixed', 'Dépenses fixes'), r.fixed)}
                ${tile(this._t('overview_rhythm_var', 'Dépenses variables'), r.variable)}
                ${tile(this._t('overview_rhythm_net', 'Solde net'), net, true)}
            </div>
            ${basis ? `<div style="margin-top:8px; font-size:10px; color:#64748b;">${this._esc(basis)}</div>` : ''}`);
    },

    // Données du solde et des moyennes pour la période et les comptes de l'export
    async fetchTrends(view:ExportView, period:ExportPeriod):Promise<ExportView['_cachedPrintTrends']> {
        const {year} = period;
        const custom = period.mode === 'custom';
        const start = custom ? period.start : `${year || view.selectedYear}-01-01`;
        const end = custom ? period.end : `${year || view.selectedYear}-12-31`;
        if (!start || !end || start > end) return null;
        const ids = view._exportAccountIds && view._exportAccountIds.length ? view._exportAccountIds.slice().sort((a, b) => a - b).join(',') : 'total';
        const rec = view.reconciled === 'reconciled' ? 'reconciled' : 'all';
        const bal = analyticsTrends.balanceKey(view._exportAccountIds, view._cachedAccounts || (window.app && window.app.accounts));
        const [hist, rhythm] = await Promise.all([
            API.get<{history:Point[]}>(`/api/stats/trends/${bal.key}?reconciled=${rec}`).catch(() => null),
            API.get<Rhythm>(`/api/stats/rhythm?lookback=all&sensitivity=5${ids !== 'total' ? `&account_ids=${ids}` : ''}&date_start=${start}&date_end=${end}`).catch(() => null),
        ]);
        return {
            history: hist && Array.isArray(hist.history) ? hist.history : [],
            rhythm,
            noLoans: bal.noLoans,
            range: custom ? { start, end, kind: 'custom' } : { start, end, kind: 'year', year: Number(year || view.selectedYear) },
        };
    },
};
