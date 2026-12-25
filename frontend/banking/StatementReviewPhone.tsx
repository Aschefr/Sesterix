import {PrivateText} from '../common/privateText';
import {useEffect, useState} from 'react';
import {LineIcon} from '../layout/LineIcon';
import type {BankActions} from './BankDialogFrame';
import type {StatementReviewState} from './statementReviewState';
import type {ReviewBalance} from './ReviewSummary';
import {ReviewSheet} from './ReviewSheet';
import {byDay, dayTitle, filterVisible, phoneStatus, reviewFilters, signedAmount} from './reviewPhone';
import {formatCurrency} from '../common/format';

import { percentSign } from '../locale/punctuation';
/** Revue du relevé sur téléphone : une page plein écran, rangée comme le Journal. */
export function StatementReviewPhone({view, bank, aiEnabled}:{view:StatementReviewState; bank:BankActions; aiEnabled:boolean}) {
    const t=(key:string)=>window.i18n.t(key);
    const tp=(key:string, params:Record<string,string|number>)=>window.i18n.tp(key, params);
    const [sheetId, setSheetId]=useState<string|null>(null);
    const [menu, setMenu]=useState(false);
    const rows=view.table?.rows ?? [];
    const props=view.table?.props;
    const sheetTx=sheetId ? rows.find(tx => tx.csv_id===sheetId) : undefined;
    useEffect(() => { if (sheetId && !sheetTx) setSheetId(null); }, [sheetId, sheetTx]);
    useEffect(() => {
        if (!menu) return;
        const escape=(event:KeyboardEvent) => { if (event.key==='Escape') { event.stopPropagation(); setMenu(false); } };
        document.addEventListener('keydown', escape, true);
        return () => document.removeEventListener('keydown', escape, true);
    }, [menu]);
    const pending=!view.statement;
    const lang=window.i18n?.currentLang || 'fr';
    const money=(amount:number)=>formatCurrency(amount);
    const missing=pending ? rows.filter(tx => !tx.category && !tx.is_reconciled && !tx._excluded && !tx.is_dismissed && !tx.is_auto_dismissed).length : 0;
    const tabs=view.tabs?.tabs ?? [];
    const metrics=view.summary?.metrics ?? [];
    return <div className="sxr">
        <div className="sxr-top">
            <button type="button" className="sxr-icon-btn" aria-label={t('btn_close')} onClick={() => bank.closeReviewModal()}><LineIcon name="x"/></button>
            <span className="sxr-grow"/>
            <div className="sxr-menu-wrap">
                <button type="button" className="sxr-icon-btn" aria-label={t('review_phone_menu')} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(open => !open)}><LineIcon name="dots-three"/></button>
                {menu && <><div className="sxr-menu-scrim" onClick={() => setMenu(false)}/>
                    <div className="sxr-menu" role="menu">
                        {pending && <button type="button" role="menuitem" onClick={() => { setMenu(false); bank.toggleCheckAll(view.master!=='all'); }}>
                            <LineIcon name="check"/>{t(view.master==='all' ? 'review_phone_select_none' : 'review_phone_select_all')}</button>}
                        <button type="button" role="menuitem" onClick={() => { setMenu(false); bank.toggleReviewScores(); }}>
                            <LineIcon name="target"/>{t(view.scores ? 'review_phone_scores_hide' : 'review_phone_scores_show')}</button>
                        {pending && <button type="button" role="menuitem" className="is-danger" onClick={() => { setMenu(false); bank.purgePendingAndClose(); }}>
                            <LineIcon name="trash"/>{t('bank_sync_purge_btn')}</button>}
                    </div></>}
            </div>
        </div>
        <div className="sxr-scroll">
            <h2 id="reviewModalTitle" className="sxr-title">{t(view.csv ? 'import_review_title' : 'review_phone_title')}</h2>
            {view.statement && view.date && <p className="sxr-sub">{tp('review_phone_synced',{date:view.date})}</p>}
            {!view.csv && <div className="sxr-seg" role="group">
                <button type="button" aria-pressed={pending} onClick={() => bank.switchReviewMode('pending')}>{t('review_phone_mode_pending')} <span className="num">{view.pendingCount}</span></button>
                <button type="button" aria-pressed={view.statement} onClick={() => bank.switchReviewMode('statement')}>{t('review_phone_mode_statement')} <span className="num">{view.statementCount}</span></button>
            </div>}
            {view.csv && <div className="sxr-group sxr-csv">
                <label className="sxr-f"><span className="sxr-lab">{t('label_link_account')}</span>
                    <select className="sxr-val sxr-input" value={view.accountId} onChange={event => void bank.onCsvAccountChanged(event.currentTarget.value)}>
                        <option value="">{t('opt_no_account')}</option>{view.accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
                    </select></label>
                {view.warnings.map(warning => <p key={warning} className="sxr-why is-warn"><LineIcon name="warning"/><span>{warning}</span></p>)}
            </div>}
            {tabs.length>0 && <div className="sxr-accs">{tabs.map((tab, i) =>
                <button key={i} type="button" className={'sxr-acc'+(tab.suspicious ? ' is-alert' : '')} aria-pressed={view.tabs!.active===i} onClick={() => view.tabs!.select(i)}>
                    {tab.suspicious ? <LineIcon name="shield-check"/> : tab.unassigned ? <LineIcon name="warning"/> : <i style={{background:tab.color || 'var(--text-muted)'}}/>}
                    {tab.name}{pending && tab.pending>0 && <span className="num">{tab.pending}</span>}
                </button>)}</div>}
            {view.suspicious && <div className="sxr-alert" role="alert">
                <LineIcon name="shield-check"/>
                <div className="sxr-grow"><strong>{t('bank_sync_guard_suspicious_title')}</strong><p>{view.suspicious}</p>
                    <div className="sxr-alert-btns"><button type="button" className="sxr-soft" onClick={() => bank.retryAccountSync()}>{t('bank_sync_guard_retry')}</button>
                        <button type="button" className="sxr-plain" onClick={() => bank.dismissSuspiciousAlert()}>{t('bank_sync_guard_dismiss')}</button></div></div>
            </div>}
            {view.summary?.balance && <Balance balance={view.summary.balance} money={money} t={t} tp={tp}/>}
            {pending && aiEnabled && (view.aiBanner
                ? <div className={'sxr-hint'+(view.aiBanner.complete ? ' is-done' : '')}><LineIcon name={view.aiBanner.complete ? 'sparkle' : 'brain'}/><span className="sxr-grow">{view.aiBanner.text}</span>
                    {!view.aiBanner.complete && <span className="sxr-spin" aria-hidden="true"/>}</div>
                : missing>0 && <button type="button" className="sxr-hint" disabled={view.aiBusy} onClick={() => bank.categorizeAllNewAI()}>
                    <LineIcon name={view.aiBusy ? 'hourglass' : 'sparkle'}/><span className="sxr-grow">{tp('review_phone_ai_missing',{count:missing})}</span>
                    <span className="sxr-go">{t(view.aiBusy ? 'smart_review_ai_btn_running' : 'review_phone_ai_go')}</span></button>)}
            <div className="sxr-filters">{reviewFilters.map(([, key, label, , mode]) => {
                if (!filterVisible(key, mode, view.statement, view.csv, view.filterCounts)) return null;
                const count=view.filterCounts[key];
                return <button key={key} type="button" aria-pressed={view.filter===key} onClick={() => bank.setReviewFilter(key)}>
                    {t(label)}{count!==undefined && <span className="num">{count}</span>}</button>;
            })}</div>
            {view.table?.empty && <p className="sxr-empty">{view.table.empty.text}</p>}
            {props && byDay(rows).map(day => <section key={day.date}>
                <div className="sxr-day"><span>{dayTitle(day.date, lang)}</span><span className="num">{day.total<0 ? '−' : '+'}{money(Math.abs(day.total))}</span></div>
                <div className="sxr-group">{day.rows.map(tx => {
                    const {debit, amount}=signedAmount(tx);
                    const status=phoneStatus(tx, view.statement, props.labels);
                    const off=tx._excluded || tx.is_dismissed || tx.is_auto_dismissed;
                    const pick=pending && !tx.is_reconciled && !tx.category;
                    const detail=tx.is_reconciled && tx.db_description && pending
                        ? <><LineIcon name="link"/>{tx.db_description}</>
                        : pick ? <><LineIcon name="tag"/>{t('review_phone_pick_category')}</> : tx.category || '—';
                    return <div key={tx.csv_id} className={'sxr-op'+(off ? ' is-off' : '')}>
                        {pending && <button type="button" className="sxr-sel" role="checkbox" aria-checked={!tx._excluded} aria-label={t('review_phone_include')}
                            onClick={() => props.actions.toggleTxCheck(props.index, tx.csv_id, !!tx._excluded)}>{!tx._excluded && <LineIcon name="check-plain"/>}</button>}
                        <button type="button" className="sxr-op-main" onClick={() => setSheetId(tx.csv_id)}>
                            <span className="sxr-mid"><span className="sxr-n"><PrivateText text={tx.description || tx.raw_description}/></span>
                                <span className={'sxr-c'+(pick ? ' is-pick' : '')}>{detail}{view.scores && tx.is_reconciled && (tx.match_score ?? 0)>0 && <> · <span className="num">{tx.match_score}{percentSign()}</span></>}</span></span>
                            <span className="sxr-right"><span className={'sxr-amt num'+(debit ? '' : ' is-in')}>{debit ? '−' : '+'}{money(amount)}</span>
                                <span className={'sxr-st is-'+status.tone}>{status.icon && <LineIcon name={status.icon}/>}{status.label}</span></span>
                        </button>
                    </div>;
                })}</div>
            </section>)}
        </div>
        {pending && <div className="sxr-dock">
            <div className="sxr-grow"><div className="sxr-dock-t1">{metrics.slice(0, 2).map(metric => metric.label).join(' · ')}</div>
                {view.summary?.balance?.kind==='synced' && <div className="sxr-dock-t2 is-ok">{t('review_phone_balance_ok')}</div>}</div>
            <button type="button" className="sxr-primary" onClick={() => bank.commitSync()}>{t(view.csv ? 'btn_validate_save' : 'review_phone_save')}</button>
        </div>}
        {sheetTx && props && <ReviewSheet tx={sheetTx} props={props} close={() => setSheetId(null)}/>}
    </div>;
}

