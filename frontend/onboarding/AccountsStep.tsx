import {LineIcon} from '../layout/LineIcon';
import {useRef,useState} from 'react';
import {WizardIcon} from './WizardSteps';

import { colon } from '../locale/punctuation';
export type EntryMode = 'manual' | 'sync' | 'import' | 'demo';
export interface AccountDraft {name:string;type:string;currency:string;initial_balance:number}
interface Account extends Omit<AccountDraft,'currency'> {id:number;currency?:string}
interface Props {
    mode:EntryMode; currency:string; accounts:Account[]; main:number | null;
    bankLoaded:boolean; linked:boolean; banks:{id:number;name:string;count:number}[];
    t(key:string):string; money(value:number,currency:string):string;
    changeMode(mode:EntryMode):void; connect():void; map(id:number):void;
    add(draft:AccountDraft):Promise<boolean>; remove(id:number):void; chooseMain(id:number):void;
    back():void; next():void;
}
// L'import de relevés passe par la tuile Synchroniser (méthode « Import de relevés ») : pas de tuile à part
const modes = {sync:'lightning',manual:'pencil-line',demo:'flask'} as const;
const tiles = Object.keys(modes) as (keyof typeof modes)[];
// « Autre » ouvre un champ libre, comme la fenêtre de compte des Réglages
const types = {'Compte courant':'checking',Livret:'savings',PEA:'pea','Assurance Vie':'life_ins',PER:'per',__other__:'other'};
const currencies = {EUR:'EUR (€)',USD:'USD ($)',GBP:'GBP (£)',CHF:'CHF',CAD:'CAD (CA$)',JPY:'JPY (¥)'};

function EntryNotice({mode,bankLoaded,banks,linked,t,connect,map}:Props) {
    if (mode === 'manual') return null;
    const bank = mode === 'sync' && bankLoaded;
    const prefix = bank ? 'wizard_bank' : 'wizard_notice_'+mode;
    return <>
        <div style={{fontWeight:700,fontSize:14,marginBottom:6,color:'var(--accent)'}}>
            <WizardIcon name={mode === 'import' ? 'file-text' : modes[mode as keyof typeof modes]} size={16}/> {t(prefix+'_title')}
        </div>
        <p style={{fontSize:12.5,color:'var(--text-muted)',margin:0,lineHeight:1.5}}>{t(prefix+'_desc')}</p>
        {mode === 'sync' && !bank && <ul style={{margin:'10px 0 0',paddingLeft:0,fontSize:12,color:'var(--text-muted)',lineHeight:1.7}}>
            {['lock-simple','eye','robot'].map((icon,i) => <li key={icon} style={{listStyle:'none',display:'flex',gap:7,alignItems:'baseline'}}>
                <WizardIcon name={icon} size={14}/><span>{t('wizard_notice_sync_b'+(i+1))}</span></li>)}
        </ul>}
        {bank && <>
            <ol style={{listStyle:'none',padding:0,margin:'10px 0 0',fontSize:12.5,lineHeight:1.45}}>
                {[banks.length>0,linked,false].map((done,i) => <li key={i} style={{display:'flex',gap:8,alignItems:'flex-start',margin:'4px 0',color:done ? 'var(--text-main)' : 'var(--text-muted)'}}>
                    {done ? <WizardIcon name="check-circle" size={15}/> : <span aria-hidden="true">○</span>}<span>{t('wizard_bank_step'+(i+1))}</span></li>)}
            </ol>
            {banks.map(b => <div key={b.id} style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,padding:'8px 10px',marginTop:8,background:'var(--bg-card)',border:'1px solid var(--border-color)',borderRadius:10,flexWrap:'wrap'}}>
                <span style={{fontSize:13}}><WizardIcon name="bank" size={14}/> <strong>{b.name}</strong> · {t('wizard_bank_linked_count')}{colon()}{b.count}</span>
                <button className="wizard-btn-secondary" style={{padding:'6px 12px',fontSize:12}} onClick={() => map(b.id)}>{t(b.count ? 'wizard_bank_edit_mapping' : 'wizard_bank_map_btn')}</button>
            </div>)}
            <button className={banks.length ? 'wizard-btn-ghost' : 'wizard-btn-primary'} style={{marginTop:banks.length ? 10 : 12}} onClick={connect}>
                <WizardIcon name={banks.length ? 'plus' : 'link'} size={15}/> {t(banks.length ? 'wizard_bank_add_another' : 'wizard_bank_connect_btn')}
            </button>
        </>}
    </>;
}

