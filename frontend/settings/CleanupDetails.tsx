import {PrivateText} from '../common/privateText';
import {EmojiIcon, IconText} from '../layout/IconText';
import {LineIcon} from '../layout/LineIcon';
import {useState, type CSSProperties, type ReactNode} from 'react';

export function EmptyCleanup({title,description}:{title:string;description:string}) {
    return <div style={{textAlign:'center',padding:'36px 20px'}}>
        <div style={{fontSize:36,marginBottom:10}}><LineIcon name="sparkle"/></div>
        <h4 style={{margin:'0 0 6px',fontSize:16,fontWeight:700,color:'var(--text-main)'}}>{title}</h4>
        <p style={{fontSize:13,color:'var(--text-muted)',maxWidth:480,margin:'0 auto',lineHeight:1.5}}>{description}</p>
    </div>;
}
interface ActionProps {id:string; icon:string; label:string; busy:string; apply():Promise<boolean>}
export function CleanupButton({id,icon,label,busy,apply,danger=false,disabled=false,style}:ActionProps & {danger?:boolean;disabled?:boolean;style?:CSSProperties}) {
    const [status,setStatus] = useState<'idle'|'busy'|'retry'>('idle');
    async function submit() {
        setStatus('busy');
        setStatus(await apply() ? 'idle' : 'retry');
    }
    return <button type="button" id={id} className={'btn ' + (danger ? 'btn-danger' : 'btn-primary')} disabled={disabled || status === 'busy'} onClick={submit}
            style={{display:'flex',alignItems:'center',gap:8,padding:'8px 18px',fontWeight:700,...style}}>
            <span><IconText text={status === 'busy' ? '⏳' : icon}/></span>{' '}<span id={id + 'Text'}>{status === 'busy' ? busy : status === 'retry' ? 'Réessayer' : label}</span>
        </button>;
}
function Detail({title,description,children,...action}:ActionProps & {title:string;description:string;children:ReactNode}) {
    return <div style={{display:'flex',flexDirection:'column',gap:14,flexShrink:0}}>
        <div style={{borderBottom:'1px solid var(--border-color)',paddingBottom:12}}>
            <h4 style={{margin:'0 0 4px',fontSize:15,fontWeight:700,color:'var(--text-main)',display:'flex',alignItems:'center',gap:8}}>
                <EmojiIcon emoji={action.icon}/>{' '}<span>{title}</span></h4>
            <p style={{margin:0,fontSize:12.5,color:'var(--text-muted)',lineHeight:1.4}}>{description}</p>
        </div>{children}<div style={{borderTop:'1px solid var(--border-color)',paddingTop:12,display:'flex',justifyContent:'flex-end'}}><CleanupButton {...action}/></div></div>;
}
interface MismatchProps {count:number; categories:{name:string;shared:boolean}[];apply():Promise<boolean>}
export function TypeMismatchDetail({count,categories,apply}:MismatchProps) {
    return <Detail title="Requalification des Dépenses Récurrentes en Charges Fixes"
        description={count + " opération(s) possèdent le type « dépense variable » alors qu'elles sont rattachées à un modèle récurrent."}
        icon="🔧" id="btnApplyTypeMismatch" label={'Corriger les ' + count + ' opérations'} busy="Correction en cours..." apply={apply}>
        <div style={{background:'var(--bg-body)',border:'1px solid var(--border-color)',borderRadius:10,padding:14}}>
            <strong style={{fontSize:13,color:'var(--text-main)'}}>Catégories impactées :</strong>
            <ul style={{margin:'8px 0 0 18px',fontSize:12.5,color:'var(--text-muted)',lineHeight:1.5}}>
                {categories.map(c=><li key={c.name}><strong>{c.name}</strong> ({c.shared?'partagée':'exclusive'})</li>)}
            </ul></div></Detail>;
}
interface ZeroedGroup {template_description:string; fallback_amount:number|null; transactions:{id:number;date_operation:string;description:string}[]}
interface ZeroedProps {count:number; groups:ZeroedGroup[];currency(amount:number):string;apply(ids:number[]):Promise<boolean>}
export function ZeroedDetail({count,groups,currency,apply}:ZeroedProps) {
    const ids = groups.flatMap(g=>g.transactions.map(tx=>tx.id));
    const [unchecked,setUnchecked] = useState<number[]>([]);
    return <Detail title="Conversion des Échéances à 0 € en Échéances « Ignorées »"
        description="Permet aux abonnements temporairement suspendus (ex. pause de 2 mois) de reprendre leur génération automatique avec leur montant réel."
        icon="🔄" id="btnApplyZeroed" label={'Convertir en échéances ignorées (' + count + ')'} busy="Conversion en cours..."
        apply={()=>apply(ids.filter(id=>!unchecked.includes(id)))}>
        <div style={{display:'flex',flexDirection:'column',gap:10,maxHeight:340,overflowY:'auto',paddingRight:4}}>
            {groups.map(g=><div key={g.transactions[0]?.id ?? g.template_description} style={{background:'var(--bg-body)',border:'1px solid var(--border-color)',borderRadius:10,overflow:'hidden'}}>
                <div style={{padding:'10px 14px',background:'var(--bg-surface)',borderBottom:'1px solid var(--border-color)',display:'flex',alignItems:'center',justifyContent:'space-between'}}>
                    <strong style={{fontSize:13,color:'var(--text-main)'}}><LineIcon name="arrows-clockwise"/> {g.template_description}</strong>
                    <span style={{fontSize:12,color:'var(--success)',fontWeight:700}}>{g.fallback_amount != null && <>→ Reprise à <span className="privacy-blur">{currency(g.fallback_amount)}</span></>}</span></div>
                <div>{g.transactions.map(tx=><label key={tx.id} style={{display:'flex',alignItems:'center',gap:10,padding:'6px 12px',fontSize:12,cursor:'pointer'}}>
                    <input type="checkbox" className="cleanup-zeroed-cb" value={tx.id} checked={!unchecked.includes(tx.id)} style={{accentColor:'var(--accent)'}}
                        onChange={e=>setUnchecked(e.target.checked ? unchecked.filter(id=>id!==tx.id) : [...unchecked,tx.id])}/>
                    <span style={{color:'var(--text-muted)'}}>{tx.date_operation}</span>
                    <span style={{fontWeight:600,flex:1}}><PrivateText text={tx.description}/></span><span className="privacy-blur" style={{fontWeight:700}}>0,00 €</span>
                </label>)}</div></div>)}</div></Detail>;
}

