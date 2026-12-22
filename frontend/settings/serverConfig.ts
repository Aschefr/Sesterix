import {handleSystemBack, type SystemBackStep} from '../layout/systemBack';
import {startEdgeSwipeBack} from '../layout/edgeSwipeBack';
import {api as localApi} from '../common/api';
import {forgetBankSecretsOfServer} from '../common/bankCaches';
import {forgetSystemNotificationsOnDevice} from '../notifications/systemNotifications';
export interface FoundServer {ip: string; port: string; name: string; version: string}
export interface CfAccessCredentials {clientId: string; clientSecret: string}
// server_config.js - Remote Server, Local Network Auto-Discovery & Offline Store Demo Mode

import {demoResponse} from './offlineDemo';
interface ServerSession {host: string; port: string; autoScan: boolean; cfClientId?: string; cfClientSecret?: string}
let session: ServerSession | null = null;
const listeners = new Set<() => void>();
function setSession(value: ServerSession | null) {
    session = value;
    listeners.forEach(listener => listener());
}
export const serverDialogSession = {
    get: () => session,
    subscribe(listener: () => void) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    },
};

function originOf(url: string) {
    try { return new URL(url).origin; } catch { return url; }
}

export const ServerConfig = {
    isDemoMode() {
        return localStorage.getItem('omnibank_demo_mode') === 'true';
    },

    enableDemoMode() {
        localStorage.setItem('omnibank_demo_mode', 'true');
        localStorage.removeItem('omnibank_server_url');
        this.closeModal();
        window.location.reload();
    },

    disableDemoMode() {
        localStorage.removeItem('omnibank_demo_mode');
        this.openModal({ autoScan: true });
    },

    handleDemoRequest(url: string, config: RequestInit = {}) {
        return demoResponse(url, config);
    },

    openModal({autoScan = false} = {}) {
        const saved = API.getBaseUrl();
        const hostname = window.location.hostname;
        let host = saved || (hostname === 'localhost' || hostname === '127.0.0.1' ? '' : hostname);
        let port = window.location.port || '8434';
        if (saved) {
            try {
                const parsed = new URL(saved);
                // Sans le « https:// », un port autre que 443 repartait en clair
                host = parsed.protocol === 'https:' && parsed.port ? `https://${parsed.hostname}` : parsed.hostname;
                port = parsed.port || (parsed.protocol === 'https:' ? '443' : '8434');
            } catch {}
        }
        // Le jeton n'est proposé que pour le serveur auquel il est lié
        const bound = saved ? ((typeof API !== 'undefined' && API.getCfAccessHeaders) ? API.getCfAccessHeaders(saved) : localApi.getCfAccessHeaders(saved)) : {};
        setSession({host, port, autoScan, cfClientId: bound['CF-Access-Client-Id'] ?? '', cfClientSecret: bound['CF-Access-Client-Secret'] ?? ''});
    },

    closeModal() {
        setSession(null);
    },

    async testConnection(host: string, port: string, signal?: AbortSignal, cfCreds?: CfAccessCredentials) {
        const cleanHost = host.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
        const protocol = host.startsWith('https://') || port === '443' ? 'https' : 'http';
        const omitPort = protocol === 'https' && (!port || port === '443');
        const url = cleanHost.includes(':') || omitPort ? `${protocol}://${cleanHost}` : `${protocol}://${cleanHost}:${port}`;
        const controller = new AbortController();
        const cancel = () => controller.abort();
        if (signal?.aborted) cancel();
        else signal?.addEventListener('abort', cancel, {once:true});
        const timeout = setTimeout(cancel, 4000);
        const fetchFn = window._originalFetch || window.fetch;
        const headers: Record<string, string> = {Accept: 'application/json'};
        // Jeton saisi dans la fenêtre : seulement en https. Jeton enregistré : seulement vers son serveur.
        if (cfCreds) {
            if (url.startsWith('https://') && cfCreds.clientId.trim() && cfCreds.clientSecret.trim()) {
                headers['CF-Access-Client-Id'] = cfCreds.clientId.trim();
                headers['CF-Access-Client-Secret'] = cfCreds.clientSecret.trim();
            }
        } else {
            Object.assign(headers, (typeof API !== 'undefined' && API.getCfAccessHeaders) ? API.getCfAccessHeaders(url) : localApi.getCfAccessHeaders(url));
        }
        const options = {signal: controller.signal, headers};
        try {
            let response = await fetchFn(url + '/api/system/discovery', options).catch(() => null);
            if (!response?.ok) response = await fetchFn(url + '/api/version', options);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const {version = 'Inconnue', name = 'Sesterix'} = await response.json();
            return {url, version, name};
        } finally {
            clearTimeout(timeout);
            signal?.removeEventListener('abort', cancel);
        }
    },

    saveConnection(url: string, cfCreds?: CfAccessCredentials) {
        localStorage.removeItem('omnibank_demo_mode');
        const previous = API.getBaseUrl();
        API.setBaseUrl(url);
        // Les sessions ouvertes chez l'ancien serveur ne partent pas vers le nouveau : le PIN y sera redemandé
        if (previous && originOf(previous) !== originOf(url)) {
            localStorage.removeItem('omni_session_tokens');
            localStorage.removeItem('omni_session_token');
            forgetBankSecretsOfServer();
        }
        if (cfCreds) {
            if (typeof API !== 'undefined' && API.setCfAccessCredentials) API.setCfAccessCredentials(cfCreds.clientId, cfCreds.clientSecret, url);
            else localApi.setCfAccessCredentials(cfCreds.clientId, cfCreds.clientSecret, url);
        }
        if (typeof showToast === 'function') showToast(window.i18n.tp('server_connection_saved', {url}), 'success');
        this.closeModal();
        setTimeout(() => window.location.reload(), 500);
    },

    async getLocalIPSubnets(signal?: AbortSignal) {
        const subnets = new Set(['192.168.1', '192.168.0']);
        return new Promise<string[]>((resolve) => {
            try {
                const pc = new RTCPeerConnection({ iceServers: [] });
                let finished = false;
                const finish = () => {
                    if (finished) return;
                    finished = true;
                    clearTimeout(timer);
                    signal?.removeEventListener('abort', finish);
                    pc.onicecandidate = null;
                    pc.close();
                    resolve(Array.from(subnets));
                };
                const timer = setTimeout(finish, 800);
                if (signal?.aborted) { finish(); return; }
                signal?.addEventListener('abort', finish, {once:true});
                pc.onicecandidate = (event) => {
                    if (!event.candidate?.candidate) {
                        finish();
                        return;
                    }
                    const cand = event.candidate.candidate;
                    const match = cand.match(/([0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3})/);
                    if (match) {
                        const ip = match[1];
                        if (!ip.startsWith('127.') && !ip.startsWith('0.')) {
                            const prefix = ip.split('.').slice(0, 3).join('.');
                            subnets.add(prefix);
                        }
                    }
                };
                try {
                    pc.createDataChannel('omnibank_discovery');
                    pc.createOffer().then(offer => finished ? undefined : pc.setLocalDescription(offer)).catch(finish);
                } catch { finish(); }
            } catch(e) {
                resolve(Array.from(subnets));
            }
        });
    },

    async discoverServers(inputHost: string, port: string, signal?: AbortSignal) {
        const found:FoundServer[] = [];
        const fetchFn = window._originalFetch || window.fetch;

        // Candidats prioritaires : mDNS .local et boucle locale
        const candidates = ['sesterix.local', 'omnibank.local', 'unraid.local', 'localhost', '127.0.0.1'];
        const currentHost = window.location.hostname;

        const addHostAndSubnet = (hostStr:string) => {
            if (!hostStr) return;
            const clean = hostStr.replace(/^https?:\/\//i, '').replace(/:.*$/, '').replace(/\/.*$/, '').trim();
            if (!clean || candidates.includes(clean)) return;
            candidates.push(clean);

            if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(clean)) {
                const parts = clean.split('.');
                const prefix = `${parts[0]}.${parts[1]}.${parts[2]}`;
                for (let i = 1; i <= 254; i++) {
                    const ip = `${prefix}.${i}`;
                    if (!candidates.includes(ip)) candidates.push(ip);
                }
            } else if (/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(clean)) {
                for (let i = 1; i <= 254; i++) {
                    const ip = `${clean}.${i}`;
                    if (!candidates.includes(ip)) candidates.push(ip);
                }
            }
        };

        addHostAndSubnet(inputHost);
        addHostAndSubnet(currentHost);

        const detectedSubnets = await this.getLocalIPSubnets(signal);
        if (signal?.aborted) return [];
        detectedSubnets.forEach(prefix => {
            for (let i = 1; i <= 254; i++) {
                const ip = `${prefix}.${i}`;
                if (!candidates.includes(ip)) candidates.push(ip);
            }
        });

        const checkServer = async (ip:string) => {
            const controller = new AbortController();
            const cancel = () => controller.abort();
            if (signal?.aborted) return null;
            signal?.addEventListener('abort', cancel, {once:true});
            const tid = setTimeout(cancel, 1100);
            try {
                let res = await fetchFn(`http://${ip}:${port}/api/system/discovery`, { signal: controller.signal }).catch(() => null);
                if (!res || !res.ok) {
                    res = await fetchFn(`http://${ip}:${port}/api/version`, { signal: controller.signal });
                }
                if (res && res.ok) {
                    const json = await res.json();
                    return {
                        ip,
                        port,
                        name: json.name || 'Sesterix',
                        version: json.version || '?'
                    };
                }
            } catch {} finally {
                clearTimeout(tid);
                signal?.removeEventListener('abort', cancel);
            }
            return null;
        };

        const chunkSize = 30;
        for (let i = 0; !signal?.aborted && i < candidates.length; i += chunkSize) {
            const batch = candidates.slice(i, i + chunkSize);
            const results = await Promise.all(batch.map(ip => checkServer(ip)));
            results.forEach(r => {
                if (r && !found.some(existing => existing.ip === r.ip && existing.port === r.port)) {
                    found.push(r);
                }
            });
            if (found.length > 0 && i >= 60) break;
        }

        return found;
    },

    async resetLocalAppData() {
        await forgetSystemNotificationsOnDevice().catch(() => {});
        try {
            localStorage.removeItem('omnibank_server_url');
            localStorage.removeItem('omnibank_demo_mode');
            localStorage.clear();
            sessionStorage.clear();
        } catch (e) {}
        this.closeModal();
        window.location.reload();
    },

    initNativeBridge() {
        if (typeof window === 'undefined' || !window.Capacitor) return;
        try {
            const cap = window.Capacitor;
            const plugins = cap.Plugins || {};
            let splashTimer: ReturnType<typeof setTimeout> | undefined;
            let removeBack: (() => void) | undefined;
            let active = true;
            if (plugins.SplashScreen && typeof plugins.SplashScreen.hide === 'function') {
                splashTimer = setTimeout(() => plugins.SplashScreen?.hide().catch(() => {}), 300);
            }
            if (plugins.StatusBar && typeof plugins.StatusBar.setBackgroundColor === 'function') {
                plugins.StatusBar.setBackgroundColor({ color: '#0b1120' }).catch(() => {});
            }
            const back = (): SystemBackStep => {
                if (!active) return 'overlay';
                if (serverDialogSession.get()) {
                    this.closeModal();
                    return 'overlay';
                }
                return handleSystemBack();
            };
            // iOS : balayage depuis le bord gauche, même chemin que le retour Android
            const stopEdgeSwipe = cap.getPlatform?.() === 'ios' ? startEdgeSwipeBack(back) : undefined;
            if (plugins.App && typeof plugins.App.addListener === 'function') {
                const handle: unknown = plugins.App.addListener('backButton', () => {
                    if (back() !== 'exit' || !active) return;
                    if (typeof plugins.App?.minimizeApp === 'function') {
                        plugins.App.minimizeApp().catch(() => {});
                    }
                });
                void Promise.resolve(handle).then(subscription => {
                    if (!subscription || typeof subscription !== 'object' || !('remove' in subscription) || typeof subscription.remove !== 'function') return;
                    const unsubscribe = subscription.remove.bind(subscription);
                    const remove = () => { void Promise.resolve(unsubscribe()).catch(() => {}); };
                    if (active) removeBack = remove;
                    else remove();
                }).catch(() => {});
            }
            return () => {
                active = false;
                clearTimeout(splashTimer);
                removeBack?.();
                stopEdgeSwipe?.();
            };
        } catch (e) {}
    }
};
