import {BudgetHighlight} from './BudgetHighlight';
import { Fragment, useRef, type CSSProperties, type ReactNode, type Ref } from 'react';
import { SeenBadge, shownPercent, useSeenFigure } from '../common/seenFigure';
import {BudgetOutlet,renderBudgetOutlet} from './BudgetOutlet';
import { BudgetIcon } from './BudgetIcon';
import { MonthlyPeriod, YearNavigation, type MonthlyPeriodProps } from './BudgetPeriod';
import { AllocationProvider, EnvelopeCard, EnvelopeGauge, type EnvelopeActions, type EnvelopeCardModel } from './EnvelopeCards';
import { envelopeTotals } from './envelopeTotals';
import type { Envelope } from './render';
import { t, tp } from './labels';
import { LineIcon } from '../layout/LineIcon';

import { colon } from '../locale/punctuation';
export interface TotalGroup { period: string; key: string; list: Envelope[]; withoutFixed: boolean }
export interface BudgetSection { period: string; key: string; label: string; accountKey?: string; list: Envelope[] }
interface Props {
    org: boolean; empty: boolean; notice: boolean; dismiss(): void; month?: MonthlyPeriodProps; year: number; yearStep(delta: number): void;
    sections: BudgetSection[]; totals: TotalGroup[]; fixed: Envelope[]; savings: EnvelopeCardModel[];
    accounts: readonly { id: number; name: string; color?: string | null }[]; cycle: boolean; hasProposals: boolean;
    attention: { tone: string; text: string }[]; card(b: Envelope): EnvelopeCardModel; actions: EnvelopeActions;
    /** Période d'un total pour « dernier chiffre vu » */
    seenPeriod?(period: string): string;
    /** Enveloppes à surveiller (dépassées, proches de la limite, en avance), les plus urgentes d'abord */
    watch?: EnvelopeCardModel[]; issues?: string;
    /** Avancement de la période en cours, en % (repère « aujourd'hui » du total de tête) */
    pace?: number;
}
export function BudgetNotice({ isOrg, dismiss }: { isOrg: boolean; dismiss(): void }) {
    const items = [
        isOrg ? '' : t('bv_notice_cycle', "Vos enveloppes mensuelles suivent votre cycle de paie, et non plus le mois calendaire : leurs montants peuvent différer de ce que vous aviez l'habitude de voir."),
        t('bv_notice_bars', "Les barres montrent le dépensé à ce jour et, en hachuré, ce qui est prévu d'ici la fin de la période (elles montraient les dépenses rapprochées)."),
        isOrg ? '' : t('bv_notice_fixed', "Les enveloppes de charges fixes sont regroupées dans « Charges prévues » et ne comptent plus dans les totaux. Vous pouvez les réintégrer dans Outils > Personnaliser l'affichage."),
        t('bv_notice_issues', 'Une enveloppe sans catégorie, ou dont une catégorie est aussi suivie ailleurs, est signalée sur sa carte.'),
    ].filter(value => !!value);
    return <section className="bv-notice" role="status"><div className="bv-notice-body">
        <h3>{t('bv_notice_title', 'La page Budgets a évolué')}</h3><ul>{items.map(item => <li key={item}>{item}</li>)}</ul></div>
        <button type="button" className="btn btn-secondary bv-btn-compact" onClick={dismiss}>{t('bv_notice_ok', 'Compris')}</button></section>;
}
// Le reste d'abord (c'est la question posée à la page), le dépensé et le plafond ensuite
function figures(spent: number, limit: number, ref?: Ref<HTMLSpanElement>) {
    const left = limit - spent, over = left < -0.005;
    return <span ref={ref} className={'bv-total-figures privacy-blur' + (over ? ' is-over' : '')}><strong>{formatCurrency(over ? left : Math.max(left, 0))}</strong>
        <span> {over ? tp('bv_total_spent', { spent: formatCurrency(spent), limit: formatCurrency(limit) }, '{spent} sur {limit}')
            : tp('bv_total_left_of', { limit: formatCurrency(limit) }, 'restants sur {limit}')}</span></span>;
}
function totalStatus({ spent, planned }: ReturnType<typeof envelopeTotals>) {
    return tp('bv_total_spent_line', { amount: formatCurrency(spent) }, '{amount} dépensés')
        + (planned > 0.005 ? ' · ' + tp('bv_planned', { amount: formatCurrency(planned) }, '{amount} prévus') : '');
}
function accountNames(key: string, accounts: Props['accounts'], list: Envelope[]) {
    const matched = key.split(',').map(id => accounts.find(account => account.id === Number(id))).filter(account => !!account);
    return matched.length ? matched.map((account, index) => <Fragment key={account.id}>{index > 0 && ' '}
        <span className="bv-env-account" style={{ '--acc': account.color || 'var(--accent)' } as CSSProperties}>{account.name}</span></Fragment>)
        : (list[0]?.account_names || []).join(' + ');
}
function Total({ group, props, title, withAccounts = true, hero = false }: { group: TotalGroup; props: Props; title?: ReactNode; withAccounts?: boolean; hero?: boolean }) {
    const { period, key, list, withoutFixed } = group;
    const values = envelopeTotals(list), tone = values.pct > 100 ? 'over' : values.pct >= 90 ? 'near' : 'ok';
    const Tag = title ? 'header' : 'div';
    const label = period === 'monthly' ? (props.cycle ? t('bv_total_cycle', 'Total du cycle') : t('bv_total_month', 'Total du mois')) :
        period === 'yearly' ? t('bv_total_yearly', 'Total annuel') : period === 'custom' ? t('bv_total_dated', 'Enveloppes datées') : t('bv_total_long', 'Long terme');
    const showAccount = key !== '__global__' && withAccounts;
    const ref = useRef<HTMLSpanElement>(null);
    const seen = useSeenFigure(props.seenPeriod ? `budget:total:${period}:${key}:${props.seenPeriod(period)}` : null, values.spent, ref);
    const spent = seen.shown ?? values.spent;
    if (hero) {
        // Total de tête : ce qu'il reste à dépenser sur la période, en clair, avec le repère « aujourd'hui »
        const left = values.limit - spent, over = left < -0.005;
        const when = t(props.month?.custom.enabled ? 'bv_when_custom' : props.cycle ? 'bv_when_cycle' : 'bv_when_month',
            props.month?.custom.enabled ? 'sur la période' : props.cycle ? 'ce cycle' : 'ce mois');
        return <header className={'bv-total bv-total--head bv-total--hero bv-tone-' + tone} data-budget-period-sub={period + '-' + key}>
            <p className="bv-hero-line"><span ref={ref} className={'bv-hero-figure privacy-blur' + (over ? ' is-over' : '')}>{formatCurrency(over ? -left : Math.max(left, 0))}</span>
                <span className="bv-hero-lead">{tp(over ? 'bv_hero_over' : 'bv_hero_left', { when }, over ? 'de dépassement {when}' : 'restent à dépenser {when}')}</span>
                <SeenBadge figure={seen} value={values.spent} money={amount => formatCurrency(amount)} /></p>
            <p className="bv-hero-sub privacy-blur">{tp('bv_hero_spent', { spent: formatCurrency(spent), limit: formatCurrency(values.limit) }, '{spent} dépensés sur {limit}')}
                {values.planned > 0.005 && ' · ' + tp('bv_planned', { amount: formatCurrency(values.planned) }, '{amount} prévus')}</p>
            <div className="bv-hero-gauge"><EnvelopeGauge pct={shownPercent(values.pct, seen, values.spent)} plannedPct={values.plannedPct} pace={props.pace} />
                {props.pace !== undefined && <span className="bv-hero-today" aria-hidden="true" style={{ left: `clamp(34px, ${props.pace}%, calc(100% - 34px))` }}>{t('bv_pace_today', "aujourd'hui")}</span>}</div>
        </header>;
    }
    return <Tag className={'bv-total' + (title ? ' bv-total--head' : '') + ' bv-tone-' + tone} data-budget-period-sub={period + '-' + key}>
        <div className="bv-total-head"><span className="bv-total-label">{title && <h3>{title}</h3>}
            {showAccount && accountNames(key, props.accounts, list)}
            {(!title || props.org) && (showAccount || title ? <span className="bv-total-period">{label}</span> : label)}
            {withoutFixed ? <span className="bv-total-period">{t('bv_total_without_fixed', 'hors charges prévues')}</span> :
                title && list.some(b => props.fixed.includes(b)) && <span className="bv-total-period">{t('bv_total_with_fixed', 'charges prévues comprises')}</span>}
            <SeenBadge figure={seen} value={values.spent} money={amount => formatCurrency(amount)} />
        </span>{figures(spent, values.limit, ref)}</div>
        <EnvelopeGauge pct={shownPercent(values.pct, seen, values.spent)} plannedPct={values.plannedPct} />
        <div className="bv-env-foot"><span className="bv-env-status privacy-blur">{totalStatus(values)}</span>
            {!title && <span className="bv-env-meta">{tp(list.length > 1 ? 'bv_total_count_many' : 'bv_total_count_one', { count: list.length }, list.length > 1 ? '{count} enveloppes' : '{count} enveloppe')}</span>}
        </div></Tag>;
}
function cards(list: EnvelopeCardModel[], actions: EnvelopeActions, savings = false) {
    const card = (model: EnvelopeCardModel) => <EnvelopeCard key={model.id} card={model} actions={actions} />;
    if (savings) return <div className="bv-card-grid">{list.map(card)}</div>;
    // Lignes alignées : celles qui n'ont encore ni dépense ni prévu sont regroupées en bas
    const idle = list.filter(model => model.idle), split = idle.length > 0 && idle.length < list.length;
    return <div className="bv-env-list">
        <div className="bv-row-head" aria-hidden="true"><span /><span>{t('bv_col_envelope', 'Enveloppe')}</span><span>{t('bv_col_progress', 'Avancement')}</span><span>{t('bv_col_left', 'Reste')}</span><span /></div>
        {split ? <>{list.filter(model => !model.idle).map(card)}
            <div className="bv-row-group">{tp('bv_group_idle', { count: idle.length }, 'Pas encore entamées · {count}')}</div>{idle.map(card)}</> : list.map(card)}
    </div>;
}
// Points d'attention : les enveloppes sont nommées (écran large) ; sur téléphone, le décompte suffit, elles sont en tête de liste
function Watch({ props }: { props: Props }) {
    const watch = props.watch ?? [], shown = watch.slice(0, 5), more = watch.length - shown.length;
    return <aside className="bv-watch" aria-label={t('bv_watch_title', 'À surveiller')}>
        <p className="bv-attn" role="status">{props.attention.length ? props.attention.map((a, i) => <Fragment key={i}>
            {i > 0 && <span className="bv-attn-sep" aria-hidden="true">·</span>}<span className={'bv-attn-item bv-tone-' + a.tone}>{a.text}</span></Fragment>) :
            <span className="bv-attn-item bv-tone-ok">{t('bv_attn_ok', 'Toutes les enveloppes sont dans les clous')}</span>}</p>
        {(shown.length > 0 || props.issues) && <div className="bv-watch-list"><h4>{t('bv_watch_title', 'À surveiller')}</h4>
            {shown.map(card => <button key={card.id} type="button" className={'bv-watch-item bv-tone-' + card.tone}
                onClick={() => props.actions.showDetail(card.id, card.name, card.year, card.month)}>
                <LineIcon name={card.icon ?? 'wallet'} size={16} /><span className="bv-watch-name">{card.name}</span>
                <span className="bv-watch-state privacy-blur">{card.short ?? card.status}</span></button>)}
            {more > 0 && <span className="bv-watch-more">{tp('bv_watch_more', { count: more }, '+{count} autres')}</span>}
            {props.issues && <span className="bv-watch-more bv-tone-near">{props.issues}</span>}
        </div>}
    </aside>;
}
function FixedCharges({ props, yearNav }: { props: Props; yearNav: ReactNode }) {
    const bars = ['monthly', 'yearly'].flatMap(period => {
        const list = props.fixed.filter(b => (b.period || 'monthly') === period);
        if (!list.length) return [];
        const values = envelopeTotals(list);
        return [{
            period, values, tone: values.spent > values.limit + 0.005 ? 'over' : 'fixed',
            label: period === 'yearly' ? t('bv_fixed_yearly', 'Annuelles') : t('bv_fixed_monthly', 'Mensuelles'),
            nav: period === 'yearly' && !props.sections.some(s => s.period === 'yearly') && yearNav
        }];
    });
    const single = bars.length === 1 ? bars[0] : null;
    const open = props.fixed.some(b => b.status === 'over') || ProfileStorage.get('budget_fixed_open') === 'true';
    const gauge = (values: ReturnType<typeof envelopeTotals>) => <><EnvelopeGauge pct={values.pct} plannedPct={values.plannedPct} />
        <div className="bv-env-foot"><span className="bv-env-status privacy-blur">{totalStatus(values)}</span></div></>;
    return <details className="bv-section bv-fold" data-budget-period="fixed" open={open}
        onToggle={e => ProfileStorage.set('budget_fixed_open', String(e.currentTarget.open))}>
        <summary className={'bv-total bv-total--head bv-fold-sum bv-tone-' + (bars.some(b => b.tone === 'over') ? 'over' : 'fixed')}>
            <div className="bv-total-head"><span className="bv-total-label"><h3>{t('bv_section_fixed', 'Charges prévues')} <span className="bv-fold-count">{props.fixed.length}</span></h3>
                <span className="bv-total-period">{t('bv_section_fixed_sub', 'liées à vos récurrences')}</span>{single?.nav}</span>
                <span className="bv-fold-right">{single && figures(single.values.spent, single.values.limit)}<span className="bv-fold-chevron"><BudgetIcon name="chevronDown" size={18} /></span></span></div>
            {single ? gauge(single.values) : bars.map(b => <div className={'bv-fold-period bv-tone-' + b.tone} key={b.period}>
                <div className="bv-total-head"><span className="bv-total-label"><span className="bv-total-period">{b.label}</span>{b.nav}</span>{figures(b.values.spent, b.values.limit)}</div>{gauge(b.values)}</div>)}
        </summary><p className="bv-section-hint bv-fold-hint">{t('bv_section_fixed_hint', "Rangées ici automatiquement : l'essentiel de leurs dépenses vient de vos récurrences (prêt, assurance, abonnements…). Quand une récurrence apparaît, change de montant ou s'arrête, leur plafond suit, si l'Auto-Pilote applique seul les recalibrages et que l'enveloppe n'est pas verrouillée. Seul un dépassement est signalé.")}</p>{cards(props.fixed.map(props.card), props.actions)}</details>;
}
export function BudgetStatus(props: Props) {
    const { sections, totals, year, month } = props;
    const yearNav = <YearNavigation year={year} current={year === new Date().getFullYear()} step={props.yearStep} />;
    const sectionKey = (g: TotalGroup) => props.org && g.period !== 'indefinite' ? 'org-' + g.key : g.period;
    const orphans = totals.filter(g => !sections.some(s => s.key === sectionKey(g)));
    // Total de tête : celui des dépenses de la période, quand il est seul (un seul groupe de comptes)
    const leadSection = props.org ? undefined : sections.find(s => s.period === 'monthly');
    const leadTotals = leadSection ? totals.filter(g => sectionKey(g) === leadSection.key) : [];
    const lead = leadTotals.length === 1 ? leadTotals[0] : null;
    const section = (s: BudgetSection) => {
        const mine = totals.filter(g => sectionKey(g) === s.key);
        const title = <>{s.accountKey ? accountNames(s.accountKey, props.accounts, s.list) : s.label}{s.period === 'yearly' && yearNav}</>;
        const homogeneous = new Set(s.list.map(b => b.period || 'monthly')).size === 1;
        const { spent, limit } = envelopeTotals(s.list);
        if (lead && s === leadSection) return <section key={s.key} className="bv-section" data-budget-period={s.period}>
            <header className="bv-section-head"><h3>{title}</h3><span className="bv-section-total">
                {tp(s.list.length > 1 ? 'bv_total_count_many' : 'bv_total_count_one', { count: s.list.length }, s.list.length > 1 ? '{count} enveloppes' : '{count} enveloppe')}
                {lead.withoutFixed && ' · ' + t('bv_total_without_fixed', 'hors charges prévues')}</span></header>
            {cards(s.list.map(props.card), props.actions)}</section>;
        return <section key={s.key} className="bv-section" data-budget-period={s.period}>
            {mine.length === 1 ? <Total group={mine[0]} props={props} title={title} withAccounts={!props.org} /> : <>
                <header className="bv-section-head"><h3>{title}</h3>{!mine.length && s.period !== 'org' && homogeneous &&
                    <span className="bv-section-total privacy-blur">{tp('bv_total_spent', { spent: formatCurrency(spent), limit: formatCurrency(limit) }, '{spent} sur {limit}')}</span>}</header>
                {mine.length > 0 && <div className="bv-totals">{mine.map(g => <Total key={g.period + '-' + g.key} group={g} props={props} withAccounts={!props.org} />)}</div>}</>}
            {cards(s.list.map(props.card), props.actions)}</section>;
    };
    const empty = props.empty;
    return <BudgetHighlight><AllocationProvider>{!empty && props.notice && <BudgetNotice isOrg={props.org} dismiss={props.dismiss} />}
        <BudgetOutlet id="budgetRecommendations" style={{ display: 'contents' }} />
        {month && <MonthlyPeriod key={[month.custom.enabled, month.custom.start, month.custom.end].join('/')} {...month} />}
        {!!orphans.length && <section className="bv-totals" aria-label={t('bv_totals_label', 'Totaux des enveloppes')}>{orphans.map(g => <Total key={g.period + '-' + g.key} group={g} props={props} />)}</section>}
        {!empty && <div className={'bv-lead' + (lead ? '' : ' bv-lead--solo')}>{lead && <Total group={lead} props={props} hero />}<Watch props={props} /></div>}
        {sections.filter(s => s.period !== 'indefinite' && s.period !== 'projects').map(section)}
        {!!props.fixed.length && <FixedCharges props={props} yearNav={yearNav} />}
        {sections.filter(s => s.period === 'indefinite' || s.period === 'projects').map(section)}
        {!!props.savings.length && <section className="bv-section" data-budget-period="savings"><header className="bv-section-head"><h3>{t('budget_savings_section', 'Tirelires')}</h3></header>{cards(props.savings, props.actions, true)}</section>}
        {empty && <p className="bv-empty">{props.hasProposals ? t('bv_empty_review', "Aucune enveloppe active pour l'instant. Examinez les propositions ci-dessus ou créez-en une.") : t('budget_no_active', 'Aucune enveloppe budgétaire active.')}</p>}</AllocationProvider></BudgetHighlight>;
}
export function renderBudgetFeedback(host:HTMLElement,error?:string) {
    renderBudgetOutlet(host,error!==undefined
        ? <p role="alert" style={{color:'var(--danger)'}}>{t('title_error')}{colon()}{error}</p>
        : <div role="status" style={{display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',
            padding:'60px 20px',gap:16,color:'var(--text-muted)'}}>
            <div aria-hidden="true" style={{width:40,height:40,border:'3px solid rgba(var(--accent-rgb), .15)',borderTopColor:'var(--accent)',borderRadius:'50%',animation:'importSpin .8s linear infinite'}}/>
            <span data-i18n="budget_loading" style={{fontSize:14,fontWeight:600,color:'var(--text-main)',animation:'importPulse 1.8s ease-in-out infinite'}}>
                {t('budget_loading','Chargement des budgets...')}
            </span>
        </div>);
}
export function renderBudgetStatus(host: HTMLElement, props: Props) {
    renderBudgetOutlet(host, <BudgetStatus {...props} />);
}
