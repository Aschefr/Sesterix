import {controllerMethods} from '../controllerMethods';
import type {AutomationStatus} from './AutomationSettings';
import {pilotPresentation} from './PilotStatusControls';
import {decisionBatches} from './BatchCard';
import {decisionRow} from './decisionRowModel';
import {activeFeedQuery,decisionParams,type DecisionFeedProps} from './DecisionFeed';
import type {RestorePoint} from './RestoreOptions';
import type {ReviewItem} from './ReviewQueue';
import {restorePrompt} from './RestoreOptions';

export type Decision = Parameters<typeof decisionRow>[0] & {
    entity_id?:number;batch_id?:string;
    details?:{created_tx_id?:number;matched_db_id?:number;bank_tx?:{matched_db_id?:number};
        budget_id?:number;target_budget_id?:number;budget_name?:string;target_budget_name?:string;template_id?:number};
};
export function decisionTransactionId(decision?: Decision) {
    return decision?.entity_id || decision?.details?.created_tx_id || decision?.details?.matched_db_id ||
        decision?.details?.bank_tx?.matched_db_id;
}
interface MutationResult {
    message?:string;sent_to_review?:boolean;line_to_review?:{description?:string;income?:boolean;amount:number};
}
interface Host {
    _status:AutomationStatus|null;
    editDecision(id:number):void;closeOverrideModal():void;refresh():Promise<void>;
}
export function notifyDecisionChanges() {
    window.dispatchEvent(new CustomEvent('autopilot_updated'));
    window.dispatchEvent(new CustomEvent('transactions_updated'));
}
export const pilotFeed = controllerMethods<Host>()({
    _reviewQueue:[] as ReviewItem[],
    _restorePoints:[] as RestorePoint[],
    _decisions: [] as Decision[],
    _totalDecisions: null as number | null,
    _batches: null as DecisionFeedProps['batches'],
    _lastDecisionQuery: { page: 0, filter: '', showUndone: true },
    _pageSize: 25,
    _feedRequest: 0,
    _reviewRequest: 0,

    async loadReviewQueue() {
        const screen = window.app.mountedScreen;
        if (!screen?.updateReview) return;

        const request = ++this._reviewRequest;
        try {
            const res = await API.get<ReviewItem[] | {items:ReviewItem[]}>('/api/autopilot/review-queue');
            if (screen !== window.app.mountedScreen || request !== this._reviewRequest) return;
            this._reviewQueue = Array.isArray(res) ? res : (res && res.items ? res.items : []);
            screen.updateReview(this._reviewQueue);
            pilotPresentation.current?.retryReview(this._reviewQueue.some(item => item.ai_pending)
                ? () => this.loadReviewQueue() : null);
            this.updateSummaryPills();
        } catch (e) {
            console.warn('[AutopilotView] Erreur chargement file de revue:', e);
            if (screen === window.app.mountedScreen && request === this._reviewRequest) screen.updateReview([], true);
        }
    },

    async validateReviewItem(txId:number) {
        try {
            await API.post<MutationResult>(`/api/autopilot/review/${txId}/validate?force_keep_current=true`, {});
            showToast(window.i18n ? (window.i18n.t('autopilot_review_validated') || 'Opération confirmée avec succès') : 'Opération confirmée avec succès', 'success');
            await this.refresh();
            if (window.app && typeof window.app.updateAutopilotBadge === 'function') {
                window.app.updateAutopilotBadge();
            }
            notifyDecisionChanges();
        } catch (e) {
            showToast(window.i18n ? window.i18n.t('autopilot_toast_validate_error') : 'Erreur lors de la validation', 'error');
        }
    },

    // « Tout valider » : les opérations retenues par la revue sont confirmées une à une, puis un seul rafraîchissement
    async validateReviewItems(txIds:number[]) {
        if (!txIds.length) return;
        const t = (key:string, fallback:string) => window.i18n?.t(key) || fallback;
        const ask = t('autopilot_review_validate_all_confirm', 'Valider {n} opérations avec la catégorie proposée ?').replace('{n}', String(txIds.length));
        if (!window.confirm(ask)) return;
        let done = 0;
        for (const id of txIds) {
            try {
                await API.post<MutationResult>(`/api/autopilot/review/${id}/validate?force_keep_current=true`, {});
                done++;
            } catch { /* les autres continuent ; le compte final le signale */ }
        }
        if (done === txIds.length) showToast(t('autopilot_review_validate_all_done', '{n} opérations validées').replace('{n}', String(done)), 'success');
        else showToast(t('autopilot_review_validate_all_partial', '{done} opérations validées sur {n}').replace('{done}', String(done)).replace('{n}', String(txIds.length)), done ? 'warning' : 'error');
        await this.refresh();
        if (window.app && typeof window.app.updateAutopilotBadge === 'function') window.app.updateAutopilotBadge();
        notifyDecisionChanges();
    },

    async linkReviewItem(txId:number, targetForecastId:number) {
        try {
            const res = await API.post<MutationResult>(`/api/autopilot/review/${txId}/link`, {
                target_forecast_id: targetForecastId
            });
            this.closeOverrideModal();
            showToast(res.message || (window.i18n ? window.i18n.t('autopilot_toast_link_success') : 'Opération liée à la prévision avec succès'), 'success');
            await this.refresh();
            if (window.app && typeof window.app.updateAutopilotBadge === 'function') {
                window.app.updateAutopilotBadge();
            }
            notifyDecisionChanges();
        } catch (e) {
            showToast(window.i18n ? window.i18n.t('autopilot_toast_link_error') : 'Erreur lors de la liaison avec la prévision', 'error');
        }
    },

    async loadDecisions(next?:DecisionFeedProps["query"]) {
        const query = next ?? activeFeedQuery.current ?? this._lastDecisionQuery;
        const screen = window.app.mountedScreen;
        if (!screen?.updateFeed) return;

        const request = ++this._feedRequest;
        try {
            const params = decisionParams(query, this._pageSize);
            const [res, points] = await Promise.all([
                API.get<{items:Decision[];total:number}>(`/api/autopilot/decisions?${params.toString()}`),
                API.get<RestorePoint[]>('/api/autopilot/restore-points').catch(() => [])
            ]);
            if (screen !== window.app.mountedScreen || request !== this._feedRequest) return;
            this._lastDecisionQuery = query;
            this._restorePoints = points || [];
            this._decisions = res.items || [];
            this._totalDecisions = res.total || 0;
            this._batches = decisionBatches(this._decisions, this._restorePoints,
                item => decisionRow(item, window.i18n.currentLang, key => window.i18n.t(key), formatCurrency));
            this.updateFeedControls();
        } catch (e) {
            if (screen !== window.app.mountedScreen || request !== this._feedRequest) return;
            this._batches = 'failed';
            this.updateFeedControls();
        }
    },

    inspectDecisionEntity(decisionId:number) {
        const d = this._decisions.find(x => x.id === decisionId);
        if (!d) return;

        const snap = d.details || {};
        const entityType = d.entity_type;
        const decisionType = d.decision_type;

        if (entityType === 'transaction' || decisionType === 'reconciliation' || decisionType === 'new_entry' || decisionType === 'transfer_link') {
            const txId = decisionTransactionId(d);
            if (!txId) {
                showToast(window.i18n.t('autopilot_inspect_tx_not_found') || 'Identifiant de transaction introuvable.', 'warning');
                return;
            }
            if (window.AllOperationsView) window.AllOperationsView._pendingHighlightTxId = txId;
            if (window.TimelineView) window.TimelineView._pendingHighlightTxId = txId;
            if (window.OverviewView) window.OverviewView._pendingHighlightTxId = txId;
            if (window.app && typeof window.app.loadView === 'function') {
                window.app.loadView('all_operations');
            }
        } else if (entityType === 'budget' || (decisionType && decisionType.startsWith('budget_'))) {
            const budgetId = d.entity_id || snap.budget_id || snap.target_budget_id;
            const budgetName = snap.budget_name || snap.target_budget_name || d.label;
            if (window.BudgetsView) {
                window.BudgetsView._pendingHighlightId = budgetId;
                window.BudgetsView._pendingHighlightName = budgetName;
            }
            if (window.app && typeof window.app.loadView === 'function') {
                window.app.loadView('budgets');
            }
        } else if (entityType === 'recurrence' || entityType === 'recurrence_template' || (decisionType && decisionType.startsWith('recurrence_'))) {
            const templateId = d.entity_id || snap.template_id;
            if (window.RecurrenceView) {
                window.RecurrenceView._pendingHighlightTemplateId = templateId;
            }
            if (window.app && typeof window.app.loadView === 'function') {
                window.app.loadView('recurrences');
            }
        } else {
            showToast(window.i18n.t('autopilot_inspect_unknown') || 'Type d\'élément non navigable directement.', 'info');
        }
    },

    feedProps():DecisionFeedProps {
        return {
            query: this._lastDecisionQuery, pageSize: this._pageSize, total: this._totalDecisions,
            batches: this._batches, lang: window.i18n.currentLang, t: key => window.i18n.t(key),
            restore: id => this.openRestoreDialog(id),
            rollback: (id, button) => this.rollbackCycle(id, button),
            runDecision: (command, id) => this[command](id),
            openTransaction: id => {
                if (window.AllOperationsView) window.AllOperationsView._pendingHighlightTxId = id;
                window.app.loadView('all_operations');
            },
            change: query => {void this.loadDecisions(query);},
        };
    },

    updateFeedControls() {
        window.app.mountedScreen?.updateFeed?.(this.feedProps());
    },

    async rollbackDecision(decisionId:number) {
        const title = window.i18n ? window.i18n.t('title_confirmation') : 'Confirmation';
        const msg = window.i18n ? window.i18n.t('autopilot_confirm_rollback_decision') : 'Confirmer l\'annulation de cette décision ?';
        if (await showInlineConfirm(title, msg)) {
            try {
                const res = await API.post<MutationResult>(`/api/autopilot/decisions/${decisionId}/rollback`, {});
                // Une opération acceptée revient dans « Opérations à vérifier » pour y être corrigée ; une liaison
                // défaite y envoie la ligne de la banque qu'elle libère
                const line = res.line_to_review;
                const doneMsg = line
                    ? window.i18n.t('autopilot_toast_line_to_review')
                        .replace('{desc}', line.description || '').replace('{amount}', formatCurrency(line.income ? line.amount : -line.amount))
                    : res.sent_to_review
                        ? window.i18n.t('autopilot_toast_sent_to_review')
                        : (res.message || (window.i18n ? window.i18n.t('autopilot_toast_decision_undone') : 'Décision annulée'));
                showToast(doneMsg, 'success', line ? 6000 : undefined);
                await this.refresh();
                notifyDecisionChanges();
            } catch (e) {
                showToast(window.i18n ? window.i18n.t('autopilot_toast_rollback_error') : 'Échec de l\'annulation', 'error');
            }
        }
    },

    async unlinkManualForecast(decisionId:number) {
        const title = window.i18n ? window.i18n.t('title_confirmation') : 'Confirmation';
        const msg = window.i18n ? (window.i18n.t('autopilot_confirm_unlink_forecast') || 'Délier cette opération et rétablir l\'écriture d\'origine ?') : 'Délier cette opération et rétablir l\'écriture d\'origine ?';
        if (await showInlineConfirm(title, msg)) {
            try {
                const res = await API.post<MutationResult>(`/api/autopilot/decisions/${decisionId}/unlink-forecast`, {});
                showToast(res.message || (window.i18n ? window.i18n.t('autopilot_toast_decision_undone') : 'Opération déliée et écriture d\'origine rétablie'), 'success');
                await this.refresh();
                notifyDecisionChanges();
            } catch (e) {
                showToast(window.i18n ? window.i18n.t('autopilot_toast_rollback_error') : 'Échec du déliement de l\'opération', 'error');
            }
        }
    },

    async unpointDecision(decisionId:number) {
        const title = window.i18n ? window.i18n.t('title_confirmation') : 'Confirmation';
        const msg = window.i18n ? window.i18n.t('autopilot_confirm_unpoint') : 'Dépointer cette transaction et rétablir la prévision ?';
        if (await showInlineConfirm(title, msg)) {
            try {
                const res = await API.post<MutationResult>(`/api/autopilot/decisions/${decisionId}/unpoint`, {});
                showToast(res.message || (window.i18n ? window.i18n.t('autopilot_toast_unpoint_success') : 'Transaction dépointée'), 'success');
                await this.refresh();
                notifyDecisionChanges();
            } catch (e) {
                showToast(window.i18n ? window.i18n.t('autopilot_toast_unpoint_error') : 'Échec du dépointage', 'error');
            }
        }
    },

    async rollbackCycle(batchId:string, _btn?:HTMLButtonElement) {
        const title = window.i18n ? window.i18n.t('title_confirmation') : 'Confirmation';
        const msg = window.i18n ? (window.i18n.t('autopilot_confirm_rollback_batch') || "Annuler l'intégralité du lot {batchId} et le renvoyer dans le Sas d'attente ?").replace('{batchId}', batchId.substring(0, 8)) : `Annuler l'intégralité du lot ${batchId.substring(0, 8)} et le renvoyer dans le Sas d'attente ?`;
        if (await showInlineConfirm(title, msg)) {
            try {
                const res = await API.post<MutationResult>(`/api/autopilot/rollback-cycle/${batchId}`, {});
                showToast(res.message || (window.i18n ? window.i18n.t('autopilot_toast_batch_rollback_success') : 'Lot annulé et renvoyé dans le Sas'), 'success');
                await this.refresh();
                notifyDecisionChanges();
            } catch (e) {
                showToast(window.i18n ? window.i18n.t('autopilot_toast_batch_rollback_error') : 'Échec du rollback de lot', 'error');
            }
        }
    },

    async openRestoreDialog(preselectId:string | null = null) {
        const screenAtOpen = window.app.mountedScreen;
        let points = this._restorePoints;
        try {
            points = await API.get<RestorePoint[]>('/api/autopilot/restore-points');
            this._restorePoints = points;
        } catch (e) { /* liste déjà chargée */ }
        if (window.app.mountedScreen !== screenAtOpen) return;
        const title = window.i18n.t('autopilot_restore_title');
        if (!points || points.length === 0) {
            await showInlineMessage(title, window.i18n.t('autopilot_restore_none'));
            return;
        }
        const choice = await restorePrompt.current?.choose({
            points, selected: {pointId: preselectId || points[0].id, replay: true}, title,
            t: key => window.i18n.t(key), tp: (key, params) => window.i18n.tp(key, params),
        });
        if (!choice || window.app.mountedScreen !== screenAtOpen) return;
        const { pointId, replay } = choice;
        try {
            const res = await API.post<{restored_at?:string;replayed?:{lines:number}}>(`/api/autopilot/restore-points/${encodeURIComponent(pointId)}/restore`, { replay });
            const when = res.restored_at ? new Date(res.restored_at).toLocaleString() : '';
            const msg = res.replayed
                ? window.i18n.tp('autopilot_restore_done_replay', { date: when, count: res.replayed.lines })
                : window.i18n.tp('autopilot_restore_done', { date: when });
            sessionStorage.setItem('omnibank_restore_notice', msg);
            window.location.reload();
        } catch (e) {
            showToast(window.i18n.t('autopilot_restore_error'), 'error');
        }
    },

    updateSummaryPills() {
        pilotPresentation.current?.setReviewCount((this._reviewQueue || []).length);
    },
});
