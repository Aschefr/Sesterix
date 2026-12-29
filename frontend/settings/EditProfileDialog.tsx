import {profileColor} from './profileColor';
import {useState,useSyncExternalStore,type CSSProperties,type FormEvent} from 'react';
import {ProfileAppearance} from './ProfileAppearance';
import {ProfilePinActions} from './ProfilePinActions';
import {profileWorkspace} from './profileWorkspace';
import {LineIcon} from '../layout/LineIcon';
import type {Profile} from './profiles';
import type {ShellActions} from '../layout/shellActions';
type Actions = Pick<ShellActions['settings'],'closeMasterProfileModal'|'submitMasterProfileModal'|'_showManagePinModal'|'downloadCurrentProfileBackup'>;
export function EditProfileDialog({settings}:{settings:Actions}) {
    const profile = useSyncExternalStore(profileWorkspace.subscribe,profileWorkspace.editing);
    return profile && <ProfileEditor key={profile.id} profile={profile} settings={settings}/>;
}
export function ProfileEditor({profile,settings}:{profile:Profile;settings:Actions}) {
    const [appearance,setAppearance] = useState({icon:profile.icon || '👤',color:profileColor(profile.color)});
    const [pending,setPending] = useState(false);
    const [error,setError] = useState('');
    const t = (key:string) => window.i18n.t(key);
    const close = () => { if (!pending) settings.closeMasterProfileModal(); };
    async function submit(event:FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (pending) return;
        const data = new FormData(event.currentTarget);
        const name = String(data.get('name') || '').trim();
        if (!name) {setError(t('msg_name_required')); return;}
        setPending(true);
        try {
            await settings.submitMasterProfileModal(profile.id,{name,...appearance,currency:String(data.get('currency')),
                date_format:String(data.get('date_format')),pay_cycle_day:Number(data.get('pay_cycle_day')) || 28});
        } catch (cause) {setError(cause instanceof Error ? cause.message : t('msg_save_error'));}
        finally {setPending(false);}
    }
    return <div id="masterProfileModal" role="dialog" aria-modal="true" aria-labelledby="masterProfileModalTitle" onKeyDown={event => { if (event.key === 'Escape') close(); }} className="modal-overlay mpf-overlay">
        <form onSubmit={submit} className="modal mpf-modal">
            <div className="modal-header">
                <div className="modal-header-info">
                    <h3 id="masterProfileModalTitle" className="modal-header-title">{t('profiles_edit_modal_title')}</h3>
                    <div id="masterProfileModalIntro" className="modal-header-desc">{t('profiles_modal_intro')}</div>
                </div>
                <button type="button" className="modal-close-btn" aria-label={t('btn_close')} disabled={pending} onClick={close}>✕</button>
            </div>
            <div className="mpf-body">
                <div className="mpf-identity">
                    <span id="masterProfileModalIcon" className="mpf-avatar" aria-hidden="true" style={{'--pc': appearance.color} as CSSProperties}>{appearance.icon}</span>
                    <div className="mpf-field mpf-name">
                        {/* Sur téléphone, pas de focus d'office : le clavier cacherait la moitié de la page */}
                        <label htmlFor="masterProfileNameInput">{t('profiles_name_label')}</label>
                        <input type="text" id="masterProfileNameInput" autoFocus={!window.matchMedia?.('(max-width: 768px)').matches} name="name" defaultValue={profile.name} placeholder={t('profiles_create_name_hint')} />
                    </div>
                </div>
                <div id="masterProfileAppearance"><ProfileAppearance fieldIds initialIcon={profile.icon || '👤'} initialColor={profileColor(profile.color)}
                    change={(icon,color) => setAppearance({icon,color})} preview={color => window.app?.applyProfileTheme?.(color)}/></div>
                <div className="mpf-grid2">
                    <div className="mpf-field">
                        <label htmlFor="masterProfileCurrencySelect">{t('profiles_currency_label')}</label>
                        <select id="masterProfileCurrencySelect" name="currency" defaultValue={profile.currency || 'EUR'}>
                            <option value="EUR">€ (EUR)</option>
                            <option value="USD">$ (USD)</option>
                            <option value="GBP">£ (GBP)</option>
                            <option value="CHF">CHF</option>
                            <option value="CAD">$ (CAD)</option>
                        </select>
                    </div>
                    <div className="mpf-field">
                        <label htmlFor="masterProfileDateFormatSelect">{t('profiles_date_format_label')}</label>
                        <select id="masterProfileDateFormatSelect" name="date_format" defaultValue={profile.date_format || 'DD/MM/YYYY'}>
                            <option value="DD/MM/YYYY">{t('date_fmt_ddmmyyyy')}</option>
                            <option value="YYYY-MM-DD">{t('date_fmt_yyyymmdd')}</option>
                            <option value="MM/DD/YYYY">{t('date_fmt_mmddyyyy')}</option>
                        </select>
                    </div>
                </div>
                <div className="mpf-field mpf-payday">
                    <label htmlFor="masterProfilePayCycleDayInput">{t('profiles_pay_cycle_day_label')}</label>
                    <input type="number" id="masterProfilePayCycleDayInput" min="1" max="31" inputMode="numeric" name="pay_cycle_day" defaultValue={profile.pay_cycle_day || 28} />
                </div>
                <div id="masterProfileEditExtraSection" className="mpf-group">
                    <div className="mpf-pin">
                        <LineIcon name={profile.has_pin ? 'lock-simple' : 'lock-simple-open'} size={18} />
                        <div className="mpf-pin-text">
                            <div className="mpf-pin-title">{t('profiles_pin_section_label')}</div>
                            <div id="masterProfilePinStatusText" className="mpf-pin-status">{t(profile.has_pin?'profiles_pin_status_protected':'profiles_pin_status_none')}</div>
                        </div>
                    </div>
                    <div id="masterProfileInlinePinBtnGroup" className="mpf-pin-actions"><ProfilePinActions hasPin={!!profile.has_pin} translate={t} manage={() => {
                        settings.closeMasterProfileModal(); settings._showManagePinModal(profile.id,!!profile.has_pin);
                    }}/></div>
                    <button type="button" id="masterProfileQuickExportBackupBtn" className="btn btn-secondary mpf-export" onClick={() => settings.downloadCurrentProfileBackup()}>
                        <LineIcon name="download-simple" size={16} />{t('profiles_backup_quick_export')}
                    </button>
                </div>
                <div id="masterProfileError" role="alert" className="mpf-error" hidden={!error}><LineIcon name="warning-circle" size={16} />{error}</div>
            </div>
            <div className="modal-footer-pinned">
                <button type="button" disabled={pending} className="btn btn-secondary" onClick={close}>{t('btn_cancel')}</button>
                <button className="btn btn-primary" id="masterProfileSubmitBtn" type="submit" disabled={pending}>{t('btn_save')}</button>
            </div>
        </form>
    </div>;
}
