import {wholeText} from '../../.storybook/wholeText';
import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect,fn,waitFor,within} from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import {ChatTimeline} from './ChatTimeline';
import {ChatMessages} from './ChatScroll';
import {historyViewFor, renderHistory, type HistoryHost} from './history';
import {useState} from 'react';

const remove=fn<(id:number)=>Promise<boolean>>();
const chat:HistoryHost={
    messages:[
        {id:41,role:'user',content:'Transport 12,75 €'},
        {id:42,role:'user',content:'Budget 30,25 €'},
    ],
    autoScrollEnabled:true,userHasScrolledUp:false,
    prepareReply:msg=>({text:msg.content,html:'',cards:[],prompts:[]}),
    recoverActionsForMessage:fn(),openActionModal:fn(),actionDifferences:async()=>[],
    loadEntityPopover:fn(),navigateToHistory:fn(),sendQuickSuggestion:fn(),renderHistory:fn(),
    _formatToolFallback:tool=>tool,saveContextEdit:fn(),deleteCompressedContext:fn(),regenerateContext:fn(),
    switchMessageVariant:fn(),deleteMessageVariant:fn(),saveEditedMessage:fn(),executeDeleteMessage:remove,regenerateAiResponse:fn(async()=>{}),
    updateTokenUsageIndicator:fn(),renderMath:fn(),scrollToBottom:fn(),
};
export default {
    title:'Assistant/Historique des messages',component:ChatTimeline,
    args:{chat,t:key=>(fr as Record<string,string>)[key] ?? key},
    decorators:[Story=><div className="chat-wrapper"><Story/></div>],
} satisfies Meta<typeof ChatTimeline>;

export const RestoreTimeline:StoryObj<typeof ChatTimeline> = {
    render: function RestoreHarness({chat, t}) {
        const [mounted, setMounted] = useState(true);
        return <>
            <button onClick={() => renderHistory.call(chat, true)}>Restaurer</button>
            <button onClick={() => setMounted(!mounted)}>Changer de vue</button>
            {mounted && <ChatMessages owner={chat} t={t}/>}
        </>;
    },
    args: {chat: {...chat, activeSessionId: 31}},
    play: async ({canvas, userEvent, args}) => {
        const storage = window.ProfileSessionStorage ?? sessionStorage;
        const previous = storage.getItem('chatScrollPos_31');
        try {
            storage.setItem('chatScrollPos_31', '173');
            const messages = canvas.getByRole('button', {name: 'Restaurer'}).parentElement!.querySelector<HTMLElement>('#chatMessages')!;
            messages.style.height = '20px';
            messages.style.overflow = 'auto';
            const scroll = fn();
            Object.defineProperty(messages, 'scrollTop', {configurable: true, get: () => 0, set: scroll});
            await userEvent.click(canvas.getByRole('button', {name: 'Restaurer'}));
            await expect(canvas.getByText(wholeText('Transport 12,75 €'))).toBeVisible();
            await expect(scroll).toHaveBeenCalledWith(173);
            await userEvent.click(canvas.getByRole('button', {name: 'Changer de vue'}));
            await expect(historyViewFor(args.chat)).toBeUndefined();
            await userEvent.click(canvas.getByRole('button', {name: 'Restaurer'}));
            await expect(canvas.queryByText(wholeText('Transport 12,75 €'))).not.toBeInTheDocument();
        } finally {
            if (previous == null) storage.removeItem('chatScrollPos_31');
            else storage.setItem('chatScrollPos_31', previous);
        }
    },
};

export const EditAndCancel:StoryObj<typeof ChatTimeline>={
    play:async({canvas,userEvent})=>{
        const [first,second]=canvas.getAllByTitle(fr.chat_edit_msg);
        first.focus();
        await userEvent.keyboard('{Enter}');
        await expect(canvas.getByRole('textbox')).toHaveFocus();
        await userEvent.clear(canvas.getByRole('textbox'));
        await userEvent.click(canvas.getByRole('button',{name:fr.btn_confirm}));
        await expect(chat.saveEditedMessage).not.toHaveBeenCalled();
        await userEvent.click(second);
        await expect(canvas.getByRole('textbox')).toHaveValue('Budget 30,25 €');
        await userEvent.click(canvas.getByRole('button',{name:fr.btn_cancel}));
        await userEvent.click(first);
        const editor=canvas.getByRole('textbox');
        await expect(editor).toHaveValue('Transport 12,75 €');
        await userEvent.clear(editor);
        await userEvent.type(editor,'Transport 19,55 €');
        await userEvent.click(canvas.getByRole('button',{name:fr.btn_confirm}));
        await expect(chat.saveEditedMessage).toHaveBeenCalledWith(41,'Transport 19,55 €');
        await expect(canvas.queryByRole('textbox')).toBeNull();
    },
};

export const DeleteAndCancel:StoryObj<typeof ChatTimeline>={
    play:async({canvas,canvasElement,userEvent})=>{
        const [first,second]=canvas.getAllByTitle(fr.chat_delete_msg);
        await userEvent.click(first);
        await userEvent.click(second);
        const row=within(canvasElement.querySelector<HTMLElement>('#msg-row-42')!);
        await userEvent.click(row.getByRole('button',{name:fr.btn_cancel}));
        await expect(chat.executeDeleteMessage).not.toHaveBeenCalled();
        await userEvent.click(canvas.getAllByTitle(fr.chat_delete_msg)[0]);
        remove.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        const submit=canvas.getByRole('button',{name:fr.btn_confirm});
        await userEvent.click(submit);
        await expect(submit).toBeEnabled();
        await userEvent.click(submit);
        await expect(canvas.queryByRole('button',{name:fr.btn_confirm})).toBeNull();
        await expect(chat.executeDeleteMessage).toHaveBeenCalledWith(41);
    },
};

let finishReply: (() => void) | undefined;
const regenerate = fn(() => new Promise<void>(resolve => {finishReply = resolve;}));
export const RegenerateReply:StoryObj<typeof ChatTimeline> = {
    args:{chat:{...chat,messages:[...chat.messages,{id:43,role:'assistant',content:'Budget confirmé'}],regenerateAiResponse:regenerate}},
    play:async ({canvas,userEvent}) => {
        const trigger=canvas.getByTitle(fr.chat_regenerate);
        trigger.focus();
        await userEvent.keyboard('{Enter}');
        try {
            await expect(regenerate).toHaveBeenCalledWith(43);
            await expect(trigger).toBeDisabled();
        } finally {finishReply?.();}
        await waitFor(() => expect(trigger).toBeEnabled());
    },
};

export const RoleStarters:StoryObj<typeof ChatTimeline> = {
    args:{chat:{...chat,messages:[],activeSessionId:72,sessions:[{id:72,title:'Budget',role:'alerts'}]}},
    play:async ({canvas,userEvent,args}) => {
        const starter=canvas.getByRole('button',{name:fr.chat_starter_alerts_1});
        starter.focus();
        await userEvent.keyboard('{Enter}');
        await expect(args.chat.sendQuickSuggestion).toHaveBeenCalledWith(fr.chat_starter_alerts_1);
    },
};
