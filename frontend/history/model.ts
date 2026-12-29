import {serverDate} from '../common/serverDate';
export interface HistoryAction {
    id: number;
    action_type: string;
    entity_type: string;
    entity_id: number;
    user_name: string | null;
    timestamp: string | null;
    is_undone: boolean;
    previous_state: string | null;
    new_state: string | null;
}

type Snapshot = Record<string, unknown>;
export function snapshot(text: string | null): Snapshot | null {
    if (!text) return null;
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' ? value as Snapshot : null;
}

export function money(value: unknown) {
    return Number.parseFloat(String(value)).toFixed(2).replace('.', ',') + ' €';
}

const autoNames: Record<string, string> = {
    'Auto-Pilote (Full-Auto N=3)': 'Automatisme (Récurrence N=3)',
    'Auto-Pilote (Fractionné)': 'Automatisme (Fractionné)',
    'Auto-Pilote (Écriture)': 'Automatisme (Écriture)',
    'Auto-Pilote': 'Automatisme (Rapprochement)',
};
const actionStyles: Record<string, [string, string, string]> = {
    CREATE: ['is-success', 'var(--success)', 'color-mix(in srgb, var(--success) 15%, transparent)'],
    UPDATE: ['is-warning', 'var(--warning)', 'color-mix(in srgb, var(--warning) 15%, transparent)'],
    DELETE: ['is-danger', 'var(--danger)', 'color-mix(in srgb, var(--danger) 15%, transparent)'],
};

function describe(action: HistoryAction, entity: string) {
    const id = 'ID: ' + action.entity_id;
    try {
        const previous = snapshot(action.previous_state);
        const state = snapshot(action.new_state) || previous;
        if (!state) return { label: entity, detail: '', amount: '' };
        const value = state.amount ?? state.monthly_amount;
        let amount = value == null ? '' : money(value);
        let label = String(state.name || state.description || state.category_name || state.label || state.category || '');
        switch (action.entity_type) {
            case 'transaction': label ||= 'Sans description'; break;
            case 'budget': label ||= 'Sans nom'; break;
            case 'recurrence_template': label ||= 'Modèle'; break;
            case 'budget_allocation': label = String(state.note || 'Allocation'); break;
            case 'paycheck_override': {
                const period = String(state.override_paycheck_period || '');
                return { label: period || entity, detail: amount + (period ? ' (' + period + ')' : ''), amount };
            }
            case 'bank_label_mapping': {
                const raw = state.raw_pattern || '';
                label = `${raw} → ${state.clean_description || raw} (${state.is_multi_category ? 'Multi' : state.category || 'Sans cat'}, ${state.is_manual ? 'Manuelle' : 'Auto'})`;
                amount = '';
                break;
            }
            case 'autopilot_decision': {
                let data: Snapshot | null = null;
                try { data = snapshot(String(state.raw_snapshot || '')); } catch { /* Ancien instantané incomplet */ }
                const bank = data?.bank_tx as Snapshot | undefined;
                label = String(bank?.description || data?.forecast_description || data?.description || id);
                amount = '';
                break;
            }
            default: label ||= id;
        }
        return { label, detail: label + (amount ? ' (' + amount + ')' : ''), amount };
    } catch {
        return { label: id, detail: id, amount: '' };
    }
}

export function historyRow(action: HistoryAction, t: (key: string) => string) {
    const entityKey = 'history_entity_' + action.entity_type;
    const entity = t(entityKey) === entityKey ? action.entity_type : t(entityKey);
    const style = actionStyles[action.action_type];
    const [tone, color, background] = style || ['is-muted', 'var(--text-main)', 'var(--border-color)'];
    return {
        action, entity, tone, color, background,
        type: style ? t('history_action_' + action.action_type.toLowerCase()) : action.action_type,
        user: autoNames[action.user_name || ''] || action.user_name || '-',
        date: action.timestamp ? serverDate(action.timestamp) : null,
        ...describe(action, entity),
    };
}
export type HistoryRow = ReturnType<typeof historyRow>;
