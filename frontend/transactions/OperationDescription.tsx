import {PrivateText} from '../common/privateText';
import {LineIcon} from '../layout/LineIcon';
import { useRef, useState } from 'react';
import {SuggestionBox} from '../common/SuggestInput';

export type DescriptionHistory = Record<string, {
    category?: string | null;
    from_account_id: number | null;
    to_account_id: number | null;
}>;

export interface DescriptionProps {
    value?: string;
    onChange?: (description: string) => void;
    history: DescriptionHistory;
    placeholder: string;
    original?: { description: string; bankAmount?: string; label: string; restore: string };
    customSuggestions: boolean;
    onMatch: (match: DescriptionHistory[string]) => void;
}

export function OperationDescription({ history, placeholder, customSuggestions, onMatch, original, value, onChange }: DescriptionProps) {
    const [localValue, setLocalValue] = useState('');
    const picked = useRef('');
    // Texte pour lequel Échap a déjà refermé les suggestions : l'Échap suivant ferme la fenêtre
    const dismissed = useRef<string | null>(null);
    const [query, setQuery] = useState('');
    const names = Object.keys(history);
    const matches = query ? names.filter(name => {
        const lower = name.toLowerCase();
        return lower !== query && lower.includes(query);
    }).sort((a, b) => Number(b.toLowerCase().startsWith(query)) - Number(a.toLowerCase().startsWith(query))
        || a.localeCompare(b)).slice(0, 8) : [];

    function enter(value: string) {
        if (onChange) onChange(value);
        else setLocalValue(value);
        if (customSuggestions) setQuery(value === picked.current ? '' : value.trim().toLowerCase());
        if (Object.hasOwn(history, value)) onMatch(history[value]);
    }

    return <><div style={{ position: 'relative' }}>
        <input value={value ?? localValue} type="text" id="op_desc" className="inline-input" data-i18n-placeholder="ph_description"
            placeholder={placeholder} list={customSuggestions ? undefined : 'descList'} autoComplete="off"
            style={{ width:'100%', fontSize:13, padding:'8px 10px', borderRadius:6, border:'1px solid var(--border-color)', backgroundColor:'var(--bg-input)' }}
            onChange={event => enter(event.currentTarget.value)} onBlur={() => setQuery('')}
            onKeyDown={event => {
                if (event.key !== 'Escape') return;
                // Des suggestions s'affichent (liste maison ou liste du navigateur) : ce premier Échap ne referme qu'elles
                const text = (value ?? localValue).trim().toLowerCase();
                const suggesting = customSuggestions ? matches.length > 0
                    : !!text && names.some(name => { const lower = name.toLowerCase(); return lower !== text && lower.includes(text); });
                if (suggesting && dismissed.current !== text) { event.preventDefault(); dismissed.current = text; }
                setQuery('');
            }} />
        {customSuggestions ? matches.length > 0 && <SuggestionBox id="descSuggestBox" items={matches} onPick={name => {
            picked.current = name;
            enter(name);
        }}/> : <datalist id="descList">{names.map(name => <option key={name} value={name}/>)}</datalist>}
    </div>
    {original && <div id="op_raw_desc_hint" style={{ fontSize:12, color:'var(--text-muted)', marginTop:4, fontStyle:'italic' }}>
        <LineIcon name="bank"/> {original.label} <strong style={{ color:'var(--text-main)', fontStyle:'normal' }}><PrivateText text={original.description}/></strong>
        {original.bankAmount && <> <strong className="privacy-blur" style={{ color:'var(--text-main)', fontStyle:'normal' }}>{original.bankAmount}</strong></>}{' '}
        <button type="button" title={original.restore} onClick={() => {
            enter(original.description);
        }} style={{ background:'none', border:'none', color:'var(--accent, var(--accent))', fontSize:11, cursor:'pointer', textDecoration:'underline', padding:'0 4px' }}>
            ({original.restore})
        </button>
    </div>}</>;
}
