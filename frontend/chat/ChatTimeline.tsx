import {PrivateText} from '../common/privateText';
import {IconText} from '../layout/IconText';
import {LineIcon} from '../layout/LineIcon';
import {chatActivity} from './activity';
import {EntityInteractionProvider} from './EntityInteractions';
import {RegenerateContext} from './RegenerateContext';
import {FormattedReply} from './FormattedReply';
import {useRef,useState,useSyncExternalStore,type ReactNode} from 'react';
import type {HistoryHost,HistoryMessage} from './history';

type Translate=(key:string)=>string;
interface VersionsProps {
    msg:HistoryMessage;t:Translate;switchLabel(version:number):string;disabled?:boolean;
    select(index:number):Promise<void>;remove(index:number):Promise<void>;
}
export function ReplyVersions({msg,t,switchLabel,select,remove,disabled=false}:VersionsProps) {
    const [busy,setBusy]=useState(false);
    async function change(index:number,deleting=false) {
        if (disabled || busy || (!deleting && index===(msg.active_variant_index ?? 0))) return;
        if (deleting && !window.confirm(t('chat_variant_delete_confirm'))) return;
        setBusy(true);
        try {await (deleting ? remove(index) : select(index));}
        finally {setBusy(false);}
    }
    if (msg.role==='user' || !msg.variants || msg.variants.length<2) return null;
    const active=msg.active_variant_index || 0;
    const current=msg.variants[active] || msg.variants[0];
    const optimized=msg.variants.findIndex(v=>v.origin==='auto_correction');
    return <><div className="chat-variant-bar-sticky">
        <div className="chat-variant-bar-left"><span className="chat-variant-bar-title">{t('chat_variant_bar_title')}</span>
            <div className="chat-variant-tabs" role="tablist">{msg.variants.map((v,i)=>{
                const auto=v.origin==='auto_correction';
                return <button key={i} type="button" role="tab" aria-selected={i===active} className={'chat-variant-tab '+(i===active ? 'active' : '')}
                    disabled={disabled || busy} onClick={()=>change(i)} title={v.summary || t(auto ? 'chat_variant_tab_tooltip_optimized' : 'chat_variant_tab_tooltip_initial')}>
                    <span>v{i+1} · {t(auto ? 'chat_variant_badge_optimized' : 'chat_variant_badge_initial')}</span>{auto && <> <span className="variant-sparkle"><LineIcon name="sparkle"/></span></>}</button>;
            })}</div></div>
        <div className="chat-variant-bar-right">{current.summary && <span className="chat-variant-active-summary" title={current.summary}>{current.summary}</span>}
            <button type="button" className="chat-variant-delete-btn" disabled={disabled || busy} onClick={()=>change(active,true)} title={t('chat_variant_delete_tooltip')}>✕</button></div></div>
        {current.origin==='auto_correction' ? <div className="chat-variant-callout-banner"><span className="callout-icon"><LineIcon name="sparkle"/></span>
            <span className="callout-text"><strong>{t('chat_variant_badge_optimized')} :</strong> <PrivateText text={current.critique || t('chat_variant_auto_critique_default')}/></span></div> :
        optimized>=0 && active===0 && <div className="chat-variant-callout-banner callout-info"><span className="callout-icon"><LineIcon name="lightbulb"/></span>
            <span className="callout-text">{t('chat_variant_notice_initial')}</span>
            <button type="button" className="btn btn-primary" style={{padding:'3px 10px',fontSize:11,marginLeft:6}} disabled={disabled || busy} onClick={()=>change(optimized)}>{switchLabel(optimized+1)}</button></div>}</>;
}

