import {IconText} from '../layout/IconText';
import {LineIcon} from '../layout/LineIcon';
import {createRef, useImperativeHandle, useEffect, useRef, useState, type FormEvent} from 'react';
import {BankDialogFrame} from './BankDialogFrame';
import {ConnectionError} from './ConnectionFeedback';
import {CredentialFields} from './CredentialFields';
import type {Backend, ConnectionCredentials} from './connections';

interface AddConnectionProps {
    banks: Backend[];
    unlocked: boolean;
    existing: boolean;
    days: number;
    t(key: string): string;
    matches(values: (string | undefined)[], query: string): boolean;
    close(): void;
    importFile(): void;
    loadFields(name: string): Promise<Backend>;
    save(backend: string, label: string, masterPassword: string, credentials: ConnectionCredentials): Promise<void>;
}

export function AddConnectionDialog({banks, unlocked, existing, days, t, matches, close, importFile, loadFields, save}: AddConnectionProps) {
    const [choosingBank, setChoosingBank] = useState(false);
    const [query, setQuery] = useState('');
    const [backend, setBackend] = useState<Backend | null>(null);
    const [ready, setReady] = useState(false);
    const picked = useRef(0);
    const [error, setError] = useState<{message: string; report?: string}>();
    const [busy, setBusy] = useState(false);
    const submitting = useRef(false);

    // Chaque banque a son formulaire (région, date de naissance…) : il n'est connu qu'une fois son module chargé
    async function pick(bank: Backend | null) {
        const turn = ++picked.current;
        setError(undefined);
        setReady(false);
        setBackend(bank);
        if (!bank) return;
        try {
            const full = await loadFields(bank.name);
            if (turn !== picked.current) return;
            setBackend(full);
            setReady(true);
        } catch (failure) {
            if (turn === picked.current) setError({message: failure instanceof Error ? failure.message : t('bank_sync_error_default')});
        }
    }

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!backend || !ready || submitting.current) return;
        const form = new FormData(event.currentTarget);
        const label = String(form.get('connectionLabel') ?? '').trim();
        const password = String(form.get('masterPassword') ?? '');
        if (!label || (!unlocked && !password)) {
            setError({message: t(label ? 'bank_sync_master_pw_required' : 'bank_sync_conn_name_required')});
            return;
        }

        const fields = backend.fields ?? [];
        const missing = fields.find(field => field.required && field.type !== 'checkbox' && !String(form.get('cred_' + field.id) ?? '').trim());
        if (missing) {
            setError({message: t('bank_sync_field_required').replace('{field}', missing.label)});
            return;
        }
        const credentials: ConnectionCredentials = fields.length ? Object.fromEntries(fields.map(field => {
            const value = form.get('cred_' + field.id);
            return [field.id, field.type === 'checkbox' ? value !== null : field.type === 'password' ? String(value ?? '') : String(value ?? '').trim()];
        })) : {
            login: String(form.get('cred_login') ?? '').trim(),
            password: String(form.get('cred_password') ?? ''),
        };

        setError(undefined);
        submitting.current = true;
        setBusy(true);
        try {
            await save(backend.name, label, password, credentials);
        } catch (failure) {
            setError({
                message: failure instanceof Error ? failure.message : t('bank_sync_error_default'),
                report: 'Erreur création connexion: ' + backend.name,
            });
        } finally {
            setBusy(false);
            submitting.current = false;
        }
    }

    const opener = useRef(document.activeElement);
    useEffect(() => () => {
        if (document.activeElement === document.body && opener.current instanceof HTMLElement && opener.current.isConnected) {
            opener.current.focus();
        }
    }, []);

    const visibleBanks = banks.filter(bank => matches([bank.name, bank.description, bank.uuid, bank.id], query));
    return <BankDialogFrame id="addBankModal" level={10000} opacity={0.65} open labelledBy="addBankModalHeaderTitle">
        <form noValidate onSubmit={submit} onKeyDown={event => {
            if (event.key === 'Escape' && !busy) { event.stopPropagation(); close(); }
        }} style={{background:'var(--bg-card)',border:'1px solid var(--border-color)',borderRadius:10,width:'95%',maxWidth:650,maxHeight:'90vh',display:'flex',flexDirection:'column',overflow:'hidden'}}>
            <div className="modal-header">
                <div className="modal-header-icon-badge"><LineIcon name="bank"/></div>
                <div className="modal-header-info" style={{flex:1}}>
                    <h3 id="addBankModalHeaderTitle" className="modal-header-title">{t('bank_link_modal_title')}</h3>
                    <div className="modal-header-desc">{t('bank_link_choose_method_desc')}</div>
                </div>
                <button type="button" className="modal-close-btn" autoFocus disabled={busy} onClick={close} aria-label={t('btn_close')}>✕</button>
            </div>
            <div id="addBankModalBody" style={{padding:24,overflowY:'auto'}}>
                {!choosingBank && <div id="stepChooseMethod">
                    <p>{t('bank_link_choose_method_title')}</p>
                    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(240px,100%),1fr))',gap:16}}>
                        {(['online','file'] as const).map(method =>
                            <button key={method} type="button" className="bank-method-card"
                                onClick={method === 'file' ? importFile : () => { setQuery(''); setChoosingBank(true); }}>
                                <span className="bank-method-heading"><span aria-hidden="true"><IconText text={method === 'file' ? '📄' : '⚡'}/></span>
                                    <span className={'bank-method-badge '+method}>{t('bank_link_method_'+method+'_badge')}</span></span>
                                <strong>{t('bank_link_method_'+method+'_title')}</strong>
                                <span className="bank-method-description">{t('bank_link_method_'+method+'_desc')}</span>
                                <span className="bank-method-next">{t(method === 'file' ? 'btn_import_statement' : 'btn_continue')} →</span>
                            </button>)}
                    </div>
                </div>}
                {choosingBank && !backend && <div id="stepSelectBank">
                    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,marginBottom:10}}>
                        <label htmlFor="bankSearchInput">{t('bank_sync_select_bank')}</label>
                        <button type="button" className="btn btn-secondary" style={{flex:'none',whiteSpace:'nowrap'}} onClick={() => setChoosingBank(false)}>{t('bank_link_back_to_methods')}</button>
                    </div>
                    <input type="search" id="bankSearchInput" autoFocus className="input-styled" placeholder={t('bank_sync_search_placeholder')} value={query} onChange={event => setQuery(event.currentTarget.value)}/>
                    <div id="backendsGrid" style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(180px,1fr))',gap:10,maxHeight:240,overflowY:'auto',marginTop:14}}>
                        {visibleBanks.map(bank => <button type="button" key={bank.name} className="btn btn-secondary backend-card" onClick={() => void pick(bank)}>
                            <LineIcon name="bank"/> {bank.description || bank.name}
                        </button>)}
                        {!visibleBanks.length && <div>{t('bank_sync_no_banks_found')}</div>}
                    </div>
                </div>}
                {backend && <fieldset id="stepCredentials" disabled={busy} style={{border:0,margin:0,padding:0,minWidth:0}}>
                    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8}}>
                        <h4>{t('bank_sync_credentials_title')}</h4>
                        <button type="button" className="btn btn-secondary" onClick={() => void pick(null)}>{t('bank_sync_change_bank_btn')}</button>
                    </div>
                    <p id="selectedBankBanner" style={{padding:"10px 14px",background:"rgba(var(--accent-rgb), 0.1)",border:"1px solid rgba(var(--accent-rgb), 0.25)",borderRadius:10,margin:"14px 0 16px",fontSize:13,fontWeight:600,color:"var(--accent)"}}><LineIcon name="bank"/> <strong>{backend.description || backend.name}</strong> ({backend.name})</p>
                    {!ready && !error && <p role="status">{t('loading')}</p>}
                    {!ready && error && <button type="button" className="btn btn-secondary" onClick={() => void pick(backend)}><LineIcon name="arrows-clockwise"/> {t('bank_sync_btn_retry')}</button>}
                    {ready && <><div style={{marginBottom:14}}>
                        <label htmlFor="connLabelInput" style={{display:"block",fontSize:13,fontWeight:600,marginBottom:6}}>{t('bank_sync_conn_label')}</label>
                        <input autoFocus type="text" id="connLabelInput" name="connectionLabel" className="input-styled" defaultValue={backend.description || backend.name} placeholder={t('bank_sync_conn_label_placeholder')}/>
                    </div>
                    <div id="dynamicFormFields" style={{display:'flex',flexDirection:'column',gap:14}}>
                        <CredentialFields fields={backend.fields ?? []} t={t}/>
                    </div>
                    <div id="masterPwSection" style={{marginTop:20,paddingTop:18,borderTop:'1px dashed var(--border-color)'}}>
                        {unlocked ? <p><LineIcon name="lock-simple-open"/> <strong>{t('bank_vault_unlocked_status').replace('{days}', String(days))}</strong><br/>{t('bank_sync_security_unlocked_desc')}</p> : <>
                            <label htmlFor="connMasterPwInput" style={{display:"block",fontSize:13,fontWeight:700,marginBottom:4}}>{t('bank_sync_master_pw_title')}</label>
                            <p style={{fontSize:12,color:'var(--text-muted)',margin:'0 0 8px',lineHeight:1.4}}>{t(existing ? 'bank_sync_enter_master_pw' : 'bank_sync_master_pw_desc')}</p>
                            <input id="connMasterPwInput" name="masterPassword" type="password" className="input-styled" placeholder={t('bank_sync_master_pw_field')} autoComplete={existing ? 'current-password' : 'new-password'}/>
                        </>}
                    </div></>}
                    {error && <div id="addBankErrorMsg" role="alert" style={{marginTop:10,padding:'8px 12px',border:'1px solid color-mix(in srgb, var(--danger) 25%, transparent)',borderRadius:8}}>
                        {error.report ? <ConnectionError message={error.message} report={error.report} close={close} t={t}/> : error.message}
                    </div>}
                </fieldset>}
            </div>
            <div className="modal-footer-pinned">
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={close}>{t('bank_sync_cancel')}</button>
                {backend && <button type="submit" id="btnSaveConnection" className="btn btn-primary" disabled={busy || !ready}>{t('bank_sync_save_btn')}</button>}
            </div>
        </form>
    </BankDialogFrame>;
}

type Request = Omit<AddConnectionProps, 'close'> & {loadBanks():Promise<Backend[]>};
export const addConnectionDialog = createRef<{open(request: Request):void}>();

export function AddConnectionHost() {
    const [request, setRequest] = useState<Request | null>(null);
    const [loaded, setLoaded] = useState<Backend[] | null>(null);
    useImperativeHandle(addConnectionDialog, () => ({
        open(next) { setRequest(current => current ?? next); },
    }), []);
    useEffect(() => {
        if (!request || request.banks.length) return;
        let current = true;
        void request.loadBanks().then(banks => { if (current) setLoaded(banks); });
        return () => { current = false; };
    }, [request]);
    if (!request) return null;
    const close = () => { setRequest(null); setLoaded(null); };
    return <AddConnectionDialog {...request} banks={loaded ?? request.banks} close={close}
        importFile={() => { close(); request.importFile(); }}
        save={async (...args) => { await request.save(...args); close(); }}/>;
}
