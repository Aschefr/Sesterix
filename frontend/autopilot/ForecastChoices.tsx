import {PrivateText} from '../common/privateText';
import {useRef, useState} from 'react';
import {Icon} from './AutomationSettings';
import {ForecastLinkPrompt, type Forecast} from './ReviewQueue';

interface Choices {
    forecasts:Forecast[];
    select(forecast:Forecast):void;
    link(id:number):Promise<void>;
}
export function ForecastChoices({forecasts,select,link,t}:Choices & {t(key:string):string}) {
    const [selected,setSelected] = useState<number>();
    const [confirming,setConfirming] = useState<number>();
    const [busy,setBusy] = useState(false);
    const pending = useRef(false);
    async function submit(id:number) {
        if (pending.current) return;
        pending.current=true;
        setBusy(true);
        try { await link(id); }
        finally { pending.current=false; setBusy(false); setConfirming(undefined); }
    }
    const truncate = {whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis'} as const;
    return <div style={{background:'rgba(var(--accent-rgb), 0.06)',border:'1px solid rgba(var(--accent-rgb), 0.25)',borderRadius:10,padding:'12px 14px',marginBottom:14}}>
        <div style={{fontSize:12,fontWeight:700,color:'var(--accent)',marginBottom:8,display:'flex',alignItems:'center',gap:6}}>
            <span style={{display:'inline-flex',alignItems:'center',color:'var(--accent)'}}><Icon name="link" size={14}/></span>
            <span data-i18n="autopilot_override_forecast_candidates_title">{t('autopilot_override_forecast_candidates_title')}</span>
        </div>
        <div style={{display:'flex',flexDirection:'column',gap:8}}>{forecasts.map(f => {
            const active = selected === f.id;
            const choose = () => {setSelected(f.id); select(f);};
            return <div key={f.id} className="candidate-forecast-card" data-forecast-id={f.id} title={t('autopilot_override_forecast_select_title')}
                onClick={choose} tabIndex={0} onKeyDown={e => {if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {e.preventDefault();choose();}}}
                style={{padding:'10px 14px',background:active?'rgba(var(--accent-rgb), 0.08)':'var(--bg-surface)',border:'1px solid '+(active?'var(--accent)':'var(--border-color)'),borderRadius:8,display:'flex',justifyContent:'space-between',alignItems:'center',cursor:'pointer',transition:'all 0.15s ease',gap:14}}>
                <div style={{flex:1,minWidth:0}}><div style={{...truncate,fontWeight:600,fontSize:13,color:'var(--text-main)'}}><PrivateText text={f.description}/></div>
                    <div style={{...truncate,fontSize:12,color:'var(--text-muted)',marginTop:1}}>{t('autopilot_override_forecast_candidate_due').replace('{date}',f.date_operation || f.date || '—').replace('{category}',f.category || '—')}</div>
                </div>
                <div className="candidate-forecast-action" style={{display:'flex',alignItems:'center',gap:10,flexShrink:0}}>
                    <span className="privacy-blur" style={{fontWeight:700,fontSize:13,color:'var(--accent)',whiteSpace:'nowrap'}}>{Number(f.amount).toFixed(2)} €</span>
                    <span className="candidate-forecast-btn-wrap" style={{display:'inline-flex',alignItems:'center'}}>
                        {confirming===f.id ? <ForecastLinkPrompt t={t} busy={busy} confirm={() => void submit(f.id)} cancel={() => setConfirming(undefined)}/>
                            : <button type="button" className="btn btn-primary btn-sm" disabled={busy}
                                style={{fontSize:12,fontWeight:700,padding:'5px 12px',display:'inline-flex',alignItems:'center',gap:4,background:'var(--accent-button, var(--accent))',color:'white',border:'none',borderRadius:6,cursor:'pointer'}}
                                onClick={e => { e.stopPropagation();setConfirming(f.id); }}><Icon name="link" size={14}/><span>{t('autopilot_review_btn_link_short')}</span></button>}
                    </span>
                </div>
            </div>;
        })}</div>
    </div>;
}
