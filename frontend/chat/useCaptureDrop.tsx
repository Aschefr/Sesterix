import {useEffect,useState} from 'react';
import {createPortal} from 'react-dom';
import {LineIcon} from '../layout/LineIcon';
import {openPurchaseCaptures} from './PurchaseCaptureDialog';

const images=(files:FileList | null | undefined)=>[...files || []].filter(file=>file.type.startsWith('image/'));
const carriesFiles=(event:DragEvent)=>!!event.dataTransfer?.types.includes('Files');
/** Une autre fenêtre est ouverte : elle garde le collage et le dépôt pour elle. */
const dialogOpen=()=>[...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')].some(element=>element.offsetParent!==null);

/** Sur le Journal : une image glissée sur la page, ou collée (Ctrl+V après l'outil Capture d'écran), ouvre « Relier un achat ». */
export function useCaptureDrop(enabled:boolean, label:string) {
    const [over,setOver]=useState(false);
    useEffect(()=>{
        if(!enabled) return;
        let depth=0;
        const enter=(event:DragEvent)=>{
            if(!carriesFiles(event) || dialogOpen()) return;
            depth++;
            setOver(true);
        };
        const leave=(event:DragEvent)=>{
            if(!carriesFiles(event)) return;
            depth=Math.max(0,depth-1);
            if(!depth) setOver(false);
        };
        const overPage=(event:DragEvent)=>{
            if(carriesFiles(event) && !dialogOpen()) event.preventDefault();
        };
        const drop=(event:DragEvent)=>{
            depth=0;
            setOver(false);
            if(!carriesFiles(event) || dialogOpen()) return;
            event.preventDefault();
            const files=images(event.dataTransfer?.files);
            if(files.length) openPurchaseCaptures(files);
        };
        const paste=(event:ClipboardEvent)=>{
            if(dialogOpen()) return;
            const files=images(event.clipboardData?.files);
            if(!files.length) return;
            event.preventDefault();
            openPurchaseCaptures(files);
        };
        document.addEventListener('dragenter',enter);
        document.addEventListener('dragleave',leave);
        document.addEventListener('dragover',overPage);
        document.addEventListener('drop',drop);
        document.addEventListener('paste',paste);
        return ()=>{
            document.removeEventListener('dragenter',enter);
            document.removeEventListener('dragleave',leave);
            document.removeEventListener('dragover',overPage);
            document.removeEventListener('drop',drop);
            document.removeEventListener('paste',paste);
            setOver(false);
        };
    },[enabled]);
    return over ? createPortal(<div style={{position:'fixed',inset:0,zIndex:9990,pointerEvents:'none',display:'flex',alignItems:'center',justifyContent:'center',
        background:'color-mix(in srgb, var(--bg-base) 70%, transparent)'}}>
        <div style={{display:'flex',alignItems:'center',gap:10,padding:'18px 26px',borderRadius:12,border:'2px dashed var(--accent)',
            background:'var(--bg-surface)',color:'var(--text-main)',fontSize:15,fontWeight:600}}><LineIcon name="receipt" size={20}/> {label}</div>
    </div>,document.body) : null;
}
