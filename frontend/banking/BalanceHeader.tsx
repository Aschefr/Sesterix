import {LineIcon} from '../layout/LineIcon';
import { colon } from '../locale/punctuation';
interface Props {
    accountName: string; diffLabel: string; bankLabel: string; localLabel: string;
    diffFormatted: string; bankBalance: number; localBalance: number;
}

export function BalanceHeader(p: Props) {
    return <>
        <div style={{display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:8, flexWrap:'wrap', gap:8}}>
            <span style={{fontWeight:700, fontSize:14, color:'var(--text-main)'}}><LineIcon name="credit-card"/> {p.accountName}</span>
            <span className="badge" style={{background:'color-mix(in srgb, var(--danger) 15%, transparent)', color:'var(--danger)', fontWeight:800, fontSize:12, padding:'3px 8px', borderRadius:6}}><LineIcon name="warning"/> <span>{p.diffLabel}{colon()}<span className="privacy-blur">{p.diffFormatted}</span></span></span>
        </div>
        <div style={{display:'flex', gap:14, fontSize:12, color:'var(--text-muted)', flexWrap:'wrap'}}>
            <span><LineIcon name="bank"/> {p.bankLabel} : <strong style={{color:'var(--text-main)'}}><span className="privacy-blur">{p.bankBalance.toFixed(2)} €</span></strong></span>
            <span>•</span>
            <span>💻 {p.localLabel} : <strong style={{color:'var(--text-main)'}}><span className="privacy-blur">{p.localBalance.toFixed(2)} €</span></strong></span>
        </div>
    </>;
}
