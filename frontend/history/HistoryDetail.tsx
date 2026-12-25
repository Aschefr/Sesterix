import {PrivateText} from '../common/privateText';
import { useEffect, useState } from 'react';
import { historyRow, money, snapshot, type HistoryAction } from './model';

export interface References {
    accounts: { id: number; name: string; type: string }[];
    budgets: { id: number; name: string }[];
    recurrences: { id: number; description: string }[];
}
interface Props {
    action: HistoryAction;
    t: (key: string) => string;
    references: () => Promise<References>;
    close: () => void;
}
export function HistoryDetail({ action, t, references, close }: Props) {
    const [refs, setRefs] = useState<References | null>(null);
    const [expanded, setExpanded] = useState(false);
    useEffect(() => {
        let active = true;
        void references().then(result => { if (active) setRefs(result); });
        return () => { active = false; };
    }, [references]);
    function display(key: string, value: unknown) {
        if (value == null || value === '') return '-';
        if (key === 'from_account_id' || key === 'to_account_id') {
            const acc = refs?.accounts.find(a => a.id === Number(value));
            return acc ? acc.name + ' (' + acc.type + ')' : 'ID: ' + value;
        }
        if (key === 'budget_id') return refs?.budgets.find(b => b.id === Number(value))?.name ?? 'ID: ' + value;
        if (key === 'recurrence_id') return refs?.recurrences.find(r => r.id === Number(value))?.description ?? 'ID: ' + value;
        if (key === 'amount' || key === 'monthly_amount') return money(value);
        if (typeof value === 'boolean') return t(value ? 'history_value_yes' : 'history_value_no');
        return String(value);
    }
    let prev = null, next = null;
    try { prev = snapshot(action.previous_state); next = snapshot(action.new_state); } catch { /* Historique ancien ou incomplet */ }
    const state = next ?? prev;
    const diff = action.action_type === 'UPDATE' && prev && next;
    const keys = [...new Set([...Object.keys(diff ? prev! : state || {}), ...Object.keys(next || {})])].filter(k => !k.startsWith('_'));
    const changed = (k: string) => JSON.stringify(prev?.[k]) !== JSON.stringify(next?.[k]);
    const visible = diff ? [...keys.filter(changed), ...(expanded ? keys.filter(k => !changed(k)) : [])] : keys;
    const row = historyRow(action, t);
    return <div id="actionDetailModal" className="modal-overlay history-detail" role="dialog" aria-modal="true" aria-labelledby="actionDetailTitle">
        <div className="modal"><h3 id="actionDetailTitle">{t('history_modal_title')} #{action.id}</h3>
            <div id="actionDetailContent">{!refs ? t('loading') : <>
                <div className="history-detail-meta">{Object.entries({ date: row.date?.toLocaleString(), user: row.user,
                    action: row.type, entity: row.entity + ' (ID: ' + action.entity_id + ')' }).map(([key, value]) =>
                    <div key={key}><strong>{t('history_col_' + key)} :</strong> {value}</div>)}</div>
                {state ? <><h4>{diff ? '🔄 ' + t('history_diff_title') : '📋 ' + t('history_state_title')}
                    {diff && <button className="btn btn-secondary" id="btnToggleUnchanged" onClick={() => setExpanded(!expanded)}>{t(expanded ? 'history_hide_unchanged' : 'history_show_unchanged')}</button>}</h4>
                    <table className="data-table"><thead><tr><th>{t('history_diff_col_field')}</th>
                        {diff && <th>{t('history_diff_col_old')}</th>}<th>{t(diff ? 'history_diff_col_new' : 'history_diff_col_value')}</th>
                    </tr></thead><tbody>{visible.map(k => <tr key={k} className={diff && !changed(k) ? 'unchanged-field-row' : ''}>
                        <td>{k}</td>{diff && <td><PrivateText text={display(k, prev?.[k])}/></td>}<td><PrivateText text={display(k, state[k])}/></td>
                    </tr>)}</tbody></table></> : t('history_no_state_details')}
            </>}</div>
            <div className="modal-actions"><button className="btn btn-secondary" onClick={close}>{t('btn_close')}</button></div>
        </div>
    </div>;
}
