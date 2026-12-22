import {BankPendingControls} from '../banking/PendingControls';
import {accountTotals, loanPaymentParts} from './accountFigures';
import {AutoSyncSchedule} from '../banking/AutoSyncSchedule';
import { Fragment, useCallback, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { AccountMenu, type AccountMenuActions } from './AccountMenu';
import { AccountDialog, type AccountDialogProps } from './AccountDialog';
import { ConnectionList, SyncButton, type ConnectionsProps } from '../banking/BankSyncScreen';
import {LineIcon} from '../layout/LineIcon';
import {SplitAmount} from '../overview/GaugeCards';

import { colon } from '../locale/punctuation';
export interface AccountItem {
    id: number; name: string; type: string; color?: string; is_closed: boolean;
    initial_balance: number; currency?: string; interest_rate?: number; monthly_payment?: number;
    balance: number; group: 'checking' | 'savings' | 'loans'; estimatedInterest: number;
    source: 'online' | 'file' | 'manual'; sourceText: string;
}
export interface AccountsProps {
    connections?: ConnectionsProps;
    accountActions: AccountMenuActions;
    dialog?: AccountDialogProps;
    accounts: AccountItem[];
    mainId: number | null;
    base: string;
    hasConnections: boolean;
    showLinkButton?: boolean;
    t: (key: string) => string;
    money: (v: number, currency: string) => string;
    rate: (v: number) => string;
    add: () => void;
    sync: () => void;
    importFile: (id?: number) => void;
    link: () => void;
    transactions: (id: number) => void;
    edit: (id: number) => void;
}

export function AccountIcon({ name, size = 15 }: { name: string; size?: number }) {
    return <svg className="acc-ic" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><use href={'/static/img/account-icons.svg#' + name} /></svg>;
}

const groups = [
    ['checking', 'acc_section_checking', 'acc_total_available'],
    ['savings', 'acc_section_savings', 'acc_total_saved'],
    ['loans', 'acc_section_loans', 'acc_total_crd'],
] as const;

function AccountRow({ account: a, screen, expanded, toggle }: { account: AccountItem; screen: AccountsProps; expanded: boolean; toggle: (trigger: HTMLButtonElement) => void }) {
    const { t, money, rate } = screen;
    const currency = a.currency || 'EUR';
    const parts: ReactNode[] = [a.type];
    if (currency !== screen.base) parts.push(currency);
    if (a.group === 'savings' && a.interest_rate && a.interest_rate > 0) {
        parts.push(rate(a.interest_rate), <>{t('acc_estimated_interest')}{colon()}<b className="acc-pos privacy-blur">+{money(a.estimatedInterest, currency)}</b></>);
    }
    if (a.group === 'loans') {
        const payment = a.monthly_payment || 0;
        const annualRate = a.interest_rate || 0;
        if (annualRate > 0) parts.push(rate(annualRate));
        if (payment > 0) {
            const {interest, capital} = loanPaymentParts(a.balance, annualRate, payment);
            parts.push(<>{t('acc_monthly_payment_label')} <b className="privacy-blur">{money(payment, currency)}</b> <span className="acc-nowrap">(<span className="privacy-blur">{t('acc_capital_label')} {money(capital, currency)}</span> · <span className="privacy-blur">{t('acc_interest_label')} {money(interest, currency)}</span>)</span></>);
        }
    }
    const online = a.source === 'online';
    const actions = [
        { icon: online ? 'zap' : 'download', label: online ? 'acc_btn_sync_tooltip' : 'acc_btn_import_tooltip', click: () => online ? screen.sync() : screen.importFile(a.id) },
        { icon: 'list', label: 'acc_view_history', click: () => screen.transactions(a.id) },
        { icon: 'pencil', label: 'tooltip_edit', click: () => screen.edit(a.id) },
    ];
    return <tr className={'acc-row' + (a.is_closed ? ' is-closed' : '')} style={{ '--acc-color': a.color || '#3366ff' } as CSSProperties}>
        <td className="acc-col-name"><div className="sx-acc-cell"><span className="sx-acc-av" aria-hidden="true">{(a.name || '?').slice(0, 1).toUpperCase()}</span><div className="sx-acc-text"><div className="acc-name-line"><span className="acc-name">{a.name}</span>
            {a.id === screen.mainId && <span className="acc-main-mark" title={t('acc_main_account')} aria-label={t('acc_main_account')}><AccountIcon name="star" size={12} /></span>}
            {a.is_closed && <span className="acc-closed-badge">{t('badge_closed')}</span>}</div>
            <div className="acc-sub">{parts.map((part, i) => <Fragment key={i}>{i > 0 && ' · '}{part}</Fragment>)}<span className="acc-src-inline"> · {a.sourceText}</span></div>
        </div></div></td>
        <td className="acc-col-src"><span className={'acc-src acc-src-' + a.source} title={a.sourceText}><AccountIcon name={online ? 'link' : a.source === 'file' ? 'file' : 'hand'} size={13} /><span>{a.sourceText}</span></span></td>
        <td className="acc-col-num acc-init"><span className="privacy-blur">{money(a.initial_balance, currency)}</span></td>
        <td className={'acc-col-num acc-cur' + (a.balance < 0 ? ' acc-neg' : '')}><span className="privacy-blur">{money(a.balance, currency)}</span></td>
        <td className="acc-col-act"><div className="acc-act-wrap">{actions.map(item =>
            <button key={item.icon} type="button" className="acc-ib acc-desk" title={t(item.label)} aria-label={t(item.label)} onClick={item.click}><AccountIcon name={item.icon} /></button>)}
            <button type="button" className={'acc-ib acc-more-btn' + (expanded ? ' is-open' : '')} aria-haspopup="menu" aria-expanded={expanded} title={t('acc_more_actions')} aria-label={t('acc_more_actions')} onClick={e => toggle(e.currentTarget)}><AccountIcon name="dots" size={16} /></button>
        </div></td>
    </tr>;
}

// Total des comptes courants et d'épargne, avec leur part respective (une seule devise seulement)
function AccountsTotal({accounts, base, t, money}: Pick<AccountsProps, 'accounts' | 'base' | 't' | 'money'>) {
    const sum = (group: AccountItem['group']) => accountTotals(accounts.filter(a => a.group === group), base);
    const available = sum('checking'), saved = sum('savings');
    if (!accounts.length || available.length > 1 || saved.length > 1 || available[0].currency !== base || saved[0].currency !== base) return null;
    const a = available[0].total, s = saved[0].total, total = Math.round((a + s) * 100) / 100;
    const split = a >= 0 && s >= 0 && total > 0;
    return <section className="sx-acc-total" aria-label={t('sx_acc_total')}>
        <span className="sx-acc-total-label">{t('sx_acc_total')}</span>
        <div className="sx-acc-total-amount privacy-blur"><SplitAmount text={money(total, base)} /></div>
        {split && <div className="sx-acc-split" aria-hidden="true">
            <span className="sx-acc-split-a" style={{flexGrow: a}} /><span className="sx-acc-split-s" style={{flexGrow: s}} /></div>}
        <div className="sx-acc-legend">
            <span><i className="sx-acc-key-a" />{t('sx_acc_available')} <b className="privacy-blur">{money(a, base)}</b></span>
            <span><i className="sx-acc-key-s" />{t('sx_acc_savings')} <b className="privacy-blur">{money(s, base)}</b></span>
        </div>
    </section>;
}

export function AccountsScreen(p: AccountsProps) {
    const { t } = p;
    const [menu, setMenu] = useState<{id:number; trigger:HTMLButtonElement} | null>(null);
    const menuAccount = p.accounts.find(a => a.id === menu?.id);
    const close = useCallback((restoreFocus = false) => {
        setMenu(null);
        if (restoreFocus) menu?.trigger.focus({preventScroll:true});
    }, [menu]);
    useEffect(() => {
        if (menu && (!menuAccount || p.dialog)) close();
    }, [menu, menuAccount, p.dialog, close]);
    return <>
        <div className="view-header-bar acc-head"><div className="view-header-title-group"><h2 className="view-header-title"><LineIcon name="bank" size={20} className="view-title-ico" /> <span>{t('acc_header_title')}</span></h2>
            <button className="btn btn-primary acc-new-icon-btn" title={t('acc_new_account')} aria-label={t('acc_new_account')} onClick={p.add}><AccountIcon name="plus" size={18} /></button></div>
            <div className="acc-head-actions">
                <SyncButton t={t} visible={p.hasConnections} run={p.sync} />
                <button className="btn btn-secondary acc-head-btn acc-import-btn" title={t('btn_import_statement')} onClick={() => p.importFile()}><AccountIcon name="download" /><span>{t('btn_import_statement')}</span></button>
                <button className="btn btn-primary acc-head-btn acc-new-btn" onClick={p.add}><AccountIcon name="plus" /><span className="sx-long">{t('acc_new_account')}</span><span className="sx-short">{t('sx_add_account')}</span></button>
            </div></div>
        <AccountsTotal accounts={p.accounts} base={p.base} t={t} money={p.money} />
        <div className="acc-sync-zone"><div className="acc-sync-row"><span id="bankSyncVaultPill" className="bank-sync-vault-wrapper" /><AutoSyncSchedule t={t}/></div><BankPendingControls t={t} compact/></div>
        <div className="accounts-table-card acc-list-card"><table className="acc-t"><thead><tr>
            {['name', 'feed', 'initial_balance', 'current_balance', 'actions'].map((key, i) => <th key={key} className={'acc-col-' + ['name','src','num','num','act'][i]}><span className={i === 4 ? 'acc-sr' : undefined}>{t('acc_th_' + key)}</span></th>)}
        </tr></thead><tbody id="accountsBody">
            {!p.accounts.length && <tr className="acc-empty-tr"><td colSpan={5}><div className="acc-empty"><span>{t('no_accounts')}</span>
                <button className="btn btn-primary acc-head-btn" onClick={p.add}><AccountIcon name="plus" /><span>{t('acc_new_account')}</span></button></div></td></tr>}
            {groups.map(([group, title, label]) => {
                const rows = p.accounts.filter(a => a.group === group);
                if (!rows.length) return null;
                const totals = accountTotals(rows, p.base);
                return <Fragment key={group}><tr className="acc-group-tr"><td colSpan={5}><div className="acc-group-row">
                    <span className="acc-group-title">{t(title)} <span className="acc-group-count">{rows.length}</span></span>
                    <span className="acc-group-total"><span className="acc-group-label">{t(label)}</span> {totals.map(({currency:c,total},i) => {
                        return <Fragment key={c}>{i > 0 && <span className="acc-dot-sep">·</span>}<b className={'privacy-blur' + (total < 0 ? ' acc-neg' : '')}>{p.money(total,c)}</b></Fragment>;
                    })}</span></div></td></tr>{rows.map(a => <AccountRow key={a.id} account={a} screen={p} expanded={menu?.id === a.id}
                        toggle={trigger => menu?.id === a.id ? close(true) : setMenu({id:a.id, trigger})} />)}</Fragment>;
            })}
        </tbody></table></div>
        <div className="acc-conn-head"><h3 className="acc-sect-title">{t('acc_section_connections')}</h3>
            <button id="accLinkBankBtn" className="btn btn-secondary acc-head-btn" style={{ display: (p.showLinkButton ?? p.hasConnections) ? 'inline-flex' : 'none' }} onClick={p.link}><AccountIcon name="plus" size={14} /><span>{t('bank_link_add_btn')}</span></button></div>
        <div id="bankConnectionsList">{p.connections && <ConnectionList {...p.connections} />}</div>
        {menu && menuAccount && !p.dialog && <AccountMenu a={menuAccount} screen={p} trigger={menu.trigger} close={close} />}
        {p.dialog && <AccountDialog key={p.dialog.mode + '-' + (p.dialog.account.id ?? 'new')} {...p.dialog} />}
    </>;
}
