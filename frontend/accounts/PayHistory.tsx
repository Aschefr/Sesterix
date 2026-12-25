import {LineIcon} from '../layout/LineIcon';
import {useEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties} from 'react';

export interface PayHistoryEntry {
    id?: number;
    date: string;
    logical_period: string;
    description: string;
    amount: number | null;
    is_override?: boolean;
    is_placeholder?: boolean;
}

interface ConfirmProps extends ButtonHTMLAttributes<HTMLButtonElement> {
    timeout: number;
    prompt: string;
    confirmStyle: CSSProperties;
    confirm(): Promise<void> | void;
}

export function PayConfirmButton({timeout, prompt, confirmStyle, confirm, style, children, ...button}: ConfirmProps) {
    const [armed, setArmed] = useState(false);
    const pending = useRef(false);
    const timer = useRef<number | undefined>(undefined);
    useEffect(() => () => window.clearTimeout(timer.current), []);
    return <button {...button} style={armed ? {...style, ...confirmStyle} : style} onClick={async event => {
        event.stopPropagation();
        if (pending.current) return;
        if (!armed) {
            setArmed(true);
            timer.current = window.setTimeout(() => setArmed(false), timeout);
            return;
        }
        window.clearTimeout(timer.current);
        setArmed(false);
        pending.current = true;
        try { await confirm(); } finally { pending.current = false; }
    }}>{armed ? prompt : children}</button>;
}

interface Props {
    rows: PayHistoryEntry[];
    lang: string;
    t(key: string): string;
    date(value: string): string;
    money(amount: number): string;
    define(period: string): void;
    restore(clearValidation: boolean): void;
    reject(id: number): void | Promise<void>;
}

const cell = {padding: 8};
const centered = {...cell, textAlign: 'center'} as const;
const amount = {...cell, textAlign: 'right', fontWeight: 'bold'} as const;
const muted = {...cell, color: 'var(--text-muted)'};

export function PayHistory({rows, lang, t, date, money, define, restore, reject}: Props) {
    if (!rows.length) return <tr><td colSpan={4} style={{textAlign:'center', padding:15, color:'var(--text-muted)'}}>{t('msg_no_history')}</td></tr>;
    return <>{rows.map(tx => {
        let cells;
        if (tx.is_placeholder) {
            const [year, month] = tx.logical_period.split('-').map(Number);
            const label = new Date(year, month - 1, 1).toLocaleDateString(lang, {month:'long', year:'numeric'});
            cells = <>
                <td style={{...muted, fontWeight:500}}>{label.charAt(0).toUpperCase() + label.slice(1)}</td>
                <td style={{...muted, fontStyle:'italic'}}>{t('msg_no_salary_detected')}</td>
                <td style={{...amount, color:'var(--text-muted)'}}>-</td>
                <td style={centered}><button title={t('btn_define_salary')} onClick={() => define(tx.logical_period)}
                    style={{cursor:'pointer', background:'var(--accent-button, var(--accent))', border:'none', color:'white', borderRadius:4, padding:'3px 8px', fontWeight:'bold', fontSize:11}}><LineIcon name="plus"/> {t('btn_define_salary')}</button></td>
            </>;
        } else if (tx.is_override) {
            cells = <>
                <td style={cell}>{date(tx.date)}{' '}<span style={{display:'inline-block', background:'linear-gradient(135deg, #f59e0b, #d97706)', color:'#fff', fontSize:10, fontWeight:700, padding:'2px 6px', borderRadius:4, verticalAlign:'middle', marginLeft:4}}><LineIcon name="wrench"/> {t('pay_history_override_label')}</span></td>
                <td style={{...muted, fontStyle:'italic'}}><button onClick={() => restore(tx.amount === 0 && tx.description === 'Période forcée')}
                    style={{cursor:'pointer', fontSize:11, background:'none', border:'1px solid var(--border-color)', color:'var(--text-main)', borderRadius:4, padding:'3px 6px'}}><LineIcon name="arrows-clockwise"/> {t('btn_restore_default')}</button></td>
                <td style={{...amount, color:'var(--warning)'}}><span className="privacy-blur">{money(tx.amount ?? 0)}</span></td><td style={centered}>-</td>
            </>;
        } else {
            cells = <>
                <td style={cell}>{date(tx.date)}</td><td style={cell}><strong>{tx.description}</strong></td>
                <td style={{...amount, color:'var(--color-income)'}}><span className="privacy-blur">{money(tx.amount ?? 0)}</span></td>
                <td style={{...centered, whiteSpace:'nowrap'}}><PayConfirmButton className="btn-reject-pay" data-txid={tx.id}
                    title={t('btn_reject_salary')} timeout={3000} prompt={t('btn_confirm')} confirm={() => tx.id != null && tx.id > 0 ? reject(tx.id) : undefined}
                    style={{cursor:'pointer', background:'none', border:'1px solid var(--border-color)', color:'var(--color-expense)', borderRadius:4, padding:'3px 8px', fontWeight:'bold', transition:'all 0.2s'}}
                    confirmStyle={{color:'#fff', background:'var(--color-expense)', borderColor:'var(--color-expense)', fontSize:10, padding:'3px 6px'}}><LineIcon name="x"/></PayConfirmButton></td>
            </>;
        }
        return <tr key={tx.logical_period} style={{borderBottom:'1px solid var(--border-color)'}}>{cells}</tr>;
    })}</>;
}
