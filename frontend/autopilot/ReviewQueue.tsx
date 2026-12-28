import {PrivateText} from '../common/privateText';
import { Fragment, useRef, useState } from 'react';

export interface Forecast {
    category?:string; date_operation?:string; date?:string;
    id: number;
    description: string;
    amount: number;
}
export interface ReviewItem {
    id: number;
    date_operation: string;
    amount: number;
    type: string;
    confidence_score?: number;
    account_color?: string;
    account_name?: string;
    description?: string;
    raw_description?: string;
    category?: string;
    bank_amount?: number;
    forecast_amount?: number;
    unlink_decision_id?: number | null;
    unlink_manual?: boolean;
    ai_pending?: boolean;
    /** Commune aux opérations semblables (même commerçant, retraits, chèques) ; absente quand la ligne reste seule. */
    similar_key?: string | null;
    candidate_forecasts?: Forecast[];
}
export interface ReviewProps {
    items: ReviewItem[] | null;
    failed?: boolean;
    t(key: string): string;
    money(value: number): string;
    date(value: string): string;
    validate(id: number): Promise<void>;
    /** ask : demander confirmation avant (oui par défaut) */
    validateMany?(ids: number[], ask?: boolean): Promise<void>;
    link(id: number, forecast: number): Promise<void>;
    /** Défait la liaison à une prévision proposée par l'Auto-Pilote (même geste que « Délier » dans son journal) */
    unlink?(decision: number, manual: boolean): Promise<void>;
    edit(id: number): void;
    statement(): void;
}
const icons: Record<string, [string, number]> = {
    check: ['check', 14],
    edit: ['pencil-simple', 14],
    link: ['link', 14],
    unlink: ['arrow-counter-clockwise', 14],
    alertCircle: ['warning-circle', 16],
    pending: ['sparkle', 13],
    banner: ['sparkle', 17],
    statement: ['receipt', 15],
};
function ReviewIcon({ name }: { name: string }) {
    const [icon, size] = icons[name];
    return (
        <svg className="ico" width={size} height={size} aria-hidden="true">
            <use href={'#ni-' + icon} />
        </svg>
    );
}
export function ForecastLinkPrompt({t,busy,confirm,cancel}:{
    t(key:string):string; busy:boolean; confirm():void; cancel():void;
}) {
    return (
        <div className="ap-review-link-prompt" onClick={event => event.stopPropagation()}>
            <span>{t('autopilot_review_prompt_link_q')}</span>
            <button
                type="button"
                className="btn btn-success btn-sm"
                disabled={busy}
                onClick={confirm}
            >
                {busy ? '...' : t('autopilot_review_btn_link_confirm')}
            </button>
            <button
                type="button"
                className="btn btn-secondary btn-sm"
                aria-label={t('btn_cancel')}
                disabled={busy}
                onClick={cancel}
            >
                ✕
            </button>
        </div>
    );
}
interface RowProps extends Omit<ReviewProps, 'items' | 'failed' | 'statement'> {
    item: ReviewItem;
    mobile: boolean;
    busy: boolean;
    submitOnce(id: number, operation: () => Promise<void>): Promise<void>;
}
function ReviewRow({ item, mobile, t, money, date, validate, link, unlink, edit, busy, submitOnce }: RowProps) {
    const [confirmingId, setConfirmingId] = useState<number | null>(null);
    async function submit(operation: () => Promise<void>) {
        try {
            await submitOnce(item.id, operation);
        } finally {
            setConfirmingId(null);
        }
    }
    const dateStr = date(item.date_operation);
    const differs = item.bank_amount != null &&
        item.forecast_amount != null &&
        Math.abs(item.bank_amount - item.forecast_amount) >= 0.005;
    // Montant de la banque en gros : c'est lui qui s'applique à la validation ; le montant prévu passe dessous
    const amtStr = money(differs ? Math.abs(item.bank_amount!) : item.amount);
    const accountColor = item.account_color || 'var(--accent)';
    const amtColor = item.type === 'income' ? 'var(--color-income, #10b981)' : 'var(--text-main)';
    const conf = Math.round(item.confidence_score || 0);
    const bestCandidate = item.candidate_forecasts?.[0];
    const label = item.description || item.raw_description || '';
    const category = item.category || '—';
    const account = item.account_name || t('label_account');
    const confirmBtnTooltip = t(
        bestCandidate ? 'autopilot_review_btn_confirm_standalone_tooltip' : 'autopilot_review_btn_validate_tooltip',
    );
    const linkBtnTitle =
        bestCandidate && t('autopilot_review_btn_link_title').replace('{desc}', bestCandidate.description);
    const gap = differs && (
            <div className="privacy-blur" style={{ fontSize: 12, fontWeight: 600, color: 'var(--warning)', marginTop: 3 }}>
                {t('autopilot_review_forecast_was').replace('{forecast}', money(Math.abs(item.forecast_amount!)))}
            </div>
        );
    const pendingBadge = item.ai_pending && (
        <span
            title={t('autopilot_review_ai_pending_tooltip')}
            style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                marginTop: 3,
                fontSize: 12,
                fontWeight: 600,
                color: 'var(--accent)',
            }}
        >
            <ReviewIcon name="pending" /> {t('autopilot_review_ai_pending')}
        </span>
    );
    const prompt = bestCandidate && <ForecastLinkPrompt t={t} busy={busy}
        confirm={() => void submit(() => link(item.id,bestCandidate.id))} cancel={() => setConfirmingId(null)}/>;
    const confirmButton = (
        <button
            type="button"
            className="btn btn-secondary btn-sm ap-review-confirm"
            disabled={busy}
            onClick={() => void submit(() => validate(item.id))}
            title={confirmBtnTooltip}
        >
            {busy ? (
                '...'
            ) : (
                <>
                    <ReviewIcon name="check" /> <span>{t('autopilot_review_btn_confirm')}</span>
                </>
            )}
        </button>
    );
    const decision = item.unlink_decision_id;
    const unlinkButton = unlink && decision != null && (
        <button
            type="button"
            className="btn btn-secondary btn-sm ap-review-unlink"
            disabled={busy}
            onClick={() => void submit(() => unlink(decision, !!item.unlink_manual))}
            title={t(item.unlink_manual ? 'autopilot_feed_btn_unlink_manual_title' : 'autopilot_feed_btn_unlink_title')}
        >
            <ReviewIcon name="unlink" /> <span>{t('autopilot_feed_btn_unlink')}</span>
        </button>
    );
    const editButton = (
        <button
            type="button"
            className="btn btn-primary btn-sm ap-review-edit"
            onClick={() => edit(item.id)}
            title={t('autopilot_review_btn_edit')}
        >
            <ReviewIcon name="edit" /> <span>{t('autopilot_review_btn_edit')}</span>
        </button>
    );
    if (mobile)
        return (
            <div
                className="ap-review-card"
                style={{
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--border-color)',
                    borderRadius: '8px',
                    padding: '14px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
                }}
            >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: '0' }}>
                        <span
                            className="account-badge"
                            style={{
                                background: accountColor + '18',
                                color: accountColor,
                                borderColor: accountColor + '40',
                                fontSize: '12px',
                                maxWidth: '140px',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                            }}
                        >
                            <span className="acc-badge-dot" style={{ background: accountColor }}></span>
                            {account}
                        </span>
                        <span style={{ fontSize: '12px', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                            {dateStr}
                        </span>
                    </div>
                    <div
                        className="privacy-blur"
                        style={{ fontSize: '15px', fontWeight: '800', color: amtColor, whiteSpace: 'nowrap' }}
                    >
                        {amtStr}
                    </div>
                </div>

                <div>
                    <div
                        style={{
                            fontWeight: '700',
                            fontSize: '13.5px',
                            color: 'var(--text-main)',
                            wordBreak: 'break-word',
                            lineHeight: '1.35',
                        }}
                    >
                        {label}
                    </div>
                    {pendingBadge}
                    {item.raw_description && item.raw_description !== item.description ? (
                        <div
                            style={{
                                fontSize: '12px',
                                color: 'var(--text-muted)',
                                fontFamily: 'monospace',
                                marginTop: '3px',
                                wordBreak: 'break-all',
                            }}
                        >
                            {item.raw_description}
                        </div>
                    ) : null}
                    {gap}
                </div>

                {bestCandidate ? (
                    <div
                        className="candidate-forecast-card"
                        style={{
                            background: 'rgba(var(--accent-rgb), 0.08)',
                            border: '1px dashed rgba(var(--accent-rgb), 0.3)',
                            borderRadius: '8px',
                            padding: '10px 12px',
                            fontSize: '12px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '8px',
                        }}
                    >
                        <div
                            style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'flex-start',
                                gap: '8px',
                            }}
                        >
                            <div style={{ minWidth: '0' }}>
                                <div
                                    style={{
                                        fontWeight: '600',
                                        color: 'var(--accent)',
                                        marginBottom: '2px',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '4px',
                                        fontSize: '12px',
                                    }}
                                >
                                    <ReviewIcon name="link" />{' '}
                                    <span data-i18n="autopilot_review_forecast_detected">
                                        {t('autopilot_review_forecast_detected')}
                                    </span>
                                </div>
                                <div
                                    style={{
                                        fontWeight: '600',
                                        color: 'var(--text-main)',
                                        fontSize: '13px',
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        whiteSpace: 'nowrap',
                                    }}
                                >
                                    {bestCandidate.description}
                                </div>
                            </div>
                            <div
                                className="privacy-blur"
                                style={{
                                    fontWeight: '700',
                                    color: 'var(--accent)',
                                    fontSize: '13.5px',
                                    whiteSpace: 'nowrap',
                                    flexShrink: '0',
                                }}
                            >
                                {Number(bestCandidate.amount).toFixed(2)} €
                            </div>
                        </div>
                        <div
                            className="candidate-forecast-action"
                            style={{ display: 'flex', alignItems: 'center', width: '100%' }}
                        >
                            {confirmingId === bestCandidate.id ? (
                                prompt
                            ) : (
                                <button
                                    type="button"
                                    className="btn btn-sm"
                                    style={{
                                        width: '100%',
                                        justifyContent: 'center',
                                        background: 'rgba(var(--accent-rgb), 0.2)',
                                        color: 'var(--accent)',
                                        border: '1px solid var(--accent)',
                                        padding: '8px 12px',
                                        fontSize: '12px',
                                        fontWeight: '600',
                                        borderRadius: '6px',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '6px',
                                        cursor: 'pointer',
                                    }}
                                    disabled={busy}
                                    onClick={() => setConfirmingId(bestCandidate.id)}
                                    title={linkBtnTitle}
                                >
                                    <ReviewIcon name="link" /> <span>{t('autopilot_review_btn_link_action')}</span>
                                </button>
                            )}
                        </div>
                    </div>
                ) : null}

                <div
                    style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        paddingTop: '10px',
                        borderTop: '1px solid var(--border-color)',
                        marginTop: '2px',
                        gap: '8px',
                        flexWrap: 'wrap',
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: '0' }}>
                        <span
                            className="badge"
                            style={{
                                fontSize: '12px',
                                fontWeight: '600',
                                maxWidth: '120px',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                            }}
                        >
                            {category}
                        </span>
                        <span
                            className="badge"
                            style={{
                                background: 'color-mix(in srgb, var(--warning) 12%, transparent)',
                                color: 'var(--warning)',
                                border: '1px solid color-mix(in srgb, var(--warning) 30%, transparent)',
                                fontWeight: '700',
                                fontSize: '12px',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                            }}
                        >
                            <ReviewIcon name="alertCircle" /> {conf}%
                        </span>
                    </div>
                    <div
                        style={{
                            display: 'flex',
                            gap: '8px',
                            alignItems: 'center',
                            flexShrink: '0',
                            marginLeft: 'auto',
                        }}
                    >
                        {confirmButton}
                        {unlinkButton}
                        {editButton}
                    </div>
                </div>
            </div>
        );
    return (
        <tr style={{ background: 'var(--bg-surface)', borderRadius: '8px', transition: 'background 0.15s ease' }}>
            <td
                className="ap-col-date"
                style={{ padding: '10px', whiteSpace: 'nowrap', fontWeight: '500', verticalAlign: 'middle' }}
            >
                {dateStr}
            </td>
            <td className="ap-col-account" style={{ padding: '10px', verticalAlign: 'middle' }}>
                <span
                    className="account-badge"
                    style={{
                        background: accountColor + '18',
                        color: accountColor,
                        borderColor: accountColor + '40',
                        maxWidth: '115px',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        display: 'inline-flex',
                        alignItems: 'center',
                    }}
                    title={account}
                >
                    <span className="acc-badge-dot" style={{ background: accountColor, flexShrink: '0' }}></span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {account}
                    </span>
                </span>
            </td>
            <td
                className="ap-col-desc"
                style={{ padding: '10px', verticalAlign: 'middle', minWidth: '0', overflow: 'hidden' }}
            >
                <div
                    style={{
                        fontWeight: '600',
                        fontSize: '13px',
                        color: 'var(--text-main)',
                        lineHeight: '1.3',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                    }}
                >
                    {label}
                </div>
                {pendingBadge}
                {item.raw_description && item.raw_description !== item.description ? (
                    <div
                        style={{
                            fontSize: '12px',
                            color: 'var(--text-muted)',
                            fontFamily: 'monospace',
                            marginTop: '2px',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                        }}
                    >
                        {item.raw_description}
                    </div>
                ) : null}
                {gap}
                {bestCandidate ? (
                    <div
                        className="candidate-forecast-pill"
                        style={{
                            marginTop: '6px',
                            fontSize: '12px',
                            background: 'rgba(var(--accent-rgb), 0.08)',
                            padding: '4px 8px 4px 10px',
                            borderRadius: '6px',
                            border: '1px dashed rgba(var(--accent-rgb), 0.3)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '8px',
                            width: '100%',
                            maxWidth: '100%',
                            boxSizing: 'border-box',
                        }}
                    >
                        <span
                            className="candidate-forecast-pill-content"
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px',
                                minWidth: '0',
                                flex: '1',
                                overflow: 'hidden',
                            }}
                        >
                            <span style={{ color: 'var(--accent)', display: 'inline-flex', flexShrink: '0' }}>
                                <ReviewIcon name="link" />
                            </span>
                            <span
                                className="candidate-forecast-pill-text"
                                style={{
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                    minWidth: '0',
                                    flex: '1',
                                }}
                            >
                                <span data-i18n="autopilot_review_forecast_detected">
                                    {t('autopilot_review_forecast_detected')}
                                </span>
                                <strong style={{ color: 'var(--text-main)' }}><PrivateText text={bestCandidate.description}/></strong>(
                                <span className="privacy-blur" style={{ color: 'var(--accent)', fontWeight: '600' }}>
                                    {Number(bestCandidate.amount).toFixed(2)} €
                                </span>
                                )
                            </span>
                        </span>
                        <div
                            className="candidate-forecast-action"
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                flexShrink: '0',
                                marginLeft: 'auto',
                            }}
                        >
                            {confirmingId === bestCandidate.id ? (
                                prompt
                            ) : (
                                <button
                                    type="button"
                                    className="btn btn-sm"
                                    style={{
                                        background: 'rgba(var(--accent-rgb), 0.2)',
                                        color: 'var(--accent)',
                                        border: '1px solid var(--accent)',
                                        padding: '2px 7px',
                                        fontSize: '12px',
                                        fontWeight: '600',
                                        borderRadius: '4px',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '4px',
                                        cursor: 'pointer',
                                        whiteSpace: 'nowrap',
                                    }}
                                    disabled={busy}
                                    onClick={() => setConfirmingId(bestCandidate.id)}
                                    title={linkBtnTitle}
                                >
                                    <ReviewIcon name="link" /> <span>{t('autopilot_review_btn_link_short')}</span>
                                </button>
                            )}
                        </div>
                    </div>
                ) : null}
            </td>
            <td className="ap-col-category" style={{ padding: '10px', verticalAlign: 'middle' }}>
                <span
                    className="badge"
                    style={{
                        fontSize: '12px',
                        fontWeight: '600',
                        maxWidth: '105px',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        display: 'inline-block',
                    }}
                    title={category}
                >
                    {category}
                </span>
            </td>
            <td
                className="ap-col-amount"
                style={{
                    padding: '10px',
                    textAlign: 'right',
                    whiteSpace: 'nowrap',
                    fontWeight: '700',
                    fontSize: '13px',
                    color: amtColor,
                    verticalAlign: 'middle',
                }}
            >
                <span className="privacy-blur">{amtStr}</span>
            </td>
            <td
                className="ap-col-confidence"
                style={{ padding: '10px', textAlign: 'center', whiteSpace: 'nowrap', verticalAlign: 'middle' }}
            >
                <span
                    className="badge"
                    style={{
                        background: 'color-mix(in srgb, var(--warning) 12%, transparent)',
                        color: 'var(--warning)',
                        border: '1px solid color-mix(in srgb, var(--warning) 30%, transparent)',
                        fontWeight: '700',
                        fontSize: '12px',
                        padding: '3px 6px',
                        borderRadius: '6px',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                    }}
                >
                    <ReviewIcon name="alertCircle" /> {conf}%
                </span>
            </td>
            <td
                className="ap-col-actions"
                style={{ padding: '10px 12px', textAlign: 'right', whiteSpace: 'nowrap', verticalAlign: 'middle' }}
            >
                <div
                    style={{
                        display: 'inline-flex',
                        gap: '6px',
                        alignItems: 'center',
                        justifyContent: 'flex-end',
                        minWidth: '160px',
                    }}
                >
                    {confirmButton}
                    {unlinkButton}
                    {editButton}
                </div>
            </td>
        </tr>
    );
}

