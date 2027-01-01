import {controllerMethods} from '../controllerMethods';
import {transactionColumnSettings} from './columnPreferences';
import {parseLedgerLayout, type LedgerLayout} from './columnWidths';
import type {LedgerTransaction} from './TransactionRow';

export function ledgerControls(prefix: 'timeline' | 'history') {
    return controllerMethods<{transactions: LedgerTransaction[]}>()({
        // Colonnes affichées et largeurs : réglage du profil, enregistré côté serveur pour suivre d'un appareil à l'autre
        getLayout() {
            return parseLedgerLayout((window.app.config || {})['ledger_layout_' + prefix]);
        },

        getColSettings() {
            const {cols} = this.getLayout();
            // Avant ce réglage, le choix des colonnes n'était gardé que dans le navigateur : il sert de point de départ
            return transactionColumnSettings(window.app.config || {}, cols ? JSON.stringify(cols) : ProfileStorage.get(prefix + '_cols'));
        },

        applyColSettings() {
            window.app.mountedScreen?.updateColumns?.(this.getColSettings(), this.getLayout().widths);
        },

        async saveLayout(layout: LedgerLayout) {
            const patch = {['ledger_layout_' + prefix]: JSON.stringify(layout)};
            window.app.config = {...(window.app.config || {}), ...patch};
            this.applyColSettings();
            try {
                await API.post('/api/config/', patch);
            } catch (e) {
                showInlineMessage(window.i18n.t('title_error'), e instanceof Error ? e.message : String(e));
            }
        },

        edit(id:number) {
            const tx = this.transactions.find(t => t.id === id);
            if (tx && window.FormView) {
                window.FormView.openEdit(tx);
            }
        },

        duplicate(id:number) {
            const tx = this.transactions.find(t => t.id === id);
            if (tx && window.FormView) {
                window.FormView.openDuplicate(tx);
            }
        },

        async _openAttachment(attachments:string) {
            // Plusieurs fichiers : le trombone ouvre le premier, la fiche de l'opération les liste tous
            await API.openFile(attachments.split(',')[0]);
        },

    });
}
