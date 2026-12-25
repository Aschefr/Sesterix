import {PrivateText} from '../common/privateText';
import {EmojiIcon, IconText} from '../layout/IconText';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import {mountBudgetDialog} from './budgetDialogsLifecycle';
import {LineIcon} from '../layout/LineIcon';
import { t } from './labels';

export interface Suggestion {
    type: string; suggested_amount?: number; current_amount?: number; name: string; categories?: string[];
    decision_id: number; dismissed_at?: string; justification?: string;
}
export interface HistoryItem extends Suggestion { amount?: number; created_at?: string; engine?: string; is_autonomous?: boolean }

type Tab = 'executed' | 'dismissed';
type List<T> = T[] | null | 'error';
function colors(type: string) {
    const rgb = type === 'recalibration' ? '99, 102, 241' : type === 'enrichment' ? '59, 130, 246' : '16, 185, 129';
    return { background: `rgba(${rgb}, 0.15)`, color: type === 'recalibration' ? 'var(--accent)' : type === 'enrichment' ? '#3b82f6' : 'var(--success)', border: `1px solid rgba(${rgb}, 0.3)` };
}
function actionBadge(item: HistoryItem) {
    const [icon, key, label] = item.type === 'recalibration' ? ['📊', 'recalibration', 'Auto-ajustement'] :
        item.type === 'enrichment' ? ['🔗', 'enrichment', 'Auto-enrichissement'] : ['✨', 'creation', 'Auto-création'];
    return { icon, label: item.is_autonomous ? t('budget_auto_action_' + key, label) : t('budget_auto_action_manual_applied', 'Approbation'), style: colors(item.type) };
}
function engineName(item: HistoryItem) { return item.engine === 'ai' ? '🤖 IA' : '⚡ Déterministe'; }
function RecentItem({ item, dateStr }: { item: HistoryItem; dateStr: string }) {
    const badge = actionBadge(item), engine = engineName(item);
    return <div style={{ padding: '8px 10px', borderRadius: '8px', background: 'var(--bg-surface)', border: '1px solid var(--border-color)', display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', boxSizing: 'border-box' }}>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', minWidth: '0' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: '0', flex: '1' }}>
                <span style={{ ...badge.style, fontSize: '12px', fontWeight: '600', padding: '2px 6px', borderRadius: '4px', whiteSpace: 'nowrap', flexShrink: '0' }}>
                    <EmojiIcon emoji={badge.icon}/> {badge.label}
                </span>
                <strong style={{ color: 'var(--text-main)', fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: '0', flex: '1' }} title={item.name}>{item.name}</strong>
            </div>
            <span style={{ color: 'var(--accent)', fontWeight: '700', fontSize: '12px', whiteSpace: 'nowrap', flexShrink: '0', marginLeft: '6px' }}>
                <span className="privacy-blur">{Number(item.amount || 0).toFixed(2)} €</span>
            </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', fontSize: '12px', color: 'var(--text-muted)', minWidth: '0' }}>
            <span style={{ flexShrink: '0' }}>
                <span style={{ fontSize: 12, color: 'var(--text-muted)', opacity: 0.85 }}><IconText text={engine}/></span>
            </span>
            <span style={{ whiteSpace: 'nowrap', flexShrink: '0', fontSize: '12px', marginLeft: '6px' }} title={item.created_at}>
                <LineIcon name="clock"/> {dateStr}
            </span>
        </div>
    </div>;
}
export function RecentHistory({items,relative,open}: {items: HistoryItem[]; relative: (date: string) => string; open: () => void}) {
    return items.length ? <>{items.slice(0, 7).map((item, i) => <RecentItem key={i} item={item} dateStr={item.created_at ? relative(item.created_at) : ''} />)}
        {items.length > 7 && <div style={{ textAlign: 'center', marginTop: 2 }}><button type="button" className="btn btn-secondary btn-xs" style={{ fontSize: 12, padding: '3px 10px' }} onClick={open}>
            {t('budget_auto_action_view_all', "Voir l'historique complet")} →</button></div>}</> :
        <div style={{ fontSize: 12, color: 'var(--text-muted)', textAlign: 'center', padding: 8 }}>{t('budget_auto_no_recent_actions', 'Aucune action automatique enregistrée récemment.')}</div>;
}
const badgeBase: CSSProperties = { fontSize: 12, fontWeight: 600, padding: '2px 8px', borderRadius: 6 };
function HistoryRow({ name, justification, badges, children, action, id, busy }: { name: string; justification?: string; badges: ReactNode; children: ReactNode; action?: ReactNode; id?: string; busy?: boolean }) {
    return <div id={id} className={id ? 'dismissed-suggestion-row' : undefined} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 14px', borderRadius: 10, border: '1px solid var(--border-color)', background: 'var(--bg-base)', gap: 14, flexWrap: 'wrap', opacity: busy ? 0.5 : undefined }}>
        <div style={{ flex: 1, minWidth: 240 }}><div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 14, color: 'var(--text-main)' }}>{name}</strong>{badges}</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 5, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>{children}</div>
            {justification && <div style={{ fontSize: 12, color: 'var(--text-muted)', fontStyle: 'italic', marginTop: 4 }}><LineIcon name="chats-circle"/> <PrivateText text={justification}/></div>}
        </div>{action && <div>{action}</div>}</div>;
}
function CategoryCount({ item }: { item: Suggestion }) {
    return (item.categories?.length ?? 0) > 1 ? <span style={{ opacity: 0.7 }}>({item.categories!.length} catégories)</span> : null;
}
function Executed({ item, money }: { item: HistoryItem; money: (value: number) => string }) {
    const badge = actionBadge(item);
    return <HistoryRow name={item.name} justification={item.justification} badges={<>
        <span style={{ ...badgeBase, ...badge.style }}><EmojiIcon emoji={badge.icon}/> {badge.label}</span>
        <span style={{ fontSize: 12, color: 'var(--text-muted)', background: 'var(--bg-surface)', padding: '2px 6px', borderRadius: 4, border: '1px solid var(--border-color)' }}><IconText text={engineName(item)}/></span>
        <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 'auto' }}>{item.created_at && new Date(item.created_at).toLocaleString()}</span></>}>
        <span>Montant : <strong style={{ color: 'var(--accent)' }}><span className="privacy-blur">{money(item.amount || 0)}</span>/mois</strong></span>
        {!!item.current_amount && <span style={{ opacity: 0.7 }}>(Précédent : <span className="privacy-blur">{money(item.current_amount)}</span>)</span>}<CategoryCount item={item} /></HistoryRow>;
}
function Dismissed({ item, money, restore, disabled }: { item: Suggestion; money: (value: number) => string; restore(): void; disabled: boolean }) {
    const creation = item.type === 'creation';
    return <HistoryRow id={'dismissedRow_' + item.decision_id} name={item.name} justification={item.justification} busy={disabled} badges={<>
        <span className={'autopilot-badge ' + (creation ? 'badge-creation' : 'badge-recalib')} style={{ ...badgeBase, ...colors(creation ? 'creation' : 'recalibration') }}>
            <IconText text={creation ? '✨ ' + t('budget_auto_history_type_creation', 'Nouvelle enveloppe') : '📊 ' + t('budget_auto_history_type_recalibration', 'Recalibrage')}/></span>
        <span style={{ fontSize: 12, color: 'var(--text-muted)', background: 'var(--bg-surface)', padding: '2px 6px', borderRadius: 4 }}>
            {t('budget_auto_dismissed_badge', 'Écartée')}{item.dismissed_at && ' le ' + new Date(item.dismissed_at).toLocaleDateString()}</span></>}
        action={<button type="button" disabled={disabled} className="btn btn-secondary btn-sm btn-reactivate-action" onClick={restore}
            style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, padding: '6px 12px', borderRadius: 6 }} title={t('budget_auto_btn_reactivate', 'Réactiver cette suggestion')}>
            <span><LineIcon name="arrow-counter-clockwise"/></span> <span>{t('budget_auto_btn_reactivate', 'Réactiver')}</span></button>}>
        {creation ? <><span>Montant proposé : <strong style={{ color: 'var(--text-main)' }}><span className="privacy-blur">{money(item.suggested_amount || 0)}</span>/mois</strong></span><CategoryCount item={item} /></> :
            <><span>Actuel : <span style={{ textDecoration: 'line-through' }}><span className="privacy-blur">{money(item.current_amount || 0)}</span></span></span><span>→</span>
                <span>Proposé : <strong style={{ color: 'var(--text-main)' }}><span className="privacy-blur">{money(item.suggested_amount || 0)}</span>/mois</strong></span></>}
    </HistoryRow>;
}
function HistoryList<T>({ tab, active, items, row }: { tab: Tab; active: Tab; items: List<T>; row: (item: T, index: number) => ReactNode }) {
    const executed = tab === 'executed';
    const subject = executed ? 'actions exécutées' : 'suggestions écartées';
    return <div id={tab + 'ListContainer'} style={{ display: active === tab ? 'flex' : 'none', padding: 16, overflowY: 'auto', flex: 1, flexDirection: 'column', gap: 10 }}>
        {items === null ? <div style={{ textAlign: 'center', padding: 30, color: 'var(--text-muted)' }}><LineIcon name="hourglass"/> Chargement des {subject}...</div> :
            items === 'error' ? <div style={{ textAlign: 'center', padding: 30, color: 'var(--danger-color, #ef4444)' }}>Erreur lors du chargement des {subject}.</div> :
                items.length ? items.map(row) : <div style={{ textAlign: 'center', padding: '45px 20px', color: 'var(--text-muted)' }}>
                    <span style={{ fontSize: 38, display: 'block', marginBottom: 12 }}>🌱</span>
                    <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-main)', marginBottom: 4 }}>{executed ? t('budget_auto_no_recent_actions', 'Aucune action automatique enregistrée récemment.') : t('budget_auto_empty_dismissed', 'Aucune suggestion écartée pour le moment.')}</div>
                    <div style={{ fontSize: 12 }}>{executed ? "Vos réglages d'automatismes n'ont pas encore effectué de modifications." : "Toutes vos propositions sont actives ou ont déjà été validées."}</div></div>}
    </div>;
}
interface Props {
    initial: Tab; executed(): Promise<HistoryItem[]>; dismissed(): Promise<Suggestion[]>;
    change(id?: number): Promise<boolean>; money(value: number): string; close(): void;
}
export function BudgetHistory({ initial, executed, dismissed, change, money, close }: Props) {
    const [active, setActive] = useState(initial), [history, setHistory] = useState<List<HistoryItem>>(null), [items, setItems] = useState<List<Suggestion>>(null);
    const [confirm, setConfirm] = useState(false), [pending, setPending] = useState<number | 'clear' | null>(null);
    useEffect(() => {
        let live = true;
        executed().then(rows => { if (live) setHistory(rows || []); }, () => { if (live) setHistory('error'); });
        dismissed().then(rows => { if (live) setItems(rows || []); }, () => { if (live) setItems('error'); });
        const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
        document.addEventListener('keydown', key);
        return () => { live = false; document.removeEventListener('keydown', key); };
    }, [executed, dismissed, close]);
    useEffect(() => {
        if (!confirm) return;
        const timer = window.setTimeout(() => setConfirm(false), 4000);
        return () => window.clearTimeout(timer);
    }, [confirm]);
    async function mutate(id?: number) {
        if (pending !== null) return;
        if (id === undefined && !confirm) { setConfirm(true); return; }
        setConfirm(false); setPending(id ?? 'clear');
        try { if (await change(id)) setItems(await dismissed()); }
        catch { setItems('error'); }
        finally { setPending(null); }
    }
    const title = t('budget_auto_modal_history_title', 'Historique des automatisations');
    const subtitle = t('budget_auto_modal_history_subtitle', 'Retrouvez ici les actions appliquées automatiquement ainsi que les suggestions écartées.');
    const clearLabel = t('budget_auto_btn_clear_history', "Vider l'historique");
    return <div id="budgetDismissedSuggestionsModal" className="modal-overlay" style={{ zIndex: 1010 }} onClick={e => { if (e.target === e.currentTarget) close(); }}>
        <div className="modal budget-history-modal" role="dialog" aria-modal="true" aria-labelledby="budgetHistoryTitle" style={{ width: '96%', maxWidth: 780, maxHeight: '85vh', display: 'flex', flexDirection: 'column', background: 'var(--bg-surface)', color: 'var(--text-main)', border: '1px solid var(--border-color)', borderRadius: 9, boxShadow: 'var(--shadow-md)', padding: 0, overflow: 'hidden', animation: 'modalFadeIn 0.25s ease' }}>
            <div className="modal-header budget-history-modal-header">
                <div className="modal-header-info"><h3 id="budgetHistoryTitle" className="modal-header-title"><LineIcon name="clock-counter-clockwise" /> <span>{title}</span></h3>
                    <div className="modal-header-desc">{subtitle}</div></div>
                <div className="budget-history-tools">
                    {active === 'dismissed' && Array.isArray(items) && items.length > 0 && <button type="button" id="btnClearDismissedHistory" className="btn btn-secondary btn-sm" onClick={() => mutate()} disabled={pending !== null}
                        style={{ fontSize: 12, padding: '5px 10px', display: 'inline-flex', alignItems: 'center', gap: 5, color: 'var(--danger-color, #ef4444)', borderColor: confirm ? 'color-mix(in srgb, var(--danger) 80%, transparent)' : 'color-mix(in srgb, var(--danger) 30%, transparent)', background: confirm ? 'color-mix(in srgb, var(--danger) 15%, transparent)' : undefined }} title={clearLabel}>
                        <LineIcon name={pending === 'clear' ? 'hourglass' : confirm ? 'warning' : 'trash'} /> <span>{pending === 'clear' ? 'Purge...' : confirm ? 'Confirmer la purge ?' : clearLabel}</span></button>}
                    </div>
                <button type="button" className="modal-close-btn" onClick={close} aria-label={t('btn_close', 'Fermer')} title={t('btn_close', 'Fermer')}>✕</button></div>
            <div style={{ display: 'flex', gap: 8, padding: '10px 16px', borderBottom: '1px solid var(--border-color)', background: 'var(--bg-surface)' }}>
                {(['executed', 'dismissed'] as const).map(tab => {
                    const rows = tab === 'executed' ? history : items;
                    return <button type="button" key={tab} id={'tabBtn_' + tab} className="btn btn-sm" aria-pressed={active === tab}
                        onClick={() => { setActive(tab); setConfirm(false); }} style={{ flex: 1, minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, fontSize: 12, fontWeight: 600, padding: '6px 10px', borderRadius: 6, background: active === tab ? 'var(--accent)' : 'transparent', color: active === tab ? '#fff' : 'var(--text-muted)', border: '1px solid ' + (active === tab ? 'var(--accent)' : 'var(--border-color)') }}>
                        <LineIcon name={tab === 'executed' ? 'lightning' : 'trash'} /><span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{tab === 'executed' ? t('budget_auto_history_tab_executed', 'Actions exécutées') : t('budget_auto_history_tab_dismissed', 'Suggestions écartées')}</span>
                        <span id={'tabCount_' + tab} style={{ flex: 'none', opacity: 0.85, fontSize: 12 }}>{Array.isArray(rows) && '(' + rows.length + ')'}</span></button>;
                })}
            </div>
            <HistoryList tab="executed" active={active} items={history} row={(item, i) => <Executed key={i} item={item} money={money} />} />
            <HistoryList tab="dismissed" active={active} items={items} row={item => <Dismissed key={item.decision_id} item={item} money={money}
                disabled={pending !== null} restore={() => mutate(item.decision_id)} />} />
        </div></div>;
}
let closeHistory: (() => void) | undefined;
export function openBudgetHistory(props: Omit<Props, 'close'>) {
    closeHistory?.();
    closeHistory = mountBudgetDialog(close => <BudgetHistory {...props} close={() => { closeHistory = undefined; close(); }} />);
}