export function AccountsStep(props:Props) {
    const {mode,t} = props;
    const name = useRef<HTMLInputElement>(null);
    const [accountName,setAccountName] = useState('');
    const [busy,setBusy] = useState(false);
    const [balance,setBalance] = useState('');
    const [accountType,setAccountType] = useState('Compte courant');
    const [customType,setCustomType] = useState('');
    const [currency,setCurrency] = useState(props.currency in currencies ? props.currency : 'EUR');
    async function add() {
        if (busy) return;
        setBusy(true);
        try {
            const type = accountType === '__other__' ? customType.trim() || t('wizard_type_other') : accountType;
            const saved = await props.add({name:accountName.trim(),type,currency,initial_balance:parseFloat(balance) || 0});
            if (saved) {setAccountName(''); setBalance(''); setCustomType(''); name.current?.focus();}
        } finally {setBusy(false);}
    }
    return <div className="wizard-step-content">
        <h2 className="wizard-step-title"><WizardIcon name="bank" size={22}/> {t('wizard_accounts_title')}</h2>
        <p className="wizard-step-desc">{t('wizard_accounts_desc')}</p>
        <div className="wizard-entry-grid">{tiles.map(key => {
            // Import de relevés choisi dans la fenêtre de connexion : la tuile Synchroniser reste celle sélectionnée
            const active = key === mode || (key === 'sync' && mode === 'import');
            return <div key={key} role="button" tabIndex={0} aria-pressed={active} className={'wizard-entry-tile'+(active ? ' active' : '')}
                style={key === 'sync' ? {position:'relative'} : undefined} onClick={() => props.changeMode(key)}
                onKeyDown={event => {if (event.key === 'Enter' || event.key === ' ') {event.preventDefault(); props.changeMode(key);}}}>
                {key === 'sync' && <span className="wizard-preset-badge" style={{position:'absolute',top:8,right:8}}><WizardIcon name="star" size={12}/> {t('wizard_entry_recommended')}</span>}
                <div className="wizard-entry-icon"><WizardIcon name={modes[key]} size={28}/></div>
                <div className="wizard-entry-title">{t('wizard_entry_'+key)}</div>
                <div className="wizard-entry-desc">{t('wizard_entry_'+key+'_desc')}</div>
            </div>;})}</div>
        <div id="wizManualAccountSection" style={{display:mode === 'manual' ? 'block' : 'none'}}>
            <div className="wizard-account-form"><div className="wizard-form-row">
                <div className="wizard-form-field" style={{flex:2}}>
                    <label htmlFor="wizAccName">{t('wizard_acc_name')}</label>
                    <input ref={name} type="text" value={accountName} onChange={e => setAccountName(e.currentTarget.value)} id="wizAccName" className="wizard-input" placeholder={t('wizard_acc_name_ph')}/>
                </div>
                <div className="wizard-form-field" style={{flex:1}}>
                    <label htmlFor="wizAccType">{t('wizard_acc_type')}</label>
                    <select id="wizAccType" className="wizard-input" value={accountType} onChange={e => setAccountType(e.currentTarget.value)}>
                        {Object.entries(types).map(([value,key]) => <option key={value} value={value}>{t('wizard_type_'+key)}</option>)}
                    </select>
                    {accountType === '__other__' && <input id="wizAccTypeCustom" className="wizard-input" style={{marginTop:6}} value={customType}
                        aria-label={t('wizard_acc_type_custom')} placeholder={t('acc_ph_type')} onChange={e => setCustomType(e.currentTarget.value)}/>}
                </div>
                <div className="wizard-form-field" style={{flex:0.8}}>
                    <label htmlFor="wizAccCurrency">{t('acc_th_currency')}</label>
                    <select id="wizAccCurrency" className="wizard-input" value={currency} onChange={e => setCurrency(e.currentTarget.value)}>
                        {Object.entries(currencies).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                </div>
                <div className="wizard-form-field" style={{flex:1}}>
                    <label htmlFor="wizAccBalance">{t('wizard_acc_balance')}</label>
                    <input type="number" id="wizAccBalance" className="wizard-input" step="0.01" placeholder="0.00" value={balance} onChange={e => setBalance(e.currentTarget.value)}/>
                </div>
            </div><button className="wizard-btn-secondary" disabled={busy} onClick={add}>+ {t('wizard_btn_add_account')}</button></div>
            <div id="wizAccountsList" className="wizard-accounts-list">
                {!props.accounts.length && <p className="wizard-empty-hint">{t('wizard_no_accounts')}</p>}
                {props.accounts.map(account => <div className="wizard-account-card" key={account.id}>
                    <button className={'wizard-star-btn'+(account.id === props.main ? ' active' : '')} title={t('acc_set_main')} aria-pressed={account.id === props.main} onClick={() => props.chooseMain(account.id)}><WizardIcon name="star" size={16}/></button>
                    <div className="wizard-account-info"><strong>{account.name}</strong><span className="wizard-account-type">{account.type} <small style={{opacity:0.8}}>({account.currency || props.currency})</small></span></div>
                    <div className="wizard-account-balance">{props.money(account.initial_balance,account.currency || props.currency)}</div>
                    <button className="wizard-btn-remove" aria-label={t('btn_delete')+' '+account.name} onClick={() => props.remove(account.id)}>✕</button>
                </div>)}
            </div>
        </div>
        <div id="wizAlternativeEntryNotice" style={{display:mode === 'manual' ? 'none' : 'block',background:'var(--bg-base)',border:'1px solid var(--border-color)',borderRadius:8,padding:18,margin:'16px 0',textAlign:'left'}}><EntryNotice {...props}/></div>
        <div className="wizard-nav">
            <button className="wizard-btn-ghost wizard-btn-back" data-wizard-back onClick={props.back}><LineIcon name="caret-left"/> {t('wizard_btn_back')}</button>
            <button className="wizard-btn-primary" onClick={props.next}>{t('wizard_btn_next')} →</button>
        </div>
    </div>;
}
