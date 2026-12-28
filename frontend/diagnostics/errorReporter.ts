import {copyReportText} from './copyReportText';
import {composeReportMail} from './reportMail';
import {maskNote, sanitizeReportText} from './sanitize';

/** typed : description tapée par la personne. Sinon c'est un message d'erreur, nettoyé comme le reste. */
export interface ReportNote {typed?: boolean}
const cleanNote = (note: string, {typed}: ReportNote) => (typed ? maskNote : sanitizeReportText)(note.trim());

interface FrontendIncident {
    type: string; timestamp: string; message?: string; detail?: string; filename?: string;
    lineno?: number; colno?: number; stack?: string | null; endpoint?: string; status?: number;
}
interface Diagnostics {
    system_info?: {
        app_version?: string; execution_mode?: string; os_name?: string; os_release?: string; architecture?: string;
        python_version?: string; sqlite_version?: string; database_size_mb?: number; account_count?: number; transaction_volume?: string;
        features?: {ai_ollama?: boolean; bank_sync_woob?: boolean; woob_version?: string; org_mode?: boolean};
    };
    recent_exceptions?: {type: string; timestamp: string; context?: string; message: string; traceback?: string}[];
    recent_alerts?: {type: string; title: string; created_at?: string; is_read: boolean; content?: string}[];
    bank_connections?: {label: string; backend: string; is_active: boolean; last_sync_status?: string; last_sync_at?: string; last_error?: string}[];
    recent_logs?: {message?: string; level: string; logger: string; timestamp: string}[];
    bank_sync_logs?: {message?: string; level: string; logger: string; timestamp: string}[];
}
export const errorReporter = {
    dispose:null as (() => void) | null,
    _frontendErrors: [] as FrontendIncident[],
    _breadcrumbs: [] as {category: string; message: string; timestamp: string}[],
    _consoleLogs: [] as {level: string; message: string; timestamp: string}[],
    _maxItems: 20,

    init(output:Pick<Console,'warn'|'error'> = console) {
        if (this.dispose) return;
        const lifecycle = new AbortController();
        const undo: Array<() => void> = [];

        // 1. Global JS runtime error listener
        window.addEventListener('error', (event) => {
            this.recordFrontendError({
                type: 'JS_ERROR',
                message: event.message || 'Unknown error',
                filename: this.sanitize(event.filename || ''),
                lineno: event.lineno,
                colno: event.colno,
                stack: event.error && event.error.stack ? this.sanitize(event.error.stack) : null,
                timestamp: new Date().toISOString()
            });
        }, {signal:lifecycle.signal});

        // 2. Global Unhandled Promise Rejection listener
        window.addEventListener('unhandledrejection', (event) => {
            let reasonStr = '';
            let stackStr = null;
            if (event.reason) {
                if (typeof event.reason === 'string') {
                    reasonStr = event.reason;
                } else if (event.reason instanceof Error) {
                    reasonStr = event.reason.message || String(event.reason);
                    stackStr = event.reason.stack ? this.sanitize(event.reason.stack) : null;
                } else {
                    try {
                        reasonStr = JSON.stringify(event.reason);
                    } catch (e) {
                        reasonStr = String(event.reason);
                    }
                }
            }
            this.recordFrontendError({
                type: 'UNHANDLED_PROMISE_REJECTION',
                message: reasonStr || 'Unhandled rejected promise',
                stack: stackStr,
                timestamp: new Date().toISOString()
            });
        }, {signal:lifecycle.signal});

        // 3. Hook console.error and console.warn
        for (const method of ['error', 'warn'] as const) {
            const original = output[method];
            const capture = (...args: unknown[]) => {
                try {
                    const message = args.map(value => typeof value === 'object' ? JSON.stringify(value) : String(value)).join(' ');
                    this.recordConsoleLog(method.toUpperCase(), message);
                } catch { /* Les objets cycliques restent visibles dans la console. */ }
                original.apply(output, args);
            };
            output[method] = capture;
            undo.push(() => {if (output[method] === capture) output[method] = original;});
        }

        this.dispose = () => {
            lifecycle.abort();
            undo.forEach(restore => restore());
            this.dispose = null;
        };
        window.addEventListener('pagehide',event => {if (!event.persisted) this.dispose?.();}, {signal:lifecycle.signal});

        // Record initial app startup breadcrumb
        this.recordBreadcrumb('SYSTEM', 'App initialized');
    },

    recordFrontendError(incident: FrontendIncident) {
        const errObj = {...incident};
        for (const field of ['message', 'detail', 'filename', 'endpoint', 'stack'] as const) {
            if (errObj[field]) errObj[field] = this.sanitize(errObj[field]);
        }
        this._frontendErrors.unshift(errObj);
        if (this._frontendErrors.length > this._maxItems) {
            this._frontendErrors.pop();
        }
    },

    recordBreadcrumb(category: string, message: string) {
        const item = {
            category,
            message: this.sanitize(message),
            timestamp: new Date().toLocaleTimeString()
        };
        this._breadcrumbs.unshift(item);
        if (this._breadcrumbs.length > this._maxItems) {
            this._breadcrumbs.pop();
        }
    },

    recordConsoleLog(level: string, rawMessage: string) {
        const item = {
            level,
            message: this.sanitize(rawMessage),
            timestamp: new Date().toLocaleTimeString()
        };
        this._consoleLogs.unshift(item);
        if (this._consoleLogs.length > this._maxItems) {
            this._consoleLogs.pop();
        }
    },

    recordApiError(endpoint: string, status: number, detail: unknown) {
        // Sans les paramètres : une recherche porte un libellé
        let path = endpoint;
        try { path = new URL(endpoint, window.location.href).pathname; } catch { /* adresse illisible */ }
        this.recordFrontendError({
            type: 'API_HTTP_ERROR',
            endpoint: path,
            status: status,
            detail: typeof detail === 'string' ? detail : JSON.stringify(detail),
            timestamp: new Date().toISOString()
        });
        this.recordBreadcrumb('API_FAIL', `HTTP ${status} on ${path}`);
    },

    sanitize: sanitizeReportText,

    async generateMarkdownReport(userNote = '', options: ReportNote = {}) {
        let backendDiag: Diagnostics = {};
        try {
            backendDiag = await API.get<Diagnostics>('/api/diagnostics/report');
        } catch (e) {
            // Les informations du navigateur restent disponibles hors ligne.
        }

        const sys = backendDiag?.system_info || {};
        const activeProfile = window.app?.activeProfileId || 'default';
        const currentView = window.app?.currentView || 'unknown';
        const screenSize = `${window.innerWidth}x${window.innerHeight} (DevicePixelRatio: ${window.devicePixelRatio || 1})`;
        const userAgent = navigator.userAgent;

        const nowUtc = new Date().toISOString().replace('T', ' ').substring(0, 19) + ' UTC';

        let md = `### 🐛 Sesterix - Diagnostic & Incident Report\n\n`;
        md += `**Generated at:** \`${nowUtc}\`  \n`;
        md += `**App Version:** \`v${sys.app_version || '1.0.84'}\`  \n`;
        md += `**Execution Mode:** \`${sys.execution_mode || 'Unknown'}\`  \n`;
        md += `**Operating System:** \`${sys.os_name || 'Unknown'} ${sys.os_release || ''} (${sys.architecture || ''})\`  \n`;
        md += `**Runtimes:** \`Python ${sys.python_version || 'N/A'}\` | \`SQLite ${sys.sqlite_version || 'N/A'}\` | \`Browser: ${userAgent}\`  \n`;
        md += `**UI Context:** Current View: \`${currentView}\` | Screen: \`${screenSize}\` | Active Profile: \`${activeProfile}\`  \n`;

        const feat = sys.features || {};
        md += `**Active Features:** Local AI (Ollama: \`${feat.ai_ollama ? 'Enabled' : 'Disabled'}\`) | Bank Sync (Woob: \`${feat.bank_sync_woob ? 'Active' : 'Inactive'}\`, Version: \`${feat.woob_version || 'N/A'}\`) | Org Mode: \`${feat.org_mode ? 'Enabled' : 'Disabled'}\`  \n`;
        md += `**Database Scale:** \`~${sys.database_size_mb || 0} MB\` | Accounts: \`${sys.account_count || 0}\` | Transactions Volume: \`${sys.transaction_volume || '0'}\`  \n\n`;

        if (userNote && userNote.trim()) {
            md += `#### 💬 User Description of the Issue\n`;
            md += `> ${cleanNote(userNote, options).replace(/\n/g, '\n> ')}\n\n`;
        }

        // Recent Frontend Errors
        if (this._frontendErrors.length > 0) {
            md += `#### 🚨 Last Frontend Exceptions (${this._frontendErrors.length})\n`;
            this._frontendErrors.slice(0, 5).forEach((err, idx) => {
                md += `**#${idx + 1} [${err.type}]** at \`${err.timestamp}\`\n`;
                md += `> \`${err.message || err.detail || 'No message'}\`\n`;
                if (err.filename) md += `> *Source:* \`${err.filename}:${err.lineno}:${err.colno}\`\n`;
                if (err.stack) {
                    md += `\`\`\`javascript\n${err.stack.trim()}\n\`\`\`\n`;
                }
            });
            md += `\n`;
        } else {
            md += `#### 🚨 Last Frontend Exceptions\n*None captured.*\n\n`;
        }

        // Recent Backend Exceptions
        const backExceptions = backendDiag?.recent_exceptions || [];
        if (backExceptions.length > 0) {
            md += `#### ⚙️ Last Backend Exceptions (${backExceptions.length})\n`;
            backExceptions.slice(0, 5).forEach((exc, idx) => {
                md += `**#${idx + 1} [${exc.type}]** at \`${exc.timestamp}\` (Context: \`${exc.context || 'None'}\`)\n`;
                md += `> \`${exc.message}\`\n`;
                if (exc.traceback) {
                    md += `\`\`\`python\n${exc.traceback.trim()}\n\`\`\`\n`;
                }
            });
            md += `\n`;
        }

        // Active Alerts & Incident Notifications
        const backAlerts = backendDiag?.recent_alerts || [];
        if (backAlerts.length > 0) {
            md += `#### 🔔 Active Alerts & Incident Notifications (${backAlerts.length})\n`;
            backAlerts.forEach((a, idx) => {
                const readStatus = a.is_read ? 'Read' : 'Unread';
                md += `**#${idx + 1} [${a.type}]** \`${a.title}\` (${a.created_at || 'Recent'} - ${readStatus})\n`;
                if (a.content) {
                    md += `> ${a.content}\n`;
                }
            });
            md += `\n`;
        }

        // Bank Connections & Sync Health
        const bankConns = backendDiag?.bank_connections || [];
        if (bankConns.length > 0) {
            md += `#### 🏦 Bank Sync Status & Connections (${bankConns.length})\n`;
            bankConns.forEach(c => {
                let statusBadge = '✅ Active';
                if (c.last_sync_status && c.last_sync_status.includes('error')) {
                    statusBadge = '⚠️ Sync Error';
                } else if (!c.is_active) {
                    statusBadge = '⏸️ Inactive';
                } else if (!c.last_sync_status) {
                    statusBadge = 'ℹ️ Never synced';
                }

                md += `- **${c.backend}**: ${statusBadge} | Status: \`${c.last_sync_status || 'idle'}\` | Last sync: \`${c.last_sync_at || 'Never'}\`\n`;
                if (c.last_error) {
                    md += `  > ⚠️ *Last Error:* \`${c.last_error}\`\n`;
                }
            });
            md += `\n`;
        }

        // User Action Breadcrumbs
        if (this._breadcrumbs.length > 0) {
            md += `#### 🐾 Recent User Action Breadcrumbs (Last ${this._breadcrumbs.length})\n\`\`\`\n`;
            this._breadcrumbs.slice().reverse().forEach(b => {
                md += `[${b.timestamp}] [${b.category}] ${b.message}\n`;
            });
            md += `\`\`\`\n\n`;
        }

        // Recent Backend Logs
        const backLogs = backendDiag?.recent_logs || [];
        if (backLogs.length > 0) {
            md += `#### 📜 Recent Backend Logs (Last ${backLogs.length})\n\`\`\`\n`;
            backLogs.slice(-15).forEach(l => {
                let msg = l.message || '';
                if (l.level && l.logger) {
                    const prefixPattern = new RegExp(`^\\[${l.level}\\]\\s*\\[${l.logger}\\]\\s*`, 'i');
                    msg = msg.replace(prefixPattern, '');
                }
                md += `[${l.timestamp}] [${l.level}] [${l.logger}] ${msg}\n`;
            });
            md += `\`\`\`\n\n`;
        }

        // Bank sync journal, kept apart so the rest of the app does not push it out
        const syncLogs = backendDiag?.bank_sync_logs || [];
        if (syncLogs.length > 0) {
            md += `#### 🏦 Last Bank Sync Journal (${syncLogs.length} lines)\n\`\`\`\n`;
            syncLogs.forEach(l => {
                md += `[${l.timestamp}] [${l.level}] [${l.logger}] ${l.message || ''}\n`;
            });
            md += `\`\`\`\n\n`;
        }

        md += `---\n*(Note: amounts, account numbers, quoted labels, addresses and local paths are masked automatically)*\n`;

        return md;
    },

    async copyReportToClipboard(userNote = '', options: ReportNote = {}) {
        try {
            const report = await this.generateMarkdownReport(userNote, options);
            await copyReportText(report);
            const successMsg = window.i18n?.t('diag_copied_toast') || '📋 Rapport copié dans le presse-papier ! Vous pouvez le coller dans une Issue GitHub.';
            if (typeof showToast === 'function') {
                showToast(successMsg, 'success', 5000);
            } else {
                alert(successMsg);
            }
            return true;
        } catch (e) {
            console.error('[Diagnostics] Échec de la copie du rapport :', e);
            if (typeof showToast === 'function') {
                showToast('Échec de la copie du rapport : ' + (e instanceof Error ? e.message : String(e)), 'error');
            }
            return false;
        }
    },

    async mailReport(userNote = '', options: ReportNote = {}) {
        try {
            const report = await this.generateMarkdownReport(userNote, options);
            const how = await composeReportMail(report, cleanNote(userNote, options));
            showToast(window.i18n.t('diag_mail_toast_' + how), 'info', 12000);
        } catch (e) {
            console.error('[Diagnostics] Échec de la préparation du mail :', e);
            showToast(window.i18n.t('diag_mail_failed'), 'error', 12000);
        }
    },

    async openGitHubIssue(userNote = '', options: ReportNote = {}) {
        try {
            const report = await this.generateMarkdownReport(userNote, options);
            const title = encodeURIComponent('[Bug Report] ' + (cleanNote(userNote, options).substring(0, 50) || 'Incident report'));
            // GitHub refuse une adresse trop longue : le rapport complet reste disponible par « Copier »
            const maxBody = 6000;
            const body = encodeURIComponent(report.length > maxBody ? report.slice(0, maxBody) + '\n\n*(Report truncated: use "Copy" for the full report)*\n' : report);
            const issueUrl = `https://github.com/Aschefr/Sesterix/issues/new?title=${title}&body=${body}`;
            window.open(issueUrl, '_blank', 'noopener,noreferrer');
        } catch (e) {
            console.error('[Diagnostics] Échec de l’ouverture du signalement GitHub :', e);
            window.open('https://github.com/Aschefr/Sesterix/issues/new', '_blank', 'noopener,noreferrer');
        }
    },

    async clearLogs() {
        this._frontendErrors = [];
        this._breadcrumbs = [];
        this._consoleLogs = [];
        try {
            await API.post('/api/diagnostics/clear');
        } catch (e) {}
        if (typeof showToast === 'function') {
            showToast(window.i18n?.t('diag_cleared_toast') || 'Historique des logs réinitialisé.', 'info');
        }
    }
};
