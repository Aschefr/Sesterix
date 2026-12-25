import {PrivateText} from '../common/privateText';
import {IconText} from '../layout/IconText';
import {LineIcon} from '../layout/LineIcon';
import { useState } from 'react';
import { CleanupButton } from './CleanupDetails';

interface MisplacedCategory { name: string; current_type: string; suggested_type: string; templates_count: number; total_txs: number; reason: string }
interface Mismatch { kind: string; action_label: string; date: string; amount: number; description: string; category: string; current_type: string; category_type: string; is_safe: boolean }
export interface MisplacedPreview { count: number; total_tx_mismatches: number; categories: MisplacedCategory[]; mismatches: Mismatch[] }
export interface CategoryFix { category: string; new_type: string }
interface Props { preview: MisplacedPreview; currency(value: number): string; apply(fixes: CategoryFix[], sync: boolean): Promise<boolean> }
const typeLabels: Record<string, string> = {
    'expense_var': 'Dépense variable',
    'expense_fixed': 'Charge fixe',
    'income': 'Recette',
    'transfer': 'Virement interne'
};
function typeLabel(type: string) { return typeLabels[type] || type; }

function CategoryChoice({ c, idx, selected, choose }: { c: MisplacedCategory; idx: number; selected: string; choose(value: string): void }) {
    return <div style={{ background: 'var(--bg-body)', border: '1px solid var(--border-color)', borderRadius: '10px', padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
            <strong style={{ fontSize: '14px', color: 'var(--text-main)' }}><LineIcon name="tag"/> {c.name}</strong>
            <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{c.total_txs} op. • {c.templates_count} modèle(s)</span>
        </div>

        <div style={{ fontSize: '12px', color: 'var(--warning)', background: 'color-mix(in srgb, var(--warning) 8%, transparent)', border: '1px solid color-mix(in srgb, var(--warning) 25%, transparent)', borderRadius: '6px', padding: '6px 10px' }}>
            <LineIcon name="warning"/> {c.reason}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', marginTop: '2px', fontSize: '12px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontWeight: '700', color: 'var(--success)' }}>
                <input type="radio" name={'cleanup_misplaced_' + idx} value={c.suggested_type} checked={selected === c.suggested_type} onChange={() => choose(c.suggested_type)} data-cat={c.name} />
                <span>Reclasser en « {typeLabel(c.suggested_type)} » (recommandé)</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', color: 'var(--text-muted)' }}>
                <input type="radio" name={'cleanup_misplaced_' + idx} value={c.current_type} checked={selected === c.current_type} onChange={() => choose(c.current_type)} data-cat={c.name} />
                <span>Garder actuel ({typeLabel(c.current_type)})</span>
            </label>
        </div>
    </div>;
}

