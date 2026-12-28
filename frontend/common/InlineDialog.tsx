import {blurAmounts, PrivateText} from './privateText';
import {useLayoutEffect, useRef, useState, type ReactElement} from 'react';
import {flushSync} from 'react-dom';
import {containerRoot} from '../containerRoot';

interface Common {
    title: string;
    okLabel: string;
    cancelLabel: string;
}
type Prompt = Common & {
    kind: 'prompt';
    initialValue: string;
    inputType: 'text' | 'password';
    finish(value: string | null): void;
};
type Confirmation = Common & {
    kind: 'confirm' | 'message';
    message: string | HTMLElement | ReactElement;
    busy?:boolean;
    focusOnOpen?: boolean;
    /** Longue revue (listes, choix) : page entière sur téléphone, avec ✕ et barre de boutons en bas. */
    page?: boolean;
    /** Rouge par défaut ; « primary » quand rien n'est supprimé. */
    tone?: 'primary';
    okDisabled?: boolean;
    finish(value: boolean): void;
};
type Dialog = Prompt | Confirmation;

function Message({value}: {value: string | HTMLElement | ReactElement}) {
    const host = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        if (value instanceof HTMLElement) host.current?.replaceChildren(value);
    }, [value]);
    if (value instanceof HTMLElement) return <div id="confirmMessage" ref={host} />;
    if (typeof value !== 'string') return <div id="confirmMessage">{value}</div>;
    if (value.includes('<') && window.DOMPurify) {
        return <div id="confirmMessage" dangerouslySetInnerHTML={{__html: window.DOMPurify.sanitize(blurAmounts(value))}} />;
    }
    return <div id="confirmMessage"><PrivateText text={value}/></div>;
}

export function InlineDialog({dialog, open}: {dialog: Dialog; open: boolean}) {
    const [value, setValue] = useState(dialog.kind === 'prompt' ? dialog.initialValue : '');
    const cancel = useRef<HTMLButtonElement>(null);
    const focusOnOpen = dialog.kind !== 'prompt' && dialog.focusOnOpen;
    useLayoutEffect(() => {
        if (!open || !focusOnOpen) return;
        const trigger = document.activeElement;
        cancel.current?.focus();
        return () => { if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus(); };
    }, [open, focusOnOpen]);
    const prompt = dialog.kind === 'prompt';
    const prefix = prompt ? 'prompt' : 'confirm';
    const page = dialog.kind !== 'prompt' && !!dialog.page;
    const accept = () => {
        if (dialog.kind === 'prompt') dialog.finish(value);
        else dialog.finish(true);
    };
    return <div id={prompt ? 'inlinePrompt' : 'inlineConfirm'} className="modal-overlay"
        role="dialog" aria-modal="true" aria-labelledby={prefix + 'Title'}
        onKeyDown={event => {
            if (focusOnOpen && event.key === 'Escape' && dialog.kind === 'confirm' && !dialog.busy) {
                event.preventDefault();
                dialog.finish(false);
            }
        }}
        // Au-dessus des fenêtres (revue du relevé : 10060) et de la liste des catégories (100000) qui les ouvrent
        style={{display: open ? 'flex' : 'none', zIndex: prompt ? 100100 : 100200}}>
        <div className={page ? 'modal inline-review-modal' : 'modal'} style={prompt ? undefined : {maxWidth: 650}}>
            {page
                ? <div className="modal-header">
                    <div className="modal-header-info"><h3 id={prefix + 'Title'} className="modal-header-title">{dialog.title}</h3></div>
                    <button type="button" className="modal-close-btn" aria-label={dialog.cancelLabel} disabled={!!dialog.busy} onClick={() => dialog.finish(false)}>✕</button>
                </div>
                : <h3 id={prefix + 'Title'}>{dialog.title}</h3>}
            {dialog.kind === 'prompt'
                ? <div style={{margin: '15px 0'}}>
                    <input id="promptInput" className="inline-input" type={dialog.inputType}
                        autoFocus aria-labelledby="promptTitle" value={value} onChange={event => setValue(event.currentTarget.value)}
                        style={{border:'1px solid var(--border-color)', padding:8, width:'100%', boxSizing:'border-box'}}
                        onKeyDown={event => { if (event.key === 'Enter') accept(); }}/>
                </div>
                : <Message value={dialog.message} />}
            <div className={page ? 'modal-footer-pinned' : 'modal-actions'}>
                {dialog.kind !== 'message' && <button ref={cancel} disabled={dialog.kind === 'confirm' && dialog.busy} id={prefix + 'Cancel'} className="btn btn-secondary"
                    onClick={() => dialog.kind === 'prompt' ? dialog.finish(null) : dialog.finish(false)}>
                    {dialog.cancelLabel}
                </button>}
                <button id={prefix + 'Ok'} className={dialog.kind === 'prompt' || dialog.tone === 'primary' ? 'btn btn-primary' : 'btn btn-danger'} disabled={dialog.kind !== 'prompt' && (!!dialog.busy || !!dialog.okDisabled)} onClick={accept}>
                    {dialog.okLabel}
                </button>
            </div>
        </div>
    </div>;
}

let serial = 0;
export function presentDialog(dialog: Dialog) {
    const host = document.getElementById(dialog.kind === 'prompt' ? 'promptMount' : 'confirmMount');
    if (!host) throw new Error('Conteneur de dialogue introuvable');
    const key = ++serial;
    const root = containerRoot(host);
    const render = (open: boolean) => flushSync(() => root.render(<InlineDialog key={key} dialog={dialog} open={open}/>));
    render(true);
    return () => render(false);
}
