import {useState} from 'react';
import {chatActivity} from './activity';
import {reportDraft, submitChatDraft} from './reportDraft';
import {streamLines} from './stream';
import {submitChatAction} from './actionControls';
import {closestTransaction} from './actionPreviews';
import {chatScroll,installAutoScrollPreference,canResumeScroll} from './scrollState';
import {ReplyVersions} from './ChatTimeline';
import {extractActions} from './messageContent';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, fn, spyOn, waitFor } from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import { ChatScreen, type ChatActions } from './ChatScreen';

const actions: ChatActions = {
    loadMessages: fn(async()=>{}), pageLeaving: fn(), pageVisibilityChanged: fn(),
    changeSessionRole: fn(async()=>{}),
    createNewSession: fn(async()=>{}), sendMessage: fn(), sendCaptures: fn(async()=>{}),
    stopGeneration: fn(), toggleAutoScroll: fn(),
    selectSession: fn(), saveSessionRename: fn(async()=>true),
    regenerateSessionTitle: fn(async()=>{}), confirmDeleteSession: fn(async()=>true),
    confirmDeleteGroup: fn(async()=>true),
};
const sidebar = {
    groups: [{ key: 'today', title: fr.chat_section_today, items: [{ id: 1, title: 'Budget familial', role: 'advisor' }] }],
    activeSessionId: 1,
};
export default { title: 'Écrans/Assistant', component: ChatScreen, parameters: {privacyExample: 'output, p'},
    args: { actions, sidebar, t: key => (fr as Record<string, string>)[key] ?? key } } satisfies Meta<typeof ChatScreen>;
type Story = StoryObj<typeof ChatScreen>;

export const RouteListenerCleanup: Story = {
    args: {actions: {...actions, activeSessionId: 1}},
    render: function RouteHarness(args) {
        const [mounted, setMounted] = useState(true);
        return <><button onClick={() => setMounted(!mounted)}>Changer de vue</button>
            {mounted && <ChatScreen {...args}/>}</>;
    },
    play: async ({canvas, userEvent, args}) => {
        const notify = (id: number) => window.dispatchEvent(new CustomEvent('chat:variant_ready', {detail: {session_id: id}}));
        function dispatchPageEvents() {
            document.dispatchEvent(new Event('visibilitychange'));
            window.dispatchEvent(new Event('pagehide'));
            window.dispatchEvent(new Event('beforeunload'));
        }
        notify(8);
        await expect(args.actions.loadMessages).not.toHaveBeenCalled();
        notify(1);
        dispatchPageEvents();
        await expect(args.actions.loadMessages).toHaveBeenCalledOnce();
        await expect(args.actions.pageVisibilityChanged).toHaveBeenCalledOnce();
        await expect(args.actions.pageLeaving).toHaveBeenCalledTimes(2);
        await userEvent.click(canvas.getByRole('button', {name: 'Changer de vue'}));
        notify(1);
        dispatchPageEvents();
        await expect(args.actions.loadMessages).toHaveBeenCalledOnce();
        await expect(args.actions.pageVisibilityChanged).toHaveBeenCalledOnce();
        await expect(args.actions.pageLeaving).toHaveBeenCalledTimes(2);
        await userEvent.click(canvas.getByRole('button', {name: 'Changer de vue'}));
        notify(1);
        await expect(args.actions.loadMessages).toHaveBeenCalledTimes(2);
    },
};

