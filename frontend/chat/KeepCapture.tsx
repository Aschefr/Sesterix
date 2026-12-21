import {useState} from 'react';

type T=(key:string)=>string;

/** Option « Documents joints » de la Configuration (coupée par défaut, libre d'accès). */
export const attachmentsOn=()=>String(window.app?.config?.enable_attachments)==='true';

async function enableAttachments() {
    await API.post('/api/config/',{enable_attachments:'true'});
    if(window.app) window.app.config={...window.app.config,enable_attachments:'true'};
}

/** L'option est coupée : une ligne discrète propose de garder la capture. Sans clic, rien n'est activé. */
export function KeepCapture({t,many=false,onKeep}:{t:T;many?:boolean;onKeep?():void}) {
    const [offered]=useState(()=>!attachmentsOn());
    const [state,setState]=useState<'off' | 'busy' | 'kept' | 'failed'>('off');
    if(!offered) return null;
    async function keep() {
        setState('busy');
        try {
            await enableAttachments();
            onKeep?.();
            setState('kept');
        } catch(error) {
            console.error('[Captures] Documents joints non activés',error);
            setState('failed');
        }
    }
    const suffix=many ? '_many' : '';
    return <p className="capture-keep" role="status" style={{flex:'1 1 100%',margin:0,fontSize:'12.5px',lineHeight:1.45,color:'var(--text-muted)'}}>
        {state==='kept' ? t('capture_keep_done'+suffix) : <>{t(state==='failed' ? 'msg_save_error' : 'capture_keep_offer'+suffix)}{' '}
            <button type="button" className="capture-keep-btn" disabled={state==='busy'} title={t('capture_keep_hint')} onClick={()=>void keep()}
                style={{border:0,padding:'4px 0',background:'none',color:'var(--accent)',font:'inherit',fontWeight:600,textDecoration:'underline',cursor:'pointer'}}>
                {t('capture_keep'+suffix)}</button></>}</p>;
}
