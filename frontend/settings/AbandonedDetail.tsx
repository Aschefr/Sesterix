import {PrivateText} from '../common/privateText';
import {IconText} from '../layout/IconText';
import {LineIcon} from '../layout/LineIcon';
import { useRef, useState } from 'react';
import { CleanupButton } from './CleanupDetails';

interface Operation { id: number; amount: number; description: string; date_operation: string; category?: string }
export interface Template {
    id: number; amount: number; description: string; reason: string; frequency: string; unpointed_count: number;
    suspicious_ops: Operation[]; phantom_ops: Operation[]; recent_confirmed_sample: Operation[]
}
interface Props { count: number; templates: Template[]; currency(amount: number): string; apply(ids: number[], unlink: boolean): Promise<boolean> }
function OperationRow({ op, kind, currency }: { op: Operation; kind: 'suspicious' | 'confirmed' | 'phantom'; currency: Props['currency'] }) {
    if (kind === 'suspicious') return <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', padding: '8px 12px', background: 'var(--bg-surface)', borderRadius: '8px', border: '1px solid color-mix(in srgb, var(--warning) 35%, transparent)', fontSize: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span style={{ color: 'var(--text-muted)', fontFamily: 'monospace', fontSize: '12px' }}>{op.date_operation}</span>
            <strong style={{ color: 'var(--text-main)', fontSize: '12.5px' }}><PrivateText text={op.description}/></strong>
            <span style={{ background: 'color-mix(in srgb, var(--warning) 20%, transparent)', color: 'var(--warning)', border: '1px solid color-mix(in srgb, var(--warning) 40%, transparent)', padding: '2px 7px', borderRadius: '4px', fontWeight: '700', fontSize: '12px' }}>
                <LineIcon name="warning"/> Rattachée par erreur
            </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <strong style={{ color: 'var(--text-main)', fontSize: '13px' }}><span className="privacy-blur">{currency(op.amount)}</span></strong>
            <span style={{ background: 'color-mix(in srgb, var(--success) 15%, transparent)', color: 'var(--success)', border: '1px solid color-mix(in srgb, var(--success) 35%, transparent)', padding: '3px 8px', borderRadius: '6px', fontSize: '12px', fontWeight: '700' }}>
                <LineIcon name="shield-check"/> Réelle • CONSERVÉE en compte
            </span>
        </div>
    </div>;
    if (kind === 'confirmed') return <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', padding: '7px 10px', background: 'var(--bg-surface)', borderRadius: '6px', border: '1px solid var(--border-color)', fontSize: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ color: 'var(--text-muted)', fontFamily: 'monospace', fontSize: '12px' }}>{op.date_operation}</span>
            <span style={{ color: 'var(--text-main)', fontWeight: '500' }}><PrivateText text={op.description}/></span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <strong style={{ color: 'var(--text-main)', fontSize: '12.5px' }}><span className="privacy-blur">{currency(op.amount)}</span></strong>
            <span style={{ background: 'color-mix(in srgb, var(--success) 12%, transparent)', color: 'var(--success)', border: '1px solid color-mix(in srgb, var(--success) 25%, transparent)', padding: '2px 7px', borderRadius: '4px', fontSize: '12px', fontWeight: '600' }}>
                <LineIcon name="shield-check"/> Réelle • CONSERVÉE
            </span>
        </div>
    </div>;
    return <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', padding: '6px 10px', background: 'var(--bg-surface)', borderRadius: '6px', border: '1px solid var(--border-color)', fontSize: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ color: 'var(--text-muted)', fontFamily: 'monospace', fontSize: '12px' }}>{op.date_operation}</span>
            <span style={{ color: 'var(--text-main)', fontWeight: '500' }}><PrivateText text={op.description}/></span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <strong style={{ color: 'var(--danger)', fontSize: '12px' }}><span className="privacy-blur">{currency(op.amount)}</span></strong>
            <span style={{ background: 'color-mix(in srgb, var(--danger) 12%, transparent)', color: 'var(--danger)', border: '1px solid color-mix(in srgb, var(--danger) 25%, transparent)', padding: '2px 6px', borderRadius: '4px', fontSize: '12px', fontWeight: '600' }}>
                <LineIcon name="trash"/> Prévision non pointée (sera supprimée)
            </span>
        </div>
    </div>;
}