export const KeyboardViewport: Story = {
    render: function ViewportHarness(args) {
        const [mounted, setMounted] = useState(true);
        return <><button onClick={() => setMounted(!mounted)}>Changer de vue</button>
            {mounted && <ChatScreen {...args}/>}</>;
    },
    play: async ({canvas, canvasElement, userEvent}) => {
        const viewport = window.visualViewport!;
        const width = Object.getOwnPropertyDescriptor(window, 'innerWidth')!;
        const originalEnabled = chatScroll.enabled;
        const originalPaused = chatScroll.paused;
        const messages = canvasElement.querySelector<HTMLElement>('#chatMessages')!;
        const writeScroll = fn();
        Object.defineProperty(messages, 'scrollHeight', {configurable: true, value: 450});
        Object.defineProperty(messages, 'scrollTop', {configurable: true, get: () => 0, set: writeScroll});
        try {
            Object.defineProperty(window, 'innerWidth', {configurable: true, value: 390});
            chatScroll.enabled = true;
            chatScroll.paused = false;
            viewport.dispatchEvent(new Event('resize'));
            await expect(writeScroll).toHaveBeenCalledWith(450);
            writeScroll.mockClear();
            chatScroll.paused = true;
            viewport.dispatchEvent(new Event('scroll'));
            await expect(writeScroll).not.toHaveBeenCalled();
            chatScroll.paused = false;
            await userEvent.click(canvas.getByRole('button', {name: 'Changer de vue'}));
            viewport.dispatchEvent(new Event('resize'));
            viewport.dispatchEvent(new Event('scroll'));
            await expect(writeScroll).not.toHaveBeenCalled();
        } finally {
            Object.defineProperty(window, 'innerWidth', width);
            chatScroll.enabled = originalEnabled;
            chatScroll.paused = originalPaused;
        }
    },
};

export const Composer: Story = {
    play: async ({ canvas, userEvent, args }) => {
        await userEvent.selectOptions(canvas.getByRole('combobox'), 'alerts');
        await expect(args.actions.changeSessionRole).toHaveBeenCalledWith('alerts');
        const input = canvas.getByPlaceholderText(fr.chat_ph_message);
        await userEvent.type(input, 'Budget{Shift>}{Enter}{/Shift}mensuel');
        await expect(input).toHaveValue('Budget\nmensuel');
        await expect(args.actions.sendMessage).not.toHaveBeenCalled();
        await userEvent.keyboard('{Enter}');
        const send = canvas.getByRole('button', { name: fr.chat_btn_send });
        await userEvent.click(send);
        await expect(args.actions.sendMessage).toHaveBeenCalledTimes(2);
    },
};
// En fin de réponse, le champ reprend le focus sur ordinateur, mais pas sur écran tactile : le clavier
// du téléphone se rouvrait et faisait sauter la lecture de la réponse.
export const FocusAfterReply: Story = {
    play: async ({ canvas }) => {
        const input = canvas.getByPlaceholderText(fr.chat_ph_message);
        input.blur();
        chatActivity.begin()(true);
        await waitFor(() => expect(input).toHaveFocus());
        input.blur();
        const media = spyOn(window, 'matchMedia').mockImplementation(query => ({matches: query === '(pointer: coarse)', media: query} as MediaQueryList));
        try {
            chatActivity.begin()(true);
            await new Promise(resolve => setTimeout(resolve, 50));
            await expect(input).not.toHaveFocus();
        } finally {media.mockRestore();}
    },
};
export const RenameSession: Story = {
    play: async ({ canvas, userEvent, args }) => {
        const edit = canvas.getByTitle(fr.chat_edit_msg);
        await userEvent.click(edit);
        const input = canvas.getByDisplayValue('Budget familial');
        await expect(input).toHaveFocus();
        await userEvent.keyboard('Épargne{Enter}');
        await expect(args.actions.saveSessionRename).toHaveBeenCalledWith(1,'Épargne');
        await waitFor(() => expect(input).not.toBeInTheDocument());
        await userEvent.click(edit);
        await userEvent.keyboard('{Escape}');
        await expect(canvas.queryByDisplayValue('Budget familial')).not.toBeInTheDocument();
    },
};

