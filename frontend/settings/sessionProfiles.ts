import {sessionHeader} from './sessionHeaderRequests';
import {showRecoveryCodeDialog} from './RecoveryCodeDialog';
import {controllerMethods} from '../controllerMethods';
import {api as API} from '../common/api';
import {forgetBankCaches} from '../common/bankCaches';
import type {Profile} from './profiles';
import {sessionLock} from './sessionLock';

interface SessionHost {
    _initUserSwitcher(): void; _showUserPicker(): Promise<void>; _uiInitialized?: boolean;
    profiles: Profile[]; activeProfileId: string; currentView: string; currentUser: string | null;
    config: Record<string,unknown>; _initUI():Promise<void>; loadView(view:string):void;
    _pinRequiredPending?:boolean; _userPickerPending?:Promise<void>;
}

async function activeUsers() {
    try {
        const users = await API.get<{name:string; is_active:boolean}[]>('/api/org_users/');
        return users.filter(user => user.is_active);
    } catch (error) {
        console.error('[Organisation] Erreur chargement utilisateurs', error);
        return [];
    }
}

function notifyUserChange(view:string, user:string) {
    if (view === 'config' || view === 'configuration') window.ConfigView?.fetchFacts?.();
    window.EventBus.emit('user_changed', {user});
}

function rememberUser(host: SessionHost, name:string | null) {
    host.currentUser = name;
    const storage = window.ProfileSessionStorage ?? sessionStorage;
    if (name === null) storage.removeItem('omni_current_user');
    else storage.setItem('omni_current_user', name);
    host._initUserSwitcher();
}

function translate(key:string, fallback:string) {
    const label = window.i18n?.t(key);
    return label && label !== key ? label : fallback;
}

