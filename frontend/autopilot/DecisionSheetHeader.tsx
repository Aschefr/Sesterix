import type { CSSProperties } from 'react';
import type { DecisionRowData } from './DecisionRow';

import { percentSign } from '../locale/punctuation';
type Translate = (key: string) => string;
const icons: Record<string, string> = {
    ai_existing: 'robot',
    ai_new_category: 'robot',
    chameleon_ai: 'robot',
    rule: 'gear-six',
    keyword_category: 'gear-six',
    history: 'clock',
    gateway_match: 'coins',
    gateway_unknown: 'info',
    linked_forecast: 'link',
    manual_link_review: 'link',
    suspected_duplicate: 'warning',
    user_override: 'user',
    unreconciled_overdue: 'hourglass',
    recurrence_skip: 'hourglass',
    recurrence_closed_3_skips: 'lock-simple',
    budget_recurrence_sync: 'repeat',
    internal_transfer: 'repeat',
    internal_transfer_same_statement: 'repeat',
    first_month_fixed: 'repeat',
    attached_to_recurrence: 'repeat',
    budget_enrichment: 'plus',
    bank_coming: 'hourglass',
};
function Icon({ name, size = 14 }: { name: string; size?: number }) {
    return (
        <svg className="ico" width={size} height={size} aria-hidden="true">
            <use href={'#ni-' + name} />
        </svg>
    );
}
function ReasonBadge({ reason, strike, t }: { reason?: string; strike?: boolean; t: Translate }) {
    if (!reason) return null;
    const key = 'autopilot_reason_' + reason;
    const label = t(key) === key ? reason : t(key);
    const desc = t(key + '_desc');
    const tooltip = desc === key + '_desc' ? t('autopilot_feed_reason_title').replace('{reason}', label) : desc;
    return (
        <span
            className={
                'ap-reason-badge' +
                (strike ? ' ap-reason-strikethrough' : '') +
                (reason === 'user_override' ? ' ap-reason-override' : '')
            }
            title={tooltip}
        >
            {icons[reason] && (
                <>
                    <Icon name={icons[reason]} size={13} />{' '}
                </>
            )}
            {label}
        </span>
    );
}
const inline: CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 4 };
const old: CSSProperties = { textDecoration: 'line-through', opacity: 0.55 };
const arrow = <span className="ap-override-arrow">➔</span>;

export function DecisionSheetHeader({ row, t }: { row: DecisionRowData; t: Translate }) {
    const { d, changes } = row.details;
    const override = row.edited ? d.user_override : undefined;
    const oldCat = override?.category_changed && override.original_category;
    const forecast = d.details?.linked_to_forecast_description || d.details?.forecast_description;
    const originalReason = forecast ? (
        <span
            className="badge"
            title={t('autopilot_detail_forecast')}
            style={{
                ...inline,
                gap: 3,
                background: 'color-mix(in srgb, var(--success) 12%, transparent)',
                color: 'var(--success)',
                border: '1px solid color-mix(in srgb, var(--success) 30%, transparent)',
                fontSize: 12,
                padding: '1px 6px',
                borderRadius: 4,
            }}
        >
            <Icon name="link" size={13} /> {t('autopilot_feed_linked_to').replace('{forecast}', forecast)}
        </span>
    ) : (
        <ReasonBadge
            reason={override ? override.original_reason || d.reason || 'ai_existing' : d.reason}
            strike={!!override}
            t={t}
        />
    );
    return (
        <>
            <div className={'ap-psheet-top' + (row.originalLabel || changes ? ' is-corrected' : '')}>
                <div className="ap-psheet-title">
                    {row.originalLabel ? (
                        <span className="ap-chain">
                            <span
                                style={{ ...old, fontWeight: 'normal' }}
                                title={t('autopilot_feed_original_label').replace('{label}', row.originalLabel)}
                            >
                                {row.originalLabel}
                            </span>{' '}
                            {arrow} <span>{row.label}</span>
                        </span>
                    ) : (
                        <span>{row.label}</span>
                    )}
                    {d.raw_label &&
                        d.raw_label !== d.label &&
                        d.raw_label !== d.user_override?.original_description && (
                            <>
                                {' '}
                                <span className="ap-decision-raw-label">({d.raw_label})</span>
                            </>
                        )}
                </div>
                <div className="ap-psheet-amt">
                    <span
                        className={
                            'privacy-blur ap-decision-amount-val' + (!changes && row.amount.struck ? ' is-struck' : '')
                        }
                        style={{ color: changes || !row.amount.struck ? row.amountColor : undefined }}
                    >
                        {changes ? (
                            <>
                                <s className="ap-sheet-old-amount">{changes[0]}</s> {arrow} {changes[1]}
                            </>
                        ) : (
                            row.amount.text
                        )}
                    </span>
                </div>
            </div>
            <div className="ap-psheet-status">
                <span className={'ap-mrow-status ' + row.badge}>
                    <i aria-hidden="true" />
                    {row.status}
                </span>
                {row.score !== null && (
                    <>
                        {' '}
                        <span className="ap-mrow-score">{row.score}{percentSign()}</span>
                    </>
                )}
            </div>
            <div className="ap-decision-meta ap-psheet-meta">
                <span style={inline}>
                    <Icon name="tag" />{' '}
                    {oldCat ? (
                        <>
                            <span style={old} title={t('autopilot_feed_original_cat').replace('{cat}', oldCat)}>
                                {oldCat}
                            </span>
                            {arrow}
                            <span>{row.category}</span>
                        </>
                    ) : (
                        row.category
                    )}
                </span>
                {row.account && (
                    <>
                        {' '}
                        <span className="ap-decision-acc-badge" style={inline}>
                            <Icon name="shield-check" /> {row.account}
                        </span>
                    </>
                )}{' '}
                {override ? (
                    <span className="ap-chain">
                        {originalReason} {arrow} <ReasonBadge reason="user_override" t={t} />
                    </span>
                ) : (
                    originalReason
                )}
            </div>
        </>
    );
}
