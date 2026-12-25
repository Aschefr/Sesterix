import {PrivateText} from '../common/privateText';
import { Fragment } from 'react';
import { historyRow, type HistoryAction, type HistoryRow } from './model';
import {LineIcon} from '../layout/LineIcon';
import {MobileMoreMenu} from '../layout/MobileMoreMenu';

const columns = ['date', 'action', 'entity', 'detail', 'user'];
export interface HistoryProps {
    actions: HistoryAction[] | null;
    offset: number;
    limit: number;
    lang: string;
    t: (key: string) => string;
    details: (id: number) => void;
    undo: (id: number) => void;
    menu: (id: number, trigger: HTMLElement) => void;
    page: (offset: number) => void;
    purge: () => void;
}

export function HistoryScreen({ actions, offset, limit, lang, t, details, undo, menu, page, purge }: HistoryProps) {
    const rows = actions?.map(action => historyRow(action, t)) || [];
    const groups: { day: string; rows: HistoryRow[] }[] = [];
    for (const row of rows) {
        const day = row.date?.toLocaleDateString(lang, { weekday: 'long', day: 'numeric', month: 'long' }) ?? '';
        if (groups.at(-1)?.day !== day) groups.push({ day, rows: [] });
        groups.at(-1)!.rows.push(row);
    }
    const empty = t(actions ? 'history_no_actions' : 'loading');
    return <>
        <div className="view-header-bar history-heading"><div className="view-header-title-group">
            <h2 className="view-header-title"><LineIcon name="clock-counter-clockwise" size={20} className="view-title-ico" /> <span>{t('history_title')}</span></h2>
            <MobileMoreMenu label={t('label_more_actions')} items={[{label: t('history_purge_btn'), icon: 'trash', onSelect: purge}]} /></div>
            <div className="view-header-toolbar"><button className="btn btn-secondary toolbar-btn history-purge-btn" onClick={purge}>{t('history_purge_btn')}</button></div>
        </div>
        <div className="table-responsive history-table-card"><table className="data-table mobile-card-table">
            <thead><tr>{columns.map(col => <th key={col}>{t('history_col_' + col)}</th>)}<th>Action</th></tr></thead>
            <tbody id="historyTableBody">
                {!rows.length && <tr><td colSpan={6} className="history-empty">{empty}</td></tr>}
                {rows.map(r => <tr key={r.action.id}>
                    <td className="col-history-date">{r.date?.toLocaleString()}</td>
                    <td className="col-history-action"><span className="badge" style={{ color: r.color, background: r.background, border: '1px solid ' + r.color }}>{r.type}</span></td>
                    <td className="col-history-entity">{r.entity}</td>
                    <td className="col-history-detail"><PrivateText text={r.detail}/></td><td className="col-history-user">{r.user}</td>
                    <td className="mobile-card-actions col-history-actions"><button className="btn btn-secondary" onClick={() => details(r.action.id)}>{t('history_detail_btn')}</button>
                        {r.action.is_undone ? <span>{t('history_undone')}</span> : <button className="btn btn-secondary" onClick={() => undo(r.action.id)}>{t('history_undo_btn')}</button>}
                    </td>
                </tr>)}
            </tbody>
        </table></div>
        <div id="historyPhoneList" className="plist">
            {!rows.length && <div className="plist-empty">{empty}</div>}
            {groups.map(({ day, rows }) => <Fragment key={rows[0].action.id}>
                <div className="plist-day">{day.charAt(0).toUpperCase() + day.slice(1)}</div><div className="plist-group">
                    {rows.map(r => <div className={'plist-row' + (r.action.is_undone ? ' is-undone' : '')} key={r.action.id}
                        onClick={e => { const btn = e.currentTarget.querySelector('button'); if (btn) menu(r.action.id, btn); }}>
                        <div className="plist-main"><div className="plist-l1"><span className="plist-label"><PrivateText text={r.label}/></span>
                            {r.amount && <span className="plist-amt privacy-blur">{r.amount}</span>}</div>
                            <div className="plist-l2"><span className={'plist-status ' + (r.action.is_undone ? 'is-muted' : r.tone)}><i aria-hidden="true" />{r.action.is_undone ? t('history_undone') : r.type}</span>
                                <span>{r.entity}</span><span className="plist-time">{r.date?.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })}</span>
                                {r.user !== '-' && <span className="plist-user">{r.user}</span>}
                            </div></div>
                        <button type="button" className="plist-more" aria-label={t('acc_more_actions')} aria-haspopup="menu">⋯</button>
                    </div>)}</div></Fragment>)}
        </div>
        <div className="history-pagination">
            <button id="btnPrevHistory" className="btn btn-secondary" disabled={!offset} onClick={() => page(offset - limit)}>← {t('history_previous_page')}</button>
            <span id="historyPageLabel">Page {Math.floor(offset / limit) + 1}</span>
            <button id="btnNextHistory" className="btn btn-secondary" disabled={rows.length < limit} onClick={() => page(offset + limit)}>{t('wizard_btn_next')} →</button>
        </div>
    </>;
}