let finishTitle: (() => void) | undefined;
const regenerateTitle = fn(() => new Promise<void>(resolve => {finishTitle = resolve;}));
export const SessionHeader: Story = {
    args:{actions:{...actions,regenerateSessionTitle:regenerateTitle}},
    play:async ({canvas,canvasElement,userEvent,args}) => {
        await expect(canvas.getByRole('heading',{name:'Budget familial'})).toBeVisible();
        const create=canvasElement.querySelector<HTMLButtonElement>('.chat-sidebar-header button')!;
        create.focus();
        await userEvent.keyboard('{Enter}');
        await expect(args.actions.createNewSession).toHaveBeenCalledWith('advisor');
        const regenerate=canvas.getByTitle(fr.chat_regenerate_title);
        regenerate.focus();
        await userEvent.keyboard('{Enter}');
        try {
            await expect(regenerateTitle).toHaveBeenCalledWith(1);
            await expect(regenerate).toBeDisabled();
            await expect(regenerate.querySelector('use')).toHaveAttribute('href','#ni-hourglass');
        } finally {finishTitle?.();}
        await waitFor(() => expect(regenerate).toBeEnabled());
        await userEvent.click(canvas.getByTitle(fr.tooltip_auto_report));
        await expect(args.actions.sendMessage).toHaveBeenCalledWith(fr.chat_report_advisor,expect.any(Function));
    },
};

export const InformationPanel: Story = {
    play:async ({canvas,userEvent}) => {
        const trigger=canvas.getByTitle(fr.chat_info_title);
        trigger.focus();
        await userEvent.keyboard('{Enter}');
        await waitFor(() => expect(canvas.getByRole('dialog',{name:fr.chat_info_title})).toBeVisible());
        await expect(canvas.getByRole('button',{name:fr.btn_close})).toHaveFocus();
        await userEvent.keyboard('{Escape}');
        await expect(canvas.queryByRole('dialog')).not.toBeInTheDocument();
        await expect(trigger).toHaveFocus();
        await userEvent.click(trigger);
        await userEvent.click(canvas.getByRole('dialog', {name: fr.chat_info_title}));
        await expect(trigger).toHaveFocus();
        await userEvent.click(trigger);
        await userEvent.click(canvas.getByRole('button', {name: fr.btn_close}));
        await expect(canvas.queryByRole('dialog')).not.toBeInTheDocument();
    },
};

export const MemoryPanel: Story = {
    play:async ({canvas,userEvent}) => {
        const original=Object.getOwnPropertyDescriptor(window,'API');
        let resolveFacts: ((facts:unknown[]) => void) | undefined;
        const facts = [{id:7,session_id:1,fact_key:'Métro',fact_value:'12,75 €'}];
        const get=fn().mockImplementationOnce(() => new Promise(resolve => {resolveFacts=resolve;}))
            .mockImplementation(async () => [...facts]);
        const post=fn(async () => ({ok:true}));
        const del=fn(async () => { facts.length = 0; });
        const confirm=spyOn(window, 'confirm');
        Object.defineProperty(window,'API',{configurable:true,value:{get,post,del}});
        try {
            const trigger=canvas.getByTitle(fr.chat_btn_memory);
            trigger.focus();
            await userEvent.keyboard('{Enter}');
            await waitFor(() => expect(get).toHaveBeenCalledOnce());
            await expect(canvas.getByRole('checkbox',{name:fr.config_ai_memory_scope_session})).toBeChecked();
            resolveFacts?.([]);
            const key=canvas.getByPlaceholderText(fr.config_ai_memory_ph_key);
            const value=canvas.getByPlaceholderText(fr.config_ai_memory_ph_value);
            await userEvent.type(key,'Métro');
            await userEvent.type(value,'12,75 €{Enter}');
            await expect(post).toHaveBeenCalledWith('/api/chat/facts',expect.objectContaining({
                fact_key:'Métro',fact_value:'12,75 €',session_id:1,private_to_session:true,
            }));
            await expect(await canvas.findByRole('textbox',{name:'Métro'})).toHaveValue('12,75 €');
            await userEvent.click(canvas.getByRole('checkbox', {name: fr.config_ai_memory_scope_session}));
            await userEvent.type(key, 'Loyer');
            await userEvent.type(value, '500 €{Enter}');
            await expect(post).toHaveBeenCalledWith('/api/chat/facts', expect.objectContaining({
                fact_key:'Loyer', fact_value:'500 €', session_id:null, private_to_session:false,
            }));
            const forget = canvas.getByRole('button', {name:new RegExp(fr.config_ai_memory_btn_delete)});
            confirm.mockReturnValueOnce(false).mockReturnValueOnce(true);
            await userEvent.click(forget);
            await expect(del).not.toHaveBeenCalled();
            await userEvent.click(forget);
            await expect(del).toHaveBeenCalledWith('/api/chat/facts/7');
            await waitFor(() => expect(canvas.queryByRole('textbox', {name:'Métro'})).not.toBeInTheDocument());
            await userEvent.click(canvas.getByRole('dialog', {name: fr.config_ai_memory_title}));
            await expect(trigger).toHaveFocus();
            await userEvent.click(trigger);
            await userEvent.click(canvas.getByRole('button', {name: fr.btn_close}));
            await expect(trigger).toHaveFocus();
            await userEvent.click(trigger);
            await userEvent.keyboard('{Escape}');
            await expect(trigger).toHaveFocus();
        } finally {
            confirm.mockRestore();
            resolveFacts?.([]);
            if (original) Object.defineProperty(window,'API',original);
            else Reflect.deleteProperty(window,'API');
        }
    },
};

