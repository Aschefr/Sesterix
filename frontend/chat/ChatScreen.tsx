import {CompressionBanner,TokenStatus} from './TokenStatus';
import {ChatComposer} from './ChatComposer';
import {AutoScrollControl,ChatMessages} from './ChatScroll';
import {useEffect,useLayoutEffect,useRef,useState,type FormEvent} from 'react';
import {MemoryFacts,type Fact} from './MemoryFacts';
import {currentMemoryUser,forgetFact,loadFacts,memoryUpdatedEvent,saveFact} from './memory';
import {submitChatDraft} from './reportDraft';
import {ChatToolsList} from './ChatToolsList';
import {useChatPageEvents, type ChatPageActions} from './useChatPageEvents';
import { ChatSidebar, type SidebarState, type SessionActions } from './ChatSidebar';
import chatStyles from './chat.css?inline';
import {LineIcon} from '../layout/LineIcon';

const roles = ['advisor', 'simulator', 'alerts', 'optimizer', 'budget_planner', 'forecaster', 'auditor'];
export interface ChatActions extends SessionActions, ChatPageActions {
    changeSessionRole(value: string): Promise<void>;
    createNewSession(role: string): Promise<void>;
    activeSessionId?:number|null;
    sendMessage(text:string, accepted:() => void): void;
    sendCaptures(files:File[], text:string, accepted:() => void): Promise<void>;
    stopGeneration(): void;
    toggleAutoScroll(checked: boolean): void;
}
export function ChatScreen({ actions, t, sidebar }: { sidebar?: SidebarState; actions: ChatActions; t: (key: string) => string }) {
    useChatPageEvents(actions);
    const [drawerOpen,setDrawerOpen] = useState(false);
    const [renamingId,rename] = useState<number|null>(null);
    const [regenerating,setRegenerating] = useState<ReadonlySet<number>>(new Set());
    const [creating,setCreating] = useState(false);
    const [changingRole,setChangingRole] = useState(false);
    const [panel,setPanel] = useState<'info'|'memory'|null>(null);
    const [memoryPulse,setMemoryPulse] = useState(0);
    const panelTrigger = useRef<HTMLButtonElement>(null);
    const dismissButton = useRef<HTMLButtonElement>(null);
    const activeId = sidebar?.activeSessionId ?? null;
    const active = sidebar?.groups.flatMap(group => group.items).find(session => session.id === activeId);
    const role = active?.role ?? 'advisor';
    useEffect(() => {setDrawerOpen(false); rename(null);},[activeId]);
    useLayoutEffect(() => {if (panel) dismissButton.current?.focus();},[panel]);
    useEffect(() => {
        let timer: number;
        function pulse() {
            clearTimeout(timer);
            setMemoryPulse(value => value + 1);
            timer = window.setTimeout(() => setMemoryPulse(0),3600);
        }
        window.addEventListener(memoryUpdatedEvent,pulse);
        return () => {window.removeEventListener(memoryUpdatedEvent,pulse);clearTimeout(timer);};
    },[]);
    function closePanel() {
        setPanel(null);
        panelTrigger.current?.focus();
    }
    function selectSession(id:number) {
        setDrawerOpen(false);
        rename(null);
        actions.selectSession(id);
    }
    async function create() {
        setCreating(true);
        try {await actions.createNewSession(role);}
        finally {setCreating(false);}
    }
    async function changeRole(value: string) {
        setChangingRole(true);
        try {await actions.changeSessionRole(value);}
        finally {setChangingRole(false);}
    }
    async function regenerate(id: number) {
        if (regenerating.has(id)) return;
        setRegenerating(previous => new Set(previous).add(id));
        try {await actions.regenerateSessionTitle(id);}
        finally {
            setRegenerating(previous => {
                const next = new Set(previous);
                next.delete(id);
                return next;
            });
        }
    }
    return <>
        <style>{chatStyles}</style>
        <div className="chat-wrapper">

            <div id="chatSidebarBackdrop" className={'chat-sidebar-backdrop'+(drawerOpen ? ' open' : '')} onClick={() => setDrawerOpen(false)}></div>


            <div id="chatSidebar" className={'chat-sidebar'+(drawerOpen ? ' open' : '')}>
                <div className="chat-sidebar-header">
                    <h4 style={{ margin: '0', fontWeight: '600' }} data-i18n="chat_sessions_title">{t('chat_sessions_title')}</h4>
                    <button className="btn btn-primary btn-sm" disabled={creating} aria-label={t('chat_create_session')} onClick={create} style={{ padding: '4px 8px', fontSize: '12px' }}>
                        <LineIcon name="plus"/>
                    </button>
                </div>
                <div id="chatSidebarList" className="chat-sidebar-list">
                    {sidebar ? <ChatSidebar rename={rename} renamingId={renamingId} regenerating={regenerating} regenerate={regenerate} state={sidebar} actions={actions} selectSession={selectSession} t={t} /> : <div className="chat-sidebar-loading"><LineIcon name="hourglass"/> {t('loading')}</div>}
                </div>
            </div>


            <div className="chat-main">
                <div className="chat-main-header">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: '0', flex: '1' }}>
                        <button id="chatMenuBtn" className="btn btn-secondary btn-sm" aria-expanded={drawerOpen} aria-controls="chatSidebar" onClick={() => setDrawerOpen(open => !open)} style={{ display: 'none', padding: '4px 8px' }}>
                            ☰
                        </button>
                        <h3 id="chatSessionActiveTitle" style={{ margin: '0', fontSize: '16px', fontWeight: '600', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{active?.title ?? '...'}</h3>
                        <button id="chatHeaderRegenBtn" className="chat-session-btn" disabled={!active || regenerating.has(active.id)} onClick={() => active && regenerate(active.id)} title={t('chat_regenerate_title')} style={{ padding: '3px 6px', fontSize: '13px', lineHeight: '1' }}>{active && regenerating.has(active.id) ? <LineIcon name="hourglass" /> : <LineIcon name="sparkle" />}</button>
                        <button className="chat-session-btn" disabled={!active} onClick={() => {if (active) {setDrawerOpen(true); rename(active.id);}}} title={t('chat_edit_msg')} style={{ padding: '3px 6px', fontSize: '13px', lineHeight: '1' }}><LineIcon name="pencil-simple" /></button>
                    </div>
                    <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                        <select id="chatRoleSelect" className="inline-input" value={role} disabled={!active || changingRole} onChange={e => changeRole(e.currentTarget.value)} style={{ padding: '6px 12px', borderRadius: '6px', fontWeight: '500' }}>
                            {roles.map(role => <option key={role} value={role}>{t('chat_role_' + role)}</option>)}
                        </select>
                        <button className="btn btn-secondary" onClick={() => submitChatDraft(t('chat_report_' + role))} data-i18n-title="tooltip_auto_report" title={t('tooltip_auto_report')} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap' }}><LineIcon name="lightning" />{t('chat_btn_report')}</button>
                        <button className="btn btn-secondary btn-sm" id="chatMemoryBtn" aria-expanded={panel === 'memory'} onClick={event => {panelTrigger.current = event.currentTarget; setPanel('memory');}} title={t('chat_btn_memory')} style={{ padding: '6px 10px', fontSize: '14px' }}><span key={memoryPulse} style={{display:'inline-block'}} className={memoryPulse ? 'brain-pulse-active' : undefined}><LineIcon name="brain" /></span></button>
                        <button className="btn btn-secondary btn-sm" aria-expanded={panel === 'info'} onClick={event => {panelTrigger.current = event.currentTarget; setPanel('info');}} title={t('chat_info_title')} style={{ padding: '6px 10px', fontSize: '14px' }}><LineIcon name="info" /></button>
                    </div>
                </div>

                <ChatMessages owner={actions} t={t}/>

                <CompressionBanner t={t}/>

                <div style={{ padding: '12px 15px 10px 15px', borderTop: '1px solid var(--border-color)', background: 'var(--bg-sidebar)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <ChatComposer actions={actions} sessionId={sidebar?.activeSessionId} t={t}/>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', minHeight: '18px', fontSize: '11px' }}>
                        <AutoScrollControl toggle={enabled => actions.toggleAutoScroll(enabled)} t={t}/>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginLeft: 'auto' }}>

                            <TokenStatus t={t}/>
                        </div>
                    </div>
                </div>


                {panel === 'info' && <div id="chatInfoPanel" className="chat-info-panel open" role="dialog" aria-modal="true" aria-label={t('chat_info_title')} onKeyDown={e => {if (e.key === 'Escape') closePanel();}} onClick={e => {if (e.target === e.currentTarget) closePanel();}}>
                    <div className="chat-info-modal">
                        <div className="chat-info-modal-header">
                            <h3 style={{ margin: '0', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <LineIcon name="info" /><span>{t('chat_info_title')}</span>
                            </h3>
                            <button className="chat-session-btn" ref={dismissButton} aria-label={t('btn_close')} onClick={closePanel} style={{ fontSize: '20px', background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text-muted)' }}>✕</button>
                        </div>

                        <div className="chat-info-modal-body">
                            <div className="chat-info-section">
                                <h4><LineIcon name="robot"/> {t('chat_info_assistant_title')}</h4>
                                <p>{t('chat_info_assistant_desc')}</p>
                            </div>

                            <div className="chat-info-section">
                                <h4><LineIcon name="wrench"/> {t('chat_info_tools_title')}</h4>
                                <p style={{ marginBottom: '12px' }}>{t('chat_info_tools_intro')}</p>
                                <div id="chatInfoToolsList" style={{ overflowX: 'auto' }}><ChatToolsList t={t}/></div>
                            </div>

                            <div className="chat-info-section" style={{ borderBottom: 'none', marginBottom: '0', paddingBottom: '0' }}>
                                <h4><LineIcon name="shield-check"/> {t('chat_info_validation_title')}</h4>
                                <p>{t('chat_info_validation_desc')}</p>
                            </div>
                        </div>
                    </div>
                </div>}


                {panel === 'memory' && <div id="chatMemoryPanel" className="chat-info-panel open" role="dialog" aria-modal="true" aria-label={t('config_ai_memory_title')} onKeyDown={e => {if (e.key === 'Escape') closePanel();}} onClick={e => {if (e.target === e.currentTarget) closePanel();}}>
                    <div className="chat-info-modal" style={{ maxWidth: '800px', width: 'calc(100vw - 24px)' }}>
                        <div className="chat-info-modal-header">
                            <h3 style={{ margin: '0', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                {t('config_ai_memory_title')}
                            </h3>
                            <button className="chat-session-btn" ref={dismissButton} aria-label={t('btn_close')} onClick={closePanel} style={{ fontSize: '20px', background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text-muted)' }}>✕</button>
                        </div>

                        <div className="chat-info-modal-body">
                            <p style={{ color: 'var(--text-muted)', fontSize: '12.5px', marginBottom: '15px' }} data-i18n="config_ai_memory_desc">
                                {t('config_ai_memory_desc')}
                            </p>

                            <MemoryEditor key={activeId} sessionId={activeId} t={t}/>
                        </div>
                    </div>
                </div>}
            </div>
        </div>
    </>;
}


function MemoryEditor({sessionId,t}:{sessionId:number|null;t(key:string):string}) {
    const user = currentMemoryUser();
    const [facts,setFacts] = useState<Fact[]>([]);
    const [adding,setAdding] = useState(false);
    const [key,setKey] = useState('');
    const [value,setValue] = useState('');
    const [privateToSession,setPrivateToSession] = useState(sessionId !== null);
    const [revision,refresh] = useState(0);
    useEffect(() => {
        let active = true;
        loadFacts(user).then(result => {
            if (active && user === currentMemoryUser()) setFacts(result ?? []);
        }).catch(error => console.error('[Assistant] Lecture des faits impossible',error));
        return () => {active = false;};
    },[user,revision]);
    useEffect(() => {
        const updated = () => refresh(value => value + 1);
        window.addEventListener(memoryUpdatedEvent,updated);
        return () => window.removeEventListener(memoryUpdatedEvent,updated);
    },[]);
    async function update(write:() => Promise<unknown>,successKey:string) {
        if (user !== currentMemoryUser()) return false;
        try {
            await write();
            if (user !== currentMemoryUser()) return false;
            refresh(value => value + 1);
            window.showToast?.(t(successKey),'success',2000);
            return true;
        } catch (error) {
            console.error('[Assistant] Mise à jour de la mémoire impossible',error);
            window.showToast?.(t('chat_memory_save_error'),'error',2000);
            return false;
        }
    }
    async function add(event:FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!key.trim() || !value.trim() || adding) return;
        setAdding(true);
        try {
            if (await update(() => saveFact(user,key.trim(),value.trim(),privateToSession ? sessionId : null),'chat_memory_added')) {
                setKey('');
                setValue('');
            }
        } finally {setAdding(false);}
    }
    return <>
        <div style={{ overflowX: 'auto', marginBottom: '15px' }}>
            <table className="table" style={{ width: '100%', borderCollapse: 'collapse', background: 'rgba(255,255,255,0.01)', borderRadius: '8px' }}>
                <thead>
                    <tr style={{ borderBottom: '1px solid var(--border-color)' }}>
                        <th style={{ textAlign: 'left', padding: '10px', fontSize: '11px', fontWeight: 'bold', color: 'var(--accent)' }} data-i18n="config_ai_memory_col_key">{t('config_ai_memory_col_key')}</th>
                        <th style={{ textAlign: 'left', padding: '10px', fontSize: '11px', fontWeight: 'bold', color: 'var(--accent)' }} data-i18n="config_ai_memory_col_value">{t('config_ai_memory_col_value')}</th>
                        <th style={{ textAlign: 'left', padding: '10px', fontSize: '11px', fontWeight: 'bold', color: 'var(--accent)' }} data-i18n="config_ai_memory_col_scope">{t('config_ai_memory_col_scope')}</th>
                        <th style={{ textAlign: 'right', padding: '10px' }}></th>
                    </tr>
                </thead>
                <tbody id="aiMemoryListContainer">
                    <MemoryFacts facts={facts} t={t} date={value => formatDate(value)} save={(fact,value) => {void update(() => saveFact(user,fact.fact_key,value,fact.session_id),'chat_memory_updated');}}
                        remove={id => {if (window.confirm(t('chat_memory_forget_confirm'))) void update(() => forgetFact(id),'chat_memory_forgotten');}}/>
                </tbody>
            </table>
        </div>

        <form onSubmit={add} className="flex-row-mobile-col" style={{ display: 'flex', gap: '10px', alignItems: 'center', background: 'rgba(51, 102, 255, 0.03)', padding: '12px', borderRadius: '8px', border: '1px solid rgba(51, 102, 255, 0.1)', flexWrap: 'wrap' }}>
            <div style={{ flex: '1', minWidth: '150px' }}>
                <input type="text" id="new_fact_key" required readOnly={adding} value={key} onChange={event => setKey(event.currentTarget.value)} className="inline-input" placeholder={t('config_ai_memory_ph_key')} style={{ border: '1px solid var(--border-color)', padding: '8px', fontSize: '12px', width: '100%' }} />
            </div>
            <div style={{ flex: '2', minWidth: '200px' }}>
                <input type="text" id="new_fact_value" required readOnly={adding} value={value} onChange={event => setValue(event.currentTarget.value)} className="inline-input" placeholder={t('config_ai_memory_ph_value')} style={{ border: '1px solid var(--border-color)', padding: '8px', fontSize: '12px', width: '100%' }} />
            </div>
            {sessionId !== null && <div id="new_fact_private_container" style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', whiteSpace: 'nowrap' }}>
                <input type="checkbox" id="new_fact_private" disabled={adding} checked={privateToSession} onChange={event => setPrivateToSession(event.currentTarget.checked)} style={{ cursor: 'pointer' }} />
                <label htmlFor="new_fact_private" style={{ cursor: 'pointer' }} data-i18n="config_ai_memory_scope_session">{t('config_ai_memory_scope_session')}</label>
            </div>}
            <div>
                <button className="btn btn-primary" disabled={adding} type="submit" style={{ padding: '8px 16px', fontSize: '12px', fontWeight: '500', height: 'auto' }} data-i18n="config_ai_memory_btn_add">{t('config_ai_memory_btn_add')}</button>
            </div>
        </form>
    </>;
}
