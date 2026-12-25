import {PrivateText} from '../common/privateText';
import { usePhoneSheet } from '../PhoneSheet';
import { DecisionSheetHeader } from './DecisionSheetHeader';
import { DecisionDetails, type AuditDetailsProps, type AuditDecision } from './DecisionDetails';
import { DecisionActions, phoneDecisionActions, type DecisionCommand, type decisionButtons } from './DecisionActions';
import { useRef, useState } from 'react';

import { colon, percentSign } from '../locale/punctuation';
export function decisionAmount(d: AuditDecision, format: (value: number) => string) {
    const details = d.details ?? {};
    const type = d.decision_type;
    if (type === 'budget_suggestion' && details.suggested_amount !== undefined)
        return { text: format(Number(details.suggested_amount)), struck: false };
    if ((type === 'recurrence_hike' || type === 'budget_recurrence_sync') && details.new_amount !== undefined)
        return { text: format(Number(details.new_amount)), struck: false };
    if (
        ['AUTO_SKIPPED_UNRECONCILED', 'AUTO_CLOSED_SKIPPED'].includes(d.action) ||
        ['recurrence_skip', 'recurrence_close'].includes(type)
    )
        return { text: format(-Math.abs(d.amount)), struck: true };
    const value = Math.abs(d.amount) < 0.005 ? 0 : d.amount;
    // Décision sans montant (promotion de récurrence vide, réglage…) : un tiret plutôt qu'un « 0,00 € » vert
    if (value === 0) return { text: '—', struck: false };
    return { text: (value > 0 ? '+' : '') + format(value), struck: false };
}

export interface DecisionRowData {
    id: number;
    label: string;
    originalLabel?: string;
    category: string;
    account?: string;
    color: string;
    status: string;
    badge: string;
    tooltip: string;
    score: number | null;
    amount: ReturnType<typeof decisionAmount>;
    amountColor: string;
    undone: boolean;
    edited: boolean;
    followup?: { text: string; transactionId?: number };
    buttons: ReturnType<typeof decisionButtons>;
    details: Omit<AuditDetailsProps, 'score'>;
}

export interface RowActions {
    runDecision(command: DecisionCommand, id: number): void;
    openTransaction(id: number): void;
}

export function MoreIcon() {
    return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            {[5, 12, 19].map((cx) => (
                <circle key={cx} cx={cx} cy="12" r="1.8" />
            ))}
        </svg>
    );
}

export function DecisionRow({
    data: d,
    t,
    openTransaction,
    runDecision,
}: RowActions & { data: DecisionRowData; t(key: string): string }) {
    const [open, setOpen] = useState(false);
    const more = useRef<HTMLButtonElement>(null);
    const sheet = usePhoneSheet();
    const showSheet = () => {
        if (more.current)
            sheet.open({
                trigger: more.current,
                className: 'ap-psheet',
                header: <DecisionSheetHeader row={d} t={t} />,
                actions: phoneDecisionActions(d.id, d.undone, d.buttons, t, runDecision),
            });
    };
    const amount = (className: string) => (
        <span
            className={className + ' privacy-blur' + (d.amount.struck ? ' is-struck' : '')}
            style={d.amount.struck ? undefined : { color: d.amountColor }}
        >
            {d.amount.text}
        </span>
    );
    const edited = (desktop: boolean) =>
        d.edited && (
            <span
                className={'ap-mrow-edited' + (desktop ? ' apl-edited' : '')}
                title={t('autopilot_reason_user_override')}
            >
                <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                >
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                </svg>
                {desktop ? (
                    <span className="apl-edited-text">{t('autopilot_feed_edited_short')}</span>
                ) : (
                    t('autopilot_feed_edited_short')
                )}
            </span>
        );
    const transactionId = d.followup?.transactionId;
    const followup = d.followup && (
        <div className="ap-followup">
            {d.followup.text}
            {transactionId != null && (
                <>
                    {' '}
                    <button
                        type="button"
                        className="ap-followup-open"
                        onClick={(event) => {
                            event.stopPropagation();
                            openTransaction(transactionId);
                        }}
                    >
                        {t('autopilot_followup_open')}
                    </button>
                </>
            )}
        </div>
    );
    const status = (
        <>
            <i aria-hidden="true" />
            {d.status}
        </>
    );
    const score = d.score === null ? '' : d.score + percentSign();
    return (
        <>
            <div className={'ap-mrow' + (d.undone ? ' is-undone' : '')} onClick={showSheet}>
                <div className="ap-mrow-main">
                    <div className="ap-mrow-l1">
                        <span className="ap-mrow-label"><PrivateText text={d.label}/></span>
                        {amount('ap-mrow-amt')}
                    </div>
                    <div className="ap-mrow-l2">
                        <span className={'ap-mrow-status ' + d.badge}>{status}</span>
                        {score && <span className="ap-mrow-score">{score}</span>}
                        {edited(false)}
                        {d.category !== '—' && <span className="ap-mrow-cat">{d.category}</span>}
                        {d.account && (
                            <span className="ap-mrow-acc" style={{ background: d.color }} title={d.account} />
                        )}
                    </div>
                    {followup}
                </div>
                <button
                    type="button"
                    ref={more}
                    className="ap-mbtn-more"
                    aria-label={t('acc_more_actions')}
                    aria-haspopup="menu"
                >
                    <MoreIcon />
                </button>
            </div>
            <div
                className={
                    'ap-decision-row apl-row' + (d.undone ? ' ap-decision-undone' : '') + (open ? ' is-open' : '')
                }
                data-decision-id={d.id}
                role="button"
                tabIndex={0}
                aria-expanded={open}
                aria-controls={'apl_det_' + d.id}
                aria-label={t('autopilot_ledger_show_detail') + colon() + d.label}
                onClick={() => setOpen(!open)}
                onKeyDown={(event) => {
                    if (event.target === event.currentTarget && ['Enter', ' '].includes(event.key)) {
                        event.preventDefault();
                        setOpen(!open);
                    }
                }}
            >
                <span className={'apl-status ap-mrow-status ' + d.badge} title={d.tooltip}>
                    {status}
                </span>
                <span className="apl-name">
                    {d.account && <span className="apl-accdot" style={{ background: d.color }} title={d.account} />}
                    {d.originalLabel && (
                        <>
                            <s className="apl-old">{d.originalLabel}</s>
                            <span className="apl-arrow" aria-hidden="true">
                                →
                            </span>
                        </>
                    )}
                    <b><PrivateText text={d.label}/></b>
                    {edited(true)}
                </span>
                <span className="apl-cat">
                    {d.category !== '—' && <span>{d.category}</span>}
                </span>
                <span className="apl-acc">
                    {d.account && (
                        <>
                            <i style={{ background: d.color }} />
                            {d.account}
                        </>
                    )}
                </span>
                <span className="apl-score">{score}</span>
                {amount('apl-amt')}
                <span
                    className="apl-actions"
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => event.stopPropagation()}
                >
                    <DecisionActions id={d.id} undone={d.undone} buttons={d.buttons} t={t} run={runDecision} />
                </span>
                {followup}
            </div>
            <div className="apl-detail" id={'apl_det_' + d.id} hidden={!open}>
                <DecisionDetails {...d.details} score={d.score} t={t} />
            </div>
            {sheet.element}
        </>
    );
}