export const ConfirmGroupDeletion: Story = {
    play: async ({canvas, userEvent, args}) => {
        const group = canvas.getByTitle(fr.chat_group_delete_tooltip);
        await userEvent.click(group);
        await userEvent.keyboard('{Escape}');
        await expect(canvas.queryByTitle(fr.chat_confirm_delete)).not.toBeInTheDocument();
        await userEvent.click(canvas.getByTitle(fr.chat_group_delete_tooltip));
        const confirm = canvas.getByTitle(fr.chat_confirm_delete);
        await userEvent.click(confirm);
        await expect(args.actions.confirmDeleteGroup).toHaveBeenCalledWith('today');
    },
};

export const SessionSelectionAndDeletion: Story = {
    play: async ({canvas, userEvent, args}) => {
        const session = canvas.getByRole('button', {name: 'Budget familial'});
        session.focus();
        await userEvent.keyboard('{Enter}');
        await expect(args.actions.selectSession).toHaveBeenCalledWith(1);
        await userEvent.dblClick(session);
        await expect(canvas.getByDisplayValue('Budget familial')).toHaveFocus();
        await userEvent.keyboard('{Escape}');
        async function openDelete() {
            await userEvent.click(canvas.getByTitle(fr.chat_session_menu_title));
            await userEvent.click(canvas.getByRole('button', {name: new RegExp(fr.chat_session_delete)}));
        }
        await openDelete();
        await userEvent.click(canvas.getByTitle(fr.chat_cancel));
        await expect(args.actions.confirmDeleteSession).not.toHaveBeenCalled();
        await openDelete();
        await userEvent.keyboard('{Enter}');
        await expect(args.actions.confirmDeleteSession).toHaveBeenCalledWith(1);
        await expect(canvas.queryByTitle(fr.chat_confirm_delete)).not.toBeInTheDocument();
    },
};

export const TransactionCorrection: StoryObj = {
    render: () => {
        const reply = 'Correction proposée. {"id":42,"updates":{"amount":12.75,"description":"Billet {aller}"}}';
        const {actions, content} = extractActions(reply);
        const params = actions[0]?.params;
        return <article><p>{content}</p><output>{String(params?.description)} · {String(params?.amount)} €</output></article>;
    },
    play: async ({canvas}) => {
        await expect(canvas.getByText('Correction proposée.')).toBeVisible();
        await expect(canvas.getByText('Billet {aller} · 12.75 €')).toBeVisible();
    },
};

