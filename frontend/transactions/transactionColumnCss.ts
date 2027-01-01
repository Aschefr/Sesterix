import { transactionColumns } from './columnPreferences';
import { ACTIONS_WIDTH, columnWidths, descMin, type CustomWidths, type WidthClass } from './columnWidths';

// Largeur fixe (px) des colonnes au contenu court ; la description prend la place restante (width:100% :
// sans cela, les colonnes masquées que couvre la ligne d'espacement du défilement en prennent une part).
// Les largeurs viennent de columnWidths : valeurs par défaut de la classe de place disponible, puis celles choisies.
export function transactionColumnCss(settings: Record<string, boolean>, cls: WidthClass = 'medium', custom: CustomWidths = {}) {
    const table = columnWidths(cls, custom);
    const keys = Object.keys(transactionColumns) as (keyof typeof transactionColumns)[];
    const visible = keys.filter(key => settings[key]);
    const minimum = visible.reduce((n, key) => n + (key === 'desc' ? descMin[cls] : table[key]), ACTIONS_WIDTH);
    const sized = visible.filter(key => key !== 'desc').map(key => '.timeline-table .col-' + key + ' { width:' + table[key] + 'px; }');
    const hidden = keys.filter(key => !settings[key]);
    const hiddenRules = (name: string) => hidden.map(key => name + ' .col-' + key + ' { display:none!important; }').join('\n');
    return '@media (min-width:1025px) { .timeline-table {min-width:' + minimum + 'px;}\n' + sized.join('\n') + '\n'
        + '.timeline-table .col-actions { width:' + ACTIONS_WIDTH + 'px; }\n.timeline-table .col-desc { width:100%; }\n' + hiddenRules('.timeline-table') + '}\n'
        + '@media (max-width:1024px) { .mobile-card-table {min-width:0!important;width:100%!important;max-width:100%!important;}\n' + hiddenRules('.mobile-card-table') + '}';
}
