import {LineIcon} from '../layout/LineIcon';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import {accountColors, accountGroup} from './accountFigures';
import { colon } from '../locale/punctuation';
export {accountColors, accountGroup} from './accountFigures';

interface Values {
    id?: number; name: string; type: string; color: string; currency: string;
    initial_balance: number | ''; current_balance?: number;
    interest_rate?: number; monthly_payment?: number; borrowed_amount?: number; loan_insurance?: number;
}

export interface AccountDialogProps {
    mode: 'edit' | 'interest';
    account: Values;
    suggestedAmount?: number;
    t: (key: string) => string;
    money: (value: number, currency: string) => string;
    close: () => void;
    save: (form:FormData) => Promise<void>;
    realign?: (target:string) => number|null;
}
function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
    return <div><label htmlFor={id}>{label}</label>{children}</div>;
}
const typeLabels: Record<string, string> = { 'Compte courant': 'checking', Livret: 'savings', PEA: 'pea',
    'Assurance Vie': 'life_ins', PER: 'per', 'Prêt / Emprunt': 'loan', __other__: 'other' };
const loanFields = [
    ['accEditMonthly', 'acc_monthly_payment', 'monthly_payment'],
    ['accEditBorrowed', 'acc_borrowed_amount', 'borrowed_amount'],
    ['accEditInsurance', 'acc_loan_insurance', 'loan_insurance'],
] as const;

