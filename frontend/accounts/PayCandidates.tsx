import {LineIcon} from '../layout/LineIcon';
export interface Candidate {id:number; date:string; description:string; amount:number; is_salary?:boolean|null}
interface Props {
    rows:Candidate[]; select(id:number):void; t(key:string):string;
    date(value:string):string; money(value:number):string;
}
export function PayCandidates({rows,select,t,date,money}:Props) {
    return <>{rows.map(c => {
        const selected = c.is_salary === true;
        return <tr key={c.id} style={{borderBottom:'1px solid var(--border-color)'}}>
            <td style={{padding:8}}>{date(c.date)}</td>
            <td style={{padding:8,fontWeight:'bold',color:'var(--text-normal)'}}>{c.description}
                {typeof c.is_salary === 'boolean' && <>{' '}<span title={t(selected ? 'tooltip_selected_candidate' : 'tooltip_rejected_candidate')}
                    style={{display:'inline-block',fontSize:10,background:selected?'rgba(46, 204, 113, 0.15)':'rgba(156, 163, 175, 0.15)',
                        color:selected?'#2ecc71':'#9ca3af',padding:'2px 6px',borderRadius:4,fontWeight:'bold',marginLeft:5,verticalAlign:'middle',cursor:'help'}}>
                    {t(selected?'label_selected':'label_rejected')}</span></>}
            </td>
            <td style={{padding:8,textAlign:'right',fontWeight:'bold',color:'var(--color-income)'}}><span className="privacy-blur">{money(c.amount)}</span></td>
            <td style={{padding:8,textAlign:'center'}}><button className="btn btn-primary" onClick={() => select(c.id)}
                title={t('btn_apply')} style={{padding:'3px 8px',fontSize:12,borderRadius:4,background:'linear-gradient(135deg, #2ecc71, #27ae60)',
                    border:'none',boxShadow:'0 4px 10px rgba(46, 204, 113, 0.2)',fontWeight:'bold',color:'white'}}><LineIcon name="check"/></button></td>
        </tr>;
    })}</>;
}
