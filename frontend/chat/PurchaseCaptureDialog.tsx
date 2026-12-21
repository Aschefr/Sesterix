import {useEffect,useRef,useState} from 'react';
import {LineIcon} from '../layout/LineIcon';
import {mountDialog} from '../mountDialog';
import {ChatSpinner} from './ChatSpinner';
import {categoryPicker} from '../categories/categoryPicker';
import {PurchaseApply,PurchaseError,PurchaseList,PurchaseSelection} from './PurchaseCards';
import {usePurchaseBatch} from './usePurchaseBatch';
import {MAX_CAPTURES,captureError,sendCaptures as postCaptures,splitCaptureBlocks,type PurchaseCard} from './purchaseCaptures';
import type {Message} from './messageContent';
import dialogStyles from './captureDialog.css?inline';
import {usePhoneLayout} from '../layout/usePhoneLayout';

type T=(key:string)=>string;
type Step={kind:'pick'} | {kind:'reading'} | {kind:'result'; summary:string; cards:PurchaseCard[]; msg:Message} | {kind:'error'; message:string};
type Send=(files:File[])=>Promise<{content:string; messageId:number}>;

const images=(list:Iterable<File>)=>[...list].filter(file=>file.type.startsWith('image/'));

/** Range l'échange dans une conversation de l'assistant (« Achats du … »), comme depuis le chat. */
async function sendToNewConversation(files:File[]) {
    const today=new Date().toLocaleDateString(window.i18n.lang || 'fr',{day:'numeric',month:'long'});
    const session=await API.post<{id:number}>('/api/chat/sessions',{title:window.i18n.tp('capture_session_title',{date:today})});
    const response=await postCaptures(session.id,files,'');
    if(!response.ok) throw new Error(await captureError(response));
    const body=await response.json() as {reply_message_id:number; reply_content:string};
    return {content:body.reply_content,messageId:body.reply_message_id};
}

/** Achats lus : réglages dans la fenêtre, « Tout appliquer » toujours visible dans son pied. */
function Result({step,t,again,close}:{step:Extract<Step,{kind:'result'}>;t:T;again():void;close():void}) {
    const batch=usePurchaseBatch(step.cards,step.msg);
    return <>
        <div className="capture-dialog-body">
            <div className="capture-dialog-summary">{step.summary.split('\n\n').map((line,i)=><p key={i}>{line}</p>)}</div>
            {step.cards.length>0 && <PurchaseList batch={batch} t={t}/>}
        </div>
        <PurchaseError batch={batch}/>
        <div className="capture-dialog-foot">
            <PurchaseSelection batch={batch} t={t}/>
            <button type="button" className="btn btn-secondary" disabled={batch.busy} onClick={again}>{t('capture_link_again')}</button>
            <button type="button" className={'btn '+(batch.pending.length ? 'btn-secondary' : 'btn-primary')} disabled={batch.busy} onClick={close}>{t('btn_close')}</button>
            <PurchaseApply batch={batch} t={t}/>
        </div>
    </>;
}

