import {showSmartLabelAutomations} from './SmartLabelAutomations';
import type {Category} from '../categories/types';
import {errorMessage} from '../banking/vault';
/** Exception de l'utilisateur : tout le reste se lit dans les opérations déjà nommées. */
export interface LabelException {id:number; raw_pattern:string; clean_description?:string|null; is_ignored?:boolean; is_multi_category?:boolean}
export interface NamedOperation {id:number; date:string; description:string; category?:string|null; amount:number}
export interface Simulation {
    description?:string; raw_label?:string; source:string; category?:string|null; is_multi_category?:boolean; is_gateway?:boolean;
    confidence?:number; explanation?:string; mapping_id?:number|null; operations?:NamedOperation[];
}
const changed = () => window.dispatchEvent(new Event('smart-label-mappings-changed'));

export const smartLabels = {
    state: 'loading' as 'loading' | 'ready' | 'error',
    exceptions: [] as LabelException[],

    async init() {
        await this.loadCategories();
        await this.loadExceptions();
    },

    async loadCategories() {
        try {
            window.app.categoriesList = await API.get<Category[]>('/api/categories/');
        } catch (e) {
            console.warn('[SmartLabels] Erreur chargement catégories:', e);
        }
    },

    async loadExceptions() {
        try {
            const rules = await API.get<LabelException[]>('/api/smart-labels/mappings') || [];
            this.exceptions = rules.filter(rule => rule.is_ignored || rule.is_multi_category);
            this.state = 'ready';
        } catch (e) {
            this.state = 'error';
            console.warn('[SmartLabels] Erreur chargement des exceptions:', e);
        }
        changed();
    },

    async addException(mode: 'multi' | 'ignore', pattern: string, name: string) {
        try {
            await API.post('/api/smart-labels/mappings', {
                raw_pattern: pattern.trim(), clean_description: name.trim() || null,
                is_ignored: mode === 'ignore', is_multi_category: mode === 'multi',
            });
            await this.loadExceptions();
            showToast(window.i18n.t('label_exception_saved'), 'success');
            return true;
        } catch (e) {
            showToast(errorMessage(e), 'error');
            return false;
        }
    },

    async removeException(item: LabelException) {
        try {
            await API.delete(`/api/smart-labels/mappings/${item.id}`);
            await this.loadExceptions();
            showToast(window.i18n.t('label_exception_removed'), 'info', 4000, {action: {
                text: window.i18n.t('btn_undo'),
                callback: () => this.addException(item.is_ignored ? 'ignore' : 'multi', item.raw_pattern, item.clean_description ?? ''),
            }});
        } catch (e) {
            showToast(errorMessage(e), 'error');
        }
    },

    async runSandboxTest(raw: string) {
        try {
            return await API.post<Simulation>('/api/smart-labels/simulate', {raw_label:raw,use_ai_fallback:true});
        } catch (error) {
            console.error('[SmartLabels] Erreur test banc d’essai',error);
            showToast(errorMessage(error),'error');
        }
    },

    /** Oublie un nom gardé d'une ancienne version, qu'aucune opération ne porte. */
    async forgetOldName(id: number) {
        try {
            await API.delete(`/api/smart-labels/mappings/${id}`);
            showToast(window.i18n.t('label_old_name_forgotten'), 'success');
            return true;
        } catch (e) {
            showToast(errorMessage(e), 'error');
            return false;
        }
    },

    async openAutomationsModal() {

        let cfg: Record<string,unknown> = {};
        try {
            cfg = await API.get<Record<string,unknown>>('/api/config/');
        } catch (err) {
            console.error('[SmartLabels] Erreur chargement config automatismes:', err);
            cfg = window.app?.config || {};
        }

        showSmartLabelAutomations({
            cfg,
            save: (create, assign) => this.saveAutomationsConfig(create, assign),
        });
    },

    async saveAutomationsConfig(create: boolean, assign: boolean) {
        const payload = {
            auto_create_missing_categories: String(create),
            auto_assign_chameleon_fallback: String(assign),
        };

        try {
            await API.post('/api/config/', payload);
            if (window.app && window.app.config) {
                Object.assign(window.app.config, payload);
            }
            if (typeof showToast === 'function') {
                showToast(window.i18n?.t('smart_label_auto_save_success') || 'Paramètres d\'automatisation des catégories enregistrés.', 'success');
            }
            return true;
        } catch (err) {
            console.error('[SmartLabels] Erreur sauvegarde config automatismes:', err);
            if (typeof showToast === 'function') {
                showToast(window.i18n?.t('smart_label_auto_save_error') || 'Erreur lors de l\'enregistrement des automatismes de catégorisation.', 'error');
            }
            return false;
        }
    }
};
