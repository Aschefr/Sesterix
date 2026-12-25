import {translateUi} from '../locale/translateUi';
import {useSyncExternalStore} from 'react';
import type {DisplayPreferences} from './displayPreferences';
import {LineIcon} from './LineIcon';

/** Bouton du mode privé pour un écran qui couvre l'en-tête (assistant de démarrage). */
export function PrivacySwitch({preferences}: {preferences: DisplayPreferences}) {
    const {privacy} = useSyncExternalStore(preferences.subscribe, preferences.snapshot);
    const label = translateUi('tooltip_hide_amounts','Masquer les montants');
    return <button type="button" className={'wizard-skip-btn wizard-privacy-btn' + (privacy ? ' is-on' : '')} aria-pressed={privacy}
        title={label} aria-label={label} onClick={() => preferences.toggle('privacy')}><LineIcon name={privacy ? 'eye-slash' : 'eye'} size={17}/></button>;
}

export function HeaderDisplayControls({preferences, mobile}: {preferences: DisplayPreferences; mobile?: boolean}) {
    const {compact, privacy} = useSyncExternalStore(preferences.subscribe, preferences.snapshot);
    return <>
        <button type="button" id={mobile ? undefined : 'compactToggle'} aria-pressed={compact}
            className={mobile ? 'btn btn-secondary mobile-quick-btn' : compact ? 'toggle-active' : undefined}
            title={mobile ? 'Affichage compact' : translateUi('tooltip_compact_mode','Affichage compact')} data-i18n-title={mobile ? undefined : 'tooltip_compact_mode'}
            style={mobile ? undefined : {fontSize: '15px', lineHeight: '1'}} onClick={() => preferences.toggle('compact')}>
            {mobile ? <><LineIcon name="sliders-horizontal"/> <span data-i18n="mobile_action_compact">{translateUi("mobile_action_compact", "Compact")}</span></> :
                <svg id="compactIcon" width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
                    {(compact ? [1, 5, 9, 13] : [2, 7, 12]).map(y =>
                        <rect key={y} y={y} width="16" height={compact ? 1.5 : 2.5} rx={compact ? 0.75 : 1}/>)}
                </svg>}
        </button>
        <button type="button" id={mobile ? undefined : 'privacyToggle'} aria-pressed={privacy}
            className={mobile ? 'btn btn-secondary mobile-quick-btn' : privacy ? 'toggle-active' : undefined}
            title={mobile ? 'Masquer les montants' : translateUi('tooltip_hide_amounts','Masquer les montants')} data-i18n-title={mobile ? undefined : 'tooltip_hide_amounts'}
            onClick={() => preferences.toggle('privacy')}>
            {mobile ? <><LineIcon name="eye"/> <span data-i18n="mobile_action_privacy">{translateUi("mobile_action_privacy", "Masquer")}</span></> : <LineIcon name={privacy ? 'eye-slash' : 'eye'} size={17} />}
        </button>
    </>;
}
