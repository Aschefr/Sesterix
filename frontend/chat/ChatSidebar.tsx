import {PrivateText} from '../common/privateText';
import {IconText} from '../layout/IconText';
import {useDismissibleMenu} from '../layout/useDismissibleMenu';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import {LineIcon} from '../layout/LineIcon';

export interface Session { id: number; title: string; role: string }
export interface SidebarState {
    groups: { key: string; title: string; items: Session[] }[];
    activeSessionId: number | null;
}
export interface SessionActions {
    selectSession(id: number): void;
    saveSessionRename(id: number, title: string): Promise<boolean>;
    regenerateSessionTitle(id:number):Promise<void>;
    confirmDeleteSession(id: number): Promise<boolean>;
    confirmDeleteGroup(key: string): Promise<boolean>;
}
type SidebarProps = { rename(id:number|null):void; renamingId:number|null; regenerating:ReadonlySet<number>; regenerate(id:number):void; selectSession(id:number):void; actions: SessionActions; state: SidebarState; t: (key: string) => string };

interface MenuProps {
    menuOpen:boolean; toggleMenu():void; closeMenu():void;
    wrapper:RefObject<HTMLDivElement|null>; trigger:RefObject<HTMLButtonElement|null>;
}
function DeleteConfirmation({group = false, confirm, close, t}: {
    group?: boolean;
    confirm(): Promise<boolean>;
    close(): void;
    t(key: string): string;
}) {
    const [pending, setPending] = useState(false);
    async function submit() {
        setPending(true);
        try {
            if (await confirm()) close();
        } finally {
            setPending(false);
        }
    }
    return <div className={group ? 'chat-group-confirm-actions' : 'chat-session-inline-confirm'}
        onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
        onKeyDown={event => { if (event.key === 'Escape' && !pending) close(); }}>
        <button type="button" autoFocus disabled={pending} className={group ? 'chat-group-btn-confirm' : 'chat-session-btn'}
            style={group ? undefined : {color: 'var(--danger)', fontWeight: 'bold'}}
            title={t('chat_confirm_delete')} onClick={submit}><LineIcon name="check"/></button>
        <button type="button" disabled={pending} className={group ? 'chat-group-btn-cancel' : 'chat-session-btn'}
            title={t('chat_cancel')} onClick={close}><LineIcon name="x"/></button>
    </div>;
}

