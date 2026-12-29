/** Une heure donnée par le serveur est en temps universel, souvent sans le dire : lue telle quelle, elle retarde d'une
 *  heure ou deux à l'affichage. */
export function serverDate(iso: string): Date {
    return new Date(/Z$|[+-]\d\d:?\d\d$/.test(iso) || !iso.includes('T') && !iso.includes(' ') ? iso : iso.replace(' ', 'T') + 'Z');
}
