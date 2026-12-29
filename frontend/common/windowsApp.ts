// Réglages propres à l'appli Windows (Tauri) : démarrage avec Windows et langue du menu de l'icône près de l'horloge.
// Le web et le mobile n'en voient rien. Les commandes Rust sont dans src-tauri/src/tray.rs.

type Invoke = (command: string, args: Record<string, unknown>) => Promise<unknown>;

/** Commandes de l'appli Windows ; null dans un navigateur ou sur téléphone. */
export function invoker(): Invoke | null {
    const internals = window.__TAURI_INTERNALS__;
    if (internals) return (command, args) => internals.invoke(command, args);
    const core = window.__TAURI__?.core;
    return core ? (command, args) => core.invoke(command, args) : null;
}

export interface WindowsAppService {
    /** Vrai seulement dans l'appli Windows. */
    available(): boolean;
    autostartEnabled(): Promise<boolean>;
    /** Renvoie l'état réellement inscrit dans Windows après le changement. */
    setAutostart(enabled: boolean): Promise<boolean>;
}

export const windowsAppService: WindowsAppService = {
    available: () => invoker() !== null,
    async autostartEnabled() {
        const invoke = invoker();
        if (!invoke) return false;
        return Boolean(await invoke('autostart_status', {}));
    },
    async setAutostart(enabled) {
        const invoke = invoker();
        if (!invoke) throw new Error('unsupported');
        return Boolean(await invoke('autostart_set', {enabled}));
    },
};

/** Menu et notifications de l'icône Windows dans la langue de l'interface. Sans effet hors de l'appli Windows. */
export function syncWindowsAppLanguage(lang: string): void {
    const invoke = invoker();
    if (!invoke) return;
    invoke('set_ui_language', {lang: lang === 'en' ? 'en' : 'fr'}).catch(err => {
        console.warn('[WindowsApp] Langue du menu non transmise :', err);
    });
}
