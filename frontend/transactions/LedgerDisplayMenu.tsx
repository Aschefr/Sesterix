import {Fragment, useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {LineIcon} from '../layout/LineIcon';

export interface DisplayOption {
    id: string;
    label: string;
    tooltip: string;
    checked: boolean;
    // Une option est « active » quand elle s'écarte de son réglage par défaut : la pastille du bouton les compte
    active: boolean;
    change(checked: boolean): void;
    // Réglage qui n'a de sens que l'option allumée, affiché juste dessous
    choice?: DisplayChoice;
}
export interface DisplayChoice {
    label: string;
    value: string;
    options: {value: string; label: string}[];
    change(value: string): void;
}

// Bouton « Affichage » de la barre de filtres : les interrupteurs y sont rangés pour garder la barre sur une ligne
export function LedgerDisplayMenu({label, options}: {label: string; options: DisplayOption[]}) {
    const trigger = useRef<HTMLButtonElement>(null);
    const list = useRef<HTMLDivElement>(null);
    const [place, setPlace] = useState<{top: number; right: number} | null>(null);
    const count = options.filter(option => option.active).length;
    useEffect(() => {
        if (!place) return;
        list.current?.querySelector<HTMLInputElement>('input')?.focus();
        const close = () => setPlace(null);
        const outside = (event: Event) => {
            if (event.target instanceof Node && !list.current?.contains(event.target) && !trigger.current?.contains(event.target)) close();
        };
        const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { close(); trigger.current?.focus(); } };
        const scroll = (event: Event) => { if (!list.current?.contains(event.target as Node)) close(); };
        document.addEventListener('pointerdown', outside, true);
        document.addEventListener('keydown', key);
        window.addEventListener('scroll', scroll, true);
        window.addEventListener('resize', close);
        return () => {
            document.removeEventListener('pointerdown', outside, true);
            document.removeEventListener('keydown', key);
            window.removeEventListener('scroll', scroll, true);
            window.removeEventListener('resize', close);
        };
    }, [place]);
    function toggle() {
        if (place) { setPlace(null); return; }
        const box = trigger.current!.getBoundingClientRect();
        setPlace({top: box.bottom + 4, right: Math.max(8, window.innerWidth - box.right)});
    }
    return <>
        <button type="button" ref={trigger} className="btn btn-secondary ledger-display-btn" aria-haspopup="dialog" aria-expanded={!!place} onClick={toggle}>
            <LineIcon name="sliders-horizontal" /> <span>{label}</span>
            {count > 0 && <span className="ledger-display-count">{count}</span>}
        </button>
        {place && createPortal(<div ref={list} role="dialog" aria-label={label} className="ledger-display-menu" style={{position: 'fixed', ...place}}>
            {options.map(option => <Fragment key={option.id}><label className="ledger-display-option" title={option.tooltip}>
                <span>{option.label}</span>
                <span className="toggle-switch"><input id={option.id} type="checkbox" checked={option.checked}
                    onChange={event => option.change(event.currentTarget.checked)} /><span className="slider" /></span>
            </label>
            {option.checked && option.choice && <div role="radiogroup" aria-label={option.choice.label} className="ledger-display-choice">
                <span className="ledger-display-choice-label">{option.choice.label}</span>
                {option.choice.options.map(({value, label: name}) => <label key={value} className="ledger-display-choice-option">
                    <input type="radio" name={option.id + 'Choice'} value={value} checked={option.choice!.value === value} onChange={() => option.choice!.change(value)} />
                    <span>{name}</span>
                </label>)}
            </div>}</Fragment>)}
        </div>, document.body)}
    </>;
}