const BULK_MIN_CONFIDENCE = 70;
const SINGLES_PAGE = 50;

export interface ReviewGroup { key: string; items: ReviewItem[] }
/** Opérations semblables rassemblées (les plus nombreuses d'abord), puis celles qui restent seules, dans l'ordre reçu. */
export function groupReviewItems(items: ReviewItem[]): { groups: ReviewGroup[]; singles: ReviewItem[] } {
    const byKey = new Map<string, ReviewItem[]>();
    for (const item of items) {
        if (!item.similar_key || item.ai_pending) continue;
        const known = byKey.get(item.similar_key);
        if (known) known.push(item);
        else byKey.set(item.similar_key, [item]);
    }
    const groups = [...byKey].filter(([, list]) => list.length >= 2)
        .map(([key, list]) => ({ key, items: list })).sort((a, b) => b.items.length - a.items.length);
    const grouped = new Set(groups.flatMap((group) => group.items));
    return { groups, singles: items.filter((item) => !grouped.has(item)) };
}

/** « Station Villeneuve » et « Station Morvance » : « Station », leurs premiers mots communs ; à défaut, le premier nom. */
function groupName(items: ReviewItem[]) {
    const names = items.map((item) => (item.description || item.raw_description || '').split(' '));
    const shared = names[0].findIndex((word, i) => names.some((name) => name[i] !== word));
    return names[0].slice(0, shared < 1 ? undefined : shared).join(' ');
}

