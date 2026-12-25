import {useState} from 'react';
import type {Meta, StoryObj} from '@storybook/react-vite';
import {expect, fn, waitFor} from 'storybook/test';
import {chatLifecycle} from './lifecycle';
import {chatSessions} from './sessions';

function SessionNavigation() {
    const [visible, setVisible] = useState('');
    const [chat] = useState(() => ({
        ...chatSessions, _routeRevision: 1, _routeMounted: true, _generationPollTimer: null,
        activeSessionId: null as number | null, messages: [] as {content: string}[],
        _entityCache: {}, _stopCompressionPolling() {}, _checkCompressionStatus() {}, renderSidebarList() {},
        renderHistory() { setVisible(this.messages.map(message => message.content).join(' ')); },
    }));
    return <>
        <button onClick={() => void chat.selectSession(1)}>Budget</button>
        <button onClick={() => void chat.selectSession(2)}>Épargne</button>
        <output>{visible}</output>
    </>;
}

export default {title: 'Écrans/Assistant/Navigation', component: SessionNavigation, parameters: {privacyExample: 'output'}} satisfies Meta<typeof SessionNavigation>;

export const LateHistory: StoryObj<typeof SessionNavigation> = {
    play: async ({canvas, userEvent}) => {
        const originalFetch = window.fetch;
        const previousApi = Object.getOwnPropertyDescriptor(window, 'API');
        const previousI18n = Object.getOwnPropertyDescriptor(window, 'i18n');
        const storage = window.ProfileSessionStorage ?? sessionStorage;
        const previousSession = storage.getItem('chatActiveSessionId');
        let finishBudget!: (response: Response) => void;
        const budget = new Promise<Response>(resolve => { finishBudget = resolve; });
        const messages = (content: string) => Response.json({messages: [{role: 'assistant', content}]});
        const get = fn(async () => ({generating: false}));
        try {
            window.fetch = (input, options) => {
                const url = String(input);
                if (url.includes('/sessions/1/messages')) return budget;
                if (url.includes('/sessions/2/messages')) return Promise.resolve(messages('Épargne 205,75 €'));
                return originalFetch(input, options);
            };
            Object.defineProperty(window, 'API', {configurable: true, value: {get}});
            Object.defineProperty(window, 'i18n', {configurable: true, value: {lang: 'fr'}});
            await userEvent.click(canvas.getByRole('button', {name: 'Budget'}));
            await userEvent.click(canvas.getByRole('button', {name: 'Épargne'}));
            await waitFor(() => expect(canvas.getByRole('status')).toHaveTextContent('Épargne 205,75 €'));
            finishBudget(messages('Budget 12,75 €'));
            await budget;
            await new Promise(resolve => setTimeout(resolve, 0));
            await expect(canvas.getByRole('status')).toHaveTextContent('Épargne 205,75 €');
            await expect(get).toHaveBeenCalledOnce();
            await expect(get).toHaveBeenCalledWith('/api/chat/sessions/2/generating');
        } finally {
            if (previousSession == null) storage.removeItem('chatActiveSessionId');
            else storage.setItem('chatActiveSessionId', previousSession);
            window.fetch = originalFetch;
            if (previousApi) Object.defineProperty(window, 'API', previousApi);
            else Reflect.deleteProperty(window, 'API');
            if (previousI18n) Object.defineProperty(window, 'i18n', previousI18n);
            else Reflect.deleteProperty(window, 'i18n');
        }
    },
};

export const GeneratedTitleCleanup: StoryObj<typeof SessionNavigation> = {
    play: async () => {
        const clearTimer = window.clearTimeout;
        const cleared: (number | undefined)[] = [];
        const chat = {...chatLifecycle, _activeAbortController:null, _generationPollTimer:null,
            _stopCompressionPolling:fn(), loadSessions:fn(async () => {}), _routeMounted:true, _routeRevision:3};
        try {
            window.clearTimeout = token => { if (typeof token === 'number') cleared.push(token); clearTimer.call(window,token); };
            chat.refreshGeneratedTitle(2);
            await expect(chat._titleRefreshTimer).toBeNull();
            chat.refreshGeneratedTitle(3);
            const previous = chat._titleRefreshTimer!;
            await expect(previous).toEqual(expect.any(Number));
            chat.refreshGeneratedTitle(3);
            await expect(cleared).toContain(previous);
            const current = chat._titleRefreshTimer!;
            chat.destroy();
            await expect(cleared).toContain(current);
            chat.refreshGeneratedTitle(3);
            await expect(chat._titleRefreshTimer).toBeNull();
            await expect(chat.loadSessions).not.toHaveBeenCalled();
        } finally {
            window.clearTimeout = clearTimer;
            if (chat._titleRefreshTimer !== null) clearTimer(chat._titleRefreshTimer);
        }
    },
};
