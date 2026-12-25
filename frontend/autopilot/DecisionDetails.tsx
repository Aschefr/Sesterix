import {PrivateText} from '../common/privateText';
import type { ReactNode } from 'react';

import { percentSign } from '../locale/punctuation';
type Translate = (key: string) => string;
interface GatewayMatch {
    ref_description?: string;
    ref_date?: string;
    same_amount?: boolean;
    day_gap: number;
    other_description?: string;
}
interface DecisionEvent {
    kind: string;
    at?: string;
    tx_id?: number;
    via?: string;
    description?: string;
    category?: string;
    forecast?: { description?: string; date?: string };
}
export interface AuditDecision {
    decision_type: string;
    action: string;
    amount: number;
    label?: string;
    raw_label?: string;
    reason?: string;
    category?: string;
    account_name?: string;
    is_undone?: boolean;
    history?: DecisionEvent[];
    details?: {
        linked_to_forecast_description?: string;
        forecast_description?: string;
        suggested_amount?: number;
        current_amount?: number;
        delta_pct?: number;
        new_amount?: number;
        old_amount?: number;
        needs_review?: boolean;
        match_rule?: string;
        score_detail?: Record<string, number>;
        bank_tx?: { smart_is_gateway?: boolean; smart_confidence?: number; smart_gateway_detail?: GatewayMatch };
    };
    user_override?: {
        is_overridden?: boolean;
        original_description?: string;
        description_changed?: boolean;
        original_reason?: string;
        category_changed?: boolean;
        original_category?: string;
        amount_changed?: boolean;
        original_amount?: number | null;
    };
}

export function amountChange(d: AuditDecision, format: (value: number) => string): [string, string] | undefined {
    const det = d.details ?? {};
    const uo = d.user_override;
    if (uo?.is_overridden && uo.amount_changed && uo.original_amount != null)
        return [format(Number(uo.original_amount)), format(d.amount)];
    if (
        d.decision_type === 'budget_suggestion' &&
        det.suggested_amount !== undefined &&
        det.current_amount !== undefined
    ) {
        const pct = det.delta_pct;
        const suffix = pct === undefined ? '' : ' (' + (pct > 0 ? '+' : '') + pct + ' %)';
        return [format(Number(det.current_amount)), format(Number(det.suggested_amount)) + suffix];
    }
    if (
        ['recurrence_hike', 'budget_recurrence_sync'].includes(d.decision_type) &&
        det.old_amount !== undefined &&
        det.new_amount !== undefined
    )
        return [format(Number(det.old_amount)), format(Number(det.new_amount))];
}

function historyDate(iso: string | undefined, lang: string, withTime: boolean) {
    if (!iso) return '';
    const date = new Date(/Z|[+-]\d\d:?\d\d$/.test(iso) ? iso : iso + 'Z');
    const day = date.toLocaleDateString(lang, { day: 'numeric', month: 'short' });
    return withTime ? day + ' ' + date.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }) : day;
}

export function decisionHistory(d: AuditDecision, t: Translate, lang: string) {
    const events: { date: string; text: string; txId?: number }[] = [];
    let fateKnown = false;
    for (const event of d.is_undone ? (d.history ?? []) : []) {
        let text;
        switch (event.kind) {
            case 'undone':
                text = t('autopilot_followup_undone');
                if (event.forecast)
                    text +=
                        ' · ' +
                        t('autopilot_followup_forecast_back')
                            .replace('{desc}', event.forecast.description ?? '')
                            .replace('{date}', historyDate(event.forecast.date, lang, false));
                break;
            case 'line_in_review':
                text = t('autopilot_followup_in_review');
                break;
            case 'line_removed':
                text = t('autopilot_followup_removed');
                break;
            case 'line_saved':
                text = t(event.via === 'statement' ? 'autopilot_followup_saved_statement' : 'autopilot_followup_saved')
                    .replace('{desc}', event.description ?? '')
                    .replace('{cat}', event.category || '—');
                break;
            default:
                continue;
        }
        if (event.kind !== 'undone') fateKnown = true;
        events.push({ date: historyDate(event.at, lang, true), text, txId: event.tx_id });
    }
    if (events.length && !fateKnown && d.decision_type === 'reconciliation' && d.details?.bank_tx)
        events.push({ date: '', text: t('autopilot_followup_free') });
    const last = events.length > 1 ? events.at(-1) : undefined;
    const summary = events.length
        ? {
              transactionId: last?.txId,
              text:
                  t('autopilot_followup_undone_at').replace('{date}', events[0].date) + (last ? ' · ' + last.text : ''),
          }
        : undefined;
    return { events, summary };
}

