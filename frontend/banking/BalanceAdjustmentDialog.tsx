import {PrivateText} from '../common/privateText';
import {LineIcon} from '../layout/LineIcon';
import {useBankDialogFocus} from './useBankDialogFocus';
import {createRef,useImperativeHandle,useRef,useState} from 'react';
import {BankDialogFrame} from './BankDialogFrame';
import {BalanceHeader} from './BalanceHeader';

export interface AdjustmentModel {
    accountId:number|null;
    accountName:string;
    bankBalance:number;
    localBalance:number;
    delta:number;
    categories:string[];
}
export interface AdjustmentValues {
    accountId:number;
    mode:'initial_balance'|'transaction';
    delta:number;
    description:string;
    category:string;
}
type Save = (value:AdjustmentValues) => Promise<boolean>;
export const balanceAdjustment = createRef<{open(model:AdjustmentModel):void;close():void}>();

export function BalanceAdjustmentDialog({save}:{save:Save}) {
    const [session,setSession]=useState<{model:AdjustmentModel;key:number}|null>(null);
    const next=useRef(0);
    useImperativeHandle(balanceAdjustment,() => ({
        open:model => setSession({model,key:++next.current}),
        close:() => setSession(null),
    }),[]);
    return session && <BalanceForm key={session.key} model={session.model} save={save}
        close={() => setSession(current => current===session ? null : current)}/>;
}

