import {bankProgress} from './BankProgressDialogs';
import {publishBackgroundSync} from './BackgroundSyncButton';
import {showBankSyncCooldown} from './BankSecurityDialogs';
import {containerRoot} from '../containerRoot';
import {bankApproval} from './BankApproval';
import {controllerMethods} from '../controllerMethods';
import type {Connection} from './BankSyncScreen';
import {accountMapping} from '../accounts/accountMapping';
import {errorMessage, type VaultState} from './vault';
import type {bankDialogs} from './dialogs';
import {openEventStream} from '../common/eventStream';

interface Bank extends Connection {is_active: boolean}
interface Progress {total: number; done: number; current_elapsed?: number; current?: string; phase?: 'connect' | 'account' | 'classify' | 'approval'; account?: string}
interface SyncStatus {is_running?: boolean; interactive?: boolean; refining?: boolean; refined_count?: number; progress?: Progress}
interface Preview {accounts?: {connection_id?: number; transactions?: unknown[]}[]}
interface Cached {data: Preview; timestamp?: number}
interface SyncHost {
    connections: Bank[];
    _connectionsLoaded: boolean;
    _connectionsPromise: Promise<void> | null;
    activeConnId: number | null;
    activeSessionId: string | null;
    eventSource: EventSource | null;
    vaultStatus: VaultState;
    COOLDOWN_MS: number;
    refreshActiveViews(): Promise<void>;
    loadConnections(): Promise<void>;
    loadVaultStatus(): Promise<void>;
    getVaultToken(): string | null;
    clearVaultToken(): void;
    ensureModalsExist(): void;
    renderVaultStatusBar(): void;
    showToast(message: string, kind: string): void;
    promptMasterPassword: typeof bankDialogs.promptMasterPassword;
    getCachedPreview(id: number): Cached | null;
    saveCachedPreview(id: number, data: Preview): void;
    openMappingModal(id: number): Promise<void>;
    openReviewModal(id: number, data: Preview): Promise<void>;
}

function requiresApproval(connection: Bank) {
    return connection.last_sync_status === '2fa_required' || connection.last_error?.toLowerCase().includes('2fa');
}