function TemplateCard({ tpl, selected, select, currency }: { tpl: Template; selected: boolean; select(checked: boolean): void; currency: Props['currency'] }) {
    const freqLabel = tpl.frequency === 'Monthly' ? 'Mensuel' : (tpl.frequency === 'Yearly' ? 'Annuel' : tpl.frequency);
    const amtStr = currency(tpl.amount);
    const phantomCount = tpl.unpointed_count || 0;
    const suspiciousOps = tpl.suspicious_ops || [];
    const phantomOps = tpl.phantom_ops || [];
    const confirmedOps = (tpl.recent_confirmed_sample || []).filter(c => !suspiciousOps.some(s => s.id === c.id));
    const hasSuspicious = suspiciousOps.length > 0;
    const totalOps = suspiciousOps.length + confirmedOps.length + phantomOps.length;


    const [expanded, setExpanded] = useState(hasSuspicious);
    const box = useRef<HTMLDivElement>(null);
    function toggle() {
        setExpanded(!expanded);
        if (!expanded) requestAnimationFrame(() => box.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    }
    return <div className="cleanup-template-card" style={{ background: 'var(--bg-body)', border: '1px solid var(--border-color)', borderRadius: '8px', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '10px', flexShrink: '0' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontWeight: '700', fontSize: '14px', color: 'var(--text-main)' }}>
                <input type="checkbox" className="cleanup-abandoned-cb" value={tpl.id} checked={selected} onChange={event => select(event.target.checked)} style={{ width: '17px', height: '17px', accentColor: 'var(--accent)', cursor: 'pointer' }} />
                <span><PrivateText text={tpl.description}/></span>
                <span style={{ fontSize: '12px', fontWeight: '500', color: 'var(--text-muted)', padding: '2px 8px', background: 'var(--bg-surface)', border: '1px solid var(--border-color)', borderRadius: '6px' }}>
                    {freqLabel} • <span className="privacy-blur">{amtStr}</span>
                </span>
            </label>
            {phantomCount > 0 ? <span style={{ background: 'color-mix(in srgb, var(--danger) 15%, transparent)', color: 'var(--danger)', border: '1px solid color-mix(in srgb, var(--danger) 30%, transparent)', padding: '3px 9px', borderRadius: '6px', fontSize: '12px', fontWeight: '700' }}><LineIcon name="trash"/> {phantomCount} prévision(s) fantômes à purger</span> : <span style={{ background: 'color-mix(in srgb, var(--success) 12%, transparent)', color: 'var(--success)', padding: '3px 9px', borderRadius: '6px', fontSize: '12px', fontWeight: '600' }}>0 prévision en attente</span>}
        </div>

        <div style={{ fontSize: '12.5px', color: 'var(--warning)', background: 'color-mix(in srgb, var(--warning) 8%, transparent)', border: '1px solid color-mix(in srgb, var(--warning) 25%, transparent)', borderRadius: '8px', padding: '8px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span><LineIcon name="warning"/></span>
                <span>{tpl.reason}</span>
            </div>
            <button type="button" className="cleanup-inspect-btn" id={'cleanupInspectBtn_' + tpl.id} data-total-ops={totalOps} aria-expanded={expanded} aria-controls={'cleanupInspectBox_' + tpl.id} onClick={toggle}>
                <IconText text={expanded ? '🙈 Masquer le détail (' + totalOps + ')' : '👁️ Voir les opérations (' + totalOps + ')'}/>
            </button>
        </div>


        <div ref={box} id={'cleanupInspectBox_' + tpl.id} className="cleanup-inspect-box" style={{ display: expanded ? 'flex' : 'none' }}>

            <div style={{ background: 'color-mix(in srgb, var(--success) 8%, transparent)', border: '1px solid color-mix(in srgb, var(--success) 30%, transparent)', borderRadius: '8px', padding: '9px 12px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: 'var(--success)', fontWeight: '600' }}>
                <span><LineIcon name="shield-check"/></span>
                <span>Garantie d'intégrité : Aucune opération réelle confirmée n'est supprimée. Vos soldes et calculs bancaires restent 100% exacts.</span>
            </div>


            {hasSuspicious && (
                <div style={{ background: 'color-mix(in srgb, var(--warning) 6%, transparent)', border: '1px solid color-mix(in srgb, var(--warning) 30%, transparent)', borderRadius: '8px', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '700', color: 'var(--warning)', fontSize: '12px' }}>
                            <span><LineIcon name="warning"/></span> <span>Opération(s) suspecte(s) rattachée(s) par erreur lors d'un import</span>
                        </div>
                        <span style={{ fontSize: '12px', color: 'var(--success)', fontWeight: '700' }}>NE SERONT PAS SUPPRIMÉES</span>
                    </div>
                    <p style={{ margin: '0 0 6px 0', fontSize: '12px', color: 'var(--text-muted)', lineHeight: '1.4' }}>
                        Cette opération bancaire bien réelle (ex. <em>Retrait liquide</em>) a été associée par erreur à ce modèle après une longue interruption. <strong>Elle reste intacte sur votre compte</strong> : seul le lien avec le modèle est retiré pour vous permettre de clôturer la récurrence en toute sécurité.
                    </p>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                        {suspiciousOps.map(op => <OperationRow key={op.id} op={op} kind='suspicious' currency={currency} />)}
                    </div>
                </div>)}


            {confirmedOps.length > 0 && (
                <div style={{ background: 'color-mix(in srgb, var(--success) 5%, transparent)', border: '1px solid color-mix(in srgb, var(--success) 22%, transparent)', borderRadius: '8px', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '700', color: 'var(--success)', fontSize: '12px' }}>
                            <span><LineIcon name="shield-check"/></span> <span>Historique des opérations réelles confirmées ({confirmedOps.length})</span>
                        </div>
                        <span style={{ fontSize: '12px', color: 'var(--success)', fontWeight: '700' }}>NE SERONT PAS SUPPRIMÉES</span>
                    </div>
                    <p style={{ margin: '0 0 4px 0', fontSize: '12px', color: 'var(--text-muted)', lineHeight: '1.4' }}>
                        Ces opérations correspondent aux paiements passés réguliers. Elles sont conservées pour votre comptabilité.
                    </p>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '140px', overflowY: 'auto', paddingRight: '4px' }}>
                        {confirmedOps.map(op => <OperationRow key={op.id} op={op} kind='confirmed' currency={currency} />)}
                    </div>
                </div>)}


            {phantomOps.length > 0 && (
                <div style={{ background: 'color-mix(in srgb, var(--danger) 6%, transparent)', border: '1px solid color-mix(in srgb, var(--danger) 25%, transparent)', borderRadius: '8px', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '700', color: 'var(--danger)', fontSize: '12px' }}>
                            <span><LineIcon name="trash"/></span> <span>Opérations prévisionnelles fantômes ({phantomOps.length} non pointées à supprimer)</span>
                        </div>
                        <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Générées pour les mois futurs</span>
                    </div>
                    <p style={{ margin: '0 0 6px 0', fontSize: '12px', color: 'var(--text-muted)', lineHeight: '1.4' }}>
                        Ces échéances n'ont jamais été rapprochées sur vos relevés. Ce sont de simples prévisions créées automatiquement qui encombrent inutilement votre calendrier futur.
                    </p>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '180px', overflowY: 'auto', paddingRight: '4px' }}>
                        {phantomOps.map(op => <OperationRow key={op.id} op={op} kind='phantom' currency={currency} />)}
                    </div>
                </div>)}
        </div>
    </div>;
}
export function AbandonedDetail({ templates, count, currency, apply }: Props) {
    const ids = templates.map(tpl => tpl.id);
    const [selected, setSelected] = useState(ids);
    const [unlink, setUnlink] = useState(true);
    return <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', flexShrink: '0' }}>

        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', borderBottom: '1px solid var(--border-color)', paddingBottom: '12px', flexShrink: '0' }}>
            <div>
                <h4 style={{ margin: '0 0 4px 0', fontSize: '15px', fontWeight: '700', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span><LineIcon name="x-circle"/></span> <span>Clôture des Récurrences Abandonnées & Purge des Fantômes</span>
                </h4>
                <p style={{ margin: '0', fontSize: '12.5px', color: 'var(--text-muted)', lineHeight: '1.4' }}>
                    Ces modèles sont inactifs depuis des mois/années ou terminés par des échéances à 0,00 €. Les clôturer supprime leurs prévisions futures sans altérer vos opérations réelles.
                </p>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: '600', color: 'var(--accent)' }}>
                <input type="checkbox" id="abandonedSelectAll" checked={selected.length === ids.length} onChange={event => setSelected(event.target.checked ? ids : [])} />
                <span>Tout sélectionner ({count})</span>
            </label>
        </div>


        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', flexShrink: '0' }}>
            {templates.map(tpl => <TemplateCard key={tpl.id} tpl={tpl} selected={selected.includes(tpl.id)} currency={currency}
                select={checked => setSelected(previous => checked ? [...previous, tpl.id] : previous.filter(id => id !== tpl.id))} />)}
        </div>


        <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '22px', marginTop: '14px', paddingBottom: '14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '16px', flexShrink: '0' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontSize: '13px', color: 'var(--text-main)', fontWeight: '500' }}>
                <input type="checkbox" id="cleanupUnlinkMismatched" checked={unlink} onChange={event => setUnlink(event.target.checked)} style={{ accentColor: 'var(--accent)', width: '18px', height: '18px', cursor: 'pointer' }} />
                <span>Délier les opérations confirmées incompatibles (ex. retrait liquide sur virement)</span>
            </label>

            <CleanupButton id="btnApplyAbandoned" icon="🗑️" busy="Clôture & purge en cours..." disabled={!selected.length}
                label={'Clôturer et purger la sélection (' + selected.length + ')'} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '12px 26px', fontSize: '14px', fontWeight: '700', background: 'linear-gradient(135deg, #ef4444, #dc2626)', borderColor: '#dc2626', boxShadow: '0 6px 18px color-mix(in srgb, var(--danger) 28%, transparent)', borderRadius: '10px', cursor: 'pointer' }}
                apply={() => apply(ids.filter(id => selected.includes(id)), unlink)} />
        </div>
    </div>;
}