export const sessionProfiles = controllerMethods<SessionHost>()({
    // ── Phase 9: User Picker (full-page splash) ──────────────────
    async _showUserPicker() {
        window.hideAppInitLoader();
        if (this._userPickerPending) return this._userPickerPending;
        this._userPickerPending = (async () => {
            const name = await sessionHeader.choose(await activeUsers());
            rememberUser(this,name);
            await this._initUI();
            notifyUserChange(this.currentView,name);
        })().finally(() => {this._userPickerPending=undefined;});
        return this._userPickerPending;
    },

    // Utilisateur de l'en-tête encore valable ? Un renommé garde sa place ; sinon le seul actif est repris, et s'il
    // y en a plusieurs, le choix se fait comme au démarrage. Rien avant l'ouverture de l'interface (assistant en cours)
    async _syncOrgUser(renamed?: {from: string; to: string}) {
        if (this.config?.enable_org_mode !== 'true' || !this._uiInitialized) {
            this._initUserSwitcher();
            return;
        }
        if (renamed && this.currentUser === renamed.from) rememberUser(this, renamed.to);
        const users = await activeUsers();
        if (!users.length || users.some(user => user.name === this.currentUser)) this._initUserSwitcher();
        else if (users.length === 1) {
            rememberUser(this, users[0].name);
            notifyUserChange(this.currentView, users[0].name);
        } else {
            rememberUser(this, null);
            await this._showUserPicker();
        }
    },

    _initUserSwitcher() {
        sessionHeader.update({user:this.config?.enable_org_mode === 'true' ? {
            current: this.currentUser,
            load: activeUsers,
            select: name => {
                rememberUser(this, name);
                notifyUserChange(this.currentView, name);
            },
            lock: () => {
                rememberUser(this, null);
                void this._showUserPicker();
            },
            lockLabel: translate('user_switcher_lock', 'Verrouiller la session'),
        } : null});
    },

    async editCurrentProfile() {
        const profile=this.profiles?.find(item=>item.id===this.activeProfileId);
        if(!profile) return;
        if (!window.ConfigView?._showEditProfileModal) await this.loadView('config');
        window.ConfigView?._showEditProfileModal?.(profile.id,profile.name,profile.color,profile.icon,profile.currency,profile.pay_cycle_day,profile.date_format);
    },

    _renderProfileSelector() {
        if (!this.profiles) return;
        sessionHeader.update({profile:{
            profiles: this.profiles,
            activeId: this.activeProfileId,
            translate,
            edit: () => this.editCurrentProfile(),
            create: async () => {
                await this.loadView('config');
                window.ConfigView?._showCreateProfileModal?.();
            },
            lock: () => this.showLockScreen(),
            select: profile => {
                if (profile.has_pin) this.openProfilePinModal(profile.id);
                else void this.switchProfile(profile.id);
            },
        }});
    },

    // ── Auto-Lock & Lock Screen Manager ──
    initAutoLock() {
        if (!this.profiles?.length) return;
        const active = this.profiles.find(profile => profile.id === this.activeProfileId);
        if (!active?.has_pin) {
            sessionLock.idle(0);
            sessionStorage.removeItem('omni_is_locked');
            sessionLock.close();
            return;
        }
        const minutes = Number.parseInt(window.ProfileStorage?.get('omni_autolock_minutes') || '5',10);
        sessionLock.idle(Number.isFinite(minutes) && minutes > 0 ? minutes : 0);
        if (sessionStorage.getItem('omni_is_locked') === 'true') this.showLockScreen();
    },

    showLockScreen(target?:string) {
        const active = this.profiles?.find(profile => profile.id === this.activeProfileId);
        if (!active?.has_pin) {
            sessionStorage.removeItem('omni_is_locked');
            sessionLock.close();
            return;
        }
        sessionStorage.setItem('omni_is_locked','true');
        forgetBankCaches(active.id);
        // Verrouillage réel : le serveur révoque la session, le PIN sera exigé pour toute donnée.
        const tokenToRevoke = API.getSessionToken();
        if (tokenToRevoke) {
            API.setSessionToken('');
            API.post('/api/profiles/lock', {}, { silent: true, skipMutateEvent: true, headers: { 'X-OmniBank-Session': tokenToRevoke } }).catch(() => {});
        }

        sessionLock.show({profiles:this.profiles,activeId:this.activeProfileId,picker:false,target});
    },

    showProfilePicker() {
        if (!this.profiles?.length) return;
        window.hideAppInitLoader?.();
        sessionLock.show({profiles:this.profiles,activeId:this.activeProfileId,picker:true});
    },

    cancelLockPinInput() {sessionLock.cancelEntry();},

    /** Appelé par l'intercepteur fetch quand le serveur exige le PIN (session absente ou expirée). */
    async handlePinRequired() {
        if (sessionLock.snapshot().lock) return;
        if (this._pinRequiredPending) return;
        this._pinRequiredPending = true;
        try {
            API.setSessionToken('');
            if (!this.profiles || this.profiles.length === 0) {
                const data = await API.get<{profiles:Profile[]; active_profile_id:string}>('/api/profiles/');
                this.profiles = data.profiles || [];
                this.activeProfileId = data.active_profile_id;
            }
            if (typeof window.hideAppInitLoader === 'function') window.hideAppInitLoader();
            this.showLockScreen(this.activeProfileId);
        } catch (e) {
            console.error('[PIN] Impossible d\'afficher l\'écran de verrouillage', e);
        } finally {
            this._pinRequiredPending = false;
        }
    },

    async recoverLockPin(targetId:string,code:string,newPin:string) {
        const res = await API.post<{ok?:boolean; session_token?:string; recovery_code?:string; reload_required?:boolean}>(`/api/profiles/${targetId}/pin/recover`, { recovery_code: code, new_pin: newPin || null });
        API.setSessionToken(res.session_token || '', targetId);
        API.setProfileId(targetId);
        if (res.recovery_code) {
            await this.showRecoveryCode(res.recovery_code);
        }
        try {
            sessionStorage.clear();
        } catch (_) {}
        if (window.ProfileStorage && typeof window.ProfileStorage.init === 'function') {
            window.ProfileStorage.init(targetId);
        }
        sessionStorage.setItem('omni_switching_profile', 'true');
        window.location.reload();
    },

    /** Affiche le code de récupération une seule fois ; se résout quand l'utilisateur confirme l'avoir noté. */
    showRecoveryCode(code:string) {
        return showRecoveryCodeDialog(code, translate);
    },

    async switchProfile(profileId:string, pin:string | null = null) {
        try {
            sessionHeader.update({switching:true});
            try {
                sessionStorage.setItem('omni_switching_profile', 'true');
            } catch (_) {}

            const body = pin ? { pin } : {};
            // L'en-tête dit au serveur que ce navigateur choisit son profil : le profil par défaut,
            // celui des autres appareils, ne bouge pas (même au premier choix, sans profil encore rangé)
            const res = await API.post<{ok?:boolean; session_token?:string; recovery_code?:string; reload_required?:boolean}>(`/api/profiles/${profileId}/activate`, body, { headers: { 'X-OmniBank-Profile': profileId } });
            if (!res.ok) throw new Error(translate('profiles_pin_wrong','Code PIN incorrect'));
            sessionStorage.removeItem('omni_is_locked');
            if (res.session_token) API.setSessionToken(res.session_token, profileId);
            const left = this.profiles?.find(profile => profile.id === this.activeProfileId);
            if (left?.has_pin && left.id !== profileId) forgetBankCaches(left.id);
            // Ce navigateur passe sur ce profil ; les autres appareils gardent le leur
            API.setProfileId(profileId);
            // Purge intégrale de sessionStorage pour garantir une étanchéité absolue entre profils
            try {
                sessionStorage.clear();
                sessionStorage.setItem('omni_switching_profile', 'true');
            } catch (_) {}

            if (window.ProfileStorage && typeof window.ProfileStorage.init === 'function') {
                window.ProfileStorage.init(profileId);
            }
            if (window.BudgetsView && typeof window.BudgetsView.resetAiState === 'function') {
                window.BudgetsView.resetAiState();
            }

            if (res.reload_required) {
                window.location.reload();
            } else {
                sessionHeader.update({switching:false,pinFor:null});
                sessionLock.close();
            }
        } catch (e) {
            sessionHeader.update({switching:false});
            sessionStorage.removeItem('omni_switching_profile');
            console.error("Échec du changement de profil", e);
            throw e;
        }
    },

    openProfilePinModal(targetProfileId:string) {
        sessionHeader.update({pinFor:targetProfileId});
    },
});
