import {LineIcon} from '../layout/LineIcon';
import { useState } from 'react';

export interface PendingTransfer {
    cross_profile_link_id: string;
    cross_profile_label?: string | null;
    description: string;
    date_operation: string;
    amount: number;
    original_amount?: number | null;
    original_currency?: string | null;
}
export interface PendingTransferProps {
    items: PendingTransfer[];
    t(key: string): string;
    money(amount: number, currency?: string): string;
    validate(link: string, decision: 'accept' | 'reject'): Promise<void>;
    close(): void;
}

function TransferRow({ tx, t, money, validate }: Pick<PendingTransferProps, 't' | 'money' | 'validate'> & { tx:PendingTransfer }) {
    const [pending, setPending] = useState(false);
    async function decide(decision:'accept' | 'reject') {
        if (pending) return;
        setPending(true);
        try { await validate(tx.cross_profile_link_id, decision); }
        finally { setPending(false); }
    }
    return <div style={{ background:'var(--bg-base)', border:'1px solid var(--border-color)', borderRadius:10, padding:12, display:'flex', justifyContent:'space-between', alignItems:'center' }}>
        <div>
            <div style={{ fontWeight:700, fontSize:13, color:'var(--text-main)', marginBottom:2 }}><LineIcon name="arrows-left-right"/> {(tx.cross_profile_label || t('cross_profile_transfer'))}</div>
            <div style={{ fontSize:12, color:'var(--text-muted)' }}>{tx.description + ' • ' + tx.date_operation}</div>
            <div style={{ fontSize:14, fontWeight:800, color:'var(--success)', marginTop:4 }}><span className="privacy-blur">{'+' + money(tx.amount)}</span></div>
            {!!tx.original_amount && tx.original_currency && <div style={{ fontSize:11, fontWeight:500, color:'var(--accent)', marginTop:2 }}><LineIcon name="globe"/> <span className="privacy-blur">{money(tx.original_amount, tx.original_currency)}</span></div>}
        </div>
        <div style={{ display:'flex', gap:6 }}>
            <button type="button" className="btn btn-primary" disabled={pending} style={{ padding:'6px 10px', fontSize:12 }} onClick={() => decide('accept')}>{t('cross_profile_accept')}</button>
            <button type="button" className="btn btn-secondary" disabled={pending} style={{ padding:'6px 10px', fontSize:12, color:'var(--danger)' }} onClick={() => decide('reject')}>{t('cross_profile_reject')}</button>
        </div>
    </div>;
}

export function PendingTransfers({items, t, money, validate, close}: PendingTransferProps) {
    return <div id="pendingCrossModal" className="modal-overlay" style={{ display:'flex', position:'fixed', inset:0, width:'100%', height:'100%', background:'rgba(0,0,0,.3)', backdropFilter:'blur(3px)', zIndex:10000, alignItems:'center', justifyContent:'center' }}>
        <div role="dialog" aria-modal="true" aria-labelledby="pendingTransferTitle" style={{ background:'var(--bg-surface)', border:'1px solid var(--border-color)', borderRadius:8, width:'90%', maxWidth:480, padding:20, boxShadow:'0 10px 30px rgba(0,0,0,.3)', color:'var(--text-main)' }}>
            <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:16 }}>
                <h3 id="pendingTransferTitle" style={{ margin:0, fontSize:16, fontWeight:700 }}>{t('cross_profile_pending_title')}</h3>
                <button type="button" aria-label={t('btn_close')} onClick={close} style={{ background:'none', border:'none', fontSize:18, cursor:'pointer', color:'var(--text-muted)' }}>✕</button>
            </div>
            <div id="pendingCrossList" style={{ maxHeight:300, overflowY:'auto', display:'flex', flexDirection:'column', gap:10 }}>
                {items.length ? items.map(tx => <TransferRow key={tx.cross_profile_link_id} tx={tx} money={money} validate={validate} t={t}/>) :
                    <div style={{ textAlign:'center', color:'var(--text-muted)', padding:'20px 0' }}>{t('cross_profile_pending_empty')}</div>}
            </div>
        </div>
    </div>;
}
