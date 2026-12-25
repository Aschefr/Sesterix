/** Stories : retrouve une phrase dont le montant est dans son propre élément (mode privé), par le plus petit élément qui la contient entière. */
export const wholeText = (wanted: string | RegExp) => (_: string, element: Element | null) => {
    const matches = (node: Element) => {
        const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
        return typeof wanted === 'string' ? text === wanted : wanted.test(text);
    };
    return !!element && matches(element) && !Array.from(element.children).some(matches);
};