function Editor({id,value,context=false,save,cancel,t,busy=false}:{id:string;value:string;context?:boolean;save(value:string):void;cancel():void;t:Translate;busy?:boolean}) {
    const [draft,setDraft]=useState(value);
    const style={fontSize:12,padding:'2px 8px'};
    return <><textarea id={id} autoFocus={!context} value={draft} onChange={event=>setDraft(event.currentTarget.value)} disabled={busy} className="edit-textarea" style={context ? {minHeight:80} : undefined}/>
        <div style={{display:'flex',gap:6,justifyContent:'flex-end',marginTop:context ? 8 : undefined}}>
            <button type="button" className="btn btn-primary btn-sm" style={style} aria-label={t('btn_confirm')} disabled={busy} onClick={()=>save(draft)}>✓</button>
            <button type="button" className="btn btn-secondary btn-sm" style={style} aria-label={t('btn_cancel')} disabled={busy} onClick={cancel}>✕</button></div></>;
}

export function ContextBubble({chat,context,index,t}:{chat:Pick<HistoryHost,'saveContextEdit'|'deleteCompressedContext'|'regenerateContext'>;context:string;index?:number;t:Translate}) {
    const historical=index!==undefined;
    const [expanded,setExpanded]=useState(false);
    const [editing,edit]=useState(false);
    const [confirming,confirm]=useState(false);
    const [busy,setBusy]=useState(false);
    const open=historical || expanded || editing;
    const toggle=()=>setExpanded(previous=>!previous);
    async function save(value:string) {
        setBusy(true);
        try {if (await chat.saveContextEdit(value.trim())) edit(false);}
        finally {setBusy(false);}
    }
    async function remove() {
        setBusy(true);
        try {
            if (await chat.deleteCompressedContext()) {confirm(false);edit(false);}
        } finally {setBusy(false);}
    }
    async function regenerate(instruction:string) {
        const saved = await chat.regenerateContext(instruction);
        if (saved) {edit(false);confirm(false);}
        return saved;
    }
    const title=<span><IconText text={historical || !open ? '▶' : '▼'}/> {t('chat_context_collapsed')} ({Math.ceil(context.length/3.6)} tokens){historical && ' · '+t('chat_context_superseded')}</span>;
    return <div className={'context-bubble'+(historical ? ' context-bubble-stack' : '')} id={historical ? 'context-bubble-stack-'+index : 'context-bubble'}>
        <div className="context-bubble-header" onClick={historical ? undefined : toggle}>
            <div className="context-bubble-title" role={historical ? undefined : 'button'} tabIndex={historical ? undefined : 0}
                aria-expanded={historical ? undefined : !!open} onKeyDown={e=>{if(!historical && (e.key==='Enter' || e.key===' ')){e.preventDefault();toggle();}}}>{title}</div>
            {!historical && <div className="context-bubble-actions" onClick={e=>e.stopPropagation()}>
                {confirming ? <><span className="context-delete-confirm">{t('chat_context_delete_confirm')}</span>
                    <button className="context-action-btn danger" disabled={busy} onClick={remove}>{t('btn_confirm')}</button>
                    <button className="context-action-btn" disabled={busy} onClick={()=>confirm(false)}>{t('btn_cancel')}</button></> :
                    <><button className="context-action-btn" title={t('chat_context_btn_edit')} disabled={busy} onClick={()=>edit(true)}><LineIcon name="pencil-simple"/></button>
                    <button className="context-action-btn danger" title={t('chat_context_btn_delete')} disabled={busy} onClick={()=>confirm(true)}><LineIcon name="trash"/></button>
                    <RegenerateContext t={t} regenerate={regenerate} disabled={busy}/></>}</div>}</div>
        <div className={'context-bubble-body'+(open ? ' open' : '')}>{!historical && editing ?
            <Editor id="editContextTextarea" value={context} context busy={busy} save={save} cancel={()=>edit(false)} t={t}/> :
            <div className="context-bubble-text"><PrivateText text={context}/></div>}</div></div>;
}

