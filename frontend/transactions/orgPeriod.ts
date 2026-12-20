// Périodes prêtes à l'emploi du Journal en mode Organisation (le mode personnel garde ses périodes de paie)
export const orgPeriodChoices = ['month', 'last_month', 'last_3_months', 'last_6_months', 'year', 'custom'] as const;
export type OrgPeriod = typeof orgPeriodChoices[number];

export function isOrgPeriod(value: unknown): value is OrgPeriod {
    return orgPeriodChoices.includes(value as OrgPeriod);
}

const iso = (date: Date) => [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');

// Bornes calculées à chaque affichage : « Année en cours » passe seule à l'année suivante le 1er janvier.
// « Dates précises » (custom) n'a pas de bornes calculées : ce sont celles saisies.
export function orgPeriodRange(choice: OrgPeriod, today = new Date()): { start: string; end: string } | null {
    const year = today.getFullYear();
    const month = today.getMonth();
    const monthsBack = { month: 0, last_month: 1, last_3_months: 2, last_6_months: 5 } as const;
    if (choice === 'year') return { start: `${year}-01-01`, end: `${year}-12-31` };
    if (choice === 'custom') return null;
    const start = new Date(year, month - monthsBack[choice], 1);
    // Le mois dernier s'arrête à sa propre fin ; les autres choix vont jusqu'à la fin du mois en cours
    const end = new Date(year, month + (choice === 'last_month' ? 0 : 1), 0);
    return { start: iso(start), end: iso(end) };
}
