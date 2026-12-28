import {controllerMethods} from '../controllerMethods';
import {categoryPicker} from '../categories/categoryPicker';
import type {LedgerTransaction} from '../transactions/TransactionRow';
import {decisionTransactionId,notifyDecisionChanges,type Decision} from './feed';
import {overridePanel,type OverrideSession,type OverrideValues} from './OverridePanel';
import type {ReviewItem} from './ReviewQueue';
import {proposeSimilar} from './SimilarDialog';

interface Host {
    linkReviewItem(txId:number,forecastId:number):Promise<void>;
    _decisions:Decision[];
    _reviewQueue:ReviewItem[];
    refresh():Promise<void>;
}

type OverrideTarget = {mode:'review'|'decision'; id:number};
type Draft = Omit<OverrideSession,'aiEnabled'|'classify'|'submit'>;

async function loadCategories() {
    const app = window.app;
    if (!app || app.categoriesList?.length) return;
    try {
        app.categoriesList = await API.get('/api/categories/') || [];
    } catch {
        app.categoriesList ??= [];
    }
}

function translate(key:string, fallback:string) {
    return window.i18n?.t(key) || fallback;
}

async function saveOverride(host:Host, target:OverrideTarget, values:OverrideValues) {
    const {description,category,amount,forecastId} = values;
    const review = target.mode === 'review';
    let result;
    try {
        result = await API.post<{propagated:number;message?:string}>(
            review ? `/api/autopilot/review/${target.id}/update` : `/api/autopilot/decisions/${target.id}/override`,
            review ? {description,category,amount,target_forecast_id:forecastId}
                : {new_description:description,new_category:category,new_amount:amount}
        );
    } catch {
        showToast(review
            ? translate('autopilot_toast_update_error',"Erreur lors de la mise à jour de l'opération")
            : translate('autopilot_toast_override_error','Erreur lors de la modification'),'error');
        return false;
    }

    const propagation = () => {
        const count = result?.propagated ?? 0;
        if (count > 0) showToast(window.i18n?.tp?.('autopilot_review_propagated',{count}) ??
            `${count} opération(s) à vérifier ajustée(s) d'après votre correction`,'info');
    };
    if (review) propagation();
    showToast(result?.message || (review
        ? translate('autopilot_review_updated','Opération corrigée avec succès')
        : translate('autopilot_override_success','Opération mise à jour')),'success');
    if (!review) propagation();

    try {
        await host.refresh();
        window.app?.updateAutopilotBadge?.();
    } catch (error) {
        console.warn('[AutopilotView] Actualisation après correction impossible :',error);
    } finally {
        notifyDecisionChanges();
    }
    if (!forecastId) void proposeSimilar(review ? target.id
        : decisionTransactionId(host._decisions?.find(decision => decision.id === target.id)));
    return true;
}

let opening = 0;
function beginOpening() {
    const panel = overridePanel.current;
    const request = ++opening;
    return () => request === opening && overridePanel.current === panel;
}

async function presentOverride(host:Host, target:OverrideTarget, draft:Draft, isCurrent = beginOpening()) {
    if (!isCurrent() || !overridePanel.current) return;
    await loadCategories();
    if (!isCurrent()) return;

    const categoryType = categoryPicker._findCategory(draft.category)?.type;
    const isDebit = categoryType === 'income' ? false
        : categoryType === 'expense_var' || categoryType === 'expense_fixed' ? true : draft.isDebit;
    const config = window.app?.config?.enable_ai;
    overridePanel.current?.open({
        ...draft, isDebit, aiEnabled:config === 'true' || config === true,
        classify:(raw_label,amount) => API.post<{category?:string;source?:string}>('/api/smart-labels/simulate', {
            raw_label, amount, use_ai_fallback:true, tx_type:isDebit ? 'expense_var' : 'income',
        }),
        submit:values => saveOverride(host,target,values),
    });
}