function BalanceForm({model,save,close}:{model:AdjustmentModel;save:Save;close():void}) {
    const fallback:Record<string,string>={
        bank_sync_balance_diff:'Écart',modal_adjust_header_bank_bal:'Solde banque',modal_adjust_header_local_bal:'Solde rapproché actuel',
        modal_adjust_tx_default_interest:'Intérêts annuels',modal_adjust_tx_default_fee:'Régularisation bancaire',
        modal_adjust_opt_initial_btn:'🎯 Ajuster le solde initial ({diff})',modal_adjust_opt_tx_btn:'📝 Créer l’opération rapprochée ({diff})',btn_close:'Fermer',
    };
    const t=(key:string) => window.i18n?.t(key,fallback[key]) ?? fallback[key];
    const positive=model.delta>=0;
    const [description,setDescription]=useState(() => t(positive?'modal_adjust_tx_default_interest':'modal_adjust_tx_default_fee'));
    const [category,setCategory]=useState(() => (positive ? ['Intérêts','Épargne'] : ['Frais bancaires']).find(name => model.categories.includes(name)) ?? model.categories[0] ?? '');
    const [pending,setPending]=useState(false);
    const writing=useRef(false);
    const closeButton=useBankDialogFocus(close);
    const difference=(model.delta>0?'+':'')+model.delta.toFixed(2)+' €';
    const buttonTitle=(key:string) => {const title=t(key);return title.includes('{diff}') ? title.replace('{diff}',difference) : title+' ('+difference+')';};
    async function submit(mode:AdjustmentValues['mode']) {
        if (!model.accountId || writing.current) return;
        writing.current=true;setPending(true);
        try {if(await save({accountId:model.accountId,mode,delta:model.delta,description,category})) close();}
        finally {writing.current=false;setPending(false);}
    }
    return (
        <BankDialogFrame id="balanceAdjustModal" open={true} labelledBy="balanceAdjustModalTitle" level={10200} opacity={0.7}>
            <div style={{background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: '10px', width: '95%', maxWidth: '580px', boxShadow: '0 25px 50px rgba(0,0,0,0.5)', overflow: 'hidden', display: 'flex', flexDirection: 'column'}}>
            <div className="modal-header">
                <div style={{display: 'flex', alignItems: 'center', gap: '12px', flex: '1', minWidth: '0'}}>
                    <div className="modal-header-icon-badge"><LineIcon name="sliders-horizontal"/></div>
                    <div className="modal-header-info">
                        <h3 id="balanceAdjustModalTitle" className="modal-header-title" data-i18n="modal_adjust_balance_title">{window.i18n?.t('modal_adjust_balance_title', 'Ajustement du solde du compte') ?? 'Ajustement du solde du compte'}</h3>
                        <div className="modal-header-desc">Régularisation ou modification du solde initial</div>
                    </div>
                </div>
                <button type="button" className="modal-close-btn" ref={closeButton} onClick={close} aria-label={t("btn_close")} title={t("btn_close")}>✕</button>
            </div>
            <div style={{padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: '16px'}}>
                <div id="balanceAdjustModalHeader" style={{background: 'var(--bg-base)', border: '1px solid var(--border-color)', borderRadius: '10px', padding: '12px 16px', fontSize: '13px', color: 'var(--text-muted)', lineHeight: '1.4'}}>
                    <BalanceHeader accountName={model.accountName} diffFormatted={difference} bankBalance={model.bankBalance} localBalance={model.localBalance}
                        diffLabel={t('bank_sync_balance_diff')} bankLabel={t('modal_adjust_header_bank_bal')} localLabel={t('modal_adjust_header_local_bal')}/>
                </div>
                <div style={{display: 'flex', flexDirection: 'column', gap: '12px'}}>
                    <div style={{background: 'var(--bg-surface, var(--bg-base))', border: '1px solid var(--border-color)', borderRadius: '8px', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '8px', transition: 'border-color 0.2s'}}>
                        <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
                            <div style={{fontWeight: '700', fontSize: '14px', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '6px'}}>
                                <span><LineIcon name="target"/></span> <span data-i18n="modal_adjust_opt_initial_title">{window.i18n?.t('modal_adjust_opt_initial_title', 'Ajuster le solde initial (Recommandé)') ?? 'Ajuster le solde initial (Recommandé)'}</span>
                            </div>
                            <span className="badge" data-i18n="modal_adjust_badge_no_entry" style={{background: 'color-mix(in srgb, var(--success) 15%, transparent)', color: 'var(--success)', fontWeight: '700', fontSize: '12px', padding: '2px 6px', borderRadius: '4px'}}>{window.i18n?.t('modal_adjust_badge_no_entry', 'Sans écriture') ?? 'Sans écriture'}</span>
                        </div>
                        <p data-i18n="modal_adjust_opt_initial_desc" style={{margin: '0', fontSize: '12px', color: 'var(--text-muted)', lineHeight: '1.4'}}>
                            {window.i18n?.t('modal_adjust_opt_initial_desc', 'Ajuste le solde de départ du compte sans créer d\'opération fictive ni fausser vos graphiques de dépenses et budgets.') ?? 'Ajuste le solde de départ du compte sans créer d\'opération fictive ni fausser vos graphiques de dépenses et budgets.'}
                        </p>
                        <button id="btnAdjustInitialBalance" className="btn btn-primary" disabled={pending} onClick={() => void submit('initial_balance')} style={{alignSelf: 'flex-start', marginTop: '4px', fontSize: '12px', fontWeight: '700', padding: '6px 14px', borderRadius: '6px'}}>
                            <PrivateText text={buttonTitle('modal_adjust_opt_initial_btn')}/>
                        </button>
                    </div>
                    <div style={{background: 'var(--bg-surface, var(--bg-base))', border: '1px solid var(--border-color)', borderRadius: '8px', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '10px'}}>
                        <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
                            <div style={{fontWeight: '700', fontSize: '14px', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '6px'}}>
                                <span><LineIcon name="note-pencil"/></span> <span data-i18n="modal_adjust_opt_tx_title">{window.i18n?.t('modal_adjust_opt_tx_title', 'Créer une écriture d\'intérêts ou régularisation') ?? 'Créer une écriture d\'intérêts ou régularisation'}</span>
                            </div>
                            <span className="badge" data-i18n="modal_adjust_badge_recorded" style={{background: 'rgba(var(--accent-rgb),  0.15)', color: 'var(--accent)', fontWeight: '700', fontSize: '12px', padding: '2px 6px', borderRadius: '4px'}}>{window.i18n?.t('modal_adjust_badge_recorded', 'Comptabilisé') ?? 'Comptabilisé'}</span>
                        </div>
                        <p data-i18n="modal_adjust_opt_tx_desc" style={{margin: '0', fontSize: '12px', color: 'var(--text-muted)', lineHeight: '1.4'}}>
                            {window.i18n?.t('modal_adjust_opt_tx_desc', 'Enregistre une opération rapprochée du montant exact (idéal pour les intérêts annuels de livrets d\'épargne ou frais bancaires).') ?? 'Enregistre une opération rapprochée du montant exact (idéal pour les intérêts annuels de livrets d\'épargne ou frais bancaires).'}
                        </p>
                        <div style={{display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginTop: '2px'}}>
                            <div>
                                <label htmlFor="balanceAdjustTxDesc" data-i18n="modal_adjust_tx_label" style={{display: 'block', fontSize: '12px', fontWeight: '600', color: 'var(--text-muted)', marginBottom: '4px'}}>
                                    {window.i18n?.t('modal_adjust_tx_label', 'Libellé de l\'opération') ?? 'Libellé de l\'opération'}
                                </label>
                                <input type="text" id="balanceAdjustTxDesc" value={description} onChange={e => setDescription(e.currentTarget.value)} className="input-styled" style={{width: '100%', fontSize: '12px', padding: '5px 8px', borderRadius: '6px'}} />
                            </div>
                            <div>
                                <label htmlFor="balanceAdjustTxCategory" data-i18n="modal_adjust_tx_cat" style={{display: 'block', fontSize: '12px', fontWeight: '600', color: 'var(--text-muted)', marginBottom: '4px'}}>
                                    {window.i18n?.t('modal_adjust_tx_cat', 'Catégorie') ?? 'Catégorie'}
                                </label>
                                <select id="balanceAdjustTxCategory" value={category} onChange={e => setCategory(e.currentTarget.value)} className="input-styled" style={{width: '100%', fontSize: '12px', padding: '5px 8px', borderRadius: '6px'}}>
                                    {model.categories.map(name => <option key={name}>{name}</option>)}
                                </select>
                            </div>
                        </div>
                        <button id="btnAdjustCreateTx" className="btn btn-secondary" disabled={pending} onClick={() => void submit('transaction')} style={{alignSelf: 'flex-start', marginTop: '4px', fontSize: '12px', fontWeight: '700', padding: '6px 14px', borderRadius: '6px'}}>
                            <PrivateText text={buttonTitle('modal_adjust_opt_tx_btn')}/>
                        </button>
                    </div>
                </div>
            </div>
        </div>
        </BankDialogFrame>
    );
}
