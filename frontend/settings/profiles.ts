import {helloDisable} from '../banking/windowsHello';
import {forgetBankCaches} from '../common/bankCaches';
import {profileWorkspace} from './profileWorkspace';
import {profileSecurity} from './profileSecurity';
import {profileCreation} from './profileCreation';
import {errorMessage} from '../banking/vault';
import {backupDownloads} from './backupDownloads';

export interface Profile {
    id: string;
    name?: string;
    color?: string;
    icon?: string;
    currency?: string;
    pay_cycle_day?: number;
    date_format?: string;
    has_pin?: boolean;
    has_recovery_code?: boolean;
}

export interface ProfileList {
    active_profile_id: string;
    profiles: Profile[];
}

interface PinResponse {
    session_token?: string;
    recovery_code?: string;
}

async function refreshProfileLock() {
    if (!window.app?._renderProfileSelector) return;
    const {profiles} = await API.get<ProfileList>('/api/profiles/');
    window.app.profiles = profiles;
    window.app.initAutoLock();
    window.app._renderProfileSelector();
}

export const profileSettings = {
    async _refreshProfilesPanel() {
        try {
            profileWorkspace.list(await API.get<ProfileList>('/api/profiles/'));
        } catch (e) {
            console.error("Échec du chargement des profils", e);
        }
    },

    _showCreateProfileModal() {
        profileCreation.open();
    },

    async _showEditProfileModal(profileId: string, currentName?: string, currentColor?: string, currentIcon?: string, currentCurrency?: string, currentPayCycleDay?: number, currentDateFormat?: string) {
        const activeId = window.app && window.app.activeProfileId ? window.app.activeProfileId : null;
        if (activeId && activeId !== profileId) {
            const msg = (window.i18n ? window.i18n.t('profiles_edit_active_only_err') : "Vous devez être connecté à ce profil pour le modifier.");
            if (typeof showToast === 'function') showToast(msg, "error");
            return;
        }

        // Fetch fresh profiles metadata from server to guarantee sync with restored DB settings
        try {
            const pData = await API.get<ProfileList>('/api/profiles/');
            if (window.app) window.app.profiles = pData.profiles;
        } catch (e) {}

        const activeProf = window.app && window.app.profiles ? window.app.profiles.find(p => p.id === profileId) : null;

        profileWorkspace.edit({...{id:profileId,name:currentName,icon:currentIcon,color:currentColor,currency:currentCurrency,
            pay_cycle_day:currentPayCycleDay,date_format:currentDateFormat},...activeProf});
    },

    downloadCurrentProfileBackup() {
        // Sauvegarde du profil actif (GET /api/backup/download)
        return backupDownloads.downloadBackup();
    },

    closeMasterProfileModal() {
        profileWorkspace.edit(null);
        // Restore active profile saved theme if live preview was active
        if (window.app && window.app.activeProfileId && window.app.profiles) {
            const activeProf = window.app.profiles.find(p => p.id === window.app.activeProfileId);
            if (activeProf && activeProf.color && window.app.applyProfileTheme) {
                window.app.applyProfileTheme(activeProf.color);
            }
        }
    },

    async submitMasterProfileModal(id:string,payload:Required<Pick<Profile,'name'|'color'|'icon'|'currency'|'pay_cycle_day'|'date_format'>>) {
        await API.put(`/api/profiles/${id}`,payload);
        profileWorkspace.edit(null);
        showToast(window.i18n.t('toast_config_saved'),'success');
        window.app.applyProfileTheme?.(payload.color);
        const data = await API.get<ProfileList>('/api/profiles/');
        window.app.profiles = data.profiles;
        profileWorkspace.list(data);
        window.app._renderProfileSelector?.();
        await window.app.refreshAll?.();
    },

    _showConfigurePinModal(profileId: string) {
        const activeProf = window.app && window.app.profiles ? window.app.profiles.find(p => p.id === profileId) : null;
        const hasPin = activeProf ? Boolean(activeProf.has_pin) : false;
        this._showManagePinModal(profileId, hasPin);
    },

    _clearPin(profileId: string) {
        this._showManagePinModal(profileId, true);
    },

    _showManagePinModal(profileId: string, hasPin: boolean) {
        const activeId = window.app && window.app.activeProfileId ? window.app.activeProfileId : null;
        if (activeId && activeId !== profileId) {
            const msg = (window.i18n ? window.i18n.t('profiles_pin_active_only_err') : "Vous devez être connecté à ce profil pour gérer son code PIN.");
            if (typeof showToast === 'function') showToast(msg, "error");
            return;
        }

        profileSecurity.show({kind:'pin',id:profileId,hasPin});
    },

    closePinConfigModal() { profileSecurity.show(null); },

    async submitSavePin(id:string, currentPin:string, nextPin:string) {
        const data = {pin:nextPin, ...(currentPin ? {current_pin:currentPin} : {})};
        const result = await API.post<PinResponse>(`/api/profiles/${id}/pin`,data);
        if (result.session_token) API.setSessionToken(result.session_token);
        profileSecurity.show(null);
        if (result.recovery_code) await window.app.showRecoveryCode?.(result.recovery_code);
        showToast(window.i18n.t('profiles_pin_saved'),'success');
        await this._refreshProfilesPanel();
        await refreshProfileLock();
    },

    async _regenerateRecoveryCode(profileId: string) {
        const currentPin = await showInlinePrompt(window.i18n.t('profiles_pin_recover_current'), '', 'password');
        if (!currentPin) return;
        try {
            const res = await API.post<{recovery_code: string}>(`/api/profiles/${profileId}/pin/recovery-code`, { current_pin: currentPin });
            await window.app.showRecoveryCode?.(res.recovery_code);
            await this._refreshProfilesPanel();
        } catch (e) {
            showToast(errorMessage(e) || 'Code PIN incorrect', 'error');
        }
    },

    async submitRemovePin(id:string,currentPin:string) {
        await API.del(`/api/profiles/${id}/pin`,{current_pin:currentPin});
        profileSecurity.show(null);
        showToast(window.i18n.t('profiles_pin_removed'),'success');
        await this._refreshProfilesPanel();
        await refreshProfileLock();
    },

    _deleteProfilePrompt(profileId: string, profileName: string) {
        const activeId = window.app && window.app.activeProfileId ? window.app.activeProfileId : null;
        if (activeId && activeId !== profileId) {
            const msg = (window.i18n ? window.i18n.t('profiles_delete_active_only_err') : "Vous devez être connecté à ce profil pour le supprimer.");
            if (typeof showToast === 'function') showToast(msg, "error");
            return;
        }

        profileSecurity.show({kind:'delete',id:profileId,name:profileName});
    },

    async submitDeleteProfile(id:string) {
        await API.del(`/api/profiles/${id}`);
        // Le mot de passe maître gardé par Windows Hello et les aperçus de relevé partent avec le profil
        await helloDisable().catch(() => undefined);
        forgetBankCaches(id);
        localStorage.removeItem(`${id}_vault_token`);
        API.setSessionToken('',id);
        API.setProfileId('');
        profileSecurity.show(null);
        window.location.reload();
    },
};
