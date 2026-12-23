import {IconText} from '../layout/IconText';
interface Result {source:string; is_gateway?:boolean; confidence?:number; operations?:unknown[]}
interface Labels {gateway:string; operations:string; old:string}
const colors = {
    blue: ['rgba(14, 165, 233, 0.15)', '#0ea5e9'],
    pink: ['rgba(236, 72, 153, 0.15)', '#ec4899'],
    purple: ['rgba(168, 85, 247, 0.15)', '#a855f7'],
    red: ['color-mix(in srgb, var(--danger) 15%, transparent)', 'var(--danger)'],
    amber: ['color-mix(in srgb, var(--warning) 15%, transparent)', '#d97706'],
    muted: ['rgba(107, 114, 128, 0.15)', 'var(--text-muted)'],
};
function badge(result: Result, labels: Labels): [keyof typeof colors, string] {
    const confidence = Math.round((result.confidence ?? 0) * 100) + '%';
    if (result.is_gateway) return ['blue', '💳 ' + labels.gateway];
    switch (result.source) {
        case 'rule': return result.operations?.length ? ['blue', `🕒 ${labels.operations} (${confidence})`] : ['muted', labels.old];
        case 'history': return ['blue', `🕒 ${labels.operations} (${confidence})`];
        case 'ai': return ['pink', `🤖 Inférence IA (${confidence})`];
        case 'multi_category': return ['purple','🔀 Caméléon natif'];
        case 'ignored': return ['red','🚫 Motif ignoré'];
        case 'fallback': return ['amber', `🛡️ Filet de sécurité (${confidence})`];
        default: return ['muted','❓ Aucun match (0%)'];
    }
}
export function SmartLabelSource({result,labels}: {result:Result;labels:Labels}) {
    const [tone, text] = badge(result,labels);
    const [background,color] = colors[tone];
    return <span className="badge" style={{background,color,fontWeight:700,whiteSpace:'normal'}}><IconText text={text}/></span>;
}