function MismatchRow({ m, currency }: { m: Mismatch; currency: Props['currency'] }) {
    const color = m.is_safe ? 'var(--accent)' : 'var(--success)';
    const badgeStyle = { background: 'color-mix(in srgb, ' + color + ' 12%, transparent)', color, border: '1px solid color-mix(in srgb, ' + color + ' 25%, transparent)' };
    return <tr style={{ borderBottom: '1px solid var(--border-color)' }}>
        <td style={{ padding: '6px 10px', color: 'var(--text-muted)', fontSize: '12px', whiteSpace: 'nowrap' }}>{m.date}</td>
        <td style={{ padding: '6px 10px', fontWeight: '600', color: 'var(--text-main)', maxWidth: '220px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={m.description}><PrivateText text={m.description}/></td>
        <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: '700', whiteSpace: 'nowrap' }}><span className="privacy-blur">{currency(m.amount)}</span></td>
        <td style={{ padding: '6px 10px', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{typeLabel(m.current_type)}</td>
        <td style={{ padding: '6px 10px', whiteSpace: 'nowrap' }}>
            <span style={{ fontWeight: '600' }}>{m.category}</span>
            <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>({typeLabel(m.category_type)})</span>
        </td>
        <td style={{ padding: '6px 10px', whiteSpace: 'nowrap' }}>
            <span style={{ fontSize: '12px', padding: '2px 8px', borderRadius: '4px', ...badgeStyle }}>
                {m.action_label}
            </span>
        </td>
    </tr>;
}

function MismatchList({ total, mismatches, currency }: { total: number; mismatches: Mismatch[]; currency: Props['currency'] }) {
    const [expanded, setExpanded] = useState(false);
    const transferCount = mismatches.filter(m => m.kind === 'transfer_neutral').length;
    const subtypeCount = mismatches.filter(m => m.kind === 'subtype_mismatch').length;
    const conflictCount = mismatches.filter(m => m.kind === 'direction_conflict').length;

    return <div style={{ background: 'var(--bg-body)', border: '1px solid var(--border-color)', borderRadius: '10px', padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '4px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '16px' }}><LineIcon name="lightning"/></span>
                <strong style={{ fontSize: '13.5px', color: 'var(--text-main)' }}>
                    {total} opération(s) isolées désynchronisées
                </strong>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" id="btnToggleMismatchesDetails" aria-expanded={expanded} aria-controls="cleanupMismatchesList" onClick={() => setExpanded(!expanded)} style={{ fontSize: '12px', padding: '3px 9px', borderRadius: '6px' }}>
                <IconText text={expanded ? '🙈 Masquer les détails' : '👁️ Afficher les détails'}/>
            </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '12px', padding: '3px 8px', borderRadius: '6px', background: 'rgba(var(--accent-rgb), 0.12)', color: 'var(--accent)', border: '1px solid rgba(var(--accent-rgb), 0.25)', fontWeight: '600' }}>
                {transferCount} virements internes
            </span>
            <span style={{ fontSize: '12px', padding: '3px 8px', borderRadius: '6px', background: 'color-mix(in srgb, var(--warning) 12%, transparent)', color: 'var(--warning)', border: '1px solid color-mix(in srgb, var(--warning) 25%, transparent)', fontWeight: '600' }}>
                {subtypeCount} sous-types (fixes vs variables)
            </span>
            <span style={{ fontSize: '12px', padding: '3px 8px', borderRadius: '6px', background: 'color-mix(in srgb, var(--success) 12%, transparent)', color: 'var(--success)', border: '1px solid color-mix(in srgb, var(--success) 25%, transparent)', fontWeight: '600' }}>
                <LineIcon name="shield-check"/> {conflictCount} conflits de sens protégés
            </span>
        </div>

        <div style={{ fontSize: '12px', color: 'var(--text-muted)', lineHeight: '1.45', background: 'color-mix(in srgb, var(--success) 6%, transparent)', border: '1px solid color-mix(in srgb, var(--success) 20%, transparent)', borderRadius: '6px', padding: '8px 10px' }}>
            <LineIcon name="shield-check"/> <strong>Sanctuarisation des flux :</strong> Le sens réel de vos flux d'argent (débits/crédits) est inviolable. Une dépense réelle associée par erreur à une catégorie de recettes (par exemple un remboursement fait à un ami) ne sera <em>JAMAIS</em> transformée en recette.
        </div>

        <div id="cleanupMismatchesList" style={{ display: expanded ? 'block' : 'none', maxHeight: '260px', overflowY: 'auto', border: '1px solid var(--border-color)', borderRadius: '8px', marginTop: '2px' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'left' }}>
                <thead>
                    <tr style={{ background: 'var(--bg-surface)', borderBottom: '1px solid var(--border-color)', position: 'sticky', top: '0', zIndex: '2' }}>
                        <th style={{ padding: '6px 10px', fontWeight: '600' }}>Date</th>
                        <th style={{ padding: '6px 10px', fontWeight: '600' }}>Description</th>
                        <th style={{ padding: '6px 10px', fontWeight: '600', textAlign: 'right' }}>Montant</th>
                        <th style={{ padding: '6px 10px', fontWeight: '600' }}>Type actuel</th>
                        <th style={{ padding: '6px 10px', fontWeight: '600' }}>Catégorie</th>
                        <th style={{ padding: '6px 10px', fontWeight: '600' }}>Action</th>
                    </tr>
                </thead>
                <tbody>
                    {mismatches.map((m, index) => <MismatchRow key={index} m={m} currency={currency} />)}
                </tbody>
            </table>
        </div>
    </div>;
}

export function MisplacedDetail({ preview, currency, apply }: Props) {
    const categories = preview.categories || [];
    const [choices, setChoices] = useState(() => categories.map(c => c.suggested_type));
    const [sync, setSync] = useState(true);
    return <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', flexShrink: '0' }}>
        <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '12px' }}>
            <h4 style={{ margin: '0 0 4px 0', fontSize: '15px', fontWeight: '700', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span><LineIcon name="tag"/></span> <span>Diagnostic & Reclassement des Catégories</span>
            </h4>
            <p style={{ margin: '0', fontSize: '12.5px', color: 'var(--text-muted)', lineHeight: '1.4' }}>
                {preview.count > 0
                    ? preview.count + ' anomalie(s) détectée(s) : le type déclaré de la catégorie est en contradiction avec la direction réelle des flux.'
                    : 'Vos catégories principales sont en conformité avec vos flux.'}
            </p>
        </div>

        {preview.count > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', maxHeight: '300px', overflowY: 'auto', paddingRight: '4px' }}>
                {categories.map((c, idx) => <CategoryChoice key={c.name} c={c} idx={idx} selected={choices[idx]}
                    choose={value => setChoices(previous => previous.map((choice, i) => i === idx ? value : choice))} />)}
            </div>
        )}

        {preview.total_tx_mismatches > 0 && <MismatchList total={preview.total_tx_mismatches} mismatches={preview.mismatches || []} currency={currency} />}

        <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '12.5px' }}>
                <input type="checkbox" id="cleanupMisplacedSyncTx" checked={sync} onChange={event => setSync(event.target.checked)} style={{ accentColor: 'var(--accent)' }} />
                <span>Harmoniser également les {preview.total_tx_mismatches || 0} opération(s) isolées désynchronisées</span>
            </label>

            <CleanupButton id="btnApplyMisplaced" icon="✨" busy="Reclassement en cours..." label="Appliquer les reclassements"
                apply={() => apply(categories.map((c, i) => ({ category: c.name, new_type: choices[i] })), sync)} />
        </div>
    </div>;
}
