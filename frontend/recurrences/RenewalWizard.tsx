import {LineIcon} from '../layout/LineIcon';
import {useLayoutEffect, useMemo, useRef, useState} from 'react';
import {mountSeriesDialog} from './recurrenceEffects';
import type {Category} from '../categories/types';
import type {Occurrence, Series} from './series';

interface Draft {
    id:number|string; description:string; amount:string; day:string; frequency:string; category:string; originalCategory:string; renew:boolean;
}
interface Values {amount:number; day_of_month:number; category:string|null; frequency:string}
export interface RenewalRequest {
    target_year:number; generate_instances:boolean;
    updates:(Values & {id:number;renew:boolean})[];
    new_templates:(Values & {description:string;type:'expense_fixed'})[];
}
interface Props {
    initialYear:number; series:Series[]; transactions:Occurrence[]; categories:Category[]; bimonthly:boolean;
    t(key:string):string; close():void; save(request:RenewalRequest):Promise<boolean>;
    createCategory():Promise<{name:string;categories:Category[]}|undefined>;
}
const frequencies = [['Weekly','weekly'],['Monthly','monthly'],['Quarterly','quarterly'],['Semi-Annually','semi_annually'],['Yearly','yearly']];
const cell = {padding:10};
const selectStyle = {width:'100%',fontSize:13};

