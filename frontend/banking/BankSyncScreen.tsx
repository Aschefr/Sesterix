import {serverDate} from '../common/serverDate';
import {IconText, EmojiIcon} from '../layout/IconText';
import type {ReactNode} from 'react';
import {BankPendingControls} from './PendingControls';
import {AutoSyncSchedule} from './AutoSyncSchedule';
import {BackgroundSyncButton} from './BackgroundSyncButton';
import {LineIcon} from '../layout/LineIcon';
export interface Connection {
    is_active?: boolean; account_mapping?: Record<string, number | string> | string;
    id: number; label: string; backend: string;
    last_sync_at?: string; last_sync_status?: string; last_error?: string; last_sync_count?: number;
}
export interface ConnectionsProps {
    connections: Connection[] | null;
    unlocked: boolean;
    t: (key: string) => string;
    add: () => void;
    importFile: () => void;
    sync: (id: number) => void;
    statement: (id: number) => void;
    mapping: (id: number) => void;
    remove: (id: number) => void;
    copy: (detail: string) => void;
    mail: (detail: string) => void;
    issue: (detail: string) => void;
    diagnostics: () => void;
}

function status(connection: Connection, unlocked: boolean) {
    const error = connection.last_error?.trim() || '';
    const stale = unlocked && /mot de passe|coffre/i.test(error);
    if (connection.last_sync_status === '2fa_required' || (!stale && /2fa|authentification interactive|authentification mobile|validation mobile|sca/i.test(error))) return 'warning';
    if (!stale && (error || ['error', 'auto_error'].includes(connection.last_sync_status || ''))) return 'error';
    return 'connected';
}

function BankButton({ icon, label, title = label, className = '', primary = false, onClick }: {
    icon: ReactNode; label?: string; title?: string; primary?: boolean; className?: string; onClick: () => void;
}) {
    return <button type="button" className={'btn ' + (primary ? 'btn-primary ' : 'btn-secondary ') + className} title={title} aria-label={label || title} onClick={onClick}>
        <span>{typeof icon === 'string' ? <EmojiIcon emoji={icon}/> : icon}</span>{label && <> <span>{label}</span></>}
    </button>;
}

