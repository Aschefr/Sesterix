/** Ponctuation qui dépend de la langue : le français espace « : » et « % », l'anglais non. */
const french = () => (window.i18n?.lang || 'fr') === 'fr';

/** Séparateur entre un libellé et sa valeur : « Total : 12 » / "Total: 12". */
export const colon = () => (french() ? ' : ' : ': ');

/** Signe pour pour cent, à coller après le nombre : « 43 % » / "43%". */
export const percentSign = () => (french() ? ' %' : '%');

/** Unité par jour : « 12 €/j » / "€12/d". */
export const perDay = () => (french() ? '/j' : '/d');