export function RenewalWizard({initialYear,series,transactions,categories,bimonthly,t,close,save,createCategory}:Props) {
    const options = bimonthly ? [['Bi-Monthly','bimonthly'],...frequencies] : frequencies;
    const [target,setTarget] = useState(String(initialYear+1));
    const [reference,setReference] = useState(String(initialYear));
    const [filter,setFilter] = useState(initialYear);
    const [choices,setChoices] = useState(categories);
    const [saving,setSaving] = useState(false);
    const master = useRef<HTMLInputElement>(null);
    const next = useRef(1);
    const [rows,setRows] = useState<Draft[]>(()=>series.map(s=>({
        id:s.id, description:s.description, amount:String(s.amount), day:String(s.day_of_month || 1),
        frequency:options.find(([value])=>value===s.frequency)?.[0] ?? options[0][0],
        category:s.category || '', originalCategory:s.category || '', renew:!s.is_closed,
    })));
    const years = useMemo(()=>[...new Set([initialYear,new Date().getFullYear(),...transactions.filter(tx=>tx.date_operation).map(tx=>Number(tx.date_operation.slice(0,4)))])].sort((a,b)=>b-a),[initialYear,transactions]);
    const latest = useMemo(()=>{
        const bySeries = new Map<number,Occurrence>();
        for (const tx of transactions) {
            if (Number(tx.date_operation?.slice(0,4)) !== filter) continue;
            const earlier = bySeries.get(tx.recurrence_id);
            if (!earlier || tx.date_operation > earlier.date_operation) bySeries.set(tx.recurrence_id,tx);
        }
        return bySeries;
    },[filter,transactions]);
    const visible = rows.filter(row=>typeof row.id==='number' && latest.has(row.id));
    const checked = visible.filter(row=>row.renew).length;
    const allChecked = visible.length>0 && checked===visible.length;
    useLayoutEffect(()=>{if(master.current) master.current.indeterminate=checked>0 && !allChecked;},[checked,allChecked]);

    function patch(id:Draft['id'], fields:Partial<Draft>) {
        setRows(current=>current.map(row=>row.id===id ? {...row,...fields} : row));
    }
    function selectReference(value:string) {
        setReference(value);
        if (value) setFilter(Number(value));
    }
    function changeYear(value:string) {
        setTarget(value);
        const year = parseInt(value);
        if (year>=2000) selectReference(years.includes(year-1) ? String(year-1) : '');
    }
    function selectAll(renew:boolean) {
        setRows(current=>current.map(row=>typeof row.id==='number' && latest.has(row.id) ? {...row,renew} : row));
    }
    function reset() {
        if (!reference) return;
        const originals = new Map(series.map(s=>[s.id,s]));
        setRows(current=>current.map(row=>{
            if (typeof row.id!=='number') return row;
            const original=originals.get(row.id)!;
            const tx=latest.get(row.id);
            return {...row, renew:!!tx, amount:String(tx?.amount ?? original.amount), category:(tx ? tx.category : original.category) || '',
                day:String(tx ? parseInt(tx.date_operation.slice(8,10)) || 1 : original.day_of_month || 1)};
        }));
    }
    function addRow() {
        const id='new_'+next.current++;
        setRows(current=>[...current,{id,description:'',amount:'',day:'1',category:'',originalCategory:'',frequency:'Monthly',renew:true}]);
    }
    function categoryNames(row:Draft) {
        return choices.filter(c=>c.type==='expense_fixed' || c.name===row.originalCategory).map(c=>c.name);
    }
    async function changeCategory(row:Draft, value:string) {
        if (value!=='__new__') { patch(row.id,{category:value}); return; }
        const created=await createCategory();
        if (created) setChoices(created.categories);
        patch(row.id,{category:created?.name ?? ''});
    }
    async function submit(generate:boolean) {
        const year=parseInt(target);
        if (saving || !year || year<2000) return;
        const request:RenewalRequest={target_year:year,generate_instances:generate,updates:[],new_templates:[]};
        for (const row of rows) {
            const values={amount:parseFloat(row.amount)||0,day_of_month:parseInt(row.day)||1,frequency:row.frequency,
                category:categoryNames(row).includes(row.category) ? row.category : null};
            if (typeof row.id==='number') request.updates.push({...values,id:row.id,renew:latest.has(row.id) && row.renew});
            else if (row.description.trim()) request.new_templates.push({...values,description:row.description.trim(),type:'expense_fixed'});
        }
        setSaving(true);
        try { if (await save(request)) close(); } finally {setSaving(false);}
    }
    function renderRow(row:Draft) {
        const isNew=typeof row.id==='string';
        return <tr key={row.id} id={isNew ? undefined : 'wizard_row_'+row.id} className={isNew ? 'wizard-new-row' : undefined} data-id={isNew ? row.id : undefined}
            style={{borderBottom:'1px solid var(--border-color)',background:isNew ? 'rgba(108,92,231,.05)' : undefined,
                display:typeof row.id==='number' && !latest.has(row.id) ? 'none' : undefined,transition:'opacity .2s',opacity:row.renew ? undefined : .4}}>
            <td style={{...cell,textAlign:'center'}}>{isNew ? <span title={t('wizard_new_recurrence_title')}><LineIcon name="sparkle"/></span> :
                <input id={'wiz_renew_'+row.id} type="checkbox" aria-label={row.description} checked={row.renew} style={{width:20,height:20,cursor:'pointer'}} onChange={e=>patch(row.id,{renew:e.target.checked})}/>}</td>
            <td style={{...cell,fontWeight:isNew ? undefined : 'bold',fontSize:isNew ? undefined : 14}}>{isNew ?
                <input id={'wiz_desc_'+row.id} className="inline-input" type="text" value={row.description} placeholder={t('col_description')} style={selectStyle} onChange={e=>patch(row.id,{description:e.target.value})}/> : row.description}</td>
            <td style={cell}><select id={'wiz_freq_'+row.id} className="inline-input" value={row.frequency} style={selectStyle} aria-label={t('wizard_th_frequency')} onChange={e=>patch(row.id,{frequency:e.target.value})}>
                {options.map(([value,label])=><option key={value} value={value}>{t('opt_freq_'+label)}</option>)}</select></td>
            <td style={cell}><select id={'wiz_cat_'+row.id} className="inline-input" value={row.category} style={selectStyle} aria-label={t('col_category')} onChange={e=>changeCategory(row,e.target.value)}>
                <option value="">{t('wizard_opt_no_category')}</option>{categoryNames(row).map(name=><option key={name} value={name}>{name}</option>)}
                <option value="__new__" style={{color:'var(--primary-color)',fontWeight:'bold'}}>+ {t('wizard_opt_new_category')}</option></select></td>
            <td style={cell}><input type="number" id={'wiz_amount_'+row.id} className="inline-input wizard-row-amount" aria-label={t('col_amount')} step=".01" value={row.amount} placeholder={isNew ? '0.00' : undefined} style={{width:100,fontSize:13,textAlign:'right'}} onChange={e=>patch(row.id,{amount:e.target.value})}/></td>
            <td style={cell}><input type="number" id={'wiz_day_'+row.id} className="inline-input" aria-label={t('wizard_th_day')} min="1" max="31" value={row.day} style={{width:60,fontSize:13,textAlign:'center'}} onChange={e=>patch(row.id,{day:e.target.value})}/></td>
        </tr>;
    }
    return (
            <div id="recWizardModal" role="dialog" aria-modal="true" aria-labelledby="wizardTitle" className="modal-overlay" style={{zIndex:"10000"}}>
                <div className="modal rec-wizard-modal" style={{width:"95%",maxWidth:"1200px",height:"90vh",display:"flex",flexDirection:"column",overflow:"hidden",padding:"0",borderRadius:"9px",boxShadow:"0 25px 60px -12px rgba(0,0,0,0.6)"}}>
                    <div className="modal-header">
                        <h2 id="wizardTitle" className="modal-header-title">{t('wizard_title_prep')} <input type="number" id="wizardTargetYear" aria-label={t('wizard_title_prep')} value={target} style={{background:"transparent",border:"none",color:"inherit",fontSize:"inherit",fontWeight:"inherit",width:"80px",borderBottom:"2px solid var(--primary-color)",outline:"none"}} onChange={e=>changeYear(e.target.value)}/></h2>
                        <button type="button" className="modal-close-btn" onClick={close} aria-label={t('btn_close')} title={t('btn_close')}>✕</button>
                    </div>
                    <div className="rec-wizard-tools">
                        <div style={{display:"flex",alignItems:"center",gap:"10px"}}>
                            <span style={{fontWeight:"600",fontSize:"14px"}}>{t('wizard_ref_year_label')} :</span>
                            <select id="wizardRefYearSelect" aria-label={t('wizard_ref_year_label')} className="inline-input" style={{padding:"6px 12px",borderRadius:"6px",fontWeight:"bold",width:"100px"}} value={reference} onChange={e=>selectReference(e.target.value)}>
                                {!reference && <option hidden value=""/>}{years.map(year=><option key={year} value={year}>{year}</option>)}
                            </select>
                        </div>
                        <button className="btn btn-secondary" style={{padding:"8px 16px",fontSize:"13px"}} onClick={reset}>{t('wizard_btn_reset')}</button>
                    </div>
                    <div className="rec-wizard-body">
                        <table style={{width:"100%",borderCollapse:"collapse",background:"var(--bg-surface)",borderRadius:"8px",overflow:"hidden",boxShadow:"var(--shadow-sm)"}}>
                            <thead>
                                <tr style={{background:"rgba(0,0,0,0.05)",textAlign:"left"}}>
                                    <th style={{padding:"15px",width:"100px",textAlign:"center",verticalAlign:"middle"}}>
                                        <input type="checkbox" id="wizardSelectAll" ref={master} checked={allChecked} style={{width:"20px",height:"20px",cursor:"pointer",marginBottom:"4px"}} onChange={e=>selectAll(e.target.checked)} title={t('wizard_tooltip_select_all')}/>
                                        <div style={{fontSize:"12px",fontWeight:"600",color:"var(--text-muted)"}}>{t('wizard_th_renew')}</div>
                                    </th>
                                    <th style={{padding:"15px"}}>{t('col_description')}</th>
                                    <th style={{padding:"15px"}}>{t('wizard_th_frequency')}</th>
                                    <th style={{padding:"15px"}}>{t('col_category')}</th>
                                    <th style={{padding:"15px"}}>{t('col_amount')}</th>
                                    <th style={{padding:"15px"}}>{t('wizard_th_day')}</th>
                                </tr>
                            </thead>
                            <tbody id="wizardTemplatesBody">
                {rows.map(renderRow)}
                            </tbody>
                        </table>
                        <div style={{marginTop:"20px",textAlign:"center"}}>
                            <button className="btn btn-secondary" onClick={addRow}>{t('wizard_btn_add_recurrence')}</button>
                        </div>
                    </div>
                    <div className="modal-footer-pinned">
                        <button className="btn btn-secondary" disabled={saving} onClick={()=>submit(false)}>{t('wizard_btn_save_close')}</button>
                        <button className="btn btn-primary" disabled={saving} onClick={()=>submit(true)}>{saving ? <><LineIcon name="hourglass"/> {t('loading')}</> : t('wizard_btn_validate')}</button>
                    </div>
                </div>
            </div>
    );
}

export function showRenewalWizard(props:Omit<Props,'close'>,signal?:AbortSignal) {
    mountSeriesDialog(close=><RenewalWizard {...props} close={close}/>,signal);
}