const switchVersion=fn<(index:number) => Promise<void>>(),removeVersion=fn<(index:number) => Promise<void>>();
export const OptimizedReply: StoryObj = {
    render: () => <ReplyVersions msg={{
        id:42, role:'assistant', content:'', active_variant_index:1,
        variants:[{origin:'initial'}, {origin:'auto_correction', summary:'Correction', critique:'Montant vérifié'}],
    }} t={key=>(fr as Record<string,string>)[key] || key} switchLabel={n=>'v'+n} select={switchVersion} remove={removeVersion}/>,
    play: async ({canvas,userEvent}) => {
        let finish!:()=>void;
        switchVersion.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
        const first=canvas.getAllByRole('tab')[0];
        first.focus();
        await userEvent.keyboard('{Enter}');
        await expect(switchVersion).toHaveBeenCalledWith(0);
        const remove=canvas.getByRole('button',{name:'✕'});
        await expect(remove).toBeDisabled();
        finish();
        await waitFor(()=>expect(remove).toBeEnabled());
        const confirm=spyOn(window,'confirm');
        try {
            confirm.mockReturnValueOnce(false).mockReturnValueOnce(true);
            await userEvent.click(remove);
            await expect(removeVersion).not.toHaveBeenCalled();
            await userEvent.click(remove);
            await expect(confirm).toHaveBeenCalledWith(fr.chat_variant_delete_confirm);
            await expect(removeVersion).toHaveBeenCalledWith(1);
        } finally {confirm.mockRestore();}
        await expect(canvas.getAllByRole('tab')).toHaveLength(2);
        await expect(canvas.getByRole('tab', {selected:true})).toHaveAttribute('title','Correction');
        await expect(canvas.getByText(/Montant vérifié/)).toBeVisible();
        await expect(canResumeScroll(8,401)).toBe(true);
        await expect(canResumeScroll(9,401)).toBe(false);
        await expect(canResumeScroll(8,400)).toBe(false);
    },
};

export const SwitchToCorrection:StoryObj = {
    render:()=><ReplyVersions msg={{id:42,role:'assistant',content:'12,75 €',active_variant_index:0,
        variants:[{origin:'initial'},{origin:'auto_correction',summary:'19,55 €'}]}}
        t={key=>(fr as Record<string,string>)[key] || key} switchLabel={n=>'v'+n} select={switchVersion} remove={removeVersion}/>,
    play:async({canvas,userEvent})=>{
        await userEvent.click(canvas.getByRole('tab',{selected:true}));
        await expect(switchVersion).not.toHaveBeenCalled();
        await userEvent.click(canvas.getByRole('button',{name:'v2'}));
        await expect(switchVersion).toHaveBeenCalledWith(1);
    },
};
export const AutoScrollPreference: Story = {
    play: async ({canvasElement}) => {
        const previous = localStorage.getItem('chat_autoscroll_enabled');
        try {
            const first = {autoScrollEnabled:true};
            installAutoScrollPreference(first);
            first.autoScrollEnabled = false;
            const reopened = {autoScrollEnabled:true};
            installAutoScrollPreference(reopened);
            await expect(reopened.autoScrollEnabled).toBe(false);
            reopened.autoScrollEnabled = true;
            await expect(localStorage.getItem('chat_autoscroll_enabled')).toBe('true');
            await expect(canvasElement.querySelector('#chatAutoScrollToggle')).toBeInTheDocument();
        } finally {
            if (previous === null) localStorage.removeItem('chat_autoscroll_enabled');
            else localStorage.setItem('chat_autoscroll_enabled', previous);
        }
    },
};

export const MatchedTransaction: StoryObj = {
    render: () => {
        const transactions = [
            {id:2, description:'Train', amount:12.50},
            {id:3, description:'Café', amount:12.50},
        ];
        const match = closestTransaction(transactions, {description:'cafe',amount:'12.50'});
        return <p>{match?.description} · {match?.amount?.toFixed(2)} €</p>;
    },
    play: async ({canvas}) => {
        await expect(canvas.getByText('Café · 12.50 €')).toBeVisible();
        await expect(closestTransaction([{id:1,description:''}], {description:'Train'})).toBeUndefined();
    },
};