export function ConnectionList(p: ConnectionsProps) {
    const { t } = p;
    if (!p.connections) return <div className="bank-loading">{t('bank_sync_loading_connections')}</div>;
    if (!p.connections.length) return <div className="bank-empty">
        <div className="bank-empty-icon"><LineIcon name="bank" size={40} /></div><h4>{t('bank_sync_empty_state')}</h4><p>{t('bank_sync_empty_desc')}</p>
        {/* « Importer un relevé » est déjà dans l'en-tête de Comptes et de la synchronisation bancaire */}
        <div className="bank-empty-actions"><BankButton icon={<LineIcon name="plus" />} label={t('bank_link_add_btn')} primary onClick={p.add} /></div>
    </div>;
    return <div className="bank-connections-grid">{p.connections.map(conn => {
        const level = status(conn, p.unlocked);
        const message = conn.last_error?.trim();
        const error = message && !/Erreur (lors de la synchronisation|de synchronisation)/.test(message) ? message : t('bank_sync_error_default');
        const diagnostic = 'Erreur connexion bancaire: ' + (conn.backend || conn.id);
        return <div key={conn.id} className="bank-connection-item"><div className="bank-connection-body"><div className="bank-connection-icon"><LineIcon name="bank" size={22} /></div>
            <div className="bank-connection-content"><div className="bank-connection-header"><h4 className="bank-connection-title">{conn.label}</h4>
                <span className={'bank-connection-status-badge is-' + level}><span><LineIcon name={{ warning: 'warning', error: 'x-circle', connected: 'check-circle' }[level]}/></span> <span>{t('bank_sync_status_' + (level === 'warning' ? '2fa_required' : level))}</span></span></div>
                <div className="bank-connection-meta"><span className="bank-backend-tag">{conn.backend}</span><span>•</span>
                    <span>{conn.last_sync_at ? serverDate(conn.last_sync_at).toLocaleString() : t('bank_sync_never')}</span>
                    {!!conn.last_sync_count && <span className="bank-sync-count-tag">+{conn.last_sync_count} op.</span>}</div>
                {level === 'warning' && <div className="bank-connection-warning-box"><div className="bank-connection-warning-text"> {t('bank_sync_2fa_box_desc')}</div>
                    <div className="bank-connection-diag-actions"><BankButton primary className="btn-diag-action" icon="📱" label={t('bank_sync_btn_validate_2fa')} onClick={() => p.sync(conn.id)} /></div></div>}
                {level === 'error' && <div className="bank-connection-error-box"><div className="bank-connection-error-text"><LineIcon name="warning"/> {error}</div>
                    <div className="bank-connection-diag-actions">
                        <BankButton className="btn-diag-action" icon={<LineIcon name="envelope-simple"/>} label={t('diag_btn_mail')} title={t('config_diag_mail_btn')} onClick={() => p.mail(diagnostic + ' - ' + error)} />
                        <BankButton className="btn-diag-action" icon="📋" label={t('diag_btn_copy')} title={t('diag_btn_copy_tooltip')} onClick={() => p.copy(diagnostic + ' - ' + error)} />
                        <BankButton className="btn-diag-action" icon="🐙" label={t('diag_btn_issue')} title={t('diag_btn_issue_tooltip')} onClick={() => p.issue(diagnostic)} />
                        <BankButton className="btn-diag-action" icon="⚙️" label={t('diag_btn_diag')} title={t('diag_btn_diag_tooltip')} onClick={p.diagnostics} /></div></div>}
            </div></div>
            <div className="bank-connection-actions"><BankButton className="bank-conn-btn" icon="📋" label={t('bank_sync_statement_btn')} title={t('bank_sync_statement_btn_tooltip')} onClick={() => p.statement(conn.id)} />
                <BankButton primary className="bank-conn-btn" icon="🔄" label={t('bank_sync_sync_btn')} title={t('bank_sync_sync_btn_tooltip')} onClick={() => p.sync(conn.id)} />
                <BankButton className="bank-conn-btn" icon="🔗" label={t('bank_sync_mapping_btn')} title={t('bank_sync_edit_mapping_btn')} onClick={() => p.mapping(conn.id)} />
                <BankButton className="bank-conn-btn btn-delete" icon="🗑️" title={t('bank_sync_delete_btn')} onClick={() => p.remove(conn.id)} /></div>
        </div>;
    })}</div>;
}

export function SyncButton({ t, visible, run }: { t: ConnectionsProps['t']; visible: boolean; run: () => void }) {
    return <BackgroundSyncButton id="btnHeaderBgSync" className="btn btn-secondary" visible={visible} run={run} t={t} />;
}

export function BankSyncScreen({ services: p, syncAll }: { services: ConnectionsProps; syncAll: () => void }) {
    const { t } = p;
    const connected = !!p.connections?.length;
    return <div id="bankSyncRoot" className="bank-sync-unified-card"><div className="bank-sync-heading">
        <div className="bank-sync-heading-label"><h3><span><LineIcon name="lightning"/></span> <span>{t('bank_sync_title')}</span></h3><span className="bank-sync-secure-badge" title={t('bank_sync_security_notice')}><LineIcon name="shield-check"/> {t('bank_sync_badge_secure')}</span>
            <span id="bankSyncVaultPill" className="bank-sync-vault-wrapper" /></div>
        <div className="bank-sync-heading-actions"><AutoSyncSchedule t={t}/>
            <SyncButton t={t} visible={connected} run={syncAll} />
            <BankButton icon={<LineIcon name="download-simple" />} label={t('btn_import_statement')} onClick={p.importFile} />
            <BankButton icon="➕" label={t('bank_link_add_btn')} primary onClick={p.add} /></div></div>
        <BankPendingControls t={t}/>
        <div id="bankConnectionsList"><ConnectionList {...p} /></div>
    </div>;
}