function Balance({balance:b, money, t, tp}:{balance:ReviewBalance; money(amount:number):string; t(key:string):string; tp(key:string, params:Record<string,string|number>):string}) {
    const ok=b.kind==='synced' || b.kind==='resolved';
    let title=b.text, detail='';
    if (b.kind==='file' && b.bank!==undefined) { title=t('review_phone_balance_file'); detail=money(b.bank); }
    else if (b.kind==='synced' && b.bank!==undefined) { title=t('review_phone_balance_ok'); detail=tp('review_phone_balance_ok_detail',{amount:money(b.bank)}); }
    else if (b.delta!==undefined && b.bank!==undefined && b.local!==undefined) {
        title=tp('review_phone_balance_gap',{amount:(b.delta>0 ? '+' : '')+money(b.delta)});
        detail=b.note || tp('review_phone_balance_gap_detail',{bank:money(b.bank), local:money(b.local)});
    }
    return <div className={'sxr-bal '+(b.kind==='file' ? 'is-file' : ok ? 'is-ok' : b.kind==='coming' ? 'is-wait' : 'is-gap')} title={b.title}>
        <span className="sxr-bal-ico"><LineIcon name={b.kind==='file' ? 'file-text' : ok ? 'check-circle' : b.kind==='coming' ? 'hourglass' : 'warning'}/></span>
        <span className="sxr-grow"><span className="sxr-bal-t1"><PrivateText text={title}/></span>{detail && <span className="sxr-bal-t2 num"><PrivateText text={detail}/></span>}</span>
        {b.adjust && <button type="button" className="sxr-soft" title={b.adjustTitle} onClick={b.adjust}>{(b.adjustLabel || '').replace(/^\p{Extended_Pictographic}️?\s*/u, '')}</button>}
    </div>;
}