export const ApplyReviewedCorrection: Story = {
    play: async () => {
        const originalFetch = window.fetch;
        const request = fn(async () => new Response(JSON.stringify({already_applied:true})));
        window.fetch = request;
        try {
            const result = await submitChatAction({action:'apply_transaction_correction',
                params:{transaction_id:42,amount:12.75},_messageId:903},'act_msg_903_0','Marie');
            await expect(request).toHaveBeenCalledWith('/api/chat/apply-action',{
                method:'POST', headers:{'Content-Type':'application/json','X-User-Name':'Marie'},
                body:JSON.stringify({action:'apply_transaction_correction',params:{transaction_id:42,amount:12.75},
                    message_id:903,action_id:'act_msg_903_0',user_name:'Marie'}),
            });
            await expect(result.already_applied).toBe(true);
        } finally {
            window.fetch = originalFetch;
        }
    },
};

export const FragmentedReply: StoryObj = {
    render: () => <output aria-label="Réponse" />,
    play: async ({canvas}) => {
        const wire = new TextEncoder().encode('data: {"content":"Épargne"}\r\ndata: [DONE]');
        const reader = new ReadableStream<Uint8Array>({
            start(controller) {
                for (const byte of wire) controller.enqueue(Uint8Array.of(byte));
                controller.close();
            },
        }).getReader();
        const lines: string[] = [];
        for await (const batch of streamLines(reader)) lines.push(...batch);
        await expect(lines).toEqual(['data: {"content":"Épargne"}\r','data: [DONE]']);
        const output = canvas.getByLabelText('Réponse');
        output.textContent = JSON.parse(lines[0].slice(6)).content;
        await expect(output).toHaveTextContent('Épargne');
    },
};

export const SessionMenu:Story = {
    play:async ({canvas,userEvent}) => {
        const more = canvas.getByTitle(fr.chat_session_menu_title);
        await userEvent.click(more);
        await expect(more).toHaveAttribute('aria-expanded','true');
        await userEvent.keyboard('{Escape}');
        await expect(more).toHaveFocus();
        await expect(more).toHaveAttribute('aria-expanded','false');
        await userEvent.click(more);
        await userEvent.click(document.body);
        await expect(more).toHaveAttribute('aria-expanded','false');
        await userEvent.click(more);
        await userEvent.click(canvas.getByRole('button',{name:new RegExp(fr.chat_session_rename)}));
        await expect(canvas.getByDisplayValue('Budget familial')).toHaveFocus();
        await expect(canvas.queryByRole('button',{name:new RegExp(fr.chat_session_rename)})).not.toBeInTheDocument();
    },
};

export const MobileDrawer:Story = {
    play:async ({canvasElement,userEvent,args}) => {
        const trigger = canvasElement.querySelector<HTMLButtonElement>('#chatMenuBtn')!;
        const backdrop = canvasElement.querySelector<HTMLElement>('#chatSidebarBackdrop')!;
        trigger.click();
        await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded','true'));
        await expect(backdrop).toHaveClass('open');
        backdrop.click();
        await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded','false'));
        trigger.click();
        await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded','true'));
        await userEvent.click(canvasElement.querySelector<HTMLElement>('#session-title-text-1')!);
        await expect(trigger).toHaveAttribute('aria-expanded','false');
        await expect(args.actions.selectSession).toHaveBeenCalledWith(1);
    },
};

