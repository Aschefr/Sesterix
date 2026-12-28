import type {Meta, StoryObj} from '@storybook/react-vite';
import {expect, fn, waitFor} from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import {BackgroundSyncButton, publishBackgroundSync} from './BackgroundSyncButton';
import {syncController} from './sync';

export default {
    title:'Banque/Relevé en arrière-plan', component:BackgroundSyncButton,
    args:{cockpit:true, t:key => (fr as Record<string,string>)[key] ?? key, run:fn()},
    beforeEach() {
        publishBackgroundSync({phase:'idle', available:true, label:null, progress:4, refining:false});
        return () => publishBackgroundSync({phase:'idle', available:undefined, label:null, progress:4, refining:false});
    },
} satisfies Meta<typeof BackgroundSyncButton>;

export const Progress: StoryObj<typeof BackgroundSyncButton> = {
    play:async ({canvas, userEvent, args}) => {
        const button = canvas.getByRole('button');
        await userEvent.tab();
        await userEvent.keyboard('{Enter}');
        await expect(args.run).toHaveBeenCalledTimes(1);
        publishBackgroundSync({phase:'syncing', label:'Banque <locale> · Livret', progress:63.25});
        await waitFor(() => expect(button).toBeDisabled());
        await expect(button).toHaveTextContent('Banque <locale> · Livret');
        await expect(button.style.getPropertyValue('--sync-progress')).toBe('63.25%');
        await expect(button).toHaveStyle({pointerEvents:'none'});
        await expect(args.run).toHaveBeenCalledTimes(1);
        publishBackgroundSync({phase:'success', label:null});
        await waitFor(() => expect(button).toHaveTextContent(fr.bank_sync_progress_done));
        await userEvent.click(button);
        await expect(args.run).toHaveBeenCalledTimes(2);
        publishBackgroundSync({phase:'idle', refining:true});
        await waitFor(() => expect(button).toHaveTextContent(fr.bank_sync_refining));
        publishBackgroundSync({available:false});
        await waitFor(() => expect(button).not.toBeVisible());
    },
};

// Au déverrouillage du coffre, la banque envoie une demande sur le téléphone : le relevé l'attend.
// Le bouton le dit, le message ne s'affiche qu'une fois, et « Valider » ne relance pas un second relevé
// (il enverrait une seconde demande).
export const WaitingForPhoneApproval: StoryObj<typeof BackgroundSyncButton> = {
    beforeEach() {
        const previous = {API: window.API, i18n: window.i18n};
        const progress = {total: 1, done: 0, current: 'Banque <locale>', phase: 'approval'};
        Object.assign(window, {
            API: {get: fn(async () => ({is_running: true, progress}))},
            i18n: {t: (key: string) => (fr as Record<string, string>)[key]},
        });
        return () => { Object.assign(window, previous); };
    },
    play: async ({canvas}) => {
        const showToast = fn();
        const startFreshSync = fn();
        const host = Object.assign({}, syncController, {
            connections: [{id: 1, is_active: true}], showToast, ensureModalsExist: fn(), _startFreshSync: startFreshSync,
        }) as unknown as typeof syncController & {connections: unknown[]};
        const progress = {total: 1, done: 0, current: 'Banque <locale>', phase: 'approval' as const};
        host.setButtonsState('syncing');
        host._updateSyncProgress(progress);
        host._updateSyncProgress({...progress, current_elapsed: 30});
        const button = canvas.getByRole('button');
        await waitFor(() => expect(button).toHaveTextContent(`Banque <locale> · ${fr.bank_sync_phase_approval}`));
        await expect(showToast).toHaveBeenCalledOnce();
        await expect(showToast).toHaveBeenCalledWith(fr.bank_sync_approval_waiting.replace('{bank}', 'Banque <locale>'), 'info');

        await host.promptAndSync(1);
        await expect(startFreshSync).not.toHaveBeenCalled();
        await expect(showToast).toHaveBeenLastCalledWith(fr.bank_sync_already_running, 'info');
        host._stopSyncPollingTracker();
    },
};

// Première connexion ratée : aucun compte n'est associé, « Synchroniser » mène au choix des comptes
export const StatementWithoutLinkedAccount: StoryObj = {
    beforeEach: () => {
        const previous = {API: window.API, i18n: window.i18n};
        Object.assign(window, {API: {get: fn(async () => ({is_running: false}))}, i18n: {t: (key: string) => (fr as Record<string, string>)[key]}});
        return () => { Object.assign(window, previous); };
    },
    play: async () => {
        const [showToast, startFreshSync, openMappingModal] = [fn(), fn(), fn()];
        const host = (mapping: string | null) => Object.assign({}, syncController, {
            connections: [{id: 1, is_active: true, account_mapping: mapping}], showToast, openMappingModal,
            ensureModalsExist: fn(), getCachedPreview: () => null, _startFreshSync: startFreshSync,
        }) as unknown as typeof syncController;
        for (const none of [null, '{}']) await host(none).promptAndSync(1);
        await expect(openMappingModal).toHaveBeenCalledTimes(2);
        await expect(openMappingModal).toHaveBeenCalledWith(1);
        await expect(showToast).toHaveBeenCalledWith(fr.bank_sync_link_first, 'info');
        await expect(startFreshSync).not.toHaveBeenCalled();
        await host('{"0001": 2}').promptAndSync(1);
        await expect(startFreshSync).toHaveBeenCalledWith(1);
    },
};
