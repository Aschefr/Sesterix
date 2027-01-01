import {useRef, type KeyboardEvent, type PointerEvent} from 'react';
import {draggedWidth, KEY_STEP, MAX_WIDTH, MIN_WIDTH} from './columnWidths';

interface ResizerProps {
    edge: 'start' | 'end';
    label: string;
    hint: string;
    /** Largeur retenue (px), annoncée aux lecteurs d'écran. */
    value: number;
    /** Largeur montrée pendant le geste ; null revient à la largeur retenue. */
    preview(px: number | null): void;
    /** Largeur retenue ; null rend à la colonne sa largeur par défaut. */
    commit(px: number | null): void;
    /** Largeur qui montre tout le contenu des lignes affichées. */
    fit(): number | null;
}

// Largeur qu'il faudrait à une cellule pour montrer tout son contenu : ce qui est affiché, plus ce que la coupure
// « … » cache (texte de la cellule, badge ou libellé tronqué)
export function naturalWidth(cell: HTMLElement) {
    const style = getComputedStyle(cell);
    const range = document.createRange();
    const parts: number[] = [];
    cell.childNodes.forEach(node => {
        if (node instanceof HTMLElement) {
            if (node.classList.contains('col-resizer')) return;
            let hidden = Math.max(0, node.scrollWidth - node.clientWidth);
            node.querySelectorAll<HTMLElement>('*').forEach(inner => { hidden = Math.max(hidden, inner.scrollWidth - inner.clientWidth); });
            parts.push(node.getBoundingClientRect().width + hidden);
        } else if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) {
            range.selectNodeContents(node);
            parts.push(range.getBoundingClientRect().width);
        }
    });
    // Contenu sur plusieurs lignes (nom puis date) : la ligne la plus longue compte
    const content = cell.querySelector('br') ? Math.max(0, ...parts) : parts.reduce((sum, part) => sum + part, 0);
    return content + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
}

// Poignée sur le bord d'un en-tête : glisser change la largeur, double-clic (ou Entrée) l'ajuste au contenu,
// flèches gauche/droite au clavier, Suppr rend la largeur par défaut
export function ColumnResizer({edge, label, hint, value, preview, commit, fit}: ResizerProps) {
    const drag = useRef<{x: number; width: number; last: number} | null>(null);
    const width = (handle: HTMLElement) => handle.closest('th')?.getBoundingClientRect().width ?? 0;
    function down(event: PointerEvent<HTMLSpanElement>) {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        const start = width(event.currentTarget);
        drag.current = {x: event.clientX, width: start, last: start};
        event.currentTarget.classList.add('is-dragging');
    }
    function move(event: PointerEvent<HTMLSpanElement>) {
        const current = drag.current;
        if (!current) return;
        current.last = draggedWidth(edge, current.width, event.clientX - current.x);
        preview(current.last);
    }
    function end(event: PointerEvent<HTMLSpanElement>, keep: boolean) {
        const current = drag.current;
        if (!current) return;
        drag.current = null;
        event.currentTarget.classList.remove('is-dragging');
        // Un simple clic, ou un tremblement de quelques pixels, ne change rien
        if (keep && Math.abs(current.last - current.width) >= 3) commit(current.last);
        else preview(null);
    }
    function fitToContent() {
        const natural = fit();
        if (natural) commit(natural);
    }
    function key(event: KeyboardEvent<HTMLSpanElement>) {
        const step = event.key === 'ArrowRight' ? KEY_STEP : event.key === 'ArrowLeft' ? -KEY_STEP : 0;
        if (step) commit(draggedWidth(edge, width(event.currentTarget), step));
        else if (event.key === 'Enter') fitToContent();
        else if (event.key === 'Delete') commit(null);
        else return;
        event.preventDefault();
    }
    return <span className={'col-resizer col-resizer-' + edge} role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={value} aria-valuemin={MIN_WIDTH} aria-valuemax={MAX_WIDTH} title={hint} tabIndex={0}
        onPointerDown={down} onPointerMove={move} onPointerUp={event => end(event, true)} onPointerCancel={event => end(event, false)}
        onKeyDown={key} onClick={event => event.stopPropagation()} onDoubleClick={event => { event.stopPropagation(); fitToContent(); }} />;
}
