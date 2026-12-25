import {PrivateText} from '../common/privateText';
import {IconText} from '../layout/IconText';
import {LineIcon} from '../layout/LineIcon';
import {createRef,useEffect,useImperativeHandle,useRef,useState} from 'react';
import {BankDialogFrame,type BankActions} from './BankDialogFrame';
import {LinkTargets,ListMessage,type LinkTarget} from './LinkTargets';
import {findTargets,ghostCategories,readTarget,valuesFrom,type Draft,type Field,type GhostLinkModel,type Source,type Sources} from './ghostLink';
import {signedAmount,type PendingOperation} from './pendingSummary';
import {useBankDialogFocus} from './useBankDialogFocus';

export const ghostLink=createRef<{open(model:GhostLinkModel):void;close():void}>();
export function GhostLinkDialog({bank}:{bank:Pick<BankActions,'saveGhostLink'>}) {
    const [session,setSession]=useState<{key:number;model:GhostLinkModel}|null>(null);
    const version=useRef(0);
    useImperativeHandle(ghostLink,()=>({
        open:model=>setSession({key:++version.current,model}),
        close:()=>setSession(null),
    }),[]);
    return session && <GhostForm key={session.key} model={session.model} bank={bank}
        close={()=>setSession(current=>current===session?null:current)}/>;
}
const pillStyle=(active:boolean)=>({
    background:active?'var(--accent, var(--accent))':'var(--bg-base)',color:active?'#ffffff':'var(--text-muted)',
    border:'1px solid '+(active?'var(--accent, var(--accent))':'var(--border-color)'),fontWeight:active?700:500,
    padding:'2px 8px',borderRadius:4,fontSize:12,cursor:'pointer',
});
const defaults:Sources={desc:'db',amount:'online',cat:'db'};
function GhostSummary({ghost,review,t}:{ghost:PendingOperation;review:boolean;t(key:string):string}) {
    const signed=signedAmount(ghost),amount=Math.abs(Number(ghost.amount)||signed||0);
    return <><div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',flexWrap:'wrap',gap:8,marginBottom:6}}>
        <div style={{display:'flex',alignItems:'center',gap:6}}>
            <span className="badge ghost-badge" style={{background:review?'rgba(var(--accent-rgb), 0.2)':'color-mix(in srgb, var(--warning) 20%, transparent)',color:review?'var(--accent)':'var(--warning)',fontWeight:700,padding:'2px 6px',borderRadius:4,fontSize:12}}><IconText text={review?'📋 '+t('bank_sync_status_to_add'):'👻 '+t('ghost_badge')}/></span>
            <span style={{fontWeight:700,fontSize:13,color:'var(--text-main)'}}><PrivateText text={ghost.description}/></span>
        </div><span style={{fontWeight:800,fontSize:14,color:signed>=0?'var(--accent-success, #10b981)':'var(--text-main, #f87171)'}}><span className="privacy-blur">{signed>=0?'+ ':'- '}{review?formatCurrency(amount):amount.toFixed(2)+' €'}</span></span>
    </div><div style={{display:'flex',gap:12,fontSize:12,color:'var(--text-muted)',flexWrap:'wrap'}}>
        <span><LineIcon name="calendar-blank"/> {ghost.date_operation?.slice(0,10)}</span><span>•</span><span><LineIcon name="credit-card"/> {ghost.account_name}</span>
        {ghost.raw_description && ghost.raw_description!==ghost.description && <><span>•</span><span style={{fontStyle:'italic'}}><LineIcon name="bank"/> {ghost.raw_description}</span></>}
    </div></>;
}
function GhostForm({model,bank,close}:{model:GhostLinkModel;bank:Pick<BankActions,'saveGhostLink'>;close():void}) {
    const t=(key:string)=>window.i18n.t(key);
    const closeButton=useBankDialogFocus(close);
    const [query,setQuery]=useState(''),[unreconciled,setUnreconciled]=useState(true);
    const [results,setResults]=useState<LinkTarget[]|'loading'|'error'>('loading');
    const [target,setTarget]=useState<LinkTarget|null>(null),[selecting,setSelecting]=useState(false);
    const [sources,setSources]=useState<Sources>(defaults),[categories,setCategories]=useState<string[]>([]);
    const [draft,setDraft]=useState<Draft>({description:'',amount:'',category:'',date:''});
    const [saving,setSaving]=useState(false);
    const writing=useRef(false),selection=useRef(0),firstSearch=useRef(true);
    useEffect(()=>{
        let active=true;
        void ghostCategories(model.ghost).then(value=>{if(active)setCategories(value);});
        return ()=>{active=false;selection.current++;};
    },[model]);
    useEffect(()=>{
        let active=true;
        const run=()=>{
            setResults('loading');
            void findTargets(query,model.ghost.account_id,unreconciled).then(value=>{if(active)setResults(value);})
                .catch(()=>{if(active)setResults('error');});
        };
        const timer=window.setTimeout(run,firstSearch.current?0:200);
        firstSearch.current=false;
        return ()=>{active=false;window.clearTimeout(timer);};
    },[model,query,unreconciled]);
    const options=categories.slice();
    if(draft.category && !options.some(name=>name.toLowerCase()===draft.category.toLowerCase())) options.push(draft.category);
    const canonical=(value:string)=>categories.find(name=>name.toLowerCase()===value.toLowerCase())??value;
    const edit=(field:keyof Draft,value:string)=>setDraft(prev=>({...prev,[field]:value}));
    async function chooseTarget(id:number) {
        const request=++selection.current;setSelecting(true);
        try {
            const next=await readTarget(id);
            if (!next || selection.current!==request) return;
            const choices:Sources={...defaults,cat:next.category?'db':model.ghost.category?'online':'db'};
            const data=valuesFrom(model.ghost,next,choices);
            setTarget(next);setSources(choices);
            setDraft({...data,category:canonical(data.category),date:new Date().toISOString().slice(0,10)});
        } catch(error){console.warn('[BankSync] Sélection de l’écriture indisponible :',error);}
        finally{if(selection.current===request)setSelecting(false);}
    }
    function chooseSource(field:Field,source:Source) {
        if(!target)return;
        const next={...sources,[field]:source},values=valuesFrom(model.ghost,target,next);
        const key=field==='desc'?'description':field==='cat'?'category':'amount';
        setSources(next);edit(key,key==='category'?canonical(values.category):values[key]);
    }
    const original=sources.desc==='db'?model.ghost.raw_description||model.ghost.description:target?.description;
    const hint=original && original!==draft.description ? original : '';
    async function submit() {
        if(!target || selecting || writing.current) return;
        writing.current=true;setSaving(true);
        const number=parseFloat(draft.amount);
        try {
            if(await bank.saveGhostLink(model,{target,description:draft.description||target.description,
                amount:Number.isFinite(number)?number:target.amount,category:draft.category||null,date:draft.date})) close();
        } finally{writing.current=false;setSaving(false);}
    }
    return (
        <BankDialogFrame id="linkGhostModal" open labelledBy="linkGhostTitle" level={10250} opacity={0.75}>
            <div style={{background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: '10px', width: '95%', maxWidth: '680px', maxHeight: '90vh', boxShadow: '0 25px 50px rgba(0,0,0,0.5)', overflow: 'hidden', display: 'flex', flexDirection: 'column'}}>
            <div className="modal-header">
                <div style={{display: 'flex', alignItems: 'center', gap: '12px', flex: '1', minWidth: '0'}}>
                    <div className="modal-header-icon-badge"><LineIcon name="link"/></div>
                    <div className="modal-header-info">
                        <h3 id="linkGhostTitle" className="modal-header-title" data-i18n="ghost_link_modal_title">{window.i18n?.t('ghost_link_modal_title', 'Lier l\'opération en ligne à la base de données') ?? 'Lier l\'opération en ligne à la base de données'}</h3>
                        <div className="modal-header-desc">Rapprochement manuel avec une opération existante</div>
                    </div>
                </div>
                <button type="button" ref={closeButton} className="modal-close-btn" onClick={close} aria-label={t("btn_close")} title={t("btn_close")}>✕</button>
            </div>
            <div style={{padding: '18px 20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '16px'}}>
                <div id="linkGhostSourceSummary" style={{background: 'color-mix(in srgb, var(--warning) 8%, transparent)', border: '1px dashed color-mix(in srgb, var(--warning) 35%, transparent)', borderRadius: '8px', padding: '12px 16px'}}><GhostSummary ghost={model.ghost} review={!!model.review} t={t}/></div>
                <div>
                    <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px'}}>
                        <label style={{fontSize: '12px', fontWeight: '700', color: 'var(--text-main)'}} htmlFor="linkGhostSearchInput" data-i18n="ghost_link_search_label">
                            {window.i18n?.t('ghost_link_search_label', 'Rechercher une opération existante') ?? 'Rechercher une opération existante'}
                        </label>
                        <label style={{display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--text-muted)', cursor: 'pointer'}}>
                            <input type="checkbox" id="linkGhostUnrecOnly" checked={unreconciled} onChange={event => setUnreconciled(event.currentTarget.checked)} />
                            <span data-i18n="ghost_link_search_unrec_only">{window.i18n?.t('ghost_link_search_unrec_only', 'Non rapprochées uniquement') ?? 'Non rapprochées uniquement'}</span>
                        </label>
                    </div>
                    <div style={{position: 'relative'}}>
                        <input type="text" id="linkGhostSearchInput" className="input-styled" style={{width: '100%', fontSize: '13px', padding: '8px 12px 8px 34px', borderRadius: '8px'}} placeholder={window.i18n?.t('ghost_link_search_placeholder', 'Rechercher par libellé, catégorie ou montant (ex: 45.50)...') ?? 'Rechercher par libellé, catégorie ou montant (ex: 45.50)...'} value={query} onChange={event => setQuery(event.currentTarget.value)} />
                        <span style={{position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', fontSize: '14px', opacity: '0.5'}}><LineIcon name="magnifying-glass"/></span>
                    </div>
                </div>
                <div style={{display: 'flex', flexDirection: 'column', gap: '6px'}}>
                    <span style={{fontSize: '12px', fontWeight: '600', color: 'var(--text-muted)'}} data-i18n="ghost_link_select_hint">
                        {window.i18n?.t('ghost_link_select_hint', 'Sélectionnez une opération ci-dessous pour la lier :') ?? 'Sélectionnez une opération ci-dessous pour la lier :'}
                    </span>
                    <div id="linkGhostResultsList" style={{maxHeight: '180px', overflowY: 'auto', border: '1px solid var(--border-color)', borderRadius: '10px', background: 'var(--bg-base)', padding: '6px', display: 'flex', flexDirection: 'column', gap: '4px'}}>{results==='loading' || results==='error' ? <ListMessage error={results==='error'} message={t(results==='error'?'ghost_link_search_error':'loading')}/> :
                        <LinkTargets transactions={results} accounts={window.app?.accounts ?? []} selectedId={target?.id} select={id => void chooseTarget(id)} t={t}/>}</div>
                </div>
                <div id="linkGhostResolutionPanel" style={{display: target?'flex':'none', background: 'var(--bg-surface, var(--bg-base))', border: '1px solid var(--accent, var(--accent))', borderRadius: '8px', padding: '14px 16px', flexDirection: 'column', gap: '14px'}}>
                    <div>
                        <div style={{fontWeight: '700', fontSize: '13.5px', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '6px'}}>
                            <span>⚖️</span> <span data-i18n="ghost_link_resolution_title">{window.i18n?.t('ghost_link_resolution_title', 'Résolution des champs avant liaison') ?? 'Résolution des champs avant liaison'}</span>
                        </div>
                        <div style={{fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px'}} data-i18n="ghost_link_resolution_subtitle">
                            {window.i18n?.t('ghost_link_resolution_subtitle', 'Choisissez quelle valeur conserver pour chaque champ ou modifiez-la manuellement :') ?? 'Choisissez quelle valeur conserver pour chaque champ ou modifiez-la manuellement :'}
                        </div>
                    </div>
                    <div style={{display: 'flex', flexDirection: 'column', gap: '4px'}}>
                        <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
                            <label style={{fontSize: '12px', fontWeight: '700', color: 'var(--text-main)'}} data-i18n="ghost_link_field_desc">{window.i18n?.t('ghost_link_field_desc', 'Libellé') ?? 'Libellé'}</label>
                            <div style={{display: 'flex', gap: '4px'}}>
                                <button type="button" className="btn btn-xs" id="linkPillDescDb" aria-pressed={sources.desc==='db'} style={pillStyle(sources.desc==='db')} onClick={() => chooseSource('desc','db')}>{window.i18n?.t('ghost_link_source_db', 'Sesterix') ?? 'Sesterix'}</button>
                                <button type="button" className="btn btn-xs" id="linkPillDescOnline" aria-pressed={sources.desc==='online'} style={pillStyle(sources.desc==='online')} onClick={() => chooseSource('desc','online')}>{window.i18n?.t('ghost_link_source_online', 'En ligne') ?? 'En ligne'}</button>
                            </div>
                        </div>
                        <input type="text" id="linkFinalDesc" aria-label={t("ghost_link_field_desc")} value={draft.description} onChange={event => edit('description',event.currentTarget.value)} className="input-styled" style={{width: '100%', fontSize: '12px', padding: '6px 10px', borderRadius: '6px'}} />
                        <div id="linkDescOriginalHint" style={{fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px'}}>{hint && <>{t(sources.desc==='db'?'ghost_link_online_description':'ghost_link_local_description')} <span style={{color:'var(--text-main)',fontStyle:'italic'}}>{hint}</span></>}</div>
                    </div>
                    <div style={{display: 'flex', flexDirection: 'column', gap: '4px'}}>
                        <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
                            <label style={{fontSize: '12px', fontWeight: '700', color: 'var(--text-main)'}} data-i18n="ghost_link_field_amount">{window.i18n?.t('ghost_link_field_amount', 'Montant') ?? 'Montant'}</label>
                            <div style={{display: 'flex', gap: '4px'}}>
                                <button type="button" className="btn btn-xs" id="linkPillAmountDb" aria-pressed={sources.amount==='db'} style={pillStyle(sources.amount==='db')} onClick={() => chooseSource('amount','db')}>{window.i18n?.t('ghost_link_source_db', 'Sesterix') ?? 'Sesterix'}</button>
                                <button type="button" className="btn btn-xs" id="linkPillAmountOnline" aria-pressed={sources.amount==='online'} style={pillStyle(sources.amount==='online')} onClick={() => chooseSource('amount','online')}>{window.i18n?.t('ghost_link_source_online', 'En ligne') ?? 'En ligne'}</button>
                            </div>
                        </div>
                        <div style={{display: 'flex', alignItems: 'center', gap: '6px'}}>
                            <input type="number" step="0.01" id="linkFinalAmount" aria-label={t("ghost_link_field_amount")} value={draft.amount} onChange={event => edit('amount',event.currentTarget.value)} className="input-styled" style={{flex: '1', fontSize: '12px', padding: '6px 10px', borderRadius: '6px'}} />
                            <span style={{fontSize: '12px', fontWeight: '700', color: 'var(--text-muted)'}}>€</span>
                        </div>
                    </div>
                    <div style={{display: 'flex', flexDirection: 'column', gap: '4px'}}>
                        <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
                            <label style={{fontSize: '12px', fontWeight: '700', color: 'var(--text-main)'}} data-i18n="ghost_link_field_category">{window.i18n?.t('ghost_link_field_category', 'Catégorie') ?? 'Catégorie'}</label>
                            <div style={{display: 'flex', gap: '4px'}}>
                                <button type="button" className="btn btn-xs" id="linkPillCatDb" aria-pressed={sources.cat==='db'} style={pillStyle(sources.cat==='db')} onClick={() => chooseSource('cat','db')}>{window.i18n?.t('ghost_link_source_db', 'Sesterix') ?? 'Sesterix'}</button>
                                <button type="button" className="btn btn-xs" id="linkPillCatOnline" aria-pressed={sources.cat==='online'} style={pillStyle(sources.cat==='online')} onClick={() => chooseSource('cat','online')}>{window.i18n?.t('ghost_link_source_online', 'En ligne') ?? 'En ligne'}</button>
                            </div>
                        </div>
                        <select id="linkFinalCategory" aria-label={t("ghost_link_field_category")} value={draft.category} onChange={event => edit('category',event.currentTarget.value)} className="input-styled" style={{width: '100%', fontSize: '12px', padding: '6px 10px', borderRadius: '6px'}}><option value="">-- {t('no_category')} --</option>{options.map(name => <option key={name}>{name}</option>)}</select>
                    </div>
                    <div style={{display: 'flex', flexDirection: 'column', gap: '4px'}}>
                        <label style={{fontSize: '12px', fontWeight: '700', color: 'var(--text-main)'}} data-i18n="ghost_link_field_recon_date">{window.i18n?.t('ghost_link_field_recon_date', 'Date de pointage') ?? 'Date de pointage'}</label>
                        <input type="date" id="linkFinalReconDate" aria-label={t("ghost_link_field_recon_date")} value={draft.date} onChange={event => edit('date',event.currentTarget.value)} className="input-styled" style={{width: '100%', fontSize: '12px', padding: '6px 10px', borderRadius: '6px'}} />
                    </div>
                </div>
            </div>
            <div className="modal-footer-pinned">
                <button type="button" className="btn btn-secondary" onClick={close} data-i18n="bank_sync_btn_cancel">
                    {window.i18n?.t('bank_sync_btn_cancel', 'Annuler') ?? 'Annuler'}
                </button>
                <button type="button" id="btnSubmitLinkGhost" className="btn btn-primary" onClick={() => void submit()} disabled={!target || selecting || saving}>
                    <span><IconText text={window.i18n?.t('ghost_link_submit_btn', '🔗 Lier et pointer l\'opération') ?? '🔗 Lier et pointer l\'opération'}/></span>
                </button>
            </div>
        </div>
        </BankDialogFrame>
    );
}