export const syncController = controllerMethods<SyncHost>()({

    _syncState: 'idle' as 'idle' | 'syncing' | 'error' | 'success',
    _syncLabel: null as string | null,
    _syncPollingTimer: null as number | null,
    _syncFinishing: false,
    _labelsRefiningTimer: null as number | null,
    _labelsRefining: false,

    _syncProgressPct: 4,
    _approvalNotified: null as string | null,

    // Calcule le remplissage du bouton à partir de l'avancement réel renvoyé par /status :
    // connexions terminées + estimation douce (asymptotique) pour la connexion en cours.
    _updateSyncProgress(progress?: Progress) {
        if (!progress || !progress.total) return;
        const within = 0.9 * (1 - Math.exp(-(progress.current_elapsed || 0) / 10));
        const pct = ((progress.done + within) / progress.total) * 100;
        this._syncProgressPct = Math.max(this._syncProgressPct, Math.min(97, Math.max(4, pct)));
        publishBackgroundSync({progress:this._syncProgressPct});
        const label = this._syncPhaseLabel(progress);
        if (label && this._syncState === 'syncing' && label !== this._syncLabel) this.setButtonsState('syncing', label);
        // La banque a envoyé une demande sur le téléphone : le relevé l'attend, une seule fois par banque
        if (progress.phase === 'approval' && progress.current && this._approvalNotified !== progress.current) {
            this._approvalNotified = progress.current;
            const t = (k: string, fb: string) => (window.i18n && window.i18n.t(k)) || fb;
            this.showToast(t('bank_sync_approval_waiting', '{bank} : validez la demande sur votre application bancaire, le relevé reprend dès la validation.').replace('{bank}', progress.current), 'info');
        }
    },

    // « Crédit Agricole · Livret A… » : ce que le relevé est en train de faire
    _syncPhaseLabel(progress: Progress) {
        if (!progress.current) return null;
        const t = (k: string, fb: string) => (window.i18n && window.i18n.t(k)) || fb;
        const phase = {
            connect: t('bank_sync_phase_connect', 'connexion…'),
            account: progress.account ? `${progress.account}…` : null,
            classify: t('bank_sync_phase_classify', 'classement…'),
            approval: t('bank_sync_phase_approval', 'validation sur le téléphone…'),
        }[progress.phase!];
        return phase ? `${progress.current} · ${phase}` : progress.current;
    },

    setButtonsState(state: 'idle' | 'syncing' | 'error' | 'success', label: string | null = null) {
        if (state === 'syncing' && this._syncState !== 'syncing') { this._syncProgressPct = 4; this._approvalNotified = null; }
        this._syncState = state;
        this._syncLabel = label;
        this.applySyncButtonsState();
    },

    applySyncButtonsState() {
        publishBackgroundSync({phase:this._syncState, label:this._syncLabel, progress:this._syncProgressPct,
            refining:this._labelsRefining, available:this.connections?.some(connection => connection.is_active) ?? false});
    },

    updateSyncButtonsVisibility() {
        publishBackgroundSync({available:this.connections?.some(connection => connection.is_active) ?? false});
    },

    async ensureSyncButtonsVisibility(force = false) {
        if (this._connectionsPromise) {
            await this._connectionsPromise;
            this.updateSyncButtonsVisibility();
            return;
        }
        if (!this._connectionsLoaded || force) {
            this._connectionsPromise = (async () => {
                try {
                    const conns = await API.get<Bank[]>('/api/bank-sync/connections', { silent: true });
                    this.connections = Array.isArray(conns) ? conns : [];
                    this._connectionsLoaded = true;
                } catch (_) {
                    this.connections = [];
                } finally {
                    this._connectionsPromise = null;
                }
            })();
            await this._connectionsPromise;
        }
        this.updateSyncButtonsVisibility();
    },

    async checkBackgroundSyncStatus() {
        try {
            const statusRes = await API.get<SyncStatus>('/api/bank-sync/status', { silent: true });
            // Un relevé qui a sa propre fenêtre (code de la banque) s'affiche et se termine dans celle-ci
            const isRunning = Boolean(statusRes && statusRes.is_running && !statusRes.interactive);

            if (isRunning) {
                // Dans cet ordre : setButtonsState repart de 4 %, l'avancement réel (après un F5) passe ensuite
                if (this._syncState !== 'syncing') {
                    this.setButtonsState('syncing');
                    this._startSyncPollingTracker();
                }
                this._updateSyncProgress(statusRes.progress);
            } else if (this._syncState === 'syncing' && !this._syncFinishing) {
                await this._onSyncFinished();
            } else if (statusRes && statusRes.refining) {
                this._watchLabelRefinement();
            }
        } catch (_) {}
    },

    // L'IA complète les libellés après le relevé : le bouton le dit, puis la page reprend les opérations complétées
    _watchLabelRefinement() {
        if (this._labelsRefiningTimer) return;
        const t = (k: string, fb: string) => (window.i18n && window.i18n.t(k)) || fb;
        const poll = async () => {
            let statusRes = null;
            try {
                statusRes = await API.get<SyncStatus>('/api/bank-sync/status', { silent: true });
            } catch (_) {
                this._labelsRefiningTimer = window.setTimeout(poll, 4000);
                return;
            }
            if (statusRes && statusRes.refining) {
                if (!this._labelsRefining) {
                    this._labelsRefining = true;
                    this.applySyncButtonsState();
                }
                this._labelsRefiningTimer = window.setTimeout(poll, 2500);
                return;
            }
            this._labelsRefiningTimer = null;
            const wasRefining = this._labelsRefining;
            this._labelsRefining = false;
            this.applySyncButtonsState();
            const count = (statusRes && statusRes.refined_count) || 0;
            if (wasRefining && count > 0) {
                this.showToast((count > 1 ? t('bank_sync_refined_many', "{n} opérations complétées par l'IA") : t('bank_sync_refined_one', "1 opération complétée par l'IA")).replace('{n}', String(count)), 'success');
                try {
                    await this.refreshActiveViews();
                } catch (_) {}
            }
        };
        this._labelsRefiningTimer = window.setTimeout(poll, 400);
    },

    // La barre va au bout pendant que les vues et les notifications se mettent à jour ; le bouton ne
    // passe à « terminé » qu'une fois les nouvelles données affichées. Un échec partiel reste un succès,
    // nommé comme tel : une banque mal configurée ne doit pas faire passer tout le relevé pour une erreur.
    async _onSyncFinished() {
        this._syncFinishing = true;
        this._stopSyncPollingTracker();
        const t = (k: string, fb: string) => (window.i18n && window.i18n.t(k)) || fb;
        this._syncProgressPct = 100;
        this.setButtonsState('syncing', t('bank_sync_progress_processing', 'Mise à jour des données…'));
        const shownAt = Date.now();

        let conn2FA = null, active = 0, failed = 0;
        try {
            const connsRes = await API.get<Bank[]>('/api/bank-sync/connections', { silent: true });
            if (Array.isArray(connsRes)) {
                this.connections = connsRes;
                const actives = connsRes.filter(c => c.is_active);
                active = actives.length;
                conn2FA = actives.find(requiresApproval);
                failed = actives.filter(c => c.last_sync_status === 'auto_error' || c.last_sync_status === 'error').length;
            }
        } catch (_) {}
        if (window.app && typeof window.app.setFastNotificationsPolling === 'function') {
            window.app.setFastNotificationsPolling(false);
        }

        try {
            await Promise.all([
                (window.app && typeof window.app.loadNotifications === 'function') ? window.app.loadNotifications(true) : Promise.resolve(),
                this.refreshActiveViews(),
                (this.connections && this.connections.length > 0) ? this.loadConnections() : Promise.resolve(),
            ]);
        } catch (_) {}
        window.dispatchEvent(new CustomEvent('bank_sync_completed'));
        window.dispatchEvent(new CustomEvent('autopilot_updated'));
        window.dispatchEvent(new CustomEvent('transactions_updated'));

        // Laisser à la barre le temps d'atteindre le bout avant de passer à l'état final
        const wait = 900 - (Date.now() - shownAt);
        if (wait > 0) await new Promise(r => setTimeout(r, wait));
        this._syncFinishing = false;

        if (conn2FA) {
            this.setButtonsState('idle');
            await this.promptAndSync(conn2FA.id);
            return;
        }
        const allFailed = failed > 0 && failed >= active;
        const state = allFailed ? 'error' : 'success';
        const label = !allFailed && failed > 0
            ? (failed > 1
                ? t('bank_sync_progress_done_partial_many', 'Relevé terminé · {n} banques en échec').replace('{n}', String(failed))
                : t('bank_sync_progress_done_partial_one', 'Relevé terminé · 1 banque en échec'))
            : null;
        this.setButtonsState(state, label);
        setTimeout(() => { if (this._syncState === state) this.setButtonsState('idle'); }, 4500);
        this._watchLabelRefinement();
    },

    _startSyncPollingTracker() {
        if (this._syncPollingTimer) return;
        const poll = async () => {
            try {
                const statusRes = await API.get<SyncStatus>('/api/bank-sync/status', { silent: true });
                const isRunning = Boolean(statusRes && statusRes.is_running);
                if (isRunning) this._updateSyncProgress(statusRes.progress);
                if (!isRunning) {
                    if (!this._syncFinishing) await this._onSyncFinished();
                    return;
                }
            } catch (e) {
                console.warn('[BankSync] Erreur polling statut sync:', e);
            }
            this._syncPollingTimer = window.setTimeout(poll, 1200);
        };
        this._syncPollingTimer = window.setTimeout(poll, 1200);
    },

    _stopSyncPollingTracker() {
        if (this._syncPollingTimer) {
            clearTimeout(this._syncPollingTimer ?? undefined);
            this._syncPollingTimer = null;
        }
    },

    async triggerBackgroundSyncNow(): Promise<boolean> {
        this.ensureModalsExist();

        // 0. Vérification préalable absolue : existence de connexions bancaires actives
        try {
            if (!this.connections || this.connections.length === 0) {
                this.connections = await API.get<Bank[]>('/api/bank-sync/connections');
            }
        } catch (_) {}

        const activeConns = Array.isArray(this.connections) ? this.connections.filter(c => c.is_active) : [];
        if (activeConns.length === 0) {
            this.setButtonsState('idle');
            this.updateSyncButtonsVisibility();
            this.showToast(
                window.i18n ? window.i18n.t('bank_sync_no_connections') || 'Aucune connexion bancaire configurée pour ce profil.' : 'Aucune connexion bancaire configurée pour ce profil.',
                'warning'
            );
            return false;
        }

        // 1. Vérifier l'état temps réel du coffre auprès du serveur
        await this.loadVaultStatus();

        const token = this.getVaultToken();
        const isClientUnlocked = Boolean(this.vaultStatus && this.vaultStatus.is_unlocked && token);
        let pw = null;

        // Si ce navigateur n'est pas déverrouillé/autorisé (coffre verrouillé OU session active sur le serveur sans jeton local)
        if (!isClientUnlocked) {
            pw = await this.promptMasterPassword(
                window.i18n ? window.i18n.t('bank_sync_run_background_btn') || 'Relever en ligne' : 'Relever en ligne',
                window.i18n ? window.i18n.t('bank_sync_vault_prompt_msg') || 'Entrez votre mot de passe maître pour autoriser le relevé en tâche de fond :' : 'Entrez votre mot de passe maître pour autoriser le relevé en tâche de fond :',
                { forSync: true, forcePrompt: true, serverVault: true }
            );

            if (!pw) {
                this.setButtonsState('idle');
                return false;
            }
        }

        // Vérification préalable : si une connexion active est déjà en attente d'un 2FA smartphone
        const pending2FAConn = activeConns.find(requiresApproval);

        if (pending2FAConn) {
            this.setButtonsState('idle');
            await this.promptAndSync(pending2FAConn.id);
            return false;
        }

        // Lancer l'animation de progression sur le fond du bouton
        this.setButtonsState('syncing');

        const currentToken = this.getVaultToken();
        const payload: {force: boolean; trigger_source: string; vault_token?: string; master_password?: string} = {
            force: true,
            trigger_source: 'manual'
        };
        if (currentToken) payload.vault_token = currentToken;
        if (pw && pw !== "__USE_VAULT_TOKEN__") payload.master_password = pw;

        try {
            await API.post('/api/bank-sync/trigger-auto-sync', payload);
            this.showToast(window.i18n ? window.i18n.t('bank_sync_run_background_toast') || 'Relevé lancé en arrière-plan.' : 'Relevé lancé en arrière-plan.', 'success');

            if (window.app && typeof window.app.setFastNotificationsPolling === 'function') {
                window.app.setFastNotificationsPolling(true);
            }

            // Démarrer le suivi intelligent du relevé
            this._startSyncPollingTracker();
            return true;
        } catch (err) {
            console.error('[BankSync] Erreur trigger-auto-sync:', err);
            this._stopSyncPollingTracker();
            const is401 = (err instanceof Error && 'status' in err && err.status === 401) || errorMessage(err).toLowerCase().includes('verrouill');
            if (is401) {
                this.clearVaultToken();
                this.vaultStatus = { is_unlocked: false, server_unlocked: false, remaining_seconds: 0, remaining_days: 0 };
                this.renderVaultStatusBar();
                this.setButtonsState('idle');
                this.showToast(errorMessage(err) || (window.i18n ? window.i18n.t('bank_sync_toast_session_expired') : 'Session expirée. Veuillez ressaisir votre mot de passe maître.'), 'info');
                const retryPw = await this.promptMasterPassword(
                    window.i18n ? window.i18n.t('bank_sync_run_background_btn') : 'Relevé en arrière-plan',
                    window.i18n ? window.i18n.t('bank_sync_vault_prompt_msg') : 'Veuillez déverrouiller le coffre avec votre mot de passe maître :',
                    { forSync: true, forcePrompt: true, serverVault: true }
                );
                if (retryPw) {
                    return this.triggerBackgroundSyncNow();
                }
                return false;
            }
            this.setButtonsState('error', errorMessage(err));
            setTimeout(() => this.setButtonsState('idle'), 3500);
            this.showToast('Erreur : ' + (errorMessage(err)), 'error');
            return false;
        }
    },

    // ── GESTION DES OPÉRATIONS EN ATTENTE (PENDING / SAS) ────────────
    async openCachedPreviewDirectly(connId: number) {
        // Toujours interroger en priorité le sas unifié du serveur (/api/bank-sync/pending)
        try {
            const data = await API.get<Preview>('/api/bank-sync/pending');
            if (data && data.accounts && data.accounts.length > 0) {
                const connAccounts = data.accounts.filter(a => a.connection_id === connId);
                if (connAccounts.length > 0) {
                    const preview = {
                        connection_id: connId,
                        accounts: connAccounts
                    };
                    this.saveCachedPreview(connId, preview);
                    await this.openReviewModal(connId, preview);
                    return;
                }
            }
        } catch (_) {}

        const cached = this.getCachedPreview(connId);
        if (cached && cached.data) {
            await this.openReviewModal(connId, cached.data);
            return;
        }

        this.showToast('Aucun aperçu récent disponible pour cette connexion.', 'info');
    },

    async promptAndSync(connId: number) {
        this.ensureModalsExist();
        // Relevé déjà lancé ici : montrer où il en est, sans redemander un code à la banque
        if (this.eventSource) {
            bankProgress.current?.({visible:true});
            return;
        }
        // Un relevé en arrière-plan peut attendre la validation d'une demande déjà envoyée sur le téléphone :
        // en lancer un autre en enverrait une seconde. Il reprendra ici s'il échoue.
        const running = await API.get<SyncStatus>('/api/bank-sync/status', { silent: true }).catch(() => null);
        if (running?.is_running) {
            const t = (k: string, fb: string) => (window.i18n && window.i18n.t(k)) || fb;
            this.showToast(t('bank_sync_already_running', 'Un relevé est déjà en cours : validez la demande éventuelle sur votre application bancaire.'), 'info');
            await this.checkBackgroundSyncStatus();
            return;
        }
        this.activeConnId = connId;

        if (!this.connections || this.connections.length === 0) {
            try {
                this.connections = await API.get<Bank[]>('/api/bank-sync/connections');
            } catch (_) {}
        }
        const conn = Array.isArray(this.connections) ? this.connections.find(c => c.id === connId) : null;
        if (conn && !Object.keys(accountMapping(conn.account_mapping)).length) {
            // La première connexion n'a pas abouti : la banque n'a encore donné aucun compte, un relevé échouerait
            this.showToast(window.i18n.t('bank_sync_link_first'), 'info');
            await this.openMappingModal(connId);
            return;
        }
        const cached = this.getCachedPreview(connId);

        let lastTime = 0;
        if (cached && cached.timestamp) {
            lastTime = cached.timestamp;
        } else if (conn && conn.last_sync_at) {
            lastTime = new Date(conn.last_sync_at).getTime();
        }

        const elapsedMs = Date.now() - lastTime;
        const is2FA = conn && (requiresApproval(conn));

        // Si la dernière synchronisation a eu lieu il y a moins de 5 minutes (sauf si un 2FA est expressément requis) :
        if (!is2FA && lastTime > 0 && elapsedMs < this.COOLDOWN_MS) {
            this.showCooldownModal(connId, elapsedMs, cached);
            return;
        }

        // Sinon : déroulement normal
        await this._startFreshSync(connId);
    },

    showCooldownModal(connId: number, elapsedMs: number, cached: Cached | null) {
        const host = document.getElementById('bankSyncCooldownHost');
        if (!host) return;
        const close = () => containerRoot(host).render(null);
        showBankSyncCooldown(host, {
            elapsedSeconds: Math.max(0, Math.floor(elapsedMs / 1000)),
            remainingMinutes: Math.ceil((this.COOLDOWN_MS - elapsedMs) / 60_000),
            operationCount: cached?.data ? (cached.data.accounts || []).reduce((total, account) => total + (account.transactions?.length ?? 0), 0) : null,
            close,
            reopen: () => {
                close();
                if (cached?.data) void this.openReviewModal(connId, cached.data);
            },
            force: () => { close(); void this._startFreshSync(connId); },
            t: key => window.i18n.t(key),
        });
    },

    async _startFreshSync(connId: number) {
        let pw = null;
        const token = this.getVaultToken();
        if (token && this.vaultStatus?.is_unlocked) {
            pw = "__USE_VAULT_TOKEN__";
        } else {
            pw = await this.promptMasterPassword(
                window.i18n ? window.i18n.t('bank_sync_modal_title') : 'Synchronisation bancaire',
                window.i18n ? window.i18n.t('bank_sync_master_pw_modal_msg') : 'Entrez votre mot de passe maître pour synchroniser vos comptes :',
                { forSync: true, serverVault: true } // ce relevé part juste après : pas un second en même temps
            );
        }
        if (!pw) return;

        this.activeConnId = connId;
        this.startSyncStream(connId, pw !== "__USE_VAULT_TOKEN__" ? pw : null);
    },

    _streamGeneration: 0,
    _streamFinishTimer: undefined as number | undefined,

    async startSyncStream(connId: number, _masterPassword: string | null) {
        this.abortSync();
        const generation=this._streamGeneration;
        bankProgress.current?.({title:'Connexion à la banque en cours...',message:'Établissement du canal sécurisé...',percent:25,visible:true});
        const url = `/api/bank-sync/connections/${connId}/sync-stream?since_days=90`;
        let es:EventSource;
        try {
            const streamUrl=window.API ? await window.API.withSession(window.API.fullUrl(url)) : url;
            if (generation!==this._streamGeneration) return;
            es=openEventStream(streamUrl);
        } catch (error) {
            if (generation!==this._streamGeneration) return;
            bankProgress.current?.(null);
            this.showToast('Échec de la synchronisation : ' + errorMessage(error),'error');
            return;
        }
        this.eventSource = es;
        const active=()=>this.eventSource===es;
        const progressByStep=new Map([['auth',45],['2fa_checking',60],['sync_account',75]]);

        es.addEventListener('progress', (e) => {
            if (!active()) return;
            const data = JSON.parse(e.data);
            if (data.session_id) this.activeSessionId = data.session_id;
            const percent = progressByStep.get(data.step);
            // La lecture des comptes commence : la banque a accepté la validation, sa fenêtre laisse place à l'avancement
            const accepted = data.step === 'sync_account';
            if (accepted) this.hide2FA();
            bankProgress.current?.({message:data.message || 'Synchronisation...',...(percent ? {percent} : {}),...(accepted ? {visible:true} : {})});
        });

        es.addEventListener('2fa_required', (e) => {
            if (!active()) return;
            const data = JSON.parse(e.data);
            this.activeSessionId = data.session_id;
            this.show2FAModal(data.type, data.message);
        });

        // Auto-Pilote actif : le serveur a déjà tout rangé, il n'y a pas de revue à ouvrir
        es.addEventListener('statement_filed', () => {
            if (!active()) return;
            bankProgress.current?.({percent:100});
            es.close();
            this.eventSource = null;
            this.hide2FA();
            this._streamFinishTimer=window.setTimeout(() => {
                bankProgress.current?.(null);
                if (!this._syncFinishing) void this._onSyncFinished();
            }, 500);
        });

        es.addEventListener('preview_ready', (e) => {
            if (!active()) return;
            const previewData = JSON.parse(e.data);
            this.saveCachedPreview(connId, previewData);
            bankProgress.current?.({percent:100});
            es.close();
            this.eventSource = null;
            this.refreshActiveViews().then(() => {
                window.dispatchEvent(new CustomEvent('bank_sync_completed'));
            });
            this.hide2FA();
            this._streamFinishTimer=window.setTimeout(() => {
                bankProgress.current?.(null);
                this.openReviewModal(connId, previewData);
                this.loadConnections();
            }, 500);
        });

        es.addEventListener('done', (e) => {
            if (!active()) return;
            const data = JSON.parse(e.data);
            bankProgress.current?.({percent:100});
            es.close();
            this.eventSource = null;
            this.hide2FA();
            this._streamFinishTimer=window.setTimeout(() => {
                bankProgress.current?.(null);
                if (data.accounts) {
                    this.saveCachedPreview(connId, data);
                    this.openReviewModal(connId, data);
                    this.loadConnections();
                } else {
                    this.loadConnections();
                }
            }, 500);
        });

        es.addEventListener('error', (e) => {
            if (!active()) return;
            let msg = 'Erreur lors de la synchronisation.';
            try {
                if (e instanceof MessageEvent && e.data) {
                    const data = JSON.parse(e.data);
                    msg = data.message || msg;
                }
            } catch (_) {}
            es.close();
            this.eventSource = null;
            bankProgress.current?.(null);
            this.hide2FA();
            this.showToast('Échec de la synchronisation : ' + msg, 'error');
            this.loadConnections();
        });
    },

    // ── REVUE DES OPÉRATIONS (STYLE IMPORT CSV & IA CONDITIONNELLE) ──
    show2FAModal(type: string, message?: string) {
        bankProgress.current?.({visible:false});

        const sessionId = this.activeSessionId;
        bankApproval.current?.show({app:type === 'app_validation', message, t:key => window.i18n.t(key),
            submit:value => this.submit2FA(sessionId, value), cancel:() => this.cancel2FA()});
    },

    async submit2FA(sessionId: string | null, value: string | null) {
        if (!sessionId || sessionId !== this.activeSessionId) return false;
        try {
            await API.post('/api/bank-sync/2fa/respond', {
                session_id: sessionId,
                response_type: value === null ? 'app_validated' : 'otp_code',
                value
            });
            if (value !== null && sessionId === this.activeSessionId) {
                this.hide2FA();
                // Le relevé continue plusieurs minutes chez certaines banques : sa progression reprend l'écran
                if (this.eventSource) bankProgress.current?.({visible:true, message:window.i18n.t('bank_sync_code_sent')});
            }
            return true;
        } catch (err) {
            this.showToast('Erreur validation 2FA : ' + errorMessage(err), 'error');
            return false;
        }
    },

    hide2FA() {
        bankApproval.current?.hide();
    },

    // Fermer la page laisse finir un relevé dont le code est déjà donné ; « Annuler » l'arrête vraiment
    async cancel2FA() {
        const sessionId = this.activeSessionId;
        const stream = this.eventSource;
        this.eventSource = null; // plus rien à afficher de ce relevé ; le flux se ferme une fois l'annulation reçue
        this.hide2FA();
        this.abortSync();
        if (sessionId) {
            try {
                await API.post('/api/bank-sync/2fa/respond', {
                    session_id: sessionId,
                    response_type: 'cancel'
                });
            } catch (_) {}
        }
        stream?.close();
    },

    abortSync() {
        if (this.eventSource) {
            this.eventSource.close();
            this.eventSource = null;
        }
        this._streamGeneration++;
        clearTimeout(this._streamFinishTimer);
        this._streamFinishTimer=undefined;
        bankProgress.current?.(null);
    },

});