/** Fenêtre « Relier un achat » : choisir les captures, les lire, puis appliquer les propositions. */
export function PurchaseCaptureDialog({initial=[],close,t,send=sendToNewConversation}:{initial?:File[];close():void;t:T;send?:Send}) {
    const [files,setFiles]=useState<File[]>(()=>initial.slice(0,MAX_CAPTURES));
    const [step,setStep]=useState<Step>({kind:'pick'});
    const [notice,setNotice]=useState('');
    const [over,setOver]=useState(false);
    const input=useRef<HTMLInputElement>(null);
    const previews=useRef(new Map<File,string>());
    const started=useRef(false);
    const phone=usePhoneLayout(768);

    function add(list:Iterable<File>) {
        const picked=images(list);
        if(!picked.length) return;
        setFiles(current=>{
            const next=[...current,...picked];
            setNotice(next.length>MAX_CAPTURES ? window.i18n.tp('capture_max',{max:MAX_CAPTURES}) : '');
            return next.slice(0,MAX_CAPTURES);
        });
    }
    async function read(list=files) {
        if(!list.length) return;
        setStep({kind:'reading'});
        try {
            const {content,messageId}=await send(list);
            const blocks=splitCaptureBlocks(content);
            setStep({kind:'result',summary:blocks.content,cards:blocks.cards,msg:{role:'assistant',content,id:messageId,applied_actions:[]}});
        } catch(e) {setStep({kind:'error',message:e instanceof Error ? e.message : String(e)});}
    }
    function again() {
        setFiles([]); setNotice(''); setStep({kind:'pick'});
    }
    useEffect(()=>{
        // Captures déjà fournies (glissées sur le Journal, partagées depuis une autre appli) : lecture directe
        if(started.current || !initial.length) return;
        started.current=true;
        void read(initial.slice(0,MAX_CAPTURES));
    },[]);
    useEffect(()=>{
        function keydown(event:KeyboardEvent) {
            // Échap ferme d'abord le sélecteur de catégories ouvert par-dessus
            if(event.key==='Escape' && !event.defaultPrevented && !categoryPicker._current) close();
        }
        function paste(event:ClipboardEvent) {
            const pasted=images(event.clipboardData?.files || []);
            if(!pasted.length) return;
            event.preventDefault();
            add(pasted);
        }
        document.addEventListener('keydown',keydown);
        document.addEventListener('paste',paste);
        return ()=>{
            document.removeEventListener('keydown',keydown);
            document.removeEventListener('paste',paste);
        };
    },[close]);
    useEffect(()=>()=>previews.current.forEach(url=>URL.revokeObjectURL(url)),[]);
    function preview(file:File) {
        let url=previews.current.get(file);
        if(!url) {url=URL.createObjectURL(file); previews.current.set(file,url);}
        return url;
    }

    let body;
    if(step.kind==='reading') body=<div className="capture-dialog-wait"><ChatSpinner size={14}/><span>{t('capture_reading')}</span></div>;
    else body=<>
        <p className="capture-dialog-intro">{t('capture_link_intro')}</p>
        <div className={'capture-drop'+(over ? ' over' : '')}>
            {files.length>0 && <div className="capture-drop-files">{files.map((file,i)=><div key={i} className="capture-drop-file">
                <img src={preview(file)} alt=""/>
                <button type="button" aria-label={t('capture_remove')} title={t('capture_remove')}
                    onClick={()=>setFiles(current=>current.filter(item=>item!==file))}><LineIcon name="x" size={12}/></button>
            </div>)}</div>}
            {files.length<MAX_CAPTURES && <button type="button" className="btn btn-secondary capture-drop-pick" onClick={()=>input.current?.click()}>
                <LineIcon name="receipt"/> <span>{t(files.length ? 'capture_link_more' : 'capture_link_pick')}</span></button>}
            <small>{t(phone ? 'capture_link_drop_phone' : 'capture_link_drop')}</small>
            <input ref={input} type="file" accept="image/*" multiple hidden onChange={event=>{
                add(event.currentTarget.files || []); event.currentTarget.value='';
            }}/>
        </div>
        {notice && <p className="capture-dialog-note">{notice}</p>}
        {step.kind==='error' && <p className="capture-dialog-error">{step.message}</p>}
    </>;

    return <div className="modal-overlay capture-dialog-overlay" style={{display:'flex'}} onClick={event=>{if(event.target===event.currentTarget && step.kind!=='result') close();}}
        onDragOver={event=>{event.preventDefault(); if(step.kind!=='reading' && step.kind!=='result') setOver(true);}}
        onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);}}
        onDrop={event=>{event.preventDefault(); setOver(false); if(step.kind!=='reading' && step.kind!=='result') add(event.dataTransfer.files);}}>
        <style>{dialogStyles}</style>
        <div role="dialog" aria-modal="true" aria-labelledby="captureDialogTitle" className={'modal capture-dialog'+(step.kind==='result' ? ' wide' : '')}>
            <div className="capture-dialog-head">
                <h3 id="captureDialogTitle"><LineIcon name="receipt"/> <span>{t('capture_link_title')}</span></h3>
                <button type="button" className="capture-dialog-close" aria-label={t('btn_close')} title={t('btn_close')} onClick={close}><LineIcon name="x"/></button>
            </div>
            {step.kind==='result' ? <Result step={step} t={t} again={again} close={close}/> : <>
                <div className="capture-dialog-body">{body}</div>
                <div className="capture-dialog-foot">
                    <button type="button" className="btn btn-secondary" onClick={close}>{t('btn_cancel')}</button>
                    <button type="button" className="btn btn-primary" disabled={!files.length || step.kind==='reading'} onClick={()=>void read()}>
                        {t('capture_link_read')}</button>
                </div></>}
        </div>
    </div>;
}

/** Ouvre la fenêtre ; avec des images, la lecture démarre aussitôt. */
export function openPurchaseCaptures(files:File[]=[]) {
    const t:T=key=>window.i18n.t(key);
    return mountDialog(close=><PurchaseCaptureDialog initial={images(files)} close={close} t={t}/>);
}