function GatewayDetails({ d, t, lang }: { d: AuditDecision; t: Translate; lang: string }) {
    const bank = d.details?.bank_tx;
    const match = bank?.smart_gateway_detail;
    if (!match?.ref_description)
        return bank?.smart_is_gateway && d.reason === 'gateway_unknown' ? (
            <>
                <dt>{t('autopilot_detail_gateway_hint')}</dt>
                <dd>{t('autopilot_gateway_unknown_hint')}</dd>
            </>
        ) : null;
    const when =
        match.ref_date &&
        new Date(match.ref_date + 'T00:00:00').toLocaleDateString(lang, { day: 'numeric', month: 'short' });
    const amount = t(match.same_amount ? 'autopilot_gateway_same_amount' : 'autopilot_gateway_close_amount');
    const gap =
        match.day_gap === 0
            ? t('autopilot_gateway_same_day')
            : t(match.day_gap === 1 ? 'autopilot_gateway_day_gap_one' : 'autopilot_gateway_day_gap_other').replace(
                  '{count}',
                  String(match.day_gap),
              );
    const checks: string[] = [];
    if (match.other_description)
        checks.push(
            t('autopilot_gateway_check_two')
                .replace('{a}', match.ref_description)
                .replace('{b}', match.other_description),
        );
    if (match.day_gap > 3) checks.push(t('autopilot_gateway_check_day'));
    if (!match.same_amount) checks.push(t('autopilot_gateway_check_amount'));
    return (
        <>
            <dt>{t('autopilot_detail_gateway_ref')}</dt>
            <dd>
                « {match.ref_description} »{when && ' ' + t('autopilot_gateway_of_date').replace('{date}', when)} ·{' '}
                {amount} · {gap}
            </dd>
            {checks.length > 0 && (d.details?.needs_review || (bank?.smart_confidence ?? 1) < 0.85) && (
                <>
                    <dt>{t('autopilot_detail_gateway_check')}</dt>
                    <dd>{checks.join(' · ')}</dd>
                </>
            )}
        </>
    );
}

// Ordre de lecture du détail d'un score, et le maximum de chaque part (les bonus n'en ont pas)
const SCORE_PARTS: [string, number | null][] = [
    ['text', 25],
    ['date', 35],
    ['amount', 40],
    ['coming', null],
    ['unique', null],
    ['transfer', null],
];

/** « Montant changé · libellé 25/25, date 28/35, montant 30/40 » : la règle qui a trouvé la liaison et son score. */
export function matchWhy(d: AuditDecision, t: Translate): string | undefined {
    const rule = d.details?.match_rule;
    if (!rule) return undefined;
    const parts = d.details?.score_detail ?? {};
    const scored = SCORE_PARTS.filter(([key]) => typeof parts[key] === 'number').map(([key, max]) => {
        const value = Math.round(parts[key]);
        const shown = max === null ? `+${value}` : `${value < 0 ? '−' + Math.abs(value) : value}/${max}`;
        return `${t('autopilot_score_part_' + key)} ${shown}`;
    });
    const label = t('autopilot_rule_' + rule);
    return [label === 'autopilot_rule_' + rule ? rule : label, scored.join(', ')].filter(Boolean).join(' · ');
}

export interface AuditDetailsProps {
    d: AuditDecision;
    lang: string;
    changes?: [string, string];
    events: ReturnType<typeof decisionHistory>['events'];
    score: number | null;
}

export function DecisionDetails({ d, lang, changes, events, score, t }: AuditDetailsProps & { t: Translate }) {
    const override = d.user_override?.is_overridden ? d.user_override : undefined;
    const reason = (value: string) => {
        const key = 'autopilot_reason_' + value;
        const translated = t(key);
        return translated === key ? value : translated;
    };
    const change = (before: string, after: string) => (
        <>
            <s>{before}</s> <span aria-hidden="true">→</span> {after}
        </>
    );
    const row = (key: string, value: ReactNode) => (
        <>
            <dt>{t('autopilot_detail_' + key)}</dt>
            <dd>{value}</dd>
        </>
    );
    const originalReason = override?.original_reason || d.reason;
    const forecast = d.details?.linked_to_forecast_description || d.details?.forecast_description;
    const why = matchWhy(d, t);
    return (
        <dl>
            {override?.description_changed &&
                override.original_description &&
                row('name', change(override.original_description, d.label || ''))}
            {d.raw_label && d.raw_label !== d.label && row('bank_label', d.raw_label)}
            {override
                ? row(
                      'reason',
                      originalReason
                          ? change(reason(originalReason), reason('user_override'))
                          : reason('user_override'),
                  )
                : d.reason && row('reason', reason(d.reason))}
            {override?.category_changed &&
                override.original_category &&
                row('category', change(override.original_category, d.category || '—'))}
            {changes && row('amount', <span className="privacy-blur">{change(...changes)}</span>)}
            {forecast && row('forecast', forecast)}
            <GatewayDetails d={d} lang={lang} t={t} />
            {d.account_name && row('account', d.account_name)}
            {why && row('why', why)}
            {events.length > 0 &&
                row(
                    'followup',
                    <ol className="ap-followup-list">
                        {events.map((event, index) => (
                            <li key={index}>
                                {event.date && <span className="ap-followup-at">{event.date}</span>}
                                <span><PrivateText text={event.text}/></span>
                            </li>
                        ))}
                    </ol>,
                )}
            {score !== null && (
                <div className="apl-score-detail">
                    <dt>{t('autopilot_col_score')}</dt>
                    <dd>{score}{percentSign()}</dd>
                </div>
            )}
        </dl>
    );
}
