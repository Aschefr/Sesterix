import {plainMessage} from '../common/plainMessage';
import type {RecurrenceEffects} from './recurrenceEffects';
import type {OccurrenceDetailsProps} from './OccurrenceDetails';
import {controllerMethods} from '../controllerMethods';
import type {Occurrence, Series} from './series';
type Draft = Pick<Occurrence, 'amount' | 'date_operation'>;
export interface DetailsHost {
    effects?: RecurrenceEffects;
    allTransactions: Occurrence[]; templates: Series[]; selectedYear: number; currentViewMode: string;
    expandedTemplateIds: Set<number>; drafts: Map<number, Draft>;
    saveStates: Map<number, 'saving' | 'saved'>;
    openEditModal(id:number):void; reopenTemplate(id:number):void; showCloseModal(id:number):void;
    deleteTemplate(id:number):void; showSegmentPopover(id:number,template:number,anchor:HTMLElement):void;
    toggleSkipInDetails(id:number,template:number):Promise<void>; toggleReconciliationInDetails(id:number,template:number):Promise<void>;
    confirmReconciliation(id:number,template:number):Promise<void> | void; openEditForTx(id:number):void;
    refreshScreen():void;
    loadData(): Promise<void>;
    getAutoSkipStatus(tx: Occurrence, template?: Series): {detailedTip: string; shortBadgeText: string} | null;
    lastPropagate?: {txId: number; templateId: number; oldDate: string; oldAmount: number} | null;
}
function annualOccurrences(host: DetailsHost, templateId: number) {
    return host.allTransactions.filter(tx => tx.recurrence_id == templateId &&
        Number(tx.date_operation.slice(0, 4)) === host.selectedYear);
}
// static/js/views/recurrences/recurrences_details.js — Tiroir de détails des opérations annuelles & propagation
export const seriesDetails = controllerMethods<DetailsHost>()({
    toggleRow(templateId: number) {
        if (this.expandedTemplateIds.has(templateId)) this.expandedTemplateIds.delete(templateId);
        else this.expandedTemplateIds.add(templateId);
        this.refreshScreen();
    },

    occurrenceDetails(templateId:number):OccurrenceDetailsProps {
        const template = this.templates.find(t => t.id === templateId);
        const transactions = annualOccurrences(this, templateId)
            .map(tx => ({...tx, ...this.drafts.get(tx.id)}))
            .sort((a,b) => a.date_operation.localeCompare(b.date_operation));
        return {
            id: templateId, transactions, closed: !!template?.is_closed, modified: new Set(this.drafts.keys()),
            saved: this.saveStates.get(templateId), last: this.lastPropagate, t: key => window.i18n.t(key),
            auto: tx => this.getAutoSkipStatus(tx, template), save: () => this.saveTemplateChanges(templateId),
            edit: () => this.openEditModal(templateId), remove: () => this.deleteTemplate(templateId),
            toggleClosed: () => template?.is_closed ? this.reopenTemplate(templateId) : this.showCloseModal(templateId),
            segment: (id,anchor) => this.showSegmentPopover(id, templateId, anchor),
            change: (id,patch) => {
                const original = this.allTransactions.find(tx => tx.id === id);
                if (!original) return;
                const draft = this.drafts.get(id) ?? {amount: original.amount, date_operation: original.date_operation.split('T')[0]};
                this.drafts.set(id, {...draft, ...patch});
                if (this.saveStates.get(templateId) === 'saved') this.saveStates.delete(templateId);
                this.refreshScreen();
            },
            propagate: id => this.propagate(id), undo: () => this.undoPropagate(templateId),
            restore: id => this.restoreForecastAmount(id),
            skip: id => this.toggleSkipInDetails(id, templateId), reconcile: id => this.toggleReconciliationInDetails(id, templateId),
            confirm: id => this.confirmReconciliation(id, templateId), openOperation: id => this.openEditForTx(id),
        };
    },
    async toggleSkipInDetails(txId: number, templateId: number) {
        try {
            await API.post(`/api/transactions/${txId}/toggle_skip`);
            window.app.refreshSidebar();
            await this.loadData();
        } catch (e) {
            console.error(e);
            showToast("Erreur lors de la modification", "error");
        }
    },

    async restoreForecastAmount(txId: number) {
        try {
            await API.post(`/api/recurrences/transactions/${txId}/restore-amount`);
            showToast(window.i18n.t('rec_toast_restored') || 'Montant prévu initial rétabli avec succès', 'success');
            await this.loadData();
        } catch (error) {
            console.error('Erreur lors du rétablissement du montant prévu:', error);
            showToast(error instanceof Error ? error.message : 'Erreur lors du rétablissement', 'error');
        }
    },
    
    async saveTemplateChanges(templateId: number) {
        const effects = this.effects;
        if (this.saveStates.get(templateId) === 'saving') return;
        const pending = annualOccurrences(this, templateId).flatMap(tx => {
            const draft = this.drafts.get(tx.id);
            return draft ? [{tx, draft}] : [];
        });
        if (!pending.length) return;
        this.saveStates.set(templateId, 'saving');
        this.refreshScreen();
        try {
            for (const {tx, draft} of pending) {
                await API.put(`/api/transactions/${tx.id}`, draft);
                Object.assign(tx, draft);
                if (this.drafts.get(tx.id) === draft) this.drafts.delete(tx.id);
            }
            window.app.refreshSidebar();
            await this.loadData();
            this.saveStates.set(templateId, 'saved');
            effects?.delay(() => {
                if (this.saveStates.get(templateId) === 'saved') {
                    this.saveStates.delete(templateId);
                    this.refreshScreen();
                }
            }, 4000);
        } catch (error) {
            this.saveStates.delete(templateId);
            console.error('Échec de la sauvegarde des échéances', error);
            showToast("Erreur lors de la sauvegarde", "error");
        }
        this.refreshScreen();
    },

    async propagate(txId: number) {
        const effects = this.effects;
        const originalTx = this.allTransactions.find(tx => tx.id === txId);
        const draft = this.drafts.get(txId);
        if (!originalTx || !draft?.date_operation || !Number.isFinite(draft.amount)) return;
        const {date_operation: dateVal, amount: amountVal} = draft;
        const templateId = originalTx.recurrence_id;
        
        try {
            await API.post(`/api/recurrences/${templateId}/propagate`, {
                transaction_id: txId,
                new_amount: amountVal,
                new_date: dateVal
            });
            window.app.refreshSidebar();
            
            if (this.drafts.get(txId) === draft) this.drafts.delete(txId);
            // Save state for undo using the TRULY original values before user modified them
            this.lastPropagate = {
                txId: txId,
                templateId: templateId,
                oldDate: originalTx.date_operation.split('T')[0],
                oldAmount: originalTx.amount
            };
            
            await this.loadData();
            
            // Les échéances reportées s'allument un instant dans la liste
            effects?.delay(() => {
                for (const t of this.allTransactions.filter(tx => tx.recurrence_id == templateId && tx.date_operation >= dateVal)) {
                    const row = document.querySelector<HTMLElement>(`[data-occurrence-id="${t.id}"]`);
                    if (!row) continue;
                    row.classList.add('highlight-flash');
                    effects?.delay(() => row.classList.remove('highlight-flash'), 3500);
                }
            }, 100);
            
        } catch (e) {
            console.error("Propagate error", e);
            await showInlineMessage(window.i18n.t('title_error'), window.i18n.t('msg_propagation_error'));
        }
    },
    
    async undoPropagate(templateId: number) {
        if (!this.lastPropagate || this.lastPropagate.templateId !== templateId) return;
        const p = this.lastPropagate;
        try {
            await API.post(`/api/recurrences/${templateId}/propagate`, {
                transaction_id: p.txId,
                new_amount: p.oldAmount,
                new_date: p.oldDate
            });
            this.lastPropagate = null;
            window.app.refreshSidebar();
            await this.loadData();
        } catch (e) {
            console.error("Undo error", e);
            await showInlineMessage(window.i18n.t('title_error'), window.i18n.t('msg_cancel_error'));
        }
    },

    async changeTemplateCategory(selectElement: HTMLSelectElement, templateId: number) {
        const val = selectElement.value;
        if (val === '__new__') {
            const title = window.i18n.t('wizard_prompt_new_category_title') || 'Name of the new fixed expense category:';
            const name = await showInlinePrompt(title);
            if (name && name.trim()) {
                try {
                    const newCat = await API.post<{name: string}>('/api/categories/', { name: name.trim(), type: 'expense_fixed' });
                    await API.patch(`/api/recurrences/${templateId}/category`, { category: newCat.name });
                    showToast(window.i18n.t('msg_category_added') || 'Category added');
                } catch (e) {
                    let isConflict = false;
                    let msg = e instanceof Error ? e.message : '';
                    try {
                        const parsed = JSON.parse(msg);
                        msg = parsed.detail || msg;
                    } catch(err) {}

                    if (msg.includes("already exists") || msg.includes("déjà")) {
                        isConflict = true;
                    }

                    if (isConflict) {
                        const suffix = window.i18n.t('cat_suffix_fixed') || ' (Fixes)';
                        const suggestedName = `${name.trim()}${suffix}`;
                        const suffixPromptMsg = window.i18n.tp('cat_conflict_suffix_prompt', { name: name.trim(), suggestedName: suggestedName });

                        if (await showInlineConfirm(window.i18n.t('cat_conflict_title') || "Conflit de catégorie", plainMessage(suffixPromptMsg))) {
                            try {
                                const newCat = await API.post<{name: string}>('/api/categories/', { name: suggestedName, type: 'expense_fixed' });
                                await API.patch(`/api/recurrences/${templateId}/category`, { category: newCat.name });
                                showToast(window.i18n.t('msg_category_added') || 'Category added');
                                await this.loadData();
                                return;
                            } catch(errSuffix) {
                                showToast(window.i18n.t('msg_category_create_error') || 'Category creation error', 'error');
                                return;
                            }
                        }

                        const confirmMsg = window.i18n.tp('cat_conflict_confirm', { name: name });
                        if (await showInlineConfirm(window.i18n.t('cat_conflict_title') || "Conflit de catégorie", plainMessage(confirmMsg))) {
                            try {
                                const newCat = await API.post<{name: string}>('/api/categories/?force_move=true', { name: name.trim(), type: 'expense_fixed' });
                                await API.patch(`/api/recurrences/${templateId}/category`, { category: newCat.name });
                                showToast(window.i18n.t('msg_category_added') || 'Category added');
                            } catch(err2) {
                                showToast(window.i18n.t('cat_move_error') || "Erreur lors du déplacement de la catégorie", "error");
                            }
                        }
                    } else {
                        console.error("Failed to create category", e);
                        showToast(window.i18n.t('msg_category_create_error') || 'Category creation error', 'error');
                    }
                }
            }
            await this.loadData();
        } else {
            try {
                await API.patch(`/api/recurrences/${templateId}/category`, { category: val || null });
                showToast(window.i18n.t('cat_updated') || "Catégorie mise à jour");
            } catch (e) {
                console.error(e);
                showToast(window.i18n.t('cat_update_error') || "Erreur lors de la mise à jour de la catégorie", "error");
            }
            await this.loadData();
        }
    },


});
