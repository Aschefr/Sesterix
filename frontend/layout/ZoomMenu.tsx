import {useSyncExternalStore} from 'react';
import {ZOOM_LEVELS, type WindowsZoom} from '../common/windowsZoom';
import {useDismissibleMenu} from './useDismissibleMenu';

/** Taille d'affichage, dans l'en-tête de l'appli Windows seulement (un navigateur a déjà son zoom). */
export function ZoomMenu({zoom, t}: {zoom: WindowsZoom; t(key: string): string}) {
    const level = useSyncExternalStore(zoom.subscribe, zoom.snapshot);
    const {open, setOpen, wrapper, trigger} = useDismissibleMenu();
    if (!zoom.available()) return null;
    const choose = (value: number) => { zoom.set(value); setOpen(false); };
    return <div id="zoomMenuWrapper" ref={wrapper}>
        <button type="button" id="zoomToggle" ref={trigger} className={level === 100 ? undefined : 'toggle-active'}
            data-i18n-title="tooltip_zoom" title={t('tooltip_zoom')} aria-label={t('tooltip_zoom')} aria-controls="zoomMenu" aria-expanded={open}
            onClick={() => setOpen(value => !value)}><span className="zoom-glyph" aria-hidden="true"><small>A</small>A</span></button>
        <div id="zoomMenu" style={{display: open ? 'block' : 'none'}}>
            {open && <><div className="theme-menu-header"><span className="theme-menu-title">{t('zoom_menu_title')}</span></div>
                <div className="theme-menu-list">{ZOOM_LEVELS.map(value =>
                    <div key={value} role="button" tabIndex={0} aria-pressed={value === level} className={'theme-menu-option' + (value === level ? ' active' : '')}
                        onClick={() => choose(value)}
                        onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(value); } }}>
                        <span>{value} %{value === 100 && <span className="zoom-default"> {t('zoom_default')}</span>}</span>
                        {value === level && <span className="theme-check">✓</span>}
                    </div>)}</div>
                <p className="zoom-hint">{t('zoom_hint')}</p></>}
        </div>
    </div>;
}
