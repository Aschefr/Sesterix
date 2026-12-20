import {chatActivity} from './activity';
import {useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore} from 'react';
import type {ChatActions} from './ChatScreen';
import {reportDraft, submitDraftEvent} from './reportDraft';
import {chatScroll} from './scrollState';
import {LineIcon} from '../layout/LineIcon';
import {MAX_CAPTURES} from './purchaseCaptures';

/** Captures choisies, avec leur aperçu ; libérées quand elles quittent la zone de saisie. */
interface Picked {file:File; preview:string}

export function ChatComposer({actions, sessionId, t}:{actions:ChatActions; sessionId?:number|null; t(key:string):string}) {
    const {generating,focusRequest} = useSyncExternalStore(chatActivity.subscribe,chatActivity.snapshot);
    const lastFocus = useRef(focusRequest);
    const [draft,setDraft] = useState('');
    const [picked,setPicked] = useState<Picked[]>([]);
    const [notice,setNotice] = useState('');
    const picker = useRef<HTMLInputElement>(null);
    const input = useRef<HTMLTextAreaElement>(null);
    const focusReport = useRef(false);
    const focusTimer = useRef<number>(undefined);
    useLayoutEffect(() => {
        // Sur écran tactile, redonner le focus rouvre le clavier et fait sauter la lecture de la réponse
        const touch = window.matchMedia?.('(pointer: coarse)').matches;
        if (focusRequest !== lastFocus.current && !generating && !touch) input.current?.focus();
        lastFocus.current = focusRequest;
    },[focusRequest,generating]);
    const pending = useSyncExternalStore(reportDraft.subscribe,reportDraft.snapshot);
    useLayoutEffect(() => {
        if (!pending || pending.sessionId !== sessionId) return;
        focusReport.current = true;
        setDraft(pending.question);
        reportDraft.publish(null);
    }, [pending,sessionId]);
    useLayoutEffect(() => {
        const field = input.current;
        if (!focusReport.current || !field || pending) return;
        focusReport.current = false;
        field.setSelectionRange(field.value.length,field.value.length);
        field.focus();
    }, [draft,pending]);
    useEffect(() => () => clearTimeout(focusTimer.current),[]);
    function scrollAfterFocus() {
        clearTimeout(focusTimer.current);
        focusTimer.current = window.setTimeout(() => {
            const messages = document.getElementById('chatMessages');
            if (!messages || chatScroll.snapshot() !== 'active') return;
            messages.scrollTop = messages.scrollHeight;
            input.current?.scrollIntoView({block:'end',behavior:'smooth'});
        },300);
    }
    function addFiles(files:Iterable<File>) {
        const images = [...files].filter(file => file.type.startsWith('image/'));
        if (!images.length) return;
        setPicked(current => {
            const room = MAX_CAPTURES - current.length;
            setNotice(images.length > room ? window.i18n.tp('capture_max',{max:MAX_CAPTURES}) : '');
            return [...current, ...images.slice(0, Math.max(room, 0)).map(file => ({file, preview:URL.createObjectURL(file)}))];
        });
    }
    function removeAt(index:number) {
        setPicked(current => {
            URL.revokeObjectURL(current[index].preview);
            return current.filter((_, i) => i !== index);
        });
        setNotice('');
    }
    const latest = useRef(picked);
    latest.current = picked;
    useEffect(() => () => latest.current.forEach(item => URL.revokeObjectURL(item.preview)), []);
    function submit(text = draft) {
        if (generating) return;
        if (picked.length) {
            const files = picked.map(item => item.file);
            void actions.sendCaptures(files, text, () => {
                setDraft('');
                setPicked(current => {current.forEach(item => URL.revokeObjectURL(item.preview)); return [];});
                setNotice('');
            });
            return;
        }
        actions.sendMessage(text,() => setDraft(''));
    }
    const requested = useEffectEvent((event:Event) => submit((event as CustomEvent<string|null>).detail ?? draft));
    useEffect(() => {
        document.addEventListener(submitDraftEvent,requested);
        return () => document.removeEventListener(submitDraftEvent,requested);
    },[]);
    return (<>
        {(!!picked.length || notice) && <div className="capture-picked">
            {picked.map((item, i) => <span key={item.preview} className="capture-chip">
                <img src={item.preview} alt=""/>
                <button type="button" className="capture-chip-remove" title={t('capture_remove')} aria-label={t('capture_remove')} onClick={() => removeAt(i)}><LineIcon name="x"/></button>
            </span>)}
            {notice && <span className="capture-notice">{notice}</span>}
        </div>}
        <div style={{ display: 'flex', gap: '10px' }}
            onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
            onDrop={e => { if (e.dataTransfer.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } }}>
            <input ref={picker} type="file" accept="image/*" multiple hidden onChange={e => { addFiles(e.currentTarget.files || []); e.currentTarget.value = ''; }}/>
            <button type="button" className="btn btn-secondary capture-attach" disabled={generating} title={t('capture_attach_title')} aria-label={t('capture_attach_title')}
                onClick={() => picker.current?.click()}><LineIcon name="paperclip"/></button>
            <textarea disabled={generating} ref={input} value={draft} onChange={e => setDraft(e.currentTarget.value)} onFocus={scrollAfterFocus} onPaste={e => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles(e.clipboardData.files); } }} id="chatInput" className="inline-input" data-i18n-placeholder="chat_ph_message" placeholder={t('chat_ph_message')}
                style={{ flex: '1', resize: 'none', border: '1px solid var(--border-color)', padding: '12px', borderRadius: '8px', minHeight: '44px', maxHeight: '120px' }}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }}></textarea>

            <button className={generating ? "btn btn-primary btn-stop" : "btn btn-primary"} id="chatSendBtn" onClick={() => generating ? actions.stopGeneration() : submit()} style={{ padding: '0 20px' }} data-i18n={generating ? "chat_btn_stop" : "chat_btn_send"}>
                {t(generating ? 'chat_btn_stop' : 'chat_btn_send')}
            </button>
        </div></>
    );
}
