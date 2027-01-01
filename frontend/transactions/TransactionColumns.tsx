import {LineIcon} from '../layout/LineIcon';
import {columnEnabled,columnKeys,transactionColumns,type Column,type Config} from './columnPreferences';
import {hasCustomWidths,type CustomWidths,type WidthClass} from './columnWidths';
export {transactionColumns,transactionColumnSettings} from './columnPreferences';

export interface ColumnsProps {
    view: 'timeline' | 'history';
    config: Config;
    settings: Record<string, boolean>;
    t(key: string): string;
    toggle(column: Column, checked: boolean): void;
    // Largeurs choisies par l'utilisateur, par classe de place disponible ; sans resize, pas de poignées
    widths?: CustomWidths;
    resize?(cls: WidthClass, column: Column, px: number | null): void;
    resetWidths?(): void;
}

export function TransactionColumns({ view, config, settings, t, toggle, widths, resetWidths, open, onClose }: ColumnsProps & { open: boolean; onClose(): void }) {
    const prefix = view === 'history' ? 'chk_history_col_' : 'chk_col_';
    return <div id={view + 'ColsModal'} className="modal-overlay" style={{ display: open ? 'flex' : 'none', zIndex: 10000 }} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
        <div className="modal" role="dialog" aria-label={t('btn_columns')} style={{ width: 'min(440px, calc(100vw - 24px))', padding: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', maxHeight: '90vh' }}>
            <div className="modal-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, flex: 1, minWidth: 0 }}><div className="modal-header-icon-badge"><LineIcon name="chart-bar"/></div>
                    <div className="modal-header-info"><h3 className="modal-header-title">{t('btn_columns')}</h3><div className="modal-header-desc">{t('cols_modal_desc')}</div></div>
                </div>
                <button type="button" className="modal-close-btn" onClick={onClose} aria-label={t('btn_close')} title={t('btn_close')}>✕</button>
            </div>
            <div style={{ padding: 20, overflowY: 'auto', flex: 1 }}>
                <div className={view === 'history' ? 'op-form-grid-2' : undefined} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 15 }}>
                    {columnKeys.filter(key => columnEnabled(key, config)).map(key =>
                        <label key={key} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13, fontWeight: 500 }}>
                            <input type="checkbox" id={prefix + key} checked={settings[key]} onChange={e => toggle(key, e.currentTarget.checked)}
                                style={{ accentColor: 'var(--accent)', width: 16, height: 16 }} /> {t(transactionColumns[key])}
                        </label>)}
                </div>
                {resetWidths && <div className="cols-widths-note">
                    <span>{t('cols_widths_note')}</span>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={!hasCustomWidths(widths)} onClick={resetWidths}>{t('cols_reset_widths')}</button>
                </div>}
            </div>
            <div className="modal-footer-pinned"><button type="button" className="btn btn-primary" style={{ width: '100%' }} onClick={onClose}>{t('btn_close')}</button></div>
        </div>
    </div>;
}
