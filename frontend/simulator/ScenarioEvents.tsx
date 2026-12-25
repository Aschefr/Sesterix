import type { CSSProperties } from 'react';
import {LineIcon} from '../layout/LineIcon';

export interface SimulationEvent {
    id: number; label: string; event_type: string; account_id?: number | null;
    is_active: boolean; amount: number; start_date: string; duration_months?: number | null;
}
export interface ScenarioEventsProps {
    scenario?: { events?: SimulationEvent[] };
    accounts: { id: number; name: string }[];
    t: (key: string) => string;
    presets(): void; create(): void; add(): void; edit(id: number): void;
    remove(id: number): void; toggle(id: number, checked: boolean): void;
}

const emptyStyle: CSSProperties = { padding: '32px 16px', textAlign: 'center', color: 'var(--text-muted)', display: 'flex',
    flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, minHeight: 220 };

function EventRow({ event, account, controls }: { event: SimulationEvent; account?: string; controls: ScenarioEventsProps }) {
    const { t } = controls;
    const income = event.event_type === 'one_off_income' || event.event_type === 'recurring_income';
    const percent = event.event_type === 'percentage_adjustment';
    const amount = event.amount.toLocaleString('fr-FR', { minimumFractionDigits: percent ? 1 : 2, maximumFractionDigits: 2 });
    const color = income ? 'var(--success)' : percent ? 'var(--warning)' : 'var(--danger)';
    return <tr>
        <td style={{ width: 36, verticalAlign: 'middle' }}>
            <label className="sim-switch"><input type="checkbox" aria-label={event.label} checked={event.is_active}
                onChange={e => controls.toggle(event.id, e.target.checked)} /><span className="sim-slider" /></label>
        </td>
        <td style={{ verticalAlign: 'middle' }}>
            <div style={{ fontWeight: 600, color: 'var(--text-main)', opacity: event.is_active ? undefined : 0.5,
                textDecoration: event.is_active ? undefined : 'line-through' }}>{event.label}</div>
            <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                {t('sim_event_type_' + event.event_type)} • {t('sim_event_starts_from')} {event.start_date}{' '}
                {event.duration_months ? '(' + event.duration_months + ' ' + t('sim_months_suffix') + ')' : ''}{account && ' • ' + account}
            </div>
        </td>
        <td style={{ textAlign: 'right', whiteSpace: 'nowrap', verticalAlign: 'middle', fontWeight: 700, color, opacity: event.is_active ? undefined : 0.5 }}>
            <span className={percent ? undefined : 'sim-event-amount'}>{income ? '+' : percent ? '' : '-'}{amount}{percent ? '%' : ' €'}</span>
        </td>
        <td style={{ width: 50, textAlign: 'right', whiteSpace: 'nowrap', verticalAlign: 'middle' }}>
            <button className="btn btn-ghost btn-xs" onClick={() => controls.edit(event.id)} title={t('sim_btn_edit')}><LineIcon name="pencil-simple"/></button>{' '}
            <button className="btn btn-ghost btn-xs text-danger" onClick={() => controls.remove(event.id)} title={t('sim_btn_delete')}><LineIcon name="trash"/></button>
        </td>
    </tr>;
}

export function ScenarioEvents(props: ScenarioEventsProps) {
    const { t, scenario } = props;
    const events = scenario?.events ?? [];
    const accounts = new Map(props.accounts.map(a => [a.id, a.name]));
    const add = <button className="btn btn-primary btn-xs" onClick={props.add}><LineIcon name="plus" size={14} /> <span>{t('sim_btn_add_event')}</span></button>;
    return <>
        <div className="sim-card-title"><span>{t('sim_events_title')}</span>{scenario && add}</div>
        <div id="simEventsContainer" style={{ flex: 1, overflowY: 'auto', maxHeight: 280 }}>
            {events.length ? <table className="sim-events-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
                <tbody>{events.map(event => <EventRow key={event.id} event={event} account={accounts.get(event.account_id ?? -1)} controls={props} />)}</tbody>
            </table> : <div style={emptyStyle}>
                <div style={{ fontSize: 28, opacity: 0.8 }}>{scenario ? <LineIcon name="note-pencil"/> : <LineIcon name="sparkle"/>}</div>
                <div style={{ fontSize: 12, lineHeight: 1.5, maxWidth: 280 }}>{t(scenario ? 'sim_no_events' : 'sim_no_scenario_selected')}</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center', marginTop: 4 }}>
                    {scenario ? add : <>
                        <button className="btn btn-primary btn-xs" onClick={props.presets}><LineIcon name="sparkle" size={14} /> <span>{t('sim_empty_btn_presets')}</span></button>
                        <button className="btn btn-secondary btn-xs" onClick={props.create}><LineIcon name="plus" size={14} /> <span>{t('sim_empty_btn_new_scenario')}</span></button>
                    </>}
                </div>
            </div>}
        </div>
    </>;
}
