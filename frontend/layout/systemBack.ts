import {dismissMobileSidebar} from './useMobileSidebar';

// Retour système du téléphone (geste ou bouton Android, balayage du bord gauche sur iOS).
// Ordre : fermer la fenêtre ou le menu ouvert, puis la page « Plus », puis revenir à la page
// précédente ; le Cockpit (ou la première page) laisse le système réduire l'application.
export type SystemBackStep = 'overlay' | 'sidebar' | 'history' | 'home' | 'exit';

const home = 'overview';
// Les fenêtres sans rôle déclaré comptent aussi (mêmes repères que ModalBackdropGuard)
const overlaySelector = 'dialog[open], [role="dialog"], [aria-modal="true"], [role="menu"], [class*="modal-overlay"], .user-picker-overlay';

function shown(element: Element) {
    if (!(element instanceof HTMLElement) || element.closest('[hidden], [inert]')) return false;
    const box = element.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return false;
    // Un panneau caché par décalage (hors de l'écran) ne compte pas comme ouvert
    if (box.right <= 0 || box.bottom <= 0 || box.left >= window.innerWidth || box.top >= window.innerHeight) return false;
    const style = getComputedStyle(element);
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0;
}

/** Fenêtre, feuille ou menu ouvert le plus au-dessus (null s'il n'y en a pas). */
export function openOverlay(): HTMLElement | null {
    const open = [...document.querySelectorAll(overlaySelector)].filter(shown) as HTMLElement[];
    if (open.length === 0) return null;
    const active = document.activeElement;
    const holding = open.filter(element => active && element.contains(active));
    // Le plus profond qui contient le focus, sinon le dernier ajouté au document
    return holding.at(-1) ?? open.at(-1) ?? null;
}

// Chaque fenêtre de l'application se ferme déjà avec Échap : le retour reprend ce chemin,
// avec les mêmes garde-fous (enregistrement en cours, code exigé…).
function closeOverlay(overlay: HTMLElement) {
    const active = document.activeElement;
    let target: HTMLElement = overlay;
    if (active instanceof HTMLElement && overlay.contains(active)) {
        target = active;
    } else {
        const focusable = overlay.querySelector<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])');
        focusable?.focus({preventScroll: true});
        if (focusable && document.activeElement === focusable) target = focusable;
    }
    target.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', code: 'Escape', bubbles: true, cancelable: true}));
    // Quelques fenêtres n'écoutent pas Échap (saisie d'opération…) : on passe alors par leur bouton ✕ ou Fermer
    window.setTimeout(() => {
        if (!overlay.isConnected || !shown(overlay)) return;
        closeControl(overlay)?.click();
    }, 150);
}

const closeIds = /(^|[-_])(close|dismiss)([-_]|$)|close(btn|button)/i;
const closeGlyphs = new Set(['✕', '×', '✖', '╳']);

function closeWords() {
    const keys = ['btn_close', 'btn_cancel', 'mobile_drawer_close'];
    const translated = keys.map(key => window.i18n?.t?.(key)).filter((text): text is string => Boolean(text) && !keys.includes(text as string));
    return new Set([...translated, 'Fermer', 'Annuler', 'Close', 'Cancel'].map(text => text.trim().toLowerCase()));
}

/** Bouton qui ferme la fenêtre sans rien valider : ✕ d'abord, puis Fermer / Annuler. */
export function closeControl(overlay: HTMLElement): HTMLElement | null {
    const words = closeWords();
    const buttons = [...overlay.querySelectorAll<HTMLElement>('button, [role="button"]')]
        .filter(button => shown(button) && !(button as HTMLButtonElement).disabled && button.getAttribute('aria-disabled') !== 'true');
    const label = (button: HTMLElement) => (button.getAttribute('aria-label') || button.title || '').trim().toLowerCase();
    const text = (button: HTMLElement) => (button.textContent || '').trim();
    return buttons.find(button => closeGlyphs.has(text(button)) || closeIds.test(button.id) || /(^|\s)[\w-]*close(\s|$)/i.test(button.className))
        ?? buttons.find(button => words.has(label(button)))
        ?? buttons.find(button => words.has(text(button).toLowerCase()))
        ?? null;
}

/** Bouton dont la liste déroulante est ouverte (sélecteur de compte…) : le recliquer la referme. */
function expandedPopupTrigger(): HTMLElement | null {
    return [...document.querySelectorAll<HTMLElement>('[aria-haspopup][aria-expanded="true"]')].filter(shown).at(-1) ?? null;
}

export function handleSystemBack(): SystemBackStep {
    const trigger = expandedPopupTrigger();
    if (trigger) {
        trigger.click();
        return 'overlay';
    }
    const overlay = openOverlay();
    if (overlay) {
        closeOverlay(overlay);
        return 'overlay';
    }
    // Mode en cours sur la page (sélection d'opérations) : le retour en sort avant de quitter la page
    const mode = [...document.querySelectorAll<HTMLElement>('[data-system-back]')].filter(shown).at(-1);
    if (mode) {
        mode.click();
        return 'overlay';
    }
    // Assistant de démarrage : le retour suit son bouton « Retour » ; sur la première page, le système réduit l'application
    const wizard = document.getElementById('setupWizardOverlay');
    if (wizard && shown(wizard)) {
        const previous = [...wizard.querySelectorAll<HTMLButtonElement>('[data-wizard-back]')].filter(button => shown(button) && !button.disabled).at(-1);
        if (previous) {
            previous.click();
            return 'overlay';
        }
        const step = window.SetupWizard?.currentStep ?? 0;
        return step === 0 ? 'exit' : 'overlay';
    }
    if (!window.dispatchEvent(new Event(dismissMobileSidebar, {cancelable: true}))) return 'sidebar';
    const app = window.app;
    const view = app?.currentView;
    if (!app || !view || view === home) return 'exit';
    if (app.navigate?.canGoBack()) {
        app.navigate.back();
        return 'history';
    }
    app.loadView(home);
    return 'home';
}
