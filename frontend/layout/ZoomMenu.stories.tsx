import type {Meta, StoryObj} from '@storybook/react-vite';
import {expect, fireEvent, fn} from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import {WindowsZoom} from '../common/windowsZoom';
import {ZoomMenu} from './ZoomMenu';

const invoke = fn();
const t = (key: string) => (fr as Record<string, string>)[key] ?? key;
let zoom: WindowsZoom;
let stop: () => void;

function windowsApp(present: boolean) {
    return () => {
        const internals = window.__TAURI_INTERNALS__;
        const saved = localStorage.getItem('sesterix_zoom');
        invoke.mockReset().mockResolvedValue(null);
        if (present) window.__TAURI_INTERNALS__ = {invoke} as unknown as typeof window.__TAURI_INTERNALS__;
        else delete window.__TAURI_INTERNALS__;
        localStorage.setItem('sesterix_zoom', '80');
        zoom = new WindowsZoom();
        stop = zoom.start();
        return () => {
            stop();
            window.__TAURI_INTERNALS__ = internals;
            if (saved === null) localStorage.removeItem('sesterix_zoom');
            else localStorage.setItem('sesterix_zoom', saved);
        };
    };
}
const applied = () => invoke.mock.calls.map(([, args]) => args.value);

export default {
    title: 'Navigation/Taille de l’affichage',
    component: ZoomMenu,
    render: () => <div className="header-actions" style={{justifyContent: 'flex-end', padding: '8px 8px 340px'}}><ZoomMenu zoom={zoom} t={t}/></div>,
} satisfies Meta<typeof ZoomMenu>;

export const MenuAndShortcuts: StoryObj = {
    beforeEach: windowsApp(true),
    play: async ({canvas, userEvent}) => {
        await expect(applied()).toEqual([0.8]);
        await userEvent.click(canvas.getByTitle(fr.tooltip_zoom));
        await expect(canvas.getByRole('button', {name: /^80 %/})).toHaveAttribute('aria-pressed', 'true');
        await userEvent.click(canvas.getByRole('button', {name: /^90 %/}));
        await expect(invoke).toHaveBeenLastCalledWith('plugin:webview|set_webview_zoom', {label: 'main', value: 0.9});
        await expect(localStorage.getItem('sesterix_zoom')).toBe('90');
        await expect(canvas.queryByRole('button', {name: /^90 %/})).toBeNull();

        // Molette seule : la page défile. Avec Ctrl : un cran par geste, même si la molette envoie plusieurs événements
        await fireEvent.wheel(document.body, {deltaY: 100});
        await fireEvent.wheel(document.body, {deltaY: 100, ctrlKey: true});
        await fireEvent.wheel(document.body, {deltaY: 100, ctrlKey: true});
        await expect(applied()).toEqual([0.8, 0.9, 0.8]);

        await fireEvent.keyDown(document.body, {key: '-', ctrlKey: true});
        await fireEvent.keyDown(document.body, {key: '-', ctrlKey: true});
        await expect(applied().at(-1)).toBe(0.7);
        await fireEvent.keyDown(document.body, {key: '+', ctrlKey: true, altKey: true});
        await expect(applied().at(-1)).toBe(0.7);
        await fireEvent.keyDown(document.body, {key: 'à', code: 'Digit0', ctrlKey: true});
        await expect(applied().at(-1)).toBe(1);
        await expect(canvas.getByTitle(fr.tooltip_zoom)).not.toHaveClass('toggle-active');
        await userEvent.click(canvas.getByTitle(fr.tooltip_zoom));
    },
};

export const HiddenInABrowser: StoryObj = {
    beforeEach: windowsApp(false),
    play: async ({canvas}) => {
        await expect(canvas.queryByRole('button')).toBeNull();
        await fireEvent.wheel(document.body, {deltaY: 100, ctrlKey: true});
        await expect(invoke).not.toHaveBeenCalled();
    },
};
