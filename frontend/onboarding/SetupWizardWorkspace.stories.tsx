import {useState} from 'react';
import type {Meta,StoryObj} from '@storybook/react-vite';
import fr from '../../static/i18n/fr.json';
import {expect,spyOn,waitFor} from 'storybook/test';
import {SetupWizardWorkspace} from './SetupWizardWorkspace';
import {setupWizard} from './setupWizard';
import {wizardSurface} from './wizardSurface';
import {defaultAutomation} from './wizardAutomation';
import {DisplayPreferences} from '../layout/displayPreferences';
import {ProfileStorage} from '../common/browserState';

export default {title:'Setup/Workspace',component:SetupWizardWorkspace} satisfies Meta<typeof SetupWizardWorkspace>;
export const RemoveBrowserListeners:StoryObj<typeof SetupWizardWorkspace> = {
    render:function Workspace() {
        const [mounted,setMounted] = useState(true);
        return <><button onClick={() => setMounted(false)}>Unmount</button>{mounted && <SetupWizardWorkspace/>}</>;
    },
    play:async ({canvas,userEvent}) => {
        const fetchStatus = spyOn(setupWizard,'demoActive').mockResolvedValue(false);
        const detachVisibility = spyOn(document,'removeEventListener');
        const detachMutation = spyOn(window,'removeEventListener');
        try {
            window.dispatchEvent(new Event('omnibank:data:mutated'));
            await expect(fetchStatus).toHaveBeenCalled();
            await userEvent.click(canvas.getByRole('button',{name:'Unmount'}));
            await expect(detachVisibility).toHaveBeenCalledWith('visibilitychange',expect.any(Function));
            await expect(detachMutation).toHaveBeenCalledWith('omnibank:data:mutated',expect.any(Function));
            fetchStatus.mockClear();
            window.dispatchEvent(new Event('omnibank:data:mutated'));
            await expect(fetchStatus).not.toHaveBeenCalled();
        } finally {fetchStatus.mockRestore();detachVisibility.mockRestore();detachMutation.mockRestore();}
    },
};

/** L'assistant couvre l'en-tête : il porte son propre bouton du mode privé, dès le premier écran. */
export const PrivateModeFromTheFirstStep:StoryObj<typeof SetupWizardWorkspace> = {
    beforeEach() {
        const app = window.app, i18n = window.i18n, profile = ProfileStorage.getActiveProfileId();
        ProfileStorage.init('storybook-wizard');
        const displayPreferences = new DisplayPreferences(() => {});
        displayPreferences.load();
        window.app = {config:{},displayPreferences} as unknown as typeof window.app;
        window.i18n = {t:(key:string) => (fr as Record<string,string>)[key] ?? key,lang:'fr'} as unknown as typeof window.i18n;
        return () => {
            ProfileStorage.remove('omni_privacy');
            ProfileStorage.init(profile);
            window.app = app;
            window.i18n = i18n;
            document.body.classList.remove('privacy-mode');
        };
    },
    play:async ({userEvent}) => {
        const demo = spyOn(setupWizard,'demoActive').mockResolvedValue(false);
        try {
            wizardSurface.current!.show(defaultAutomation());
            const button = await waitFor(() => {
                const found = document.querySelector<HTMLButtonElement>('#setupWizardOverlay .wizard-privacy-btn');
                if (!found) throw new Error('Bouton du mode privé absent de l’assistant');
                return found;
            });
            await expect(button).toHaveAttribute('aria-pressed','false');
            await userEvent.click(button);
            await expect(button).toHaveAttribute('aria-pressed','true');
            await expect(document.body).toHaveClass('privacy-mode');
            await expect(ProfileStorage.get('omni_privacy')).toBe('true');
        } finally {demo.mockRestore();}
    },
};
