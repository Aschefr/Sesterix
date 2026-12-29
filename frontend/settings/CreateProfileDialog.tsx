import {useState, useSyncExternalStore, type CSSProperties, type FormEvent} from 'react';
import {ProfileAppearance} from './ProfileAppearance';
import {LineIcon} from '../layout/LineIcon';
import {ShortPinHint} from '../common/ShortPinHint';
import {createProfile, profileCreation} from './profileCreation';

export function CreateProfileDialog() {
    const open = useSyncExternalStore(profileCreation.subscribe, profileCreation.get);
    return open && <CreateProfileForm
        t={key => window.i18n.t(key)} create={createProfile}
        preview={color => window.app?.applyProfileTheme?.(color)} dismiss={profileCreation.close} />;
}

export function CreateProfileForm({t, create, preview, dismiss}: {
    t(key: string): string;
    create: typeof createProfile;
    preview(color: string): void;
    dismiss(): void;
}) {
    const [error, setError] = useState('');
    const [pending, setPending] = useState(false);
    const [enablePin, setEnablePin] = useState(false);
    const [pinDraft, setPinDraft] = useState('');
    const [appearance, setAppearance] = useState({icon: '👤', color: '#e7b24f'});
    function close() {
        if (!pending) dismiss();
    }
    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (pending) return;
        const form = new FormData(event.currentTarget);
        const name = String(form.get('name') ?? '').trim();
        const pin = enablePin ? String(form.get('pin') ?? '').trim() : '';
        if (!name) { setError(t('msg_name_required')); return; }
        if (enablePin && pin.length < 4) { setError(t('profiles_create_pin_invalid')); return; }

        setPending(true);
        setError('');
        try {
            await create({
                name,
                ...appearance,
                currency: String(form.get('currency')),
                date_format: String(form.get('date_format')),
                pay_cycle_day: Number(form.get('pay_cycle_day') || 28),
                ...(pin ? {pin} : {}),
            });
        } catch (error) {
            setError(error instanceof Error ? error.message : t('msg_save_error'));
        } finally {
            setPending(false);
        }
    }
    return (
    <div id="createProfileModal" className="modal-overlay mpf-overlay" role="dialog" aria-modal="true" aria-labelledby="createProfileModalTitle">
        <form onSubmit={submit} onKeyDown={event => { if (event.key === 'Escape') close(); }} className="modal mpf-modal">
            <div className="modal-header">
                <div className="modal-header-info">
                    <h3 id="createProfileModalTitle" className="modal-header-title">{t('profiles_create_modal_title')}</h3>
                    <div id="createProfileModalIntro" className="modal-header-desc">{t('profiles_modal_intro')}</div>
                </div>
                <button type="button" className="modal-close-btn" aria-label={t('btn_close')} disabled={pending} onClick={close}>✕</button>
            </div>
            <div className="mpf-body">
                <div className="mpf-identity">
                    <span id="createProfileModalIcon" className="mpf-avatar" aria-hidden="true" style={{'--pc': appearance.color} as CSSProperties}>{appearance.icon}</span>
                    <div className="mpf-field mpf-name">
                        <label htmlFor="createProfileNameInput">{t('profiles_name_label')}</label>
                        {/* Sur téléphone, pas de focus d'office : le clavier cacherait la moitié de la page */}
                        <input type="text" id="createProfileNameInput" name="name" autoFocus={!window.matchMedia?.('(max-width: 768px)').matches} placeholder={t('profiles_create_name_hint')} />
                    </div>
                </div>
                <div><ProfileAppearance initialIcon="👤" initialColor="#e7b24f" preview={preview}
                    change={(icon, color) => setAppearance({icon, color})} /></div>
                <div className="mpf-grid2">
                    <div className="mpf-field">
                        <label htmlFor="createProfileCurrencySelect">{t('profiles_currency_label')}</label>
                        <select id="createProfileCurrencySelect" name="currency">
                            <option value="EUR">€ (EUR)</option>
                            <option value="USD">$ (USD)</option>
                            <option value="GBP">£ (GBP)</option>
                            <option value="CHF">CHF</option>
                            <option value="CAD">$ (CAD)</option>
                        </select>
                    </div>
                    <div className="mpf-field">
                        <label htmlFor="createProfileDateFormatSelect">{t('profiles_date_format_label')}</label>
                        <select id="createProfileDateFormatSelect" name="date_format">
                            <option value="DD/MM/YYYY">{t('date_fmt_ddmmyyyy')}</option>
                            <option value="YYYY-MM-DD">{t('date_fmt_yyyymmdd')}</option>
                            <option value="MM/DD/YYYY">{t('date_fmt_mmddyyyy')}</option>
                        </select>
                    </div>
                </div>
                <div className="mpf-field mpf-payday">
                    <label htmlFor="createProfilePayCycleDayInput">{t('profiles_pay_cycle_day_label')}</label>
                    <input type="number" id="createProfilePayCycleDayInput" name="pay_cycle_day" min="1" max="31" inputMode="numeric" defaultValue="28" />
                </div>
                <div id="createProfilePinCreateSection" className="mpf-group">
                    <label className="mpf-pin mpf-pin-switch">
                        <LineIcon name={enablePin ? 'lock-simple' : 'lock-simple-open'} size={18} />
                        <span className="mpf-pin-text">
                            <span className="mpf-pin-title">{t('profiles_enable_pin_label')}</span>
                            <span className="mpf-pin-status">{t('profiles_pin_create_hint')}</span>
                        </span>
                        <input type="checkbox" role="switch" id="createProfileEnablePinCheck" className="sxe-switch" checked={enablePin} onChange={event => setEnablePin(event.currentTarget.checked)} />
                    </label>
                    <div id="createProfilePinInputGroup" className="mpf-field mpf-pin-field" hidden={!enablePin}>
                        <input type="password" id="createProfilePinCreateInput" name="pin" autoComplete="new-password" maxLength={10} aria-label={t('profiles_create_pin_hint')} placeholder={t('profiles_create_pin_hint')} onChange={event => setPinDraft(event.currentTarget.value)} />
                        <ShortPinHint pin={pinDraft} t={t} id="createProfileShortPinHint"/>
                    </div>
                </div>
                <div id="createProfileError" role="alert" className="mpf-error" hidden={!error}><LineIcon name="warning-circle" size={16} />{error}</div>
            </div>
            <div className="modal-footer-pinned">
                <button className="btn btn-secondary" type="button" disabled={pending} onClick={close}>{t('btn_cancel')}</button>
                <button className="btn btn-primary" id="createProfileSubmitBtn" disabled={pending}>{t('profiles_btn_create')}</button>
            </div>
        </form>
    </div>
    );
}
