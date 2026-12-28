import {flushSync} from 'react-dom';
import {containerRoot} from '../containerRoot';

export interface CredentialField {
    id: string; type: string; label: string; required?: boolean; description?: string;
    default?: string; choices?: Record<string, string>;
}

export function CredentialFields({fields, t}: {fields: CredentialField[]; t(key: string): string}) {
    const inputs: CredentialField[] = fields.length ? fields : [
        {id:'login', type:'text', label:t('bank_sync_login_field'), required:true},
        {id:'password', type:'password', label:t('bank_sync_password_field'), required:true},
    ];
    return <>{inputs.map(field => {
        const id = 'cred_' + field.id;
        return <div key={id}>
            <label htmlFor={id} style={{display:'block', fontSize:13, fontWeight:600, marginBottom:4, color:'var(--text-main)'}}>
                {field.label}{fields.length > 0 && field.required ? ' *' : ''}
            </label>
            {field.description && field.description !== field.label && <p style={{fontSize:12, color:'var(--text-muted)', margin:'2px 0 6px 0'}}>{field.description}</p>}
            {field.type === 'select' && field.choices
                ? <select name={id} id={id} className="input-styled" defaultValue={field.default ?? ''}>
                    {/* Sans valeur par défaut, un choix déjà fait serait un choix au hasard (région de la banque) */}
                    {!(field.default && field.default in field.choices) && <option value="">{t(field.required ? 'bank_sync_choose_option' : 'bank_sync_choose_none')}</option>}
                    {Object.entries(field.choices).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
                </select>
                : field.type === 'checkbox'
                    ? <input type="checkbox" name={id} id={id} defaultChecked={field.default?.toLowerCase() === 'true'}/>
                    : <input type={field.type === 'password' ? 'password' : 'text'} name={id} id={id}
                        className="input-styled" defaultValue={field.default || ''} required={field.required}/>}
        </div>;
    })}</>;
}

export function renderDynamicFields(fields: CredentialField[]) {
    const host = document.getElementById('dynamicFormFields');
    if (!host) return;
    const root = containerRoot(host);
    // Reopening a connection always starts with the backend defaults.
    flushSync(() => root.render(null));
    flushSync(() => root.render(<CredentialFields fields={fields} t={key => window.i18n.t(key)}/>));
}