export function AccountDialog({ mode, account: a, suggestedAmount = 0, t, money, close, save, realign }: AccountDialogProps) {
    const [type, setType] = useState(a.type in typeLabels ? a.type : '__other__');
    const [custom, setCustom] = useState(type === '__other__' ? a.type : '');
    const [color, setColor] = useState(a.color);
    const [busy, setBusy] = useState(false);
    const name = useRef<HTMLInputElement>(null);
    const target = useRef<HTMLInputElement>(null);
    const [initial,setInitial] = useState(String(a.initial_balance));
    const [highlight,setHighlight] = useState(false);
    const highlightTimer = useRef<number>(undefined);
    useEffect(() => () => window.clearTimeout(highlightTimer.current),[]);
    function alignBalance() {
        const result = realign?.(target.current?.value ?? '');
        if (result == null) {
            target.current?.focus();
            return;
        }
        setInitial(String(result));
        setHighlight(true);
        window.clearTimeout(highlightTimer.current);
        highlightTimer.current = window.setTimeout(() => setHighlight(false),1500);
    }
    const newAccount = a.id === undefined;
    const interest = mode === 'interest';
    const group = accountGroup(type === '__other__' ? custom : type);
    const currency = a.currency || 'EUR';
    const balance = a.current_balance ?? Number(a.initial_balance);
    const year = new Date().getFullYear();
    const title = t(interest ? 'acc_modal_interest_title' : newAccount ? 'acc_new_account' : 'acc_edit_title');
    useEffect(() => { if (newAccount) name.current?.focus(); }, [newAccount]);

    useEffect(() => {
        function escape(event: KeyboardEvent) { if (event.key === 'Escape' && !busy) close(); }
        document.addEventListener('keydown', escape);
        return () => document.removeEventListener('keydown', escape);
    }, [busy, close]);

    return createPortal(<div id={interest ? 'accInterestModal' : 'accEditModal'} className="modal-overlay account-dialog"
        onClick={event => { if (!busy && event.target === event.currentTarget) close(); }}>
        <form className="modal" role="dialog" aria-modal="true" aria-labelledby="accEditTitle" noValidate onSubmit={async e => {
            e.preventDefault();
            if (busy) return;
            setBusy(true);
            try { await save(new FormData(e.currentTarget)); } finally { setBusy(false); }
        }}>
            <div className="modal-header"><div className="modal-header-icon-badge badge-accent"><LineIcon name={interest ? 'coins' : 'credit-card'}/></div>
                <div className="modal-header-info"><h3 className="modal-header-title" id="accEditTitle">{title}</h3>
                    {!newAccount && <div className="modal-header-desc">{a.name} ({currency})</div>}</div>
                <button type="button" disabled={busy} className="modal-close-btn" onClick={close} aria-label={t('btn_close')}>✕</button></div>
            <div className="account-dialog-fields">{interest ? <>
                <p>{t('acc_modal_interest_desc')}</p>
                <Field id="accInterestAccount" label={t('acc_interest_modal_account')}><input id="accInterestAccount" name="accInterestAccount" className="inline-input" value={a.name + ' (' + currency + ')'} disabled /></Field>
                <Field id="accInterestAmount" label={t('acc_interest_modal_amount')}><input id="accInterestAmount" name="accInterestAmount" className="inline-input" type="number" step="0.01" defaultValue={suggestedAmount.toFixed(2)} /></Field>
                <Field id="accInterestDate" label={t('acc_interest_modal_date')}><input id="accInterestDate" name="accInterestDate" className="inline-input" type="date" defaultValue={year + '-12-31'} /></Field>
                <Field id="accInterestDesc" label={t('acc_interest_modal_desc_label')}><input id="accInterestDesc" name="accInterestDesc" className="inline-input" defaultValue={t('acc_interest_default_desc').replace('{year}', String(year))} /></Field>
            </> : <>
                <Field id="accEditName" label={t('acc_th_name')}><input ref={name} id="accEditName" name="accEditName" className="inline-input" defaultValue={a.name} placeholder={t('acc_ph_name')} /></Field>
                <Field id="accEditType" label={t('acc_th_type')}><select id="accEditType" name="accEditType" className="inline-input" value={type} onChange={e => { setType(e.target.value); if (e.target.value !== '__other__') setCustom(''); }}>
                    {Object.entries(typeLabels).map(([key, label]) => <option key={key} value={key}>{t('wizard_type_' + label)}</option>)}</select>
                    <input id="accEditTypeCustom" name="accEditTypeCustom" className="inline-input" hidden={type !== '__other__'} value={custom} onChange={e => setCustom(e.target.value)} placeholder={t('acc_ph_type')} /></Field>
                <div className="account-dialog-grid"><Field id="accEditCurrency" label={t('acc_th_currency')}><select id="accEditCurrency" name="accEditCurrency" className="inline-input" defaultValue={currency}>
                    {['EUR', 'USD', 'GBP', 'CHF', 'CAD', 'JPY'].map(c => <option key={c}>{c}</option>)}</select></Field>
                    <Field id="accEditBalance" label={t('acc_th_initial_balance')}><input id="accEditBalance" name="accEditBalance" className="inline-input" type="number" step="0.01" value={initial} onChange={e => setInitial(e.currentTarget.value)} style={{borderColor:highlight ? 'var(--accent)' : undefined}} placeholder="0,00" /></Field></div>
                {!newAccount && <section className="account-realign"><strong>{t('acc_realign_title')}</strong>
                    <span>{t('acc_current_balance_lbl')}{colon()}<b className="privacy-blur">{money(balance, currency)}</b></span>
                    <p>{t('acc_realign_hint').split('{flow}').map((part, i) => <span key={i}>{i > 0 && <span className="privacy-blur">{money(balance - Number(a.initial_balance), currency)}</span>}{part}</span>)}</p>
                    <div className="account-dialog-grid"><input ref={target} id="accEditTargetBal" name="accEditTargetBal" className="inline-input" type="number" step="0.01" placeholder={t('acc_realign_ph')} aria-label={t('acc_realign_ph')} />
                        <button type="button" className="btn btn-secondary" onClick={alignBalance}>{t('acc_realign_btn')}</button></div></section>}
                <section id="accEditFinancialBox" hidden={group === 'checking'}><strong>{t(group === 'loans' ? 'acc_section_loan_params' : 'acc_section_savings_rate')}</strong>
                    <div className={group === 'loans' ? 'account-dialog-grid' : ''}><Field id="accEditRate" label={t('acc_interest_rate')}><input id="accEditRate" name="accEditRate" className="inline-input" type="number" step="0.01" defaultValue={a.interest_rate ?? ''} /></Field>
                        {loanFields.map(([id, label, key]) => <div key={key} hidden={group !== 'loans'}><Field id={id} label={t(label)}>
                            <input id={id} name={id} type="number" className="inline-input" step="0.01" defaultValue={a[key] ?? ''} /></Field></div>)}</div></section>
                <div><label>{t('acc_th_color')}</label><div id="accEditColorPicker" className="acc-color-picker">
                    {accountColors.map(c => <button type="button" key={c} className={'acc-color-dot' + (c === color ? ' selected' : '')} style={{ background: c }} title={c} aria-pressed={c === color} onClick={() => setColor(c)} />)}
                </div><input type="hidden" id="accEditColor" name="accEditColor" value={color} /></div>
            </>}</div>
            <div className="modal-footer-pinned"><button type="button" className="btn btn-secondary" disabled={busy} onClick={close}>{t('btn_cancel')}</button>
                <button className="btn btn-primary" disabled={busy}>{t(interest ? 'acc_interest_modal_submit' : newAccount ? 'btn_add_account' : 'btn_save_changes')}</button></div>
        </form>
    </div>, document.body);
}