export const ScrollGestures:Story = {
    args:{actions:{...actions,toggleAutoScroll:enabled => {
        chatScroll.enabled = enabled;
        if (enabled) chatScroll.paused = false;
    }}},
    play:async ({canvasElement,userEvent}) => {
        const box = canvasElement.querySelector<HTMLDivElement>('#chatMessages')!;
        const label = canvasElement.querySelector<HTMLElement>('#chatAutoScrollText')!;
        const toggle = canvasElement.querySelector<HTMLInputElement>('#chatAutoScrollToggle')!;
        const touch = (clientY:number) => new Touch({target:box,identifier:1,clientY});
        const enabled = chatScroll.enabled;
        const paused = chatScroll.paused;
        try {
            chatScroll.enabled = true;
            chatScroll.paused = false;
            await fireEvent.wheel(box,{deltaY:-1});
            await waitFor(() => expect(label).toHaveTextContent(fr.chat_autoscroll_debraye));
            await userEvent.click(label);
            await expect(label).toHaveTextContent(fr.chat_autoscroll_active);
            await fireEvent.touchStart(box,{touches:[touch(50)]});
            await fireEvent.touchMove(box,{touches:[touch(60)]});
            await waitFor(() => expect(label).toHaveTextContent(fr.chat_autoscroll_debraye));
            await fireEvent.wheel(box,{deltaY:5});
            await expect(label).toHaveTextContent(fr.chat_autoscroll_debraye);
            await waitFor(async () => {
                await fireEvent.touchMove(box,{touches:[touch(40)]});
                await expect(label).toHaveTextContent(fr.chat_autoscroll_active);
            });
            box.focus();
            await userEvent.keyboard('{Home}');
            await expect(label).toHaveTextContent(fr.chat_autoscroll_debraye);
            await waitFor(async () => {
                await userEvent.keyboard('{End}');
                await expect(label).toHaveTextContent(fr.chat_autoscroll_active);
            },{interval:100});
            await userEvent.click(toggle);
            await expect(toggle).not.toBeChecked();
            await expect(label).toHaveTextContent(fr.chat_autoscroll_disabled);
        } finally {
            chatScroll.enabled = enabled;
            chatScroll.paused = paused;
        }
    },
};

export const ReportQuestion:Story = {
    play:async ({canvas,userEvent,args}) => {
        const input = canvas.getByPlaceholderText(fr.chat_ph_message);
        try {
            reportDraft.publish({sessionId:91,question:'Autre conversation'});
            await userEvent.type(input,'Mon brouillon');
            await expect(input).toHaveValue('Mon brouillon');
            reportDraft.publish({sessionId:1,question:'Pourquoi 19,55 € ?'});
            await waitFor(() => expect(input).toHaveFocus());
            await expect(input).toHaveValue('Pourquoi 19,55 € ?');
            await expect((input as HTMLTextAreaElement).selectionStart).toBe('Pourquoi 19,55 € ?'.length);
            await userEvent.type(input,' Et demain ?');
            await userEvent.keyboard('{Enter}');
            await expect(args.actions.sendMessage).toHaveBeenCalledWith('Pourquoi 19,55 € ? Et demain ?',expect.any(Function));
            submitChatDraft();
            await expect(args.actions.sendMessage).toHaveBeenLastCalledWith('Pourquoi 19,55 € ? Et demain ?',expect.any(Function));
            submitChatDraft('Suggestion 12,34 €');
            await expect(args.actions.sendMessage).toHaveBeenCalledWith('Suggestion 12,34 €',expect.any(Function));
        } finally {
            reportDraft.publish(null);
        }
    },
};

export const StreamControls:Story = {
    play:async ({canvas,userEvent,args}) => {
        const input = canvas.getByPlaceholderText(fr.chat_ph_message);
        try {
            const finishPrevious = chatActivity.begin();
            const finish = chatActivity.begin();
            finishPrevious(true);
            await waitFor(() => expect(input).toBeDisabled());
            const stop = await canvas.findByRole('button',{name:fr.chat_btn_stop});
            stop.focus();
            await userEvent.keyboard('{Enter}');
            await expect(args.actions.stopGeneration).toHaveBeenCalledOnce();
            chatActivity.updateUsage(true,{used:75,limit:100,num_ctx:256});
            await waitFor(() => expect(canvas.getAllByText(fr.chat_compressing_in_progress)[0]).toBeVisible());
            chatActivity.updateUsage(false,{used:90,limit:100,num_ctx:256});
            await waitFor(() => expect(canvas.getByText(/:\s*90\s?%/)).toHaveStyle({color:getComputedStyle(document.body).getPropertyValue('--danger').trim()}));
            finish(true);
            await waitFor(() => expect(input).toHaveFocus());
            await expect(input).toBeEnabled();
            await expect(canvas.getByRole('button',{name:fr.chat_btn_send})).toBeEnabled();
        } finally {
            chatActivity.reset();
        }
    },
};
