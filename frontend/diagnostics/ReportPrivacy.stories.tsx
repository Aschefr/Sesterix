import type {Meta, StoryObj} from '@storybook/react-vite';
import {expect, spyOn} from 'storybook/test';
import cases from '../../tests/report_privacy_cases.json';
import {errorReporter} from './errorReporter';
import {composeReportMail, mailLink} from './reportMail';
import {sanitizeReportText} from './sanitize';

export default {title:'Configuration/Contenu du rapport', render:() => <p>Vérifications sans écran</p>} satisfies Meta;

/** Les mêmes exemples sont vérifiés côté serveur (tests/test_diagnostics.py). */
export const SharedCases: StoryObj = {
    play: async () => {
        for (const example of cases) await expect(sanitizeReportText(example.in)).toBe(example.out);
        await expect(sanitizeReportText(`at x (${location.origin}/static/js/react/sesterix.js?v=1.2.3:12:34)`)).toBe('at x (app:/static/js/react/sesterix.js:12:34)');
        await expect(sanitizeReportText(`Unexpected token 'M', "MARTIN 12"... is not valid JSON`)).not.toContain('MARTIN');
    },
};

const REPORT = '**App Version:** `v1.2.3`  \n**Execution Mode:** `Docker Container`  \n**Operating System:** `Linux`  \n';

export const NothingPrivateInTheReport: StoryObj = {
    play: async () => {
        const previous = {api:window.API, get:window.API?.get};
        const reporter = {...errorReporter, _frontendErrors:[], _breadcrumbs:[], _consoleLogs:[]};
        window.API = {...window.API, get:async () => ({bank_connections:[{label:'Compte de Camille', backend:'demo', is_active:true}]})} as unknown as typeof window.API;
        try {
            reporter.recordApiError('http://localhost/api/transactions?search=CAMILLE', 409, "Compte 'Livret Camille' : solde 1 234,56 €");
            reporter.recordFrontendError({type:'JS_ERROR', timestamp:'', message:'IBAN FR14 2004 1010 0505 0001 3M02 606'});
            const automatic = await reporter.generateMarkdownReport("Erreur sur 'Livret Camille' : 1 234,56 €");
            for (const secret of ['amille', 'CAMILLE', '234,56', '3M02']) await expect(automatic).not.toContain(secret);
            await expect(automatic).toContain('/api/transactions');
            const typed = await reporter.generateMarkdownReport('Le solde affiche 100 € au lieu de 90 €, compte 00099887760', {typed:true});
            await expect(typed).toContain('100 € au lieu de 90 €');
            await expect(typed).not.toContain('00099887760');
        } finally { window.API = previous.api; }
    },
};

export const MailStaysShortEnough: StoryObj = {
    play: async () => {
        const link = mailLink(REPORT, 'Problème « à répéter » 🐛 '.repeat(200), 'Coller le rapport ici :');
        await expect(link.length).toBeLessThanOrEqual(1900);
        const url = new URL(link);
        await expect(url.pathname).toBe('contact@amify-studio.fr');
        await expect(url.searchParams.get('subject')).toContain('Sesterix v1.2.3 : Problème');
        await expect(url.searchParams.get('body')).toContain('v1.2.3 · Docker Container · Linux');
        await expect(url.searchParams.get('body')).toContain('Coller le rapport ici :');
    },
};

export const MailOpensEvenWhenCopyIsRefused: StoryObj = {
    play: async () => {
        const links: string[] = [];
        const previous = {api:window.API, i18n:window.i18n};
        window.API = {...window.API, isAndroidApp:() => false} as typeof window.API;
        window.i18n = {...window.i18n, t:(key: string) => key} as typeof window.i18n;
        const click = spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { links.push(this.href); });
        const copy = spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('refusé'));
        const fallback = spyOn(document, 'execCommand').mockReturnValue(false);
        try {
            await expect(await composeReportMail(REPORT, 'Exemple')).toBe('opened');
            fallback.mockReturnValue(true);
            await expect(await composeReportMail(REPORT, 'Exemple')).toBe('copied');
            await expect(links).toHaveLength(2);
        } finally { window.API = previous.api; window.i18n = previous.i18n; click.mockRestore(); copy.mockRestore(); fallback.mockRestore(); }
    },
};

/** Appli Windows : rapport joint par Thunderbird ; sinon le lien de mail et la copie. */
export const WindowsAttachesTheReport: StoryObj = {
    play: async () => {
        const previous = {api:window.API, i18n:window.i18n, tauri:window.__TAURI_INTERNALS__};
        const calls: string[] = [];
        let accepted: unknown = true;
        window.API = {...window.API, isAndroidApp:() => false} as typeof window.API;
        window.i18n = {...window.i18n, t:(key: string) => key} as typeof window.i18n;
        window.__TAURI_INTERNALS__ = {invoke:async (command: string, args: Record<string, unknown>) => {
            calls.push(command);
            if (command !== 'report_mail') return null;
            await expect(args.report).toBe(REPORT);
            if (accepted instanceof Error) throw accepted;
            return accepted;
        }} as unknown as typeof window.__TAURI_INTERNALS__;
        const copy = spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
        try {
            await expect(await composeReportMail(REPORT, 'Exemple')).toBe('attached');
            await expect(calls).toEqual(['report_mail']);
            for (accepted of [false, new Error('commande absente')]) {
                calls.length = 0;
                await expect(await composeReportMail(REPORT, 'Exemple')).toBe('copied');
                await expect(calls).toEqual(['report_mail', 'plugin:shell|open']);
            }
        } finally { window.API = previous.api; window.i18n = previous.i18n; window.__TAURI_INTERNALS__ = previous.tauri; copy.mockRestore(); }
    },
};