function ToolsUsed({msg,chat,t}:{msg:HistoryMessage;chat:HistoryHost;t:Translate}) {
    const tools=msg.content?.match(/<!--\s*TOOLS_USED:\s*([^>]+?)\s*-->/)?.[1].split(',').map(tool=>tool.trim()).filter(Boolean);
    if(!tools?.length) return null;
    return <span style={{marginLeft:4,display:'inline-flex',gap:4,flexWrap:'wrap'}}>{tools.map((tool,i)=>{
        const key='tool_'+tool, label=t(key);
        const name=label && label!==key ? label : chat._formatToolFallback(tool);
        const desc=t(key+'_desc');
        return <span key={i} className="tool-badge" title={desc && desc!==key+'_desc' ? desc : name}><IconText text={chat._toolEmojiMap?.[tool] || '⚙️'}/> {name}</span>;
    })}</span>;
}

interface MessageMode {
    editingId:number|null;
    confirmingId:number|null;
    edit(id:number|null):void;
    confirm(id:number|null):void;
    deleted(id:number):void;
}
function MessageRow({msg,index,chat,t,mode}:{msg:HistoryMessage;index:number;chat:HistoryHost;t:Translate;mode:MessageMode}) {
    const user=msg.role==='user',id=Number(msg.id),editing=msg.id!=null && mode.editingId===id;
    const bubble=useRef<HTMLDivElement>(null);
    const [editWidth,setEditWidth]=useState<number>();
    const {generating} = useSyncExternalStore(chatActivity.subscribe,chatActivity.snapshot);
    const [regenerating,setRegenerating] = useState(false);
    async function regenerate() {
        setRegenerating(true);
        try {await chat.regenerateAiResponse(id);}
        finally {setRegenerating(false);}
    }
    const [deleting,setDeleting]=useState(false);
    async function removeMessage() {
        setDeleting(true);
        try {if (await chat.executeDeleteMessage(id)) mode.deleted(id);}
        finally {setDeleting(false);}
    }
    const confirming=msg.id!=null && mode.confirmingId===id;
    const time=msg.timestamp ? new Date(msg.timestamp).toLocaleTimeString(window.i18n.lang || 'fr',{hour:'2-digit',minute:'2-digit'}) : '';
    return <div className={'chat-message-row '+msg.role} id={'msg-row-'+(msg.id || index)}>
        <div className="chat-message-meta" style={{display:'flex',justifyContent:'space-between',width:'100%',alignItems:'center',gap:10}}>
            <div style={{display:'flex',alignItems:'center',gap:6,flexWrap:'wrap'}}><span>{user ? t('chat_label_you') : 'Ollama Sesterix'}</span>
                {!user && <ToolsUsed chat={chat} msg={msg} t={t}/>}</div><span style={{fontSize:9,opacity:0.7}}>{time}</span></div>
        <div ref={bubble} style={{width:editing ? editWidth : undefined}} className={'chat-bubble '+(user ? 'user' : 'ai')+(msg._pending ? ' pending' : '')} id={'msg-'+index}>
            <ReplyVersions msg={msg} t={t} disabled={regenerating} switchLabel={num=>window.i18n.tp('chat_variant_btn_switch_v2',{num})}
                select={i=>chat.switchMessageVariant(id,i)} remove={i=>chat.deleteMessageVariant(id,i)}/>
            {msg._pending ? <div style={{display:'flex',alignItems:'center',gap:6}}><span style={{flex:1,opacity:0.5}}><PrivateText text={msg.content}/></span>
                <span className="pending-badge" data-i18n="chat_message_pending">{t('chat_message_pending')}</span></div> :
            editing ? <div className="chat-bubble-edit-container"><Editor id={'editMsgTextarea-'+id} value={msg.content} save={value=>{if(value.trim()){mode.edit(null);chat.saveEditedMessage(id,value);}}}
                cancel={()=>mode.edit(null)} t={t}/></div> :
            <FormattedReply msg={msg} actions={chat} t={t}/>}</div>
        <div className={'chat-message-actions'+(confirming ? ' confirm-active' : '')} style={msg._pending ? {display:'none'} : undefined}>
            {confirming ? <><span className="chat-delete-confirm-text">{t('chat_delete_msg_confirm')}</span>
                <button className="chat-message-action-btn chat-delete-confirm-btn" disabled={deleting} onClick={removeMessage}>{t('btn_confirm')}</button>
                <button className="chat-message-action-btn" disabled={deleting} onClick={()=>mode.confirm(null)}>{t('btn_cancel')}</button></> :
                <>{user && !msg.content?.includes('```captures') && <button className="chat-message-action-btn" title={t('chat_edit_msg')} onClick={()=>{setEditWidth(bubble.current?.offsetWidth);mode.edit(id);}}><LineIcon name="pencil-simple"/></button>}
                {!user && index===chat.messages.length-1 && <button className="chat-message-action-btn" title={t('chat_regenerate')} disabled={generating || regenerating || id <= 0 || !Number.isFinite(id)} onClick={regenerate}><LineIcon name="arrows-clockwise"/></button>}
                <button className="chat-message-action-btn" title={t('chat_delete_msg')} onClick={()=>mode.confirm(id)}><LineIcon name="trash"/></button></>}</div></div>;
}