interface OrphanProps {
    count: number;
    groups: {
        template_description: string; is_closed: boolean; transactions: {
            id: number; description: string; date_operation: string; category?: string; amount: number;
        }[]
    }[];
    currency(amount: number): string;
    apply(ids: number[]): Promise<boolean>;
}
export function OrphanDetail({ count, groups, currency, apply }: OrphanProps) {
    const ids = groups.flatMap(group => group.transactions.map(tx => tx.id));
    const [selected, setSelected] = useState(ids);
    function toggle(id: number, checked: boolean) {
        setSelected(previous => checked ? [...previous, id] : previous.filter(value => value !== id));
    }
    return <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', flexShrink: '0' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', borderBottom: '1px solid var(--border-color)', paddingBottom: '12px' }}>
            <div>
                <h4 style={{ margin: '0 0 4px 0', fontSize: '15px', fontWeight: '700', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span></span> <span>Suppression des Échéances Orphelines</span>
                </h4>
                <p style={{ margin: '0', fontSize: '12.5px', color: 'var(--text-muted)', lineHeight: '1.4' }}>
                    Ces opérations non pointées ont été générées automatiquement pour des modèles abandonnés ou sans transaction rapprochée la même année.
                </p>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: '600', color: 'var(--accent)' }}>
                <input type="checkbox" id="orphanSelectAll" checked={selected.length === ids.length}
                    onChange={event => setSelected(event.target.checked ? ids : [])} />
                <span>Tout sélectionner ({count})</span>
            </label>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', maxHeight: '360px', overflowY: 'auto', paddingRight: '4px' }}>
            {groups.map(group => (
                <div key={group.transactions[0]?.id ?? group.template_description} style={{ background: 'var(--bg-body)', border: '1px solid var(--border-color)', borderRadius: '10px', overflow: 'hidden' }}>
                    <div style={{ padding: '10px 14px', background: 'var(--bg-surface)', borderBottom: '1px solid var(--border-color)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span><LineIcon name="arrows-clockwise"/></span>
                        <strong style={{ fontSize: '13px', color: 'var(--text-main)' }}>{group.template_description}</strong>
                        {group.is_closed && <span style={{ background: 'color-mix(in srgb, var(--danger) 15%, transparent)', color: 'var(--danger)', padding: '2px 8px', borderRadius: '4px', fontSize: '12px', fontWeight: '700', marginLeft: '8px' }}>Clôturé</span>}
                        <span style={{ marginLeft: 'auto', fontSize: '12px', color: 'var(--text-muted)' }}>{group.transactions.length} op.</span>
                    </div>
                    <div>{group.transactions.map(tx => (
                        <label key={tx.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '8px 12px', borderBottom: '1px solid var(--border-color)', cursor: 'pointer', fontSize: '12px' }}>
                            <input type="checkbox" className="cleanup-orphan-cb" value={tx.id} checked={selected.includes(tx.id)} onChange={event => toggle(tx.id, event.target.checked)} style={{ width: '16px', height: '16px', accentColor: 'var(--accent)' }} />
                            <span style={{ color: 'var(--text-muted)', minWidth: '80px' }}>{tx.date_operation?.split('T')[0] || '-'}</span>
                            <span style={{ fontWeight: '600', flex: '1' }}><PrivateText text={tx.description}/></span>
                            <span style={{ color: 'var(--text-muted)' }}>{tx.category}</span>
                            <span style={{ fontWeight: '700', minWidth: '80px', textAlign: 'right' }}><span className="privacy-blur">{currency(tx.amount)}</span></span>
                        </label>
                    ))}</div>
                </div>
            ))}
        </div>

        <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px' }}>
            <div style={{ fontSize: '12px', color: 'var(--danger)' }}>
                <LineIcon name="warning"/> Les opérations rapprochées ne sont jamais supprimées.
            </div>
            <CleanupButton id="btnApplyOrphans" icon="🗑️" danger disabled={!selected.length}
                label={'Supprimer la sélection (' + selected.length + ')'} busy="Suppression en cours..."
                apply={() => apply(ids.filter(id => selected.includes(id)))} />
        </div>
    </div>;
}

export function CleanupStatus({error}:{error?:string}) {
    return error === undefined
        ? <div role="status" style={{display:'flex',alignItems:'center',justifyContent:'center',height:180,color:'var(--text-muted)',fontSize:13,gap:8}}>
            <span><LineIcon name="hourglass"/></span> <span>Chargement de l'outil...</span></div>
        : <div role="alert" style={{padding:20,color:'var(--danger)',background:'color-mix(in srgb, var(--danger) 10%, transparent)',borderRadius:10,border:'1px solid color-mix(in srgb, var(--danger) 25%, transparent)'}}>
            <strong>Erreur de chargement :</strong> {error}</div>;
}
