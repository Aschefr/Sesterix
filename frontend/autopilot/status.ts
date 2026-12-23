import {syncCountdown} from './SyncCountdown';
import {controllerMethods} from '../controllerMethods';
import {pilotPresentation} from './PilotStatusControls';
import {describePreset} from './presets';
import type {WidgetStatus} from '../overview/cockpitAutopilot';
import type {PilotMetrics} from './PerformanceCounters';

export interface Status extends WidgetStatus {
    is_syncing?:boolean;last_bank_sync_at?:string|null;last_execution?:string;
    subtoggles?:{key?:string;enabled?:boolean}[] | Record<string,boolean>;
}
interface Host {
    _pendingReviewTxId:number | null;
    openReviewModal(id:number):void; loadReviewQueue():Promise<void>;
    loadDecisions():Promise<void>;updateSummaryPills():void;
}

export {countdownLabel} from './countdown';

export const pilotStatus = controllerMethods<Host>()({
    _status:null as Status | null,
    _kpis:null as PilotMetrics | null,
    async init() {
        // Mark visited on load to clear notification badge (en arrière-plan sans bloquer le rendu)
        API.post<Status>('/api/autopilot/mark-visited', {}, { silent: true })
            .then(() => {
                if (window.app && typeof window.app.updateAutopilotBadge === 'function') {
                    window.app.updateAutopilotBadge();
                }
            })
            .catch(() => {});

        this.updateSummaryPills();

        // SWR : Rendu instantané si des données sont déjà en mémoire de session (0 ms)
        if (this._status) {
            this.renderStatus(this._status);
        }
        if (this._kpis) {
            this.renderKPIs(this._kpis);
        }

        await this.refresh();

        // If navigating to review a specific transaction
        if (this._pendingReviewTxId) {
            const txIdToOpen = this._pendingReviewTxId;
            this._pendingReviewTxId = null;
            if (window.app.currentView === 'autopilot') {
                window.app.mountedScreen?.revealReview?.();
                this.openReviewModal(txIdToOpen);
            }
        }

    },

    async refresh() {
        const tasks = [
            this.loadStatus(),
            this.loadKPIs(),
            this.loadReviewQueue(),
            this.loadDecisions()
        ];
        if (window.BankSyncView) {
            if (typeof window.BankSyncView.loadConnections === 'function') {
                tasks.push(window.BankSyncView.loadConnections().catch(() => {}));
            }
            if (typeof window.BankSyncView.loadVaultStatus === 'function') {
                tasks.push(window.BankSyncView.loadVaultStatus().catch(() => {}));
            }
            if (typeof window.BankSyncView.loadAutoSyncSettings === 'function') {
                tasks.push(window.BankSyncView.loadAutoSyncSettings().catch(() => {}));
            }
        }
        await Promise.all(tasks);
    },

    _statusRequest: 0,
    async loadStatus() {
        const request = ++this._statusRequest;
        try {
            const status = await API.get<Status>('/api/autopilot/status');
            if (request !== this._statusRequest) return;
            this._status = status;
            this.renderStatus(status);
        } catch (e) {
            console.warn('[AutopilotView] Erreur chargement statut:', e);
        }
    },

    _syncTrackingTimer: null as number | null,
    _isTrackingActiveSync: false,
    _lastKnownExecutionAt: null as string | null,
    _trackerStartedAt: 0,
    _sawSyncRunning: false,

    _startActiveSyncTracker() {
        if (this._syncTrackingTimer) return;
        this._isTrackingActiveSync = true;
        this._trackerStartedAt = Date.now();
        this._sawSyncRunning = false;

        // Assurer que le tracker global BankSyncView est aussi actif pour les boutons du header
        if (window.BankSyncView && typeof window.BankSyncView._startSyncPollingTracker === 'function') {
            window.BankSyncView._startSyncPollingTracker();
        }

        const poll = async () => {
            try {
                const [status, bankSyncStatus] = await Promise.all([
                    API.get<Status>('/api/autopilot/status', { silent: true }).catch(() => null),
                    API.get<{is_running:boolean}>('/api/bank-sync/status', { silent: true }).catch(() => null)
                ]);

                const prevLastExec = this._lastKnownExecutionAt;
                const newLastExec = status?.last_bank_sync_at || status?.last_execution_at;
                const isSyncing = Boolean(status?.is_syncing || (bankSyncStatus && bankSyncStatus.is_running));
                if (isSyncing) {
                    this._sawSyncRunning = true;
                }
                const elapsedMs = Date.now() - this._trackerStartedAt;

                // Le relevé est terminé dès qu'il n'est plus en cours (après une fenêtre d'initialisation de 1.5s, après l'avoir
                // vu tourner, ou si l'horodatage d'exécution a avancé). Cet horodatage avance aussi pendant le relevé.
                const execChanged = Boolean(newLastExec && prevLastExec && newLastExec !== prevLastExec);
                const syncDone = !isSyncing && (this._sawSyncRunning || elapsedMs >= 1500 || execChanged);

                if (syncDone) {
                    this._stopActiveSyncTracker();
                    this._status = status;
                    this._lastKnownExecutionAt = newLastExec ?? null;

                    // Masquer immédiatement le bandeau de synchronisation en cours
                    pilotPresentation.current?.setSyncing(false);

                    // Réarmer l'affichage du compte à rebours / statut
                    if (status) {
                        this.startNextExecCountdown(status);
                    }

                    // Actualiser immédiatement toutes les sections de la vue Auto-Pilote (Zero F5)
                    await this.refresh();

                    // Diffuser aux autres vues et composants
                    window.dispatchEvent(new CustomEvent('bank_sync_completed'));
                    window.dispatchEvent(new CustomEvent('autopilot_updated'));
                    window.dispatchEvent(new CustomEvent('transactions_updated'));

                    if (window.app && typeof window.app.updateAutopilotBadge === 'function') {
                        window.app.updateAutopilotBadge();
                    }
                    if (window.app && typeof window.app.loadNotifications === 'function') {
                        window.app.loadNotifications(true);
                    }
                    if (window.app && typeof window.app.refreshSidebar === 'function') {
                        window.app.refreshSidebar();
                    }
                    return;
                } else {
                    // Toujours en cours d'exécution : maintenir l'affichage live
                    this._status = status;
                    pilotPresentation.current?.setSyncing(true);
                    syncCountdown.current?.show({kind:'running'});
                }
            } catch (e) {
                console.warn('[AutopilotView] Erreur polling sync reactive:', e);
            }
            if (this._isTrackingActiveSync) {
                this._syncTrackingTimer = window.setTimeout(poll, 1500);
            }
        };

        this._syncTrackingTimer = window.setTimeout(poll, 1200);
    },

    _stopActiveSyncTracker() {
        this._isTrackingActiveSync = false;
        this._sawSyncRunning = false;
        if (this._syncTrackingTimer) {
            clearTimeout(this._syncTrackingTimer);
            this._syncTrackingTimer = null;
        }
    },

    async onCylonScannerClick(event?:Pick<Event,"stopPropagation">) {
        if (event) event.stopPropagation();
        if (this._status?.is_syncing) {
            showToast(window.i18n ? (window.i18n.t('autopilot_sync_in_progress') || 'Un relevé automatique est déjà en cours...') : 'Un relevé automatique est déjà en cours...', 'info');
            return;
        }
        try {
            // Le relevé ne s'affiche « en cours » qu'une fois accepté par le serveur : tant que ce navigateur
            // attend le mot de passe maître, rien n'est parti (un coffre ouvert ailleurs ne suffit pas).
            let launched = false;
            if (window.BankSyncView && typeof window.BankSyncView.triggerBackgroundSyncNow === 'function') {
                launched = !!(await window.BankSyncView.triggerBackgroundSyncNow());
            } else {
                await API.post('/api/bank-sync/trigger-auto-sync', { force: true, trigger_source: 'manual' });
                launched = true;
            }
            if (!launched) return;
            syncCountdown.current?.show({kind:'running'});
            pilotPresentation.current?.setSyncing(true);
            this._startActiveSyncTracker();
        } catch (e) {
            console.warn('[AutopilotView] Erreur déclenchement sync manuel:', e);
            this._stopActiveSyncTracker();
            pilotPresentation.current?.setSyncing(false);
        }
    },

    startNextExecCountdown(status:Status) {
        if (!syncCountdown.current) return;

        const isEnabled = !!status?.is_enabled;
        const isAutoSyncEnabled = !!status?.bank_auto_sync_enabled;
        const isVaultUnlocked = !!status?.vault_unlocked;
        const nextIso = status?.next_execution_at;
        const remSecFromStatus = status?.next_execution_countdown_seconds;
        this._lastKnownExecutionAt = status?.last_bank_sync_at || status?.last_execution_at || null;

        // Si l'Auto-Pilote est désactivé OU si le relevé bancaire périodique est désactivé : pas de widget Cylon
        if (!isEnabled || !isAutoSyncEnabled) {
            syncCountdown.current.show({kind:'hidden'});
            this._stopActiveSyncTracker();
            return;
        }

        if (!isVaultUnlocked) {
            this._stopActiveSyncTracker();
            syncCountdown.current.show({kind:'locked'});
            return;
        }

        // Si le relevé est actuellement en cours sur le serveur ou que le compte à rebours est à 0
        if (status?.is_syncing || (remSecFromStatus != null && remSecFromStatus <= 0)) {
            syncCountdown.current.show({kind:'running'});
            this._startActiveSyncTracker();
            return;
        }

        let targetEnd = null;
        if (nextIso) {
            const parsed = new Date(nextIso).getTime();
            if (!isNaN(parsed)) targetEnd = parsed;
        } else if (remSecFromStatus !== null && remSecFromStatus !== undefined) {
            targetEnd = Date.now() + remSecFromStatus * 1000;
        }

        if (!targetEnd) {
            syncCountdown.current.show({kind:'import'});
            return;
        }

        syncCountdown.current.schedule(targetEnd, () => {
            API.post('/api/bank-sync/trigger-auto-sync', {force:false, trigger_source:'scheduled'}).catch(() => {});
            this._startActiveSyncTracker();
        });
    },

    renderStatus(status:Status) {
        pilotPresentation.current?.setStatus(status);
        // Lancement du compte à rebours dynamique live
        this.startNextExecCountdown(status);

        if (window.BankSyncView && typeof window.BankSyncView.renderVaultStatusBar === 'function') {
            window.BankSyncView.renderVaultStatusBar();
        }

        this.renderSubtogglesInDrawer();
        this.updateSummaryPills();
    },

    async loadKPIs() {
        try {
            const kpis = await API.get<PilotMetrics>('/api/autopilot/kpis');
            this._kpis = kpis;
            this.renderKPIs(kpis);
        } catch (e) {
            console.warn('[AutopilotView] Erreur chargement KPIs:', e);
        }
    },

    renderKPIs(kpis:PilotMetrics) {
        window.app.mountedScreen?.updateCounters?.(kpis);
        this.updateSummaryPills();
    },

    async applyThresholdToExisting(val:number) {
        try {
            const res = await API.put<{applied_count:number}>('/api/autopilot/threshold', {
                threshold: val,
                apply_to_existing: true
            });
            const applied = res.applied_count || 0;
            showToast(window.i18n ? window.i18n.t('autopilot_toast_threshold_applied').replace('{val}', String(val)).replace('{applied}', String(applied)) : `Seuil fixé à ${val}%. ${applied} écriture(s) mise(s) à jour.`, 'success');
            await this.refresh();
            if (window.app && typeof window.app.updateAutopilotBadge === 'function') {
                window.app.updateAutopilotBadge();
            }
            window.dispatchEvent(new CustomEvent('autopilot_updated'));
            window.dispatchEvent(new CustomEvent('transactions_updated'));
        } catch (e) {
            showToast(window.i18n ? window.i18n.t('autopilot_toast_threshold_apply_error') : 'Erreur application seuil aux écritures', 'error');

        }
    },

    async saveThreshold(val:number|string) {
        try {
            const num = parseFloat(String(val));
            await API.put<{applied_count:number}>('/api/autopilot/threshold', { threshold: num });
            showToast(window.i18n ? window.i18n.t('autopilot_toast_threshold_saved').replace('{num}', String(num)) : `Seuil de tolérance fixé à ${num}%`, 'success');
            await this.loadStatus();
        } catch (e) {
            showToast(window.i18n ? window.i18n.t('autopilot_toast_threshold_error') : 'Erreur mise à jour seuil', 'error');
        }
    },

    openSettingsDrawer() {
        window.app.mountedScreen?.openSettings?.();
    },

    renderSubtogglesInDrawer() {
        window.app.mountedScreen?.updateAutomations?.(this._status);
    },

    async toggleSubtoggle(key:string, enabled:boolean) {
        try {
            const res = await API.post<Status>('/api/autopilot/subtoggle', { key, enabled });
            this._statusRequest++;
            this._status = res;
            pilotPresentation.current?.setStatus(res);
            this.renderSubtogglesInDrawer();
            this.updateSummaryPills();
            window.dispatchEvent(new CustomEvent('autopilot_updated'));
        } catch (e) {
            console.error('[AutopilotView] Erreur mise à jour subtoggle:', e);
            showToast(window.i18n ? window.i18n.t('autopilot_toast_subtoggle_error') : 'Erreur lors de la mise à jour de l\'automatisme', 'error');
            this.renderSubtogglesInDrawer();
        }
    },

    async applyPreset(presetName:string) {
        try {
            const res = await API.post<Status>('/api/autopilot/preset', { preset: presetName });
            this._statusRequest++;
            this._status = res;
            pilotPresentation.current?.setStatus(res);
            this.renderSubtogglesInDrawer();
            this.updateSummaryPills();
            const label = presetName === 'full'
                ? (window.i18n ? window.i18n.t('autopilot_preset_full') : 'Autonomie Totale (12)')
                : (window.i18n ? window.i18n.t('autopilot_preset_balanced') : 'Mode Équilibré (5)');
            showToast(
                window.i18n ? window.i18n.t('autopilot_toast_preset_applied').replace('{preset}', label) : `Profil d'autonomie '${label}' activé`,
                'success'
            );
            window.dispatchEvent(new CustomEvent('autopilot_updated'));
        } catch (e) {
            console.error('[AutopilotView] Erreur application profil:', e);
            showToast('Erreur lors de l\'application du profil d\'autonomie', 'error');
        }
    },

    // Activation : un message court et un reflet doré sur l'interrupteur
    announceEngaged() {
        const {label} = describePreset(this._status, key => window.i18n.t(key));
        showToast(window.i18n.tp('autopilot_toast_engaged', {mode: label}), 'success');
        pilotPresentation.current?.engage();
    },

    async toggleMasterSwitch(enabled:boolean) {
        try {
            const status = await API.post<Status>('/api/autopilot/toggle', { enabled });
            this._statusRequest++;
            this._status = status;
            this.renderStatus(status);
            if (enabled) {
                this.announceEngaged();
            } else {
                showToast(window.i18n ? window.i18n.t('autopilot_toast_manual_mode') : 'Mode Manuel repris — Auto-Pilote en veille', 'info');
            }
            window.dispatchEvent(new CustomEvent('autopilot_updated'));
        } catch (e) {
            showToast(window.i18n ? window.i18n.t('autopilot_toast_toggle_error') : 'Erreur lors du basculement Auto-Pilote', 'error');
            await this.loadStatus();
        }
    },

});
