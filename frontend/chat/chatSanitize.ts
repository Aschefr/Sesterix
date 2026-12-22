/** Balises que le Markdown du chat n'a pas à produire : styles et formulaires pourraient imiter l'interface ; une image
 * ou un média distant se charge sans clic et peut emporter des données dans son adresse. */
export const CHAT_SANITIZE_OPTIONS = {
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'option', 'iframe', 'object', 'embed',
        'img', 'picture', 'source', 'audio', 'video', 'track', 'svg', 'math', 'map', 'area'],
    FORBID_ATTR: ['style', 'formaction', 'action', 'background', 'srcset', 'poster'],
};
