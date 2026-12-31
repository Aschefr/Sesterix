import {PrivateText} from '../common/privateText';
import { renderContainer } from '../containerRoot';
import type { WidgetStatus } from './cockpitAutopilot';
import { SplitAmount, type InstallmentLink } from './GaugeCards';
import { LineIcon } from '../layout/LineIcon';
import { useRef } from 'react';
import { SeenBadge, useSeenFigure } from '../common/seenFigure';

export interface CardBadge { className: string; label: string; title?: string }
export interface CompactCard {
    id: 'accounts' | 'projection' | 'audit' | 'dashboard'; icon: string; title: string; tooltip?: string;
    value: string | number; color?: string; subtitle: string; badge?: CardBadge; extra?: { text: string; title: string };
    /** Montant suivi par « dernier chiffre vu » (identifiant avec sa période, valeur) */
    figure?: { id: string; value: number };
    open(): void;
}
export interface PilotBadge {
    status: WidgetStatus | null; open(locked: boolean): void; t(key: string, fallback: string): string;
}
/** Carte « À faire » : ce qui attend une action (opérations à pointer, propositions, échéances en retard) et, en une ligne, les enveloppes dépassées. */
export interface TodoModel {
    overdue: InstallmentLink[]; installments(group: 'late' | 'skip'): void;
    /** Enveloppes dépassées : une seule ligne, quel que soit leur nombre (count : pastille, 0 pour une seule) */
    envelopes?: { count: number; title: string; sub: string; open(): void };
}
/** Carte « Enveloppes » : mêmes lignes que le résumé du Journal (épinglées puis totaux), quatre au plus. */
export interface EnvelopeLine {
    key: string; label: string; accounts?: string[]; sub?: string; spent: number; limit: number; tone: string; open(): void;
    icon?: string; lead: { word?: string; amount: string }; title?: string;
}
export interface EnvelopesModel { title: string; rows: EnvelopeLine[] }
interface Props { cards: CompactCard[]; pilot?: PilotBadge; todo?: TodoModel; envelopes?: EnvelopesModel }
function Envelopes({ title, rows }: EnvelopesModel) {
    return <section className="sx-card sx-envs" aria-label={title}><h3 className="sx-card-title">{title}</h3>
        {rows.map(row => <button key={row.key} type="button" className={'sx-env-row is-' + row.tone} title={row.title} onClick={row.open}>
            <span className="sx-env-head">{row.icon && <LineIcon name={row.icon} size={15} className="sx-env-ico" />}
                <span className="sx-env-name">{row.accounts ? row.accounts.join(' + ') + (row.sub ? ' · ' + row.sub : '') : row.label}</span>
                <span className="sx-env-amt privacy-blur">{row.lead.word && row.lead.word + ' '}<strong>{row.lead.amount}</strong></span></span>
            <span className="sx-bar"><span className="sx-bar-fill" style={{ width: (row.limit > 0 ? Math.min(100, row.spent / row.limit * 100) : 0) + '%' }} /></span>
        </button>)}</section>;
}
function TodoRow({ icon, title, sub, tip, count, open }: { icon: string; title: string; sub?: string; tip?: string; count?: number; open(): void }) {
    return <button type="button" className="sx-todo-row" title={tip} onClick={open}>
        <span className="sx-todo-ico"><LineIcon name={icon} size={17} /></span>
        <span className="sx-todo-text"><span className="sx-todo-title"><PrivateText text={title}/></span>
            {sub && <span className="sx-todo-sub"><PrivateText text={sub}/></span>}</span>
        {!!count && <span className="sx-todo-count">{count > 99 ? '99+' : count}</span>}
        <LineIcon name="caret-right" size={14} className="sx-todo-caret" />
    </button>;
}
function Todo({ reconcile, pilot, todo }: { reconcile?: CompactCard; pilot?: PilotBadge; todo?: TodoModel }) {
    const t = pilot?.t ?? ((key: string, fallback: string) => window.i18n?.t(key) || fallback);
    const status = pilot?.status;
    const reviews = status?.review_queue_count ?? 0;
    const locked = !!status?.is_enabled && !status.vault_unlocked && status.bank_auto_sync_enabled !== false;
    const count = Number(reconcile?.value) || 0;
    const rows = [
        locked && pilot && <TodoRow key="vault" icon="lock-simple" title={t('sx_unlock_vault', 'Déverrouiller le coffre')}
            sub={t('sx_unlock_vault_sub', 'Relevés bancaires automatiques en pause')} open={() => pilot.open(true)} />,
        count > 0 && reconcile && <TodoRow key="reconcile" icon="check" title={reconcile.title} sub={reconcile.subtitle} count={count} open={reconcile.open} />,
        pilot && reviews > 0 && <TodoRow key="pilot" icon="steering-wheel" title={t('sx_todo_pilot', "Propositions de l'Auto-Pilote")}
            sub={status?.is_enabled ? t('cockpit_ap_active', 'Actif') : t('cockpit_ap_inactive', 'Veille')}
            count={reviews} open={() => window.app.loadView('autopilot')} />,
        ...(todo?.overdue ?? []).map(link => <TodoRow key={link.group} icon="clock-counter-clockwise" title={link.text} tip={link.title}
            open={() => todo!.installments(link.group)} />),
        todo?.envelopes && <TodoRow key="envelopes" icon="wallet" title={todo.envelopes.title} sub={todo.envelopes.sub}
            count={todo.envelopes.count} open={todo.envelopes.open} />,
    ].filter(Boolean);
    return <section className="sx-card sx-todo" aria-label={t('sx_todo_title', 'À faire')}>
        <h3 className="sx-card-title">{t('sx_todo_title', 'À faire')}</h3>
        {rows.length ? <div className="sx-todo-list">{rows}</div> : <p className="sx-todo-empty">{t('sx_todo_empty', 'Rien en attente.')}</p>}
    </section>;
}
function CardTile({ card }: { card: CompactCard }) {
    const ref = useRef<HTMLDivElement>(null);
    const value = card.figure?.value ?? null;
    const seen = useSeenFigure(card.figure?.id ?? null, value, ref);
    const shown = seen.shown !== null && seen.shown !== value ? formatCurrency(seen.shown) : card.value;
    return <div className={'sx-card sx-tile clickable sx-tile-' + card.id} title={card.tooltip}
        role="button" tabIndex={0} aria-label={card.title} onClick={card.open}
        onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); card.open(); } }}>
        <div className="sx-tile-label">{card.title}
            {card.badge && <span className={'cockpit-card-badge ' + card.badge.className} title={card.badge.title}>{card.badge.label}</span>}
            <SeenBadge figure={seen} value={value} money={amount => formatCurrency(amount)} /></div>
        <div ref={ref} className={['sx-tile-value privacy-blur', card.color].filter(Boolean).join(' ')}>
            {typeof shown === 'string' ? <SplitAmount text={shown} /> : shown}</div>
        <div className="sx-tile-sub">{card.subtitle}</div>
        {card.extra && <div className="sx-tile-sub privacy-blur" title={card.extra.title}>{card.extra.text}</div>}
    </div>;
}
export function CompactCards({ cards, pilot, todo, envelopes }: Props) {
    const reconcile = cards.find(card => card.id === 'dashboard');
    return <>{cards.filter(card => card !== reconcile).map(card => <CardTile key={card.id} card={card} />)}
        <Todo reconcile={reconcile} pilot={pilot} todo={todo} />
        {envelopes && envelopes.rows.length > 0 && <Envelopes {...envelopes} />}</>;
}

const models = new WeakMap<HTMLElement, Props>();
export function mountCompactCards(host: HTMLElement, props: Props) {
    models.set(host, props);
    renderContainer(host, <CompactCards {...props} />);
}
export function refreshCompactBadge(host: HTMLElement | null, status: WidgetStatus | null) {
    const model = host && models.get(host);
    if (host && model?.pilot) mountCompactCards(host, { ...model, pilot: { ...model.pilot, status } });
}