function SessionRow({actions,state,t,selectSession,session,rename,renamingId,regenerating,regenerate,deleting,askDelete,closeDelete,menuOpen,toggleMenu,closeMenu,wrapper,trigger}:SidebarProps & MenuProps & {session:Session; deleting:boolean; askDelete(id:number):void; closeDelete():void}) {
    const { id, title, role } = session;
    const editing = renamingId === id;
    const [saving,setSaving] = useState(false);
    async function save() {
        const title = input.current?.value.trim();
        if (!title) {rename(null); return;}
        setSaving(true);
        try {
            if (await actions.saveSessionRename(id,title)) rename(null);
        } finally {setSaving(false);}
    }
    const [dropup,setDropup] = useState(false);
    const input = useRef<HTMLInputElement>(null);
    const menu = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        if (editing) { input.current?.focus(); input.current?.select(); }
    }, [editing]);
    useLayoutEffect(() => {
        if (!menuOpen || !menu.current) { setDropup(false); return; }
        const bottom = menu.current.getBoundingClientRect().bottom;
        const sidebar = menu.current.closest('.chat-sidebar-list');
        setDropup(bottom > Math.min(innerHeight - 20, sidebar?.getBoundingClientRect().bottom ?? innerHeight));
    }, [menuOpen]);
    const emoji = <span style={{ fontSize: 14, flexShrink: 0, lineHeight: 1.2 }}><IconText text={role === 'simulator' ? '📐' : role === 'alerts' ? '⚠️' : '💬'}/></span>;
    if (editing) return <div className="chat-session-item editing active">{emoji}<div className="chat-session-rename-form">
        <input ref={input} id={'rename-input-' + id} className="chat-session-rename-input" defaultValue={title} maxLength={60} readOnly={saving}
            onKeyDown={event => {
                if (event.nativeEvent.isComposing || saving) return;
                if (event.key === 'Enter') { event.preventDefault(); void save(); }
                if (event.key === 'Escape') { event.preventDefault(); rename(null); }
            }} />
        <div className="chat-session-rename-actions">
            <button className="chat-session-btn chat-session-btn-save" title={t('chat_rename_save')} disabled={saving} onClick={save}><LineIcon name="check"/></button>
            <button className="chat-session-btn chat-session-btn-cancel" title={t('chat_rename_cancel')} disabled={saving} onClick={() => rename(null)}>✕</button>
        </div>
    </div></div>;
    return <div ref={menuOpen ? wrapper : undefined} className={['chat-session-item', state.activeSessionId === id && 'active', deleting && 'deleting'].filter(Boolean).join(' ')}
        title={title} onClick={() => {closeMenu();selectSession(id);}} onDoubleClick={() => rename(id)}>
        {emoji}<button type="button" className="chat-session-title" id={'session-title-container-' + id}><span className="chat-session-title-inner" id={'session-title-text-' + id}><PrivateText text={title}/></span></button>
        {deleting ? <DeleteConfirmation confirm={() => actions.confirmDeleteSession(id)} close={closeDelete} t={t}/> : <button className={'chat-session-more-btn' + (menuOpen ? ' active' : '')} id={'session-more-btn-' + id}
            ref={menuOpen ? trigger : undefined} disabled={regenerating.has(id)} aria-expanded={menuOpen} onClick={event => {event.preventDefault();event.stopPropagation();toggleMenu();}} title={t('chat_session_menu_title')} aria-label={t('chat_session_menu_title')}>{regenerating.has(id) ? <LineIcon name="hourglass"/> : '⋮'}</button>}
        {menuOpen && !deleting && <div ref={menu} className={'chat-session-dropdown'+(dropup ? ' dropup' : '')} id={'session-dropdown-' + id} onClick={e => e.stopPropagation()}>
            {([regenerate, rename, askDelete] as const).map((action, index) =>
                <Fragment key={index}>{index === 2 && <div className="chat-session-dropdown-divider" />}
                    <button className={'chat-session-dropdown-item' + (index === 2 ? ' danger' : '')} onClick={() => {closeMenu();action(id);}}>
                        <span className="chat-session-dropdown-icon"><LineIcon name={['sparkle', 'pencil-simple', 'trash'][index]} /></span>
                        <span className="chat-session-dropdown-label">{t(['chat_session_regen_title', 'chat_session_rename', 'chat_session_delete'][index])}</span>
                    </button>
                </Fragment>)}
        </div>}
    </div>;
}

export function ChatSidebar(props: SidebarProps) {
    const { state, actions, t } = props;
    const [deleting, setDeleting] = useState<number | string | null>(null);
    function closeDelete(target: number | string) {
        setDeleting(current => current === target ? null : current);
    }
    const {open,setOpen,wrapper,trigger} = useDismissibleMenu<number>();
    useEffect(() => {setOpen(false);},[state.activeSessionId,setOpen]);
    useEffect(() => {
        if (open !== false && !state.groups.some(group => group.items.some(item => item.id === open))) setOpen(false);
    },[state.groups,open,setOpen]);
    if (!state.groups.length) return <div className="chat-sidebar-loading">{t('chat_no_sessions')}</div>;
    return state.groups.map(group => <Fragment key={group.key}>
        {deleting === group.key ? <div className="chat-sidebar-group-header confirming">
            <span className="chat-group-confirm-label">{t('chat_group_delete_confirm')} ({group.items.length}) ?</span>
            <DeleteConfirmation group confirm={() => actions.confirmDeleteGroup(group.key)} close={() => closeDelete(group.key)} t={t}/>
        </div> : <div className="chat-sidebar-group-header"><span>{group.title}</span>
            <button className="chat-group-delete-btn" title={t('chat_group_delete_tooltip')} onClick={() => setDeleting(group.key)}><LineIcon name="trash"/></button>
        </div>}
        {group.items.map(session => <SessionRow key={session.id} {...props} session={session} deleting={deleting === session.id}
            askDelete={setDeleting} closeDelete={() => closeDelete(session.id)}
            menuOpen={open === session.id} toggleMenu={() => setOpen(open === session.id ? false : session.id)}
            closeMenu={() => setOpen(false)} wrapper={wrapper} trigger={trigger}/>)}
    </Fragment>);
}