function GroupHead({ group, open, busy, toggle, validate, edit, t, money, date }: Pick<ReviewProps, 't' | 'money' | 'date' | 'edit'> & {
    group: ReviewGroup; open: boolean; busy: boolean; toggle(): void; validate(): void;
}) {
    const { items } = group;
    const count = String(items.length);
    const days = items.map((item) => item.date_operation).sort();
    const categories = [...new Set(items.map((item) => item.category || '—'))];
    const total = items.reduce((sum, item) => sum + Math.abs(item.bank_amount ?? item.amount), 0);
    return (
        <div className="ap-review-group-head">
            <button type="button" className="ap-review-group-toggle" aria-expanded={open} onClick={toggle}>
                <svg className="ico" width={14} height={14} aria-hidden="true"><use href={open ? '#ni-caret-down' : '#ni-caret-right'} /></svg>
                <span className="ap-review-group-text">
                    <strong><PrivateText text={groupName(items)}/></strong>
                    <small>
                        {t('autopilot_review_group_count').replace('{n}', count).replace('{from}', date(days[0])).replace('{to}', date(days[days.length - 1]))}
                    </small>
                </span>
            </button>
            <span className="badge ap-review-group-category">
                {categories.length === 1 ? categories[0] : t('autopilot_review_group_categories').replace('{n}', String(categories.length))}
            </span>
            <span className="ap-review-group-total privacy-blur">{money(total)}</span>
            <span className="ap-review-group-actions">
                <button type="button" className="btn btn-secondary btn-sm ap-review-confirm" disabled={busy} onClick={validate}
                    title={t('autopilot_review_group_validate_title')}>
                    <ReviewIcon name="check" /> <span>{t('autopilot_review_validate_all').replace('{n}', count)}</span>
                </button>
                <button type="button" className="btn btn-primary btn-sm ap-review-edit" disabled={busy} onClick={() => edit(items[0].id)}
                    title={t('autopilot_review_group_edit_title')}>
                    <ReviewIcon name="edit" /> <span>{t('autopilot_review_btn_edit')}</span>
                </button>
            </span>
        </div>
    );
}

