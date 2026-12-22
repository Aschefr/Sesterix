import {LineIcon} from '../layout/LineIcon';
import {translateUi} from '../locale/translateUi';
import {useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {sessionHeader} from './sessionHeaderRequests';
import {OrganizationSwitcher,OrganizationBadges} from './OrganizationUsers';
import {ProfileSelector} from './ProfileSelector';
import {errorMessage} from '../banking/vault';

export function SessionHeader() {
    const {profile,user,picker} = useSyncExternalStore(sessionHeader.subscribe,sessionHeader.snapshot);
    const [chosen,setChosen] = useState<string|null>(null);
    useEffect(() => {
        if(!chosen || !picker) return;
        const timer=window.setTimeout(()=>{setChosen(null);picker.resolve(chosen);},300);
        return ()=>window.clearTimeout(timer);
    },[chosen,picker]);
    return <>
        <div id="profileSelector" className="profile-selector" style={{display:profile ? 'inline-block' : 'none'}}>{profile && <ProfileSelector {...profile}/>}</div>
        <div id="userSwitcher" className="user-switcher" style={{display:user ? 'block' : 'none'}}>{user && <OrganizationSwitcher {...user}/>}</div>
        {picker && createPortal(<div id="userPickerOverlay" className="user-picker-overlay"
            role="dialog" aria-modal="true" aria-labelledby="userPickerTitle"
            style={{display:'flex',opacity:chosen ? 0 : 1,transition:'opacity .3s'}}>
            <div className="user-picker-container">
                <div className="user-picker-logo" aria-hidden="true"><LineIcon name="buildings"/></div>
                <h1 id="userPickerTitle">{translateUi('user_picker_title','Qui êtes-vous ?')}</h1>
                <p id="userPickerSubtitle" className="user-picker-subtitle">{translateUi('user_picker_subtitle','Sélectionnez votre profil pour continuer')}</p>
                <div id="userPickerBadges" className="user-picker-badges" data-session-picker={chosen ? 'leaving':'open'}>
                    <OrganizationBadges users={picker.users} select={setChosen}/>
                </div>
            </div>
        </div>,document.body)}
    </>;
}
interface PinProps {id:string|null;t(key:string):string;cancel():void;activate(id:string,pin:string):Promise<void>}
export function SwitchPinForm({id,t,cancel,activate}:PinProps) {
    const [pin,setPin]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
    const field=useRef<HTMLInputElement>(null);
    useEffect(()=>{if(id) field.current?.focus();},[id]);
    async function submit() {
        if(!id || !pin || busy) return;
        setBusy(true);setError('');
        try {await activate(id,pin);cancel();}
        catch(err){setError(errorMessage(err)||t('profiles_pin_wrong'));}
        finally{setBusy(false);}
    }
    return <div id="profilePinModal" className="modal-overlay" style={{display:id?'flex':'none',position:'fixed',inset:0,background:'rgba(0,0,0,.4)',backdropFilter:'blur(4px)',zIndex:10000,alignItems:'center',justifyContent:'center'}}>
        <form role="dialog" aria-modal="true" aria-labelledby="profilePinModalTitle" onSubmit={e=>{e.preventDefault();void submit();}}
            style={{background:'var(--bg-surface)',border:'1px solid var(--border-color)',borderRadius:10,width:340,padding:24,boxShadow:'0 20px 25px -5px rgba(0,0,0,.3)',textAlign:'center',color:'var(--text-main)'}}>
            <div style={{fontSize:32,marginBottom:12}}><LineIcon name="lock-simple"/></div>
            <h3 id="profilePinModalTitle" style={{margin:'0 0 8px',fontSize:18,fontWeight:700}}>{t('profiles_pin_enter')}</h3>
            <p id="profilePinModalSub" style={{fontSize:13,color:'var(--text-muted)',margin:'0 0 16px'}}>{t('session_unlock_hint')}</p>
            <input ref={field} type="password" id="profilePinInput" value={pin} onChange={e=>setPin(e.currentTarget.value)} maxLength={10} placeholder="••••" aria-label={t('profiles_pin_enter')}
                style={{width:'100%',fontSize:24,letterSpacing:8,textAlign:'center',padding:'10px 12px',border:'1px solid var(--border-color)',borderRadius:10,background:'var(--bg-base)',color:'var(--text-main)',marginBottom:12}}/>
            <div id="profilePinError" role="alert" style={{display:error?'block':'none',color:'var(--danger)',fontSize:12,marginBottom:12}}>{error}</div>
            <div style={{display:'flex',gap:10}}><button disabled={busy} type="button" className="btn btn-secondary" style={{flex:1}} onClick={cancel}>{t('btn_cancel')}</button>
                <button className="btn btn-primary" disabled={busy} style={{flex:1}}>{t('session_unlock')}</button></div>
        </form>
    </div>;
}
export function SessionSwitchDialogs({activate}:{activate:PinProps['activate']}) {
    const {pinFor,switching}=useSyncExternalStore(sessionHeader.subscribe,sessionHeader.snapshot);
    const t=(key:string)=>window.i18n?.t(key) ?? key;
    return <><SwitchPinForm key={pinFor || ''} id={pinFor} t={t} cancel={()=>sessionHeader.update({pinFor:null})} activate={activate}/>
        {switching && <div role="status" aria-live="polite" style={{position:'fixed',inset:0,background:'var(--bg-base, #0b1120)',zIndex:100000,display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',padding:'0 24px',textAlign:'center'}}>
            <div aria-hidden="true" style={{fontSize:42,marginBottom:16,animation:'pulse 1.5s infinite ease-in-out'}}></div>
            <div style={{fontSize:18,fontWeight:700,color:'var(--text-main, #f8fafc)',marginBottom:8}}>{t('loader_switching_profile_title')}</div>
            <div style={{fontSize:13,color:'var(--text-muted, #94a3b8)',maxWidth:340}}>{t('loader_switching_profile_sub')}</div>
            <div className="import-spinner" aria-hidden="true" style={{marginTop:22,width:34,height:34,borderWidth:3}}/>
        </div>}
    </>;
}
