import {addConnectionDialog} from './AddConnectionDialog';
import {mappingDialog} from './ConnectionDialogs';
import {bankAccountTypes,type BulkChoice,type DraftMapping,type QuickAccount} from './AccountMappingRows';
import {controllerMethods} from '../controllerMethods';
import {secretsNeedThePc,secretsOverHttpConfirmed} from './dialogs';
import {accountMapping} from '../accounts/accountMapping';
import type {Connection, ConnectionsProps} from './BankSyncScreen';
import type {CredentialField} from './CredentialFields';
import type {bankDialogs} from './dialogs';
import {errorMessage, type bankVault, type VaultState} from './vault';
import {openEventStream} from '../common/eventStream';

export interface Backend {name:string;uuid?:string;id?:string;description?:string;fields?:CredentialField[]}
export interface LocalAccount {id:number;name:string;type:string;is_closed?:boolean}
export interface RemoteAccount {id:string;label:string;balance:number;type?:string;number?:string;currency?:string}
export type ConnectionCredentials = Record<string, string | boolean>;
type Mapping = Record<string,number|string>;
interface ConnectionHost {
    ensureModalsExist():void;
    connections:Connection[]; _connectionsLoaded:boolean; vaultStatus:VaultState;
    backends:Backend[]; localAccounts:LocalAccount[];
    screen:{update(props:ConnectionsProps):void}|null; activeConnId:number|null; activeSessionId:string|null;
    mappingEventSource:EventSource|null; _mappingRequest?: object; _savingMapping?: boolean; currentConnection:Connection|null; currentRemoteAccounts:RemoteAccount[];
    _justLinked:{remoteId:string;name:string}|null;
    updateSyncButtonsVisibility?():void; promptAndSync(id:number):void; openLastStatementModal(id:number):void;
    show2FAModal(type:string, message:string):void; hide2FA():void;
    showToast(message:string, kind:string):void; getCachedRemoteAccounts(conn:Connection):RemoteAccount[]|null;
    saveCachedRemoteAccounts(conn:Connection, accounts:RemoteAccount[]):void; clearCachedRemoteAccounts(conn:Connection|number):void;
}
function t(key:string, fallback:string) {
    return (window.i18n && window.i18n.t(key)) || fallback;
}
export const bankConnections = controllerMethods<ConnectionHost & typeof bankDialogs & typeof bankVault>()({


    async loadConnections() {
        try {
            const conns = await API.get<Connection[]>('/api/bank-sync/connections');
            this.connections = conns || [];
            this._connectionsLoaded = true;
            if (typeof this.updateSyncButtonsVisibility === 'function') {
                this.updateSyncButtonsVisibility();
            }
            this.renderVaultStatusBar();
            this.renderConnectionsList();
            // L'assistant de démarrage suit la connexion et l'association des comptes faites dans ces fenêtres
            if (window.SetupWizard && typeof window.SetupWizard._onBankChanged === 'function') {
                window.SetupWizard._onBankChanged();
            }
        } catch (err) {
            console.error('Erreur chargement connexions:', err);
        }
    },

    async loadBackends() {
        if (this.backends && this.backends.length > 0) return;
        try {
            const data = await API.get<Backend[]>('/api/bank-sync/backends');
            this.backends = data || [];
        } catch (err) {
            console.error('Erreur chargement backends:', err);
        }
    },

    async loadLocalAccounts() {
        try {
            // Toujours la liste du serveur, jamais window.app.accounts : juste après « Créer & Lier », la page Comptes
            // se rafraîchit et relançait ce chargement depuis cette copie pas encore à jour. Le nouveau compte
            // disparaissait de la fenêtre d'association, sa ligne s'affichait vide, et un second clic tentait de le
            // recréer. La requête est partagée avec celle que la page Comptes vient de faire (API.get), et ce cache
            // est vidé après chaque écriture.
            const accs = await API.get<LocalAccount[]>('/api/accounts/');
            this.localAccounts = (accs || []).filter(a => !a.is_closed);
        } catch (err) {
            console.error('Erreur chargement comptes locaux:', err);
        }
    },

    connectionProps(): ConnectionsProps {
        return {
            connections: this._connectionsLoaded || this.connections.length ? this.connections : null,
            unlocked: !!this.vaultStatus?.is_unlocked,
            t: key => window.i18n.t(key), add: () => this.openAddModal(), importFile: () => window.ImportWizard?.open(),
            sync: id => this.promptAndSync(id), statement: id => this.openLastStatementModal(id),
            mapping: id => this.openMappingModal(id), remove: id => this.deleteConnection(id),
            copy: detail => window.ErrorReporter?.copyReportToClipboard(detail),
            mail: detail => void window.ErrorReporter?.mailReport(detail),
            issue: detail => window.ErrorReporter?.openGitHubIssue(detail),
            diagnostics: () => window.app.navigateToDiagnostics(),
        };
    },

    renderConnectionsList() {
        if (this.screen) this.screen.update(this.connectionProps());
        else if (window.AccountsView?.screen) window.AccountsView.renderTable();
    },

    // importFile : l'assistant de démarrage reporte l'import à sa fin au lieu de l'ouvrir par-dessus lui
    openAddModal(options: {importFile?: () => void} = {}) {
        if (secretsNeedThePc(this.vaultStatus)) return;
        if (this.vaultStatus?.secrets_over_http) {
            void secretsOverHttpConfirmed(this.vaultStatus).then(ok => { if (ok) this.showAddModal(options); });
            return;
        }
        this.showAddModal(options);
    },

    showAddModal(options: {importFile?: () => void} = {}) {
        addConnectionDialog.current?.open({
            loadBanks: async () => { await this.loadBackends(); return this.backends; },
            banks: this.backends,
            loadFields: name => API.get<Backend>('/api/bank-sync/backends/' + encodeURIComponent(name)),
            unlocked: !!this.vaultStatus?.is_unlocked,
            existing: !!this.connections.length,
            days: this.vaultStatus?.remaining_days || 0,
            t: key => window.i18n.t(key),
            matches: (values, query) => window.permissiveMatch(values, query),
            importFile: options.importFile ?? (() => window.ImportWizard?.open()),
            save: (backend, label, masterPw, credentials) => this.saveConnection(backend, label, masterPw, credentials),
        });
    },

    async saveConnection(backend: string, label: string, masterPw: string, credentials: ConnectionCredentials) {
        const token = this.getVaultToken();
        try {
            const payload = {
                backend,
                label: label,
                master_password: masterPw || null,
                vault_token: token || null,
                credentials: credentials
            };
            const newConn = await API.post<Connection>('/api/bank-sync/connections', payload);

            // Stocker automatiquement le mot de passe maître en session si saisi
            if (masterPw) {
                try {
                    const unlockRes = await API.post<VaultState>('/api/bank-sync/vault/unlock', {
                        master_password: masterPw,
                        remember_days: 7
                    });
                    if (unlockRes.vault_token) {
                        this.setVaultToken(unlockRes.vault_token);
                        this.vaultStatus = unlockRes;
                        this.renderVaultStatusBar();
                    }
                } catch (_) {}
            }

            this.clearCachedRemoteAccounts(newConn);
            await this.loadConnections();
            this.showToast(window.i18n ? window.i18n.t('bank_sync_toast_conn_saved') : 'Connexion bancaire ajoutée et chiffrée avec succès !', 'success');

            // Ouvrir directement la modale de mapping avec rafraîchissement obligatoire
            setTimeout(() => this.openMappingModal(newConn.id, true), 400);

        } catch (err) {
            throw new Error(errorMessage(err) || t('bank_sync_error_default', 'Erreur lors de la création de la connexion.'));
        }
    },

    // ── MAPPING DES COMPTES ──────────────────────────────────────────
    async openMappingModal(connId: number, forceRefresh = false) {
        if (this._savingMapping) return;
        this._justLinked = null;
        this.activeConnId = connId;
        const conn = this.connections.find(c => c.id === connId);
        if (!conn) return;

        this.ensureModalsExist();
        if (!mappingDialog.current) return;
        const request = {};
        this._mappingRequest = request;
        this.mappingEventSource?.close();
        this.mappingEventSource = null;
        this.currentConnection = null;
        mappingDialog.current.loading();

        // 1. Vérifier si les comptes distants sont déjà en cache pour cette connexion exacte
        const cachedAccounts = forceRefresh ? null : this.getCachedRemoteAccounts(conn);
        if (cachedAccounts && cachedAccounts.length > 0 && !forceRefresh) {
            this.currentConnection = conn;
            this.currentRemoteAccounts = cachedAccounts;
            this.renderMappingRows(conn, cachedAccounts);
            return;
        }



        // 2. Demander le mot de passe maître si le coffre n'est pas déverrouillé
        let pw = null;
        const token = this.getVaultToken();
        if (token && this.vaultStatus?.is_unlocked) {
            pw = "__USE_VAULT_TOKEN__";
        } else {
            pw = await this.promptMasterPassword(
                window.i18n ? window.i18n.t('bank_sync_map_btn', 'Association des comptes') : 'Association des comptes',
                window.i18n ? window.i18n.t('bank_sync_master_pw_modal_msg') : 'Entrez votre mot de passe maître :',
                { forSync: true } // pas de relevé en plus : il se connecterait à la banque en même temps que cette liste
            );
        }

        if (this._mappingRequest !== request) return;
        if (!pw) {
            if (cachedAccounts && cachedAccounts.length > 0) {
                this.currentConnection = conn;
                this.currentRemoteAccounts = cachedAccounts;
                this.renderMappingRows(conn, cachedAccounts);
                return;
            }
            this.closeMappingModal();
            return;
        }

        const streamPath = `/api/bank-sync/connections/${connId}/test-stream`;
        const sseUrl = window.API ? window.API.fullUrl(streamPath) : streamPath;
        const sessionUrl = window.API ? await window.API.withSession(sseUrl) : sseUrl;
        if (this._mappingRequest !== request) return;
        const es = openEventStream(sessionUrl);
        this.mappingEventSource = es;

        es.addEventListener('progress', (e) => {
            if (this._mappingRequest !== request) return;
            try {
                const d = JSON.parse(e.data);
                if (d.message) mappingDialog.current?.loading(d.message);
            } catch (_) {}
        });

        es.addEventListener('2fa_required', (e) => {
            if (this._mappingRequest !== request) return;
            try {
                const d = JSON.parse(e.data);
                this.activeSessionId = d.session_id;
                this.show2FAModal(d.type, d.message);
            } catch (_) {}
        });

        es.addEventListener('accounts', (e) => {
            if (this._mappingRequest !== request) return;
            try {
                const d = JSON.parse(e.data);
                es.close();
                this.mappingEventSource = null;
                this.hide2FA();
                this.currentConnection = conn;
                this.currentRemoteAccounts = d.accounts || [];
                this.saveCachedRemoteAccounts(conn, this.currentRemoteAccounts);
                this.renderMappingRows(conn, this.currentRemoteAccounts);
                this.loadConnections();
            } catch (err) {
                console.error('Erreur traitement comptes SSE:', err);
            }
        });

        es.addEventListener('error', (e) => {
            if (this._mappingRequest !== request) return;
            let errorMsg = 'Erreur lors de la communication avec la banque.';
            this.hide2FA();
            try {
                if (e instanceof MessageEvent && e.data) {
                    const d = JSON.parse(e.data);
                    if (d.message) errorMsg = d.message;
                }
            } catch (_) {}
            es.close();
            this.mappingEventSource = null;

            if (cachedAccounts && cachedAccounts.length > 0) {
                this.currentConnection = conn;
                this.currentRemoteAccounts = cachedAccounts;
                this.renderMappingRows(conn, cachedAccounts);
                this.showToast('Actualisation échouée, affichage des comptes en cache : ' + errorMsg, 'info');
                return;
            }

            mappingDialog.current?.error({message:errorMsg,report:'Erreur synchro bancaire: '+(conn.backend || connId),
                close:() => this.closeMappingModal(),retry:() => this.openMappingModal(connId,true)});
        });
    },

    closeMappingModal() {
        this._mappingRequest = undefined;
        this.currentConnection = null;
        this._justLinked = null;
        if (this.mappingEventSource) {
            this.mappingEventSource.close();
            this.mappingEventSource = null;
        }
        mappingDialog.current?.close();
    },

    renderMappingRows(connection: Pick<Connection,"account_mapping"> | undefined, remoteAccounts: RemoteAccount[]) {


        const mapping = accountMapping(connection?.account_mapping);
        const translate = (key:string) => window.i18n.t(key);
        mappingDialog.current?.rows({
            bulk:{...this._bulkChoices(remoteAccounts,mapping),submit:(choices,values) => this.submitBulkCreate(choices,values),t:translate},
            cards:remoteAccounts.map(remote => ({
                remote,mapped:String(mapping[remote.id] || ''),detected:this._detectRemoteType(remote),
                linked:this._justLinked?.remoteId === String(remote.id) ? this._justLinked.name : undefined,
                locals:this.localAccounts,t:translate,create:(id,currency,form,values) => this.submitQuickCreate(id,currency,form,values),
            })),
        });
    },

    _detectRemoteType(r: RemoteAccount) {
        const rawLower = (r.type || '').toLowerCase();
        const nameLower = (r.label || '').toLowerCase();
        if (rawLower.includes('prêt') || rawLower.includes('pret') || rawLower.includes('emprunt') || rawLower.includes('loan') || rawLower.includes('crédit') || rawLower.includes('credit') || nameLower.includes('prêt') || nameLower.includes('pret') || nameLower.includes('emprunt')) {
            return 'Prêt / Emprunt';
        }
        if (rawLower.includes('livret') || rawLower.includes('saving') || rawLower.includes('epargne') || rawLower.includes('épargne')) {
            return 'Livret';
        }
        if (rawLower.includes('pea')) {
            return 'PEA';
        }
        if (rawLower.includes('assurance')) {
            return 'Assurance Vie';
        }
        if (rawLower.includes('per')) {
            return 'PER';
        }
        return 'Compte courant';
    },

    // Comptes distants pas encore associés : une liste à cocher (tout coché) et un seul bouton qui crée et associe
    _unlinkedRemote(remoteAccounts: RemoteAccount[], mapping: Mapping) {
        const localIds = new Set(this.localAccounts.map(a => String(a.id)));
        return remoteAccounts.filter(r => !(mapping[r.id] && localIds.has(String(mapping[r.id]))));
    },

    _bulkChoices(remoteAccounts: RemoteAccount[], mapping: Mapping) {
        const unlinked = this._unlinkedRemote(remoteAccounts, mapping);
        // Des comptes OmniBank existent déjà sans être associés (saisis à la main avant la banque) : tout cocher
        // créerait des doublons. Seuls les homonymes exacts restent cochés, les autres sont à associer ou à cocher.
        const linked = new Set(Object.values(mapping).filter(Boolean).map(String));
        const free = this.localAccounts.filter(a => !linked.has(String(a.id)) && !unlinked.some(r => r.label === a.name));
        const claimed = new Set();  // un compte existant ne sert qu'à un seul compte distant (deux « Livret A »)
        const usedNames = new Set(this.localAccounts.map(a => a.name));
        const rows = unlinked.map(r => {
            const type = this._detectRemoteType(r);
            const existing = this.localAccounts.find(a => a.name === r.label && !linked.has(String(a.id)) && !claimed.has(a.id));
            if (existing) claimed.add(existing.id);
            // Nom du compte à créer : deux comptes distants du même nom, le second prend la fin de son numéro
            const name = existing ? existing.name : (usedNames.has(r.label) ? `${r.label} (${String(r.id).slice(-4)})` : r.label);
            usedNames.add(name);
            const bal = Number(r.balance || 0);
            const description = existing ? t('bank_sync_bulk_links_existing','associé à votre compte « {name} »').replace('{name}',existing.name)
                : t(bankAccountTypes[type],type);
            return {id:r.id,name,existing:existing?.id,selected:!!existing || !free.length,negative:bal < 0,description,
                amount:(bal >= 0 ? '+' : '')+bal.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})+' '+(r.currency || '€')};
        });
        return {rows,free:free.length};
    },

    async submitBulkCreate(checked:BulkChoice[],mapping:DraftMapping) {
        if (!checked.length) return;
        const remote=this.currentRemoteAccounts || [];
        const connId=this.activeConnId,request=this._mappingRequest;
        if (!connId || this.currentConnection?.id!==connId) return;
        const linkedIds = new Set(Object.values(mapping).filter(Boolean).map(String));
        const failed = [];
        let done = 0;
        for (const { id:rid, name, existing } of checked) {
            const r = remote.find(x => String(x.id) === rid);
            // Relié entre-temps à la main dans sa fiche : ce choix l'emporte
            if (!rid || !r || mapping[rid]) continue;
            // Un compte OmniBank du même nom, encore libre : on l'associe au lieu d'en créer un second
            if (existing && !linkedIds.has(String(existing))) {
                mapping[rid] = Number(existing);
                linkedIds.add(String(existing));
                done++;
                continue;
            }
            try {
                const acc = await API.post<LocalAccount>('/api/accounts/', {
                    name, type: this._detectRemoteType(r), initial_balance: Number(r.balance || 0), currency: r.currency || 'EUR'
                });
                mapping[rid] = acc.id;
                linkedIds.add(String(acc.id));
                done++;
            } catch (err) {
                failed.push(`${name} : ${errorMessage(err)}`);
            }
        }

        let mappingSaved = false;
        try {
            await API.put(`/api/bank-sync/connections/${connId}`, { account_mapping: mapping });
            mappingSaved = true;
        } catch (err) {
            this.showToast(t('bank_sync_bulk_save_failed', 'Comptes créés, mais l\'association n\'a pas pu être enregistrée : {err}. Cliquez sur « Enregistrer l\'association ».')
                .replace('{err}', errorMessage(err)), 'warning');
        }
        await this.loadLocalAccounts();
        if (window.app && window.app.refreshSidebar) window.app.refreshSidebar();
        if (window.AccountsView && typeof window.AccountsView.loadData === 'function') window.AccountsView.loadData();
        await this.loadConnections();
        const conn = this.connections.find(c => c.id === connId);
        if (conn) conn.account_mapping = JSON.stringify(mapping);

        if (this._mappingRequest!==request) return;
        if (!mappingSaved) {
            this.renderMappingRows({account_mapping:mapping}, remote);
            return;
        }
        const summary = (done > 1 ? t('bank_sync_bulk_done_many', '{n} comptes créés ou associés.') : t('bank_sync_bulk_done_one', '1 compte créé ou associé.')).replace('{n}', String(done));
        if (failed.length) {
            this.showToast(summary + ' ' + t('bank_sync_bulk_failed', 'Non créés : {list}').replace('{list}', failed.join(' ; ')), 'warning');
        } else {
            this.showToast(summary, 'success');
        }
        if (!failed.length && !this._unlinkedRemote(remote, mapping).length) {
            this.closeMappingModal();
            return;
        }
        this.renderMappingRows(conn || { account_mapping: mapping }, remote);
    },

    async submitQuickCreate(remoteId:string,currency:string,{name:finalName,type:finalType,balance:finalBal}:QuickAccount,mapping:DraftMapping) {
        const connId=this.activeConnId,request=this._mappingRequest;
        if (!connId || this.currentConnection?.id!==connId) return;
        const remote=this.currentRemoteAccounts || [];
        if (!finalName) {
            this.showToast('Veuillez indiquer un nom de compte.', 'warning');
            return;
        }

        try {
            const newAcc = await API.post<LocalAccount>('/api/accounts/', {
                name: finalName,
                type: finalType,
                initial_balance: finalBal,
                currency: currency || 'EUR'
            });

            await this.loadLocalAccounts();
            if (!this.localAccounts.some(a => a.id === newAcc.id)) this.localAccounts.push(newAcc);
            if (window.app && window.app.refreshSidebar) {
                window.app.refreshSidebar();
            }
            if (window.AccountsView && typeof window.AccountsView.loadData === 'function') {
                window.AccountsView.loadData();
            }

            // Le compte vient d'être créé pour cette ligne : l'association est enregistrée tout de suite
            // (avec les autres choix de la fenêtre), sans attendre un clic sur « Enregistrer »
            mapping[remoteId] = newAcc.id;
            try {
                await API.put(`/api/bank-sync/connections/${connId}`, { account_mapping: mapping });
            } catch (linkErr) {
                // Le compte existe : on le présélectionne pour que « Enregistrer » suffise à réessayer
                const c = this.connections.find(x => x.id === connId);
                if (c) c.account_mapping = JSON.stringify(mapping);
                if (this._mappingRequest===request) this.renderMappingRows(c, remote);
                this.showToast(`Compte « ${newAcc.name} » créé, mais l'association n'a pas pu être enregistrée : ${errorMessage(linkErr)}. Cliquez sur « Enregistrer » pour réessayer.`, 'warning');
                return;
            }
            await this.loadConnections();
            const conn = this.connections.find(c => c.id === connId);
            if (conn) conn.account_mapping = JSON.stringify(mapping);

                if (this._mappingRequest!==request) return;
            const remaining = remote.filter(r => !mapping[r.id]).length;
            const done = t('bank_sync_qc_done', 'Compte « {name} » créé et associé.').replace('{name}', newAcc.name);
            if (!remaining) {
                this.closeMappingModal();
                this.showToast(done, 'success');
                return;
            }
            // D'autres comptes distants restent à traiter : la fenêtre reste ouverte, la ligne dit ce qui a été fait
            this._justLinked = { remoteId: String(remoteId), name: newAcc.name };
            this.renderMappingRows(conn, remote);
            this.showToast(done + ' ' + (remaining > 1
                ? t('bank_sync_qc_remaining_many', '{n} autres comptes de cette banque restent à associer ou à laisser hors synchronisation.').replace('{n}', String(remaining))
                : t('bank_sync_qc_remaining_one', 'Un autre compte de cette banque reste à associer ou à laisser hors synchronisation.')), 'success');
        } catch (err) {
            this.showToast('Erreur création compte : ' + (errorMessage(err)), 'error');
        }
    },

    async saveMapping(mapping:DraftMapping) {
        const connId = this.activeConnId;
        if (!connId || this.currentConnection?.id !== connId || this._savingMapping) return;

        const request = this._mappingRequest;
        this._savingMapping = true;

        try {
            await API.put(`/api/bank-sync/connections/${connId}`, {
                account_mapping: mapping
            });
            if (this._mappingRequest === request) this.closeMappingModal();
            await this.loadConnections();
            this.showToast('Association des comptes enregistrée !', 'success');
        } catch (err) {
            this.showToast('Erreur : ' + (errorMessage(err)), 'error');
        } finally {
            this._savingMapping = false;
        }
    },

    // ── GESTION ANTI-SPAM & COOLDOWN ─────────────────────────────────
    async deleteConnection(connId: number) {
        const title = window.i18n ? window.i18n.t('bank_sync_delete_title') : 'Supprimer la connexion';
        const msg = window.i18n ? window.i18n.t('bank_sync_delete_confirm_msg') : 'Voulez-vous vraiment supprimer cette connexion bancaire et ses identifiants chiffrés ?';
        const confirmed = await this.confirmAction(title, msg);
        if (!confirmed) return;

        try {
            await API.del(`/api/bank-sync/connections/${connId}`);
            this.clearCachedRemoteAccounts(connId);
            await this.loadConnections();
            this.showToast(window.i18n ? (window.i18n.t('bank_sync_delete_success') || 'Connexion bancaire supprimée.') : 'Connexion bancaire supprimée.', 'info');
        } catch (err) {
            this.showToast('Erreur suppression : ' + (errorMessage(err)), 'error');
        }
    }

});