export function ReviewQueue(props: ReviewProps) {
    const { items, t, failed } = props;
    const hasUnlink = Boolean(props.unlink && items?.some(item => item.unlink_decision_id != null));
    const inFlight = useRef(new Set<number>());
    const [busyItems, setBusyItems] = useState<ReadonlySet<number>>(() => new Set());
    const [bulkBusy, setBulkBusy] = useState(false);
    const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(() => new Set());
    const [shown, setShown] = useState(SINGLES_PAGE);
    async function submitOnce(id: number, operation: () => Promise<void>) {
        if (inFlight.current.has(id)) return;
        inFlight.current.add(id);
        setBusyItems(new Set(inFlight.current));
        try {
            await operation();
        } finally {
            inFlight.current.delete(id);
            setBusyItems(new Set(inFlight.current));
        }
    }
    if (failed)
        return (
            <div style={{ textAlign: 'center', padding: 20, color: 'var(--text-muted)' }}>
                {t('autopilot_review_error')}
            </div>
        );
    if (!items) return null;
    // Opérations sûres : confiance d'au moins 70 %, catégorie proposée, analyse IA terminée
    const sure = items.filter((item) => !item.ai_pending && !!item.category && (item.confidence_score ?? 0) >= BULK_MIN_CONFIDENCE);
    if (!items.length)
        return (
            <div className="ap-review-empty" style={{ textAlign: 'center', padding: '24px', color: 'var(--text-muted)', fontSize: '13px' }}>
                <div
                    style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '8px',
                        color: 'var(--success)',
                        fontWeight: '600',
                    }}
                >
                    <ReviewIcon name="check" />
                    <span data-i18n="autopilot_review_empty">{t('autopilot_review_empty')}</span>
                </div>
                <div style={{ marginTop: '12px' }}>
                    <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={props.statement}
                        style={{ fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                    >
                        <ReviewIcon name="statement" />{' '}
                        <span data-i18n="autopilot_view_last_statement_btn">
                            {t('autopilot_view_last_statement_btn')}
                        </span>
                    </button>
                </div>
            </div>
        );
    const pending = items.filter((item) => item.ai_pending).length;
    // Sans validation groupée, chaque opération garde sa ligne
    const { groups, singles } = props.validateMany ? groupReviewItems(items) : { groups: [], singles: items };
    const row = (item: ReviewItem, mobile: boolean) => (
        <ReviewRow key={item.id} item={item} busy={busyItems.has(item.id)} submitOnce={submitOnce} mobile={mobile} {...props} />
    );
    const head = (group: ReviewGroup) => (
        <GroupHead group={group} open={openGroups.has(group.key)} busy={bulkBusy} t={t} money={props.money} date={props.date} edit={props.edit}
            toggle={() => setOpenGroups((current) => {
                const next = new Set(current);
                if (!next.delete(group.key)) next.add(group.key);
                return next;
            })}
            validate={async () => {
                setBulkBusy(true);
                try { await props.validateMany!(group.items.map((item) => item.id), false); }
                finally { setBulkBusy(false); }
            }} />
    );
    return (
        <>
            {pending > 0 && (
                <div role="status" className="ap-review-ai-banner">
                    <span>
                        <ReviewIcon name="banner" />
                    </span>
                    <span>
                        {t(pending > 1 ? 'autopilot_review_ai_banner_many' : 'autopilot_review_ai_banner_one').replace(
                            '{n}',
                            String(pending),
                        )}
                    </span>
                </div>
            )}
            {props.validateMany && sure.length >= 2 && (
                <div className="ap-review-bulk">
                    <span>{t('autopilot_review_validate_all_hint').replace('{pct}', String(BULK_MIN_CONFIDENCE))}</span>
                    <button
                        type="button"
                        className="btn btn-secondary btn-sm ap-review-confirm ap-review-bulk-btn"
                        disabled={bulkBusy}
                        aria-busy={bulkBusy || undefined}
                        onClick={async () => {
                            setBulkBusy(true);
                            try { await props.validateMany!(sure.map((item) => item.id)); }
                            finally { setBulkBusy(false); }
                        }}
                    >
                        <ReviewIcon name="check" />{' '}
                        <span>{t('autopilot_review_validate_all').replace('{n}', String(sure.length))}</span>
                    </button>
                </div>
            )}
            {/* « Délier » ajoute un troisième bouton : la colonne s'élargit pour que « Éditer » reste visible */}
            <div className="ap-review-wrapper" style={{ width: '100%', overflowX: 'auto', scrollbarWidth: 'thin' }}>
                <table
                    className="table ap-review-desktop-table"
                    style={{
                        width: '100%',
                        fontSize: 12.5,
                        borderCollapse: 'separate',
                        borderSpacing: '0 6px',
                        tableLayout: 'fixed',
                    }}
                >
                    <thead>
                        <tr
                            style={{
                                textAlign: 'left',
                                color: 'var(--text-muted)',
                                fontSize: '12px',
                                borderBottom: '1px solid var(--border-color)',
                            }}
                        >
                            <th
                                className="ap-col-date"
                                style={{ padding: '8px 10px', width: '90px' }}
                                data-i18n="autopilot_review_th_date"
                            >
                                {t('autopilot_review_th_date')}
                            </th>
                            <th
                                className="ap-col-account"
                                style={{ padding: '8px 10px', width: '125px' }}
                                data-i18n="label_account"
                            >
                                {t('label_account')}
                            </th>
                            <th
                                className="ap-col-desc"
                                style={{ padding: '8px 10px', minWidth: '0' }}
                                data-i18n="autopilot_review_th_desc"
                            >
                                {t('autopilot_review_th_desc')}
                            </th>
                            <th
                                className="ap-col-category"
                                style={{ padding: '8px 10px', width: '120px' }}
                                data-i18n="autopilot_review_th_category"
                            >
                                {t('autopilot_review_th_category')}
                            </th>
                            <th
                                className="ap-col-amount"
                                style={{ padding: '8px 10px', textAlign: 'right', width: '95px' }}
                                data-i18n="autopilot_review_th_amount"
                            >
                                {t('autopilot_review_th_amount')}
                            </th>
                            <th
                                className="ap-col-confidence"
                                style={{ padding: '8px 10px', textAlign: 'center', width: '80px' }}
                                data-i18n="autopilot_review_col_confidence"
                            >
                                {t('autopilot_review_col_confidence')}
                            </th>
                            <th
                                className="ap-col-actions"
                                style={{ padding: '8px 12px', textAlign: 'right', width: hasUnlink ? '265px' : '175px', minWidth: hasUnlink ? '265px' : '175px' }}
                                data-i18n="autopilot_review_th_actions"
                            >
                                {t('autopilot_review_th_actions')}
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {groups.map((group) => (
                            <Fragment key={group.key}>
                                <tr className="ap-review-group"><td colSpan={7}>{head(group)}</td></tr>
                                {openGroups.has(group.key) && group.items.map((item) => row(item, false))}
                            </Fragment>
                        ))}
                        {singles.slice(0, shown).map((item) => row(item, false))}
                    </tbody>
                </table>
                <div className="ap-review-mobile-cards">
                    {groups.map((group) => (
                        <Fragment key={group.key}>
                            <div className="ap-review-card ap-review-group">{head(group)}</div>
                            {openGroups.has(group.key) && group.items.map((item) => row(item, true))}
                        </Fragment>
                    ))}
                    {singles.slice(0, shown).map((item) => row(item, true))}
                </div>
            </div>
            {singles.length > shown && (
                <button type="button" className="btn btn-secondary btn-sm ap-review-more" onClick={() => setShown(shown + SINGLES_PAGE)}>
                    {t('autopilot_review_show_more').replace('{n}', String(Math.min(SINGLES_PAGE, singles.length - shown)))
                        .replace('{left}', String(singles.length - shown))}
                </button>
            )}
        </>
    );
}
