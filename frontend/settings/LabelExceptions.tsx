import {useState} from 'react';
import {LineIcon} from '../layout/LineIcon';
import type {LabelException, smartLabels} from './smartLabels';

type Mode = 'multi' | 'ignore';

/** Les deux seuls réglages qu'une opération ne porte pas : une enseigne à plusieurs catégories, un libellé à ignorer. */
export function LabelExceptions({items, status, add, remove, t}: {
    items: LabelException[]; status: typeof smartLabels.state; t(key: string): string;
    add: typeof smartLabels.addException; remove: typeof smartLabels.removeException;
}) {
    const [mode, setMode] = useState<Mode>('multi');
    const [raw, setRaw] = useState('');
    const [name, setName] = useState('');
    const [pending, setPending] = useState(false);

    async function submit() {
        if (pending || !raw.trim()) return;
        setPending(true);
        try {
            if (await add(mode, raw, mode === 'ignore' ? '' : name)) { setRaw(''); setName(''); }
        } finally { setPending(false); }
    }

    return <section className="label-exceptions" aria-labelledby="labelExceptionsTitle">
        <h4 id="labelExceptionsTitle">{t('label_exceptions_title')}</h4>
        <p>{t('label_exceptions_desc')}</p>
        <form onSubmit={event => { event.preventDefault(); void submit(); }}>
            <select className="inline-input" aria-label={t('label_exceptions_title')} value={mode}
                onChange={event => setMode(event.currentTarget.value as Mode)}>
                <option value="multi">{t('label_exception_multi')}</option>
                <option value="ignore">{t('label_exception_ignore')}</option>
            </select>
            <input type="text" className="inline-input" required value={raw} onChange={event => setRaw(event.currentTarget.value)}
                placeholder={t('smart_label_raw_placeholder')} aria-label={t('smart_label_raw_pattern')}/>
            {mode === 'multi' && <input type="text" className="inline-input" value={name} onChange={event => setName(event.currentTarget.value)}
                placeholder={t('label_exception_name_placeholder')} aria-label={t('smart_label_clean_desc')}/>}
            <button className="btn btn-secondary" type="submit" disabled={pending}><LineIcon name="plus"/> <span>{t('smart_label_add_rule')}</span></button>
        </form>
        {status === 'error' ? <p>{t('smart_label_load_error')}</p>
            : status === 'ready' && (items.length ? <ul>{items.map(item => <li key={item.id}>
                <code>{item.raw_pattern}</code>
                <span className="label-exception-kind">{item.is_ignored ? t('label_exception_ignore')
                    : t('label_exception_multi') + (item.clean_description ? ` · ${item.clean_description}` : '')}</span>
                <button type="button" className="btn btn-secondary" onClick={() => void remove(item)}
                    aria-label={`${t('btn_delete')} ${item.raw_pattern}`} title={t('btn_delete')}>✕</button>
            </li>)}</ul> : <p className="label-exceptions-empty">{t('label_exceptions_empty')}</p>)}
    </section>;
}
