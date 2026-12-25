import {PrivateText} from '../common/privateText';
import {LineIcon} from '../layout/LineIcon';
import {EntityMarkup} from './EntityInteractions';
import {ChatSpinner} from './ChatSpinner';
import {onReplyClickCapture} from './replyLinks';
import type {SyncState} from './actionControls';
import {useEffect,useLayoutEffect,useReducer,useState} from 'react';
import {flushSync} from 'react-dom';
import type {Difference} from './actionPreviews';
import type {Action,ActionCard,Message,ReplyContent} from './messageContent';
import {CaptureThumbs,PurchaseCards} from './PurchaseCards';

export interface ReplyActions {
    actionDifferences(action:Action):Promise<Difference[]>;
    prepareReply(msg:Message):ReplyContent;openActionModal(id:string, change?:(state:SyncState)=>void): Promise<void> | void;
    recoverActionsForMessage(id:number):Promise<void>;sendQuickSuggestion(prompt:string):void;
}
type T=(key:string)=>string;

function ActionDiff({card,actions}:{card:ActionCard;actions:ReplyActions}) {
    const [rows,setRows]=useState<Difference[]>([]);
    const serialized=JSON.stringify(card.action);
    useEffect(()=>{
        let current=true;
        actions.actionDifferences(JSON.parse(serialized)).then(value=>{if(current) setRows(value);});
        return ()=>{current=false;};
    },[actions,serialized]);
    return <div className="ai-action-diff" data-diff-action-id={card.id} style={!rows.length ? undefined :
        {marginBottom:12,padding:'8px 10px',background:'rgba(255,255,255,0.04)',borderRadius:6}}>
        {rows.map((row,i)=><div key={i} style={{display:'flex',gap:8,alignItems:'baseline',flexWrap:'wrap',fontSize:12,marginBottom:4}}>
            <span style={{fontWeight:600,minWidth:90}}>{row.label}</span><span style={{color:'var(--text-muted)',textDecoration:'line-through'}}><PrivateText text={row.before}/></span>
            <span aria-hidden="true">➔</span><span style={{color:'var(--accent)',fontWeight:600}}><PrivateText text={row.after}/></span></div>)}</div>;
}

function BankSyncButton({card, actions, t}: {card:ActionCard; actions:ReplyActions; t:T}) {
    const [state, setState] = useState<SyncState>('idle');
    const [busy, setBusy] = useState(false);
    const started = state === 'started';
    const color = started ? 'var(--success, #28a745)' : undefined;
    async function sync() {
        if (busy || started) return;
        setBusy(true);
        try { await actions.openActionModal(card.id, setState); }
        finally { setBusy(false); }
    }
    return <button type="button" className="btn btn-primary" data-action-id={card.id} disabled={busy || started}
        style={{padding:'6px 12px', fontSize:12, background:color, borderColor:color}} onClick={sync}>
        {state === 'syncing' ? <><ChatSpinner style={{verticalAlign:'middle', marginRight:6}}/>{t('chat_sync_in_progress')}</> :
            started ? <><LineIcon name="check"/> {t('chat_sync_success_btn')}</> :
            <><span style={{marginRight:4}}><LineIcon name="bank"/></span>{state === 'retry' ? t('chat_btn_sync_retry') : card.label}</>}
    </button>;
}

function Recommendation({card,actions,t}:{card:ActionCard;actions:ReplyActions;t:T}) {
    const green='var(--success, #28a745)';
    return <div className={'ai-action-box'+(card.applied ? ' ai-action-box-applied' : '')} style={{marginTop:15,padding:15,borderRadius:8,
        background:card.applied ? 'rgba(40,167,69,0.08)' : 'rgba(51,102,255,0.08)',border:'1px solid '+(card.applied ? 'rgba(40,167,69,0.4)' : 'var(--accent)')}}>
        {card.applied ? <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:8}}>
            <div style={{fontWeight:600,color:green}}>{t('chat_ai_recommendation')}</div>
            <span style={{fontSize:11,fontWeight:600,color:green,background:'rgba(40,167,69,0.15)',padding:'2px 8px',borderRadius:4}}>✓ {t('chat_action_already_applied')}</span></div> :
            <div style={{fontWeight:600,color:'var(--accent)',marginBottom:8}}>{t('chat_ai_recommendation')}</div>}
        <div style={{fontSize:12,marginBottom:card.applied ? 4 : 12,color:card.applied ? 'var(--text-muted)' : undefined}} dangerouslySetInnerHTML={{__html:card.description+'.'}}/>
        {card.applied ? <div style={{fontSize:11,color:green,fontWeight:500}}>✓ {t('chat_action_applied_feedback')}</div> :
            <>{card.showDiff && <ActionDiff card={card} actions={actions}/>}
                {card.bank ? <BankSyncButton {...{card,actions,t}}/> : <button type="button" className="btn btn-primary" data-action-id={card.id} style={{padding:'6px 12px',fontSize:12}} onClick={()=>actions.openActionModal(card.id)}>
                    {card.label}</button>}</>}</div>;
}
function Recovery({id,actions,t}:{id:number;actions:ReplyActions;t:T}) {
    const [busy,setBusy]=useState(false);
    async function recover() {
        if(busy) return;
        setBusy(true);
        try {await actions.recoverActionsForMessage(id);} finally {setBusy(false);}
    }
    return <div className="ai-missing-action-box" id={'missing-action-'+id}>
        <div className="ai-missing-action-info"><span className="ai-missing-action-icon"><LineIcon name="lightbulb"/></span>
            <div className="ai-missing-action-text"><strong>{t('chat_missing_action_title')}</strong><br/><span>{t('chat_missing_action_desc')}</span></div></div>
        <button type="button" className="ai-btn-recover-action" disabled={busy} onClick={recover}>
            {busy ? <ChatSpinner duration={0.7}/> : <span><LineIcon name="sparkle"/></span>}
            {' '}<span>{t(busy ? 'budget_loading' : 'chat_btn_recover_action')}</span></button></div>;
}

