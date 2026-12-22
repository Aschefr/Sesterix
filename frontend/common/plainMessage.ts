/** Message d'une fenêtre qui contient un nom saisi ou importé : affiché tel quel, jamais lu comme du HTML. */
export function plainMessage(text: string): HTMLElement {
    const node = document.createElement('div');
    node.textContent = text;
    return node;
}