interface StackEntry {context:string;after_id?:number}
function priorContexts(serialized?:string):StackEntry[] {
    try {
        const value:unknown=JSON.parse(serialized || '[]');
        return Array.isArray(value) ? value.filter(entry=>entry && typeof entry.context==='string') : [];
    } catch {return [];}
}
export function ChatTimeline({chat,t}:{chat:HistoryHost;t:Translate}) {
    const [editingId,edit]=useState<number|null>(null);
    const [confirmingId,confirm]=useState<number|null>(null);
    const mode={editingId,confirmingId,edit,confirm,deleted:(id:number)=>confirm(current=>current===id ? null : current)};

    const {generating} = useSyncExternalStore(chatActivity.subscribe,chatActivity.snapshot);
    const role = chat.sessions?.find(session => session.id === chat.activeSessionId)?.role ?? 'advisor';
    const starters = [1,2,3,4].flatMap(index => {
        const key = `chat_starter_${role}_${index}`;
        const prompt = t(key);
        return prompt && prompt !== key ? [prompt] : [];
    });
    const insertions=new Map<number,ReactNode[]>();
    const lastUser=chat.messages.map(msg=>msg.role).lastIndexOf('user');
    function insert(context:string,after?:number,index?:number) {
        const anchor=after ? chat.messages.findIndex(msg=>msg.id===after) : -1;
        const pos=(anchor>=0 ? anchor : lastUser)+1;
        const group=insertions.get(pos) || [];
        group.push(<ContextBubble key={'context-'+(index ?? 'current')} context={context} index={index} chat={chat} t={t}/>);
        insertions.set(pos,group);
    }
    priorContexts(chat.compressionStack).forEach((entry,i)=>insert(entry.context,entry.after_id,i));
    if(chat.compressedContext!=null) insert(chat.compressedContext,chat.bubbleAfterMsgId || chat.lastCompressedMessageId);
    // Keep the summary mounted when a new message moves it from the tail into the timeline.
    const rows:ReactNode[]=[];
    chat.messages.forEach((msg,index)=>{
        rows.push(...(insertions.get(index) || []));
        rows.push(<MessageRow key={msg.id ?? 'pending-'+index} msg={msg} index={index} chat={chat} t={t} mode={mode}/>);
    });
    rows.push(...(insertions.get(chat.messages.length) || []));
    return <EntityInteractionProvider actions={chat} t={t}>{rows}
        {!chat.messages.length && !insertions.size && <div className="chat-starters"><p className="chat-starters-title">{t('chat_starters_title')}</p>
            <p className="chat-starters-hint">{t('chat_starters_hint')}</p><div className="chat-starters-list">{starters.map(prompt=>
                <button key={prompt} type="button" disabled={generating} className="chat-suggestion-chip chat-starter-chip" data-prompt={prompt}
                    onClick={e=>{e.stopPropagation();chat.sendQuickSuggestion(prompt);}}><span className="chat-suggestion-chip-text"><PrivateText text={prompt}/></span></button>)}</div></div>}
    </EntityInteractionProvider>;
}
