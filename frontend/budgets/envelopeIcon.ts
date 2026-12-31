// Icône d'une enveloppe : celle choisie à la main, sinon déduite de son nom puis de ses catégories.
// Sans mot reconnu : le portefeuille, ou le cochon pour une tirelire (SAVINGS_ICON).
// Dans le nom, le mot reconnu le plus à gauche l'emporte (« Voyages et cadeaux » prend l'avion).
const RULES: [RegExp, string][] = [
    [/course|aliment|supermarche|epicerie|grocer|food/, 'shopping-cart'],
    [/restau|repas|cantine|dejeuner|boulanger|dining|meal|lunch/, 'fork-knife'],
    [/vetement|habill|chaussure|\bmode\b|\blook\b|cloth|shoe|fashion/, 't-shirt'],
    [/sante|medic|medec|pharma|dentiste|\bsoin|mutuelle|health|doctor/, 'heartbeat'],
    [/coiff|beaute|esthet|\bhair|beauty/, 'scissors'],
    [/loisir|\bjeu|divertis|sortie|cinema|concert|hobby|leisure|\bgam(e|ing)|entertain/, 'game-controller'],
    [/cadeau|gift|noel|anniversaire|birthday|christmas/, 'gift'],
    [/voyage|vacance|travel|holiday|\btrip|sejour|week-?end/, 'airplane-tilt'],
    [/electroni|informati|\btech|ordinateur|materiel|gadget|computer|hardware/, 'laptop'],
    [/telephone|\bmobile\b|telecom|forfait|internet|\bphone/, 'device-mobile'],
    [/abonnement|streaming|\btele\b|video|subscription|media/, 'television-simple'],
    [/\bia\b|\bai\b|intelligence artificielle/, 'sparkle'],
    [/carburant|essence|gasoil|\bfuel|peage/, 'gas-pump'],
    [/voiture|\bauto|transport|vehicule|mobilite|\bcar\b|garage|parking|\btrain|\btram|\bmetro|\bbus\b/, 'car'],
    [/bricol|travaux|renov|\bdiy\b|repair|reparation/, 'hammer'],
    [/jardin|plante|garden/, 'plant'],
    [/logement|maison|loyer|habitat|\bhome|\bhous|\brent\b|immobili|\bdeco|ameubl/, 'house'],
    [/energie|electricite|\bgaz\b|chauffage|energy|utilities/, 'lightning'],
    [/\beau\b|water/, 'drop'],
    [/anima|chien|\bchat\b|veterin|\bpets?\b/, 'paw-print'],
    [/enfant|\bbebe|creche|nounou|\bkids?\b|child|baby/, 'baby'],
    [/ecole|scolar|etude|formation|school|education|tuition/, 'graduation-cap'],
    [/livre|lecture|culture|presse|\bbook|reading/, 'book-open'],
    [/sport|\bgym|fitness/, 'barbell'],
    [/\bfete|soiree|party|evenement|\bevent/, 'confetti'],
    [/professionnel|travail|bureau|business|\bwork|office/, 'briefcase'],
    [/assurance|insurance/, 'shield-check'],
    [/impot|\btaxe|facture|\bfrais\b|\btax|\bbills?\b|\bfees?\b/, 'receipt'],
    [/banque|\bbank|\bpret\b|emprunt|credit|\bloan/, 'bank'],
    [/epargne|saving|reserve|projet|project/, 'piggy-bank'],
    [/argent de poche|\bcash\b|retrait|especes/, 'coins'],
    [/divers|imprevu|\bautres?\b|\bmisc|\bother|unexpected/, 'dots-three-circle'],
];
const plain = (text: string) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function earliest(text: string) {
    let found: string | null = null, at = Infinity;
    for (const [rule, icon] of RULES) {
        const index = text.search(rule);
        if (index !== -1 && index < at) { at = index; found = icon; }
    }
    return found;
}

export const SAVINGS_ICON = 'piggy-bank';

// Les icônes proposées au choix : celles des règles, puis le portefeuille par défaut
export const ENVELOPE_ICONS: readonly string[] = [...new Set(RULES.map(rule => rule[1])), 'wallet'];

export function envelopeIcon(name: string, categories: readonly string[] = [], chosen?: string | null, fallback = 'wallet') {
    // Une icône inconnue (planche plus ancienne ou plus récente) laisse la main à la déduction
    if (chosen && ENVELOPE_ICONS.includes(chosen)) return chosen;
    return earliest(plain(name)) ?? earliest(plain(categories.join(' · '))) ?? fallback;
}