const streamSubscribers = new WeakMap<Message, Set<() => void>>();

export function refreshStreamingReply(message?: Message) {
    if (!message) return;
    const listeners = streamSubscribers.get(message);
    if (listeners) flushSync(() => listeners.forEach(notify => notify()));
}

export function FormattedReply({msg,actions,t}:{msg:Message;actions:ReplyActions;t:T}) {
    const [thinkingOpen, setThinkingOpen] = useState(false);
    const [,refresh]=useReducer(n=>n+1,0);
    useLayoutEffect(() => {
        const listeners = streamSubscribers.get(msg) ?? new Set<() => void>();
        listeners.add(refresh);
        streamSubscribers.set(msg,listeners);
        return () => {
            listeners.delete(refresh);
            if (!listeners.size) streamSubscribers.delete(msg);
        };
    }, [msg]);
    if (msg.awaitingFirstToken && !msg.content && !msg.status) {
        return <div className="typing-indicator"><span/><span/><span/></div>;
    }
    const reply=actions.prepareReply(msg);
    const content=<>{reply.think && <details className="ai-think-details" open={thinkingOpen}>
        <summary className="ai-think-summary" aria-expanded={thinkingOpen}
            onClick={event => { event.preventDefault(); setThinkingOpen(open => !open); }}
            onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    setThinkingOpen(open => !open);
                }
            }}><span>{reply.think.title}</span></summary><div className="ai-think-content" onClickCapture={onReplyClickCapture} dangerouslySetInnerHTML={{__html:reply.think.html}}/></details>}
        {reply.error!==undefined ? <div className="ai-error-box" style={{padding:'12px 16px',background:'color-mix(in srgb, var(--danger) 8%, transparent)',border:'1px solid color-mix(in srgb, var(--danger) 30%, transparent)',borderRadius:8,color:'var(--danger)',display:'flex',alignItems:'start',gap:10}}>
            <span style={{fontSize:18,lineHeight:1}}><LineIcon name="warning"/></span><div style={{flex:1}}><div style={{fontWeight:600,fontSize:13,marginBottom:4}} data-i18n="chat_request_failed">{t('chat_request_failed')}</div>
            <div style={{fontSize:12,opacity:0.9}}>{reply.error}</div></div></div> : reply.text!==undefined ? <>{!!reply.captures?.length && <CaptureThumbs paths={reply.captures} t={t}/>}<PrivateText text={reply.text}/></> : <EntityMarkup html={reply.html} badges={reply.badges}/>}
        {!!reply.purchases?.length && <PurchaseCards cards={reply.purchases} msg={msg} t={t}/>}
        {reply.cards.map(card=><Recommendation key={card.id} card={card} actions={actions} t={t}/>)}
        {reply.recover!==undefined && <Recovery id={reply.recover} actions={actions} t={t}/>}
        {!!reply.prompts.length && <div className="chat-suggestions-container"><div className="chat-suggestions-header"><span className="chat-suggestions-icon"><LineIcon name="sparkle"/></span>
            <span className="chat-suggestions-title" data-i18n="chat_suggestions_title">{t('chat_suggestions_title')}</span></div>
            <div className="chat-suggestions-list">{reply.prompts.map(({label,prompt},i)=><button key={i} type="button" className="chat-suggestion-chip" data-prompt={prompt}
                onClick={()=>actions.sendQuickSuggestion(prompt)}><span className="chat-suggestion-chip-icon"></span>{' '}<span className="chat-suggestion-chip-text"><PrivateText text={label}/></span></button>)}</div></div>}</>;
    return <div data-message-content="" style={{display:'contents'}}>{msg.role!=='user' && msg.status ?
        <><div className="ai-status-indicator" style={{display:'inline-flex',alignItems:'center',gap:6,fontSize:12,color:'var(--accent)',padding:'4px 8px',background:'rgba(51,102,255,0.1)',borderRadius:8,marginBottom:8}}>
            <ChatSpinner size={10} style={{boxSizing:'border-box'}}/>{' '}<span>{msg.status}</span></div>
            <div style={{marginTop:4}}>{content}</div></> : content}</div>;
}
