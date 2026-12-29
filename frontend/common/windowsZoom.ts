// Taille d'affichage de l'appli Windows : le zoom de la fenêtre elle-même, comme celui d'un navigateur (la mise en page
// se recalcule). Un navigateur a déjà le sien. Choix gardé sur ce PC, commun à tous les profils : il dépend de l'écran.
import {invoker} from './windowsApp';

export const ZOOM_LEVELS = [70, 80, 90, 100, 110, 125];
const KEY = 'sesterix_zoom';
/** Une molette ou un pavé tactile envoie des dizaines d'événements par geste : un cran à la fois. */
const WHEEL_PAUSE_MS = 120;

export class WindowsZoom extends EventTarget {
    private level = 100;
    private lastWheel = -Infinity;

    available = () => invoker() !== null;
    snapshot = () => this.level;
    subscribe = (listener: () => void) => {
        this.addEventListener('zoom-updated', listener);
        return () => this.removeEventListener('zoom-updated', listener);
    };

    /** Au démarrage : reprend la taille choisie et écoute Ctrl + molette, Ctrl +, Ctrl - et Ctrl 0. */
    start(target: Window = window): () => void {
        if (!this.available()) return () => {};
        const saved = Number(localStorage.getItem(KEY));
        if (ZOOM_LEVELS.includes(saved) && saved !== 100) this.set(saved);
        target.addEventListener('wheel', this.wheel, {passive: false});
        target.addEventListener('keydown', this.key);
        return () => {
            target.removeEventListener('wheel', this.wheel);
            target.removeEventListener('keydown', this.key);
        };
    }

    set(level: number) {
        const invoke = invoker();
        if (!invoke || !ZOOM_LEVELS.includes(level)) return;
        this.level = level;
        localStorage.setItem(KEY, String(level));
        this.dispatchEvent(new Event('zoom-updated'));
        invoke('plugin:webview|set_webview_zoom', {label: 'main', value: level / 100}).catch(err => {
            console.warn('[WindowsZoom] Taille non appliquée :', err);
        });
    }

    step(direction: 1 | -1) {
        const next = ZOOM_LEVELS[ZOOM_LEVELS.indexOf(this.level) + direction];
        if (next) this.set(next);
    }

    private wheel = (event: WheelEvent) => {
        if (!event.ctrlKey || !event.deltaY || event.defaultPrevented) return;
        event.preventDefault();
        if (event.timeStamp - this.lastWheel < WHEEL_PAUSE_MS) return;
        this.lastWheel = event.timeStamp;
        this.step(event.deltaY < 0 ? 1 : -1);
    };

    private key = (event: KeyboardEvent) => {
        if (!event.ctrlKey || event.altKey || event.metaKey) return;
        // Sur un clavier français, 0 se tape avec Maj : la touche compte, pas le caractère
        if (event.code === 'Digit0' || event.code === 'Numpad0') this.set(100);
        else if (event.key === '+' || event.key === '=') this.step(1);
        else if (event.key === '-') this.step(-1);
        else return;
        event.preventDefault();
    };
}

export const windowsZoom = new WindowsZoom();
