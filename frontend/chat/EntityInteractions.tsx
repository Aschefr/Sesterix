import {PrivateText} from '../common/privateText';
import {createContext,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {EntityError,EntityLoading,EntityPopover,type PopoverData} from './EntityPopover';
import {formatEntityAmount,type EntityBadgeData} from './entities';
import {onReplyClickCapture} from './replyLinks';

export interface EntityPopoverActions {
    loadEntityPopover(badge:EntityBadgeData):Promise<PopoverData>;
    navigateToHistory(name:string):void;
}
type Translate = (key:string)=>string;
type Selection = {anchor:HTMLButtonElement;badge:EntityBadgeData;focusPanel:boolean};
type Result = {selection:Selection;data?:PopoverData};

interface EntityInteractions {
    active?:HTMLButtonElement;
    open(anchor:HTMLButtonElement,badge:EntityBadgeData,focusPanel:boolean):void;
    cancelDismiss():void;
    scheduleDismiss(anchor?:HTMLButtonElement):void;
    remove(anchor:HTMLButtonElement):void;
}
const Interactions = createContext<EntityInteractions | null>(null);

export function EntityInteractionProvider({actions,t,children}:{actions:EntityPopoverActions; t:Translate; children:ReactNode}) {
    const [selection,select] = useState<Selection | null>(null);
    const [result,setResult] = useState<Result | null>(null);
    const current = useRef<Selection | null>(null);
    const dismissTimer = useRef<number>(undefined);
    const panel = useRef<HTMLDivElement>(null);

    function cancelDismiss() {
        window.clearTimeout(dismissTimer.current);
    }
    function close(restoreFocus = false) {
        cancelDismiss();
        const anchor = current.current?.anchor;
        current.current = null;
        select(null);
        setResult(null);
        if (restoreFocus && anchor?.isConnected) anchor.focus();
    }
    function scheduleDismiss(anchor = current.current?.anchor) {
        if (!anchor || current.current?.anchor !== anchor) return;
        cancelDismiss();
        dismissTimer.current = window.setTimeout(() => {
            if (!panel.current?.contains(document.activeElement)) close();
        },250);
    }
    function open(anchor:HTMLButtonElement,badge:EntityBadgeData,focusPanel:boolean) {
        cancelDismiss();
        if (current.current?.anchor === anchor) {
            if (focusPanel) panel.current?.focus();
            return;
        }
        const next = {anchor,badge,focusPanel};
        current.current = next;
        select(next);
        setResult(null);
    }

    useEffect(() => {
        if (!selection) return;
        const request = selection;
        let active = true;
        async function load() {
            try {
                const data = await actions.loadEntityPopover(request.badge);
                if (active && current.current === selection) setResult({selection:request,data});
            } catch {
                if (active && current.current === selection) setResult({selection:request});
            }
        }
        void load();
        return () => {active = false;};
    },[actions,selection]);

    useLayoutEffect(() => {
        if (selection?.focusPanel) panel.current?.focus();
    },[selection]);

    useLayoutEffect(() => {
        if (!selection) return;
        const {anchor} = selection;
        const popover = panel.current!;
        function position() {
            if (window.innerWidth <= 600) {
                popover.style.top = '';
                popover.style.left = '';
                return;
            }
            const rect = anchor.getBoundingClientRect();
            // Preserve the existing desktop anchor offset and viewport margins.
            const width = 320;
            const height = popover.offsetHeight || 280;
            const left = Math.max(12,Math.min(window.innerWidth - width - 12,rect.left + rect.width / 2 - width / 2));
            let top = rect.bottom + 8;
            if (top + height > window.innerHeight - 10) {
                top = rect.top - height - 8 > 10 ? rect.top - height - 8 : Math.max(10,window.innerHeight - height - 12);
            }
            popover.style.top = top+'px';
            popover.style.left = left+'px';
        }
        position();
        window.addEventListener('resize',position);
        window.addEventListener('scroll',position,true);
        return () => {
            window.removeEventListener('resize',position);
            window.removeEventListener('scroll',position,true);
        };
    },[selection,result]);

    useEffect(() => {
        if (!selection) return;
        const {anchor} = selection;
        function outside(event:Event) {
            if (!(event.target instanceof Node)) return;
            if (!anchor.contains(event.target) && !panel.current?.contains(event.target)) close();
        }
        function escape(event:KeyboardEvent) {
            if (event.key !== 'Escape' || event.defaultPrevented) return;
            const restoreFocus = panel.current?.contains(document.activeElement) || anchor === document.activeElement;
            if (restoreFocus) event.preventDefault();
            close(restoreFocus);
        }
        document.addEventListener('pointerdown',outside,true);
        document.addEventListener('click',outside,true);
        document.addEventListener('keydown',escape);
        return () => {
            document.removeEventListener('pointerdown',outside,true);
            document.removeEventListener('click',outside,true);
            document.removeEventListener('keydown',escape);
            cancelDismiss();
        };
    },[selection]);

    const badge = selection?.badge;
    const interactions:EntityInteractions = {
        active:selection?.anchor,
        open,cancelDismiss,scheduleDismiss,
        remove(anchor) {if (current.current?.anchor === anchor) close();},
    };
    return <Interactions.Provider value={interactions}>{children}
        {badge && createPortal(
            <div ref={panel} id="aiEntityPopover" className="visible" role="dialog" aria-label={badge.name} tabIndex={-1}
                onPointerEnter={cancelDismiss} onPointerLeave={event=>{if (event.pointerType !== 'touch') scheduleDismiss();}}
                onFocus={cancelDismiss} onBlur={event=>{
                    const next = event.relatedTarget;
                    if (next instanceof Node && (event.currentTarget.contains(next) || selection.anchor.contains(next))) return;
                    close();
                }}>
                {result?.selection !== selection ? <EntityLoading kind={badge.type} name={badge.name} t={t}/> :
                    result.data ? <EntityPopover data={result.data} t={t} money={formatEntityAmount} close={()=>close(true)}
                        runAction={run=>{close();run();}}/> :
                        <EntityError kind={badge.type} name={badge.name} t={t}
                            history={badge.type === 'category' ? ()=>{close();actions.navigateToHistory(badge.name);} : undefined}/>}
            </div>,document.body)}
    </Interactions.Provider>;
}

function EntityBadge({badge}:{badge:EntityBadgeData}) {
    const interactions = useContext(Interactions);
    const remove = useRef(interactions?.remove);
    const [node,setNode] = useState<HTMLButtonElement | null>(null);
    useLayoutEffect(() => {remove.current = interactions?.remove;},[interactions]);
    useLayoutEffect(() => () => {if (node) remove.current?.(node);},[node]);
    const expanded = !!node && interactions?.active === node;
    return <button ref={setNode} type="button"
        className={'ai-entity-badge type-'+badge.type} data-entity-type={badge.type}
        data-entity-id={badge.id} data-entity-name={badge.name}
        aria-haspopup="dialog" aria-expanded={expanded} aria-controls={expanded ? 'aiEntityPopover' : undefined}
        onPointerEnter={event=>{if (event.pointerType !== 'touch') interactions?.open(event.currentTarget,badge,false);}}
        onPointerLeave={event=>{if (event.pointerType !== 'touch') interactions?.scheduleDismiss(event.currentTarget);}}
        onClick={event=>{event.stopPropagation();interactions?.open(event.currentTarget,badge,event.detail === 0);}}>
        <span className="ai-entity-icon" aria-hidden="true">{badge.icon}</span><span className="ai-entity-label"><PrivateText text={badge.label}/></span>
    </button>;
}

// Only the existing sanitized Markdown uses HTML. Its entity slots host React buttons.
export function EntityMarkup({html,badges}:{html:string;badges?:EntityBadgeData[]}) {
    return badges?.length
        ? <MarkupSlots key={html} html={html} badges={badges}/>
        : <div style={{display:'contents'}} onClickCapture={onReplyClickCapture} dangerouslySetInnerHTML={{__html:html}}/>;
}
function MarkupSlots({html,badges}:{html:string;badges:EntityBadgeData[]}) {
    const host = useRef<HTMLDivElement>(null);
    const markup = useMemo(()=>({__html:html}),[html]);
    const [slots,setSlots] = useState<Element[]>([]);
    useLayoutEffect(() => {
        setSlots(Array.from(host.current!.querySelectorAll('[data-chat-entity-slot]')));
    },[]);
    return <><div ref={host} style={{display:'contents'}} onClickCapture={onReplyClickCapture} dangerouslySetInnerHTML={markup}/>
        {slots.map(slot => {
            const badge = badges[Number(slot.getAttribute('data-chat-entity-slot'))];
            return badge && createPortal(<EntityBadge key={JSON.stringify(badge)} badge={badge}/>,slot);
        })}
    </>;
}