export const pilotOverrides = controllerMethods<Host>()({
    async editDecision(decisionId:number) {
        const isCurrent = beginOpening();
        const d = (this._decisions || []).find(x => x.id === decisionId);
        const txId = decisionTransactionId(d);
        if (txId && window.FormView) {
            try {
                const tx = await API.get<LedgerTransaction>(`/api/transactions/${txId}`);
                if (tx && isCurrent()) {
                    await window.FormView.openEdit(tx, {
                        autopilotContext: {
                            decisionId: decisionId,
                            batchId: d?.batch_id,
                            label: d?.label,
                            category: d?.category
                        }
                    });
                    return;
                }
            } catch (e) {
                console.warn('[AutopilotView] Erreur chargement transaction unifiée:', e);
            }
        }

        // Fallback historique si transaction introuvable
        const label = d?.label || '';
        const category = d?.category || '';
        const amount = Number(d?.amount) || 0;
        if (isCurrent()) await this.openOverrideModal(decisionId, label, category, amount);
    },

    async openOverrideModal(decisionId:number,label:string,category:string,amount:number) {
        await presentOverride(this,{mode:'decision',id:decisionId},{
            mode:'decision', description:label || '', category:category || '', amount, isDebit:amount < 0,
            rawLabel:this._decisions?.find(x => x.id === Number(decisionId))?.raw_label,
        });
    },

    async openReviewModal(txId:number,label?:string,category?:string,amount?:number) {
        const isCurrent = beginOpening();
        if (txId && window.FormView) {
            try {
                const tx = await API.get<LedgerTransaction>(`/api/transactions/${txId}`);
                if (tx && isCurrent()) {
                    await window.FormView.openEdit(tx, {
                        autopilotContext: {
                            txId: txId,
                            isReview: true,
                            label: label || tx.description,
                            category: category !== undefined ? category : tx.category
                        }
                    });
                    return;
                }
            } catch (e) {
                console.warn('[AutopilotView] Erreur ouverture FormView pour revue:', e);
            }
        }

        if (!isCurrent()) return;
        if (!this._reviewQueue || this._reviewQueue.length === 0) {
            try {
                this._reviewQueue = await API.get<ReviewItem[]>('/api/autopilot/review-queue') || [];
            } catch (e) {
                // ignore
            }
        }
        let item = (this._reviewQueue || []).find(x => x.id === txId);
        if (!item && (!label || category === undefined || amount === undefined)) {
            try {
                const res = await API.get<LedgerTransaction>(`/api/transactions/${txId}`);
                if (res) {
                    item = {
                        id: res.id, date_operation:res.date_operation,
                        description: res.description,
                        category: res.category,
                        amount: res.amount,
                        type: res.type
                    };
                }
            } catch (e) {
                console.warn('[AutopilotView] Impossible de charger transaction:', e);
            }
        }

        const description = label || item?.description || '';
        const finalCategory = category ?? item?.category ?? '';
        const finalAmount = amount ?? item?.amount ?? 0;
        const isDebit = item?.type ? item.type !== 'income'
            : item?.amount !== undefined ? item.amount < 0 : amount ? amount < 0 : true;

        await presentOverride(this,{mode:'review',id:txId},{
            mode:'review', description, category:finalCategory, amount:finalAmount, isDebit,
            rawLabel:item?.raw_description, forecasts:item?.candidate_forecasts,
            link:id => this.linkReviewItem(txId,id),
        },isCurrent);
    },

    closeOverrideModal() {
        opening++;
        overridePanel.current?.close();
    },

    async classifyOverrideWithAI(_button?:HTMLButtonElement) {
        await overridePanel.current?.classify();
    },

    async submitOverride() {
        await overridePanel.current?.submit();
    },

    selectCandidateForecastForOverride(id:number,description:string,category?:string) {
        overridePanel.current?.selectForecast(id,description,category);
    },
});
