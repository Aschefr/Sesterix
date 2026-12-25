import {PrivateText} from '../common/privateText';
import {LineIcon} from '../layout/LineIcon';
import {useEffect, type ReactNode} from 'react';

interface Props {
    id:string; danger?:boolean; title:string; description:string; closeLabel:string;
    close():void; children:ReactNode;
}

export function SeriesDialogFrame({id, danger, title, description, closeLabel, close, children}:Props) {
    const rgb = danger ? '239,68,68' : '99,102,241';
    useEffect(() => {
        const key = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
        document.addEventListener('keydown', key);
        return () => document.removeEventListener('keydown', key);
    }, [close]);
    return <div id={id} className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby={id+"Title"}
        onClick={event => { if (event.target === event.currentTarget) close(); }}
        style={{position:'fixed',inset:0,zIndex:10000,background:'rgba(15,23,42,.85)',backdropFilter:'blur(6px)',display:'flex',alignItems:'center',justifyContent:'center',
            overflowY:'auto',padding:'clamp(12px, 3vh, 24px) clamp(8px, 2vw, 16px)',boxSizing:'border-box'}}>
        <div className="modal" style={{width:'100%',maxWidth:danger ? 520 : 650,minWidth:0,maxHeight:'calc(100dvh - 32px)',overflowY:'auto',boxSizing:'border-box',background:'var(--bg-surface)',
            color:'var(--text-main)',border:'1px solid var(--border-color)',borderRadius:9,boxShadow:'0 20px 50px rgba(0,0,0,.3)',padding:'clamp(16px, 3.5vw, 24px)',
            display:'flex',flexDirection:'column',gap:18,animation:'modalFadeIn .3s ease'}}>
            <div className="modal-header" style={{background:`linear-gradient(135deg,rgba(${rgb},.12) 0%,rgba(${rgb},.02) 100%),var(--bg-surface)`}}>
                <div style={{display:'flex',alignItems:'center',gap:12,flex:1,minWidth:0}}>
                    <div className={"modal-header-icon-badge "+(danger ? "badge-danger" : "badge-accent")}><LineIcon name={danger ? "x-circle" : "pencil-simple"}/></div>
                    <div className="modal-header-info"><h3 id={id+"Title"} className="modal-header-title">{title}</h3>
                        <div className="modal-header-desc"><PrivateText text={description}/></div></div>
                </div>
                <button type="button" className="modal-close-btn" aria-label={closeLabel} title={closeLabel} onClick={close}>✕</button>
            </div>
            {children}
        </div>
    </div>;
}
