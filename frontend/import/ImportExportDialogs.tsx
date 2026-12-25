import {PrivateText} from '../common/privateText';
import {IconText} from '../layout/IconText';
import {LineIcon} from '../layout/LineIcon';
import {translateUi} from '../locale/translateUi';
import {AttachmentOption} from './AttachmentFolder';
import {ImportPreviewRows} from './ImportPreviewRows';
import {Fragment, useLayoutEffect, useRef, useSyncExternalStore} from 'react';
import {ImportFeedback} from './ImportFeedback';
import {importDialogState} from './importDialogState';
import type {ShellActions} from '../layout/shellActions';

export function ImportExportDialogs({wizard, destinationAccounts = []}: Pick<ShellActions, 'wizard'> & {
    destinationAccounts?: ReadonlyArray<{id: number; name: string}>;
}) {
    const view=useSyncExternalStore(importDialogState.subscribe,importDialogState.read);
    const scroll=useRef<HTMLDivElement>(null);
    useLayoutEffect(()=>{
        if (scroll.current) scroll.current.scrollTop=0;
        view.rows?.changed();
    },[view.rows]);
    const t=(key:string)=>window.i18n?.t(key) || key;
    const balanceColors=view.balance?.kind==='match' ? ['rgba(46,204,113,.1)','rgba(46,204,113,.5)']
        : view.balance?.kind==='mismatch' ? ['rgba(231,76,60,.1)','rgba(231,76,60,.5)'] : ['rgba(255,255,255,.05)','var(--border-color)'];
    return <>
        <input ref={importDialogState.registerFilePicker} type="file" id="globalCsvFileInput" accept=".csv,.xlsx" style={{display: 'none'}} onChange={event => {
            const input = event.currentTarget;
            const file = input.files?.[0];
            input.value = '';
            if (file) void wizard.selectFile(file);
        }} />
    <div id="importDataModal" className="modal-overlay" role="dialog" aria-modal="true" aria-label={translateUi("modal_import_title", "Vérification de l'Import")} style={{display:view.open ? 'flex' : 'none'}}>
        <div className="modal" style={{width: 'min(900px, calc(100vw - 24px))', maxWidth: '95vw', maxHeight: '90vh', display: 'flex', flexDirection: 'column', padding: '20px'}}>
            <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px'}}>
                <h3 style={{margin: '0'}}><LineIcon name="tray"/> <span data-i18n="modal_import_title">{translateUi("modal_import_title", "Vérification de l'Import")}</span></h3>
            </div>
            <div style={{marginBottom: '15px', display:view.showAccount || view.preview ? 'flex' : 'none', alignItems: 'center', gap: '10px', background: 'var(--bg-body)', padding: '10px', borderRadius: '8px', border: '1px solid var(--border-color)', flexWrap: 'wrap'}}>
                <label htmlFor="importAccountSelect" style={{fontSize: '13px', fontWeight: '600'}}>{t('label_link_account')}</label>
                <select id="importAccountSelect" className="inline-input" style={{padding: '6px', borderRadius: '6px', fontSize: '13px', minWidth: '200px', flex: '1'}} value={view.accountId} onChange={event => wizard.onAccountChanged(event.currentTarget.value)}>
                    <option value="">{t('opt_no_account')}</option>
                    {destinationAccounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
                </select>
            </div>
            <div id="importSectionContainer" style={{display:view.showSections ? 'flex' : 'none', marginBottom: '15px', alignItems: 'center', gap: '10px', background: 'var(--bg-body)', padding: '10px', borderRadius: '8px', border: '1px solid var(--border-color)', flexWrap: 'wrap'}}>
                <label htmlFor="importSectionSelect" style={{fontSize: '13px', fontWeight: '600'}}>{t('import_select_section_label')}</label>
                <select id="importSectionSelect" className="inline-input" style={{padding: '6px', borderRadius: '6px', fontSize: '13px', minWidth: '200px', flex: '1'}} value={view.section} onChange={event => wizard.onSectionChanged(event.currentTarget.value)}>{view.sections.map(section=><option key={section} value={section}>{section}</option>)}
                </select>
            </div>
            <div style={{color: 'var(--text-muted)', fontSize: '13px', marginBottom: '15px',display:view.preview ? 'none' : undefined}} id="importDataDesc">
                {view.feedback ? <ImportFeedback feedback={view.feedback} translate={t} onRetryWithAI={() => void wizard.analyzeAI()}/> : <span id="importMethodPrompt">{t('import_select_method')}</span>}
            </div>
            <datalist id="importDescList">{view.descriptions.map(value=><option key={value} value={value}/>)}</datalist>
            <div id="balanceVerificationBox" style={{display:view.balance ? 'block' : 'none',backgroundColor:balanceColors[0], padding: '10px', borderRadius: '8px', marginBottom: '15px', fontSize: '13px', border:'1px solid '+balanceColors[1]}}>
                {view.balance?.text.split(/<br\s*\/?\s*>/i).map((line,index)=><Fragment key={index}>
                    {index>0 && <br/>}
                    {line.split(/(<strong[^>]*>[^<]*<\/strong>)/i).map((part,i)=>part.startsWith('<strong')
                        ? <strong key={i} style={index===0 && view.balance?.kind!=='info' ? {color:view.balance?.kind==='match' ? '#2ecc71' : '#e74c3c'} : undefined}><PrivateText text={part.replace(/<[^>]+>/g,'')}/></strong>
                        : <PrivateText key={i} text={part}/>)}
                </Fragment>)}
            </div>
            <div id="importAlertBox" style={{display:view.accountChanged || view.warnings.length ? 'block' : 'none', padding: '10px', borderRadius: '8px', marginBottom: '15px', fontSize: '13px', border: '1px solid rgba(230, 126, 34, 0.5)', backgroundColor: 'rgba(230, 126, 34, 0.1)', color:'var(--text-color)'}}>
                {view.accountChanged ? <div style={{lineHeight:1.4,color:'#e67e22'}}><LineIcon name="warning"/> {t('import_alert_account_changed')}</div>
                    : view.warnings.map(message=><div key={message} style={{marginBottom:5,lineHeight:1.4}}><PrivateText text={message}/></div>)}
            </div>
            <div id="importFiltersContainer" style={{display:view.preview ? 'flex' : 'none', gap: '8px', marginBottom: '10px', alignItems: 'center', background: 'var(--bg-body)', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border-color)', fontSize: '13px', flexWrap: 'wrap'}}>
                <span style={{fontWeight: '600', color: 'var(--text-muted)'}} data-i18n="import_filter_label">{translateUi("import_filter_label", "Filtrer les opérations :")}</span>
                {(['all','add','reconcile'] as const).map((filter,index)=>{
                    const active=view.filter===filter;
                    return <button className="btn btn-sm" key={filter} id={['btnFilterAll','btnFilterAdd','btnFilterReconcile'][index]}
                        aria-pressed={active} onClick={()=>wizard.setFilter(filter)} style={{padding:'4px 10px',fontSize:12,borderRadius:6,
                            border:'1px solid '+(active ? 'var(--accent)' : 'var(--border-color)'),
                            background:active ? 'var(--accent)' : 'transparent',color:active ? 'white' : 'var(--text-muted)'}}>
                        {t('import_filter_'+filter)}
                    </button>;
                })}
            </div>
            <div ref={scroll} id="importTableContainer" style={{overflowY: 'auto', overflowX: 'auto', WebkitOverflowScrolling: 'touch', flex: '1', border: '1px solid var(--border-color)', borderRadius: '8px'}}>
                <table className="data-table" id="importDataTable" style={{width: '100%', minWidth:'500px', display:view.preview ? 'table' : 'none'}}>
                    <thead>
                        <tr>
                            <th data-i18n="th_date">{translateUi("th_date", "Date")}</th>
                            <th data-i18n="th_description">{translateUi("th_description", "Description")}</th>
                            <th data-i18n="th_category">{translateUi("th_category", "Catégorie")}</th>
                            <th style={{textAlign: 'right'}} data-i18n="th_amount">{translateUi("th_amount", "Montant")}</th>
                            <th style={{textAlign: 'center'}} data-i18n="th_current_status">{translateUi("th_current_status", "Statut actuel")}</th>
                            <th style={{textAlign: 'center'}} data-i18n="th_planned_action">{translateUi("th_planned_action", "Action prévue")}</th>
                        </tr>
                    </thead>
                    <tbody id="importDataBody">{view.rows && <ImportPreviewRows key={view.version} {...view.rows}/>}
                    </tbody>
                </table>
            </div>
            <div id="importSummaryText" style={{display:view.summary ? 'block' : 'none', background: 'var(--bg-body)', border: '1px solid var(--border-color)', borderRadius: '8px', padding: '15px', marginTop: '15px', fontSize: '13px', color:'var(--text-main)'}}>
                {view.summary && <>
                    <strong style={{fontSize:14,marginBottom:8,display:'block'}}>Si vous validez cet import :</strong>
                    <ul style={{margin:'0 0 0 20px',padding:0,lineHeight:1.6}}>
                        <li>{view.summary.fresh ? <><strong style={{color:'var(--color-expense)'}}>{view.summary.fresh} opération(s)</strong> seront ajoutées comme <strong>nouvelles</strong>.</>
                            : <span style={{color:'var(--text-muted)'}}>Aucune nouvelle opération ne sera ajoutée.</span>}</li>
                        {view.summary.reconciled>0 && <li><strong style={{color:'var(--color-income)'}}>{view.summary.reconciled} opération(s)</strong> seront <strong>rapprochées</strong> (marquées comme validées). <em>Aucun doublon.</em></li>}
                        {view.summary.ignored>0 && <li><strong style={{color:'var(--text-muted)'}}>{view.summary.ignored} opération(s)</strong> seront <strong>ignorées</strong> (déjà rapprochées).</li>}
                    </ul>
                </>}
            </div>
            <div id="importAttachmentOption">{view.attachments && <AttachmentOption/>}</div>
            <div className="modal-actions" style={{marginTop: '20px', justifyContent: 'space-between', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '10px'}}>
                <button className="btn btn-primary" id="btnCategorizeAllAI" disabled={view.bulkBusy} onClick={() => wizard.categorizeAllNew()} style={{display:view.preview && view.ai ? 'flex' : 'none', fontSize: '13px', padding: '6px 12px', background: 'var(--bg-surface)', color: 'var(--text-main)', border: '1px solid var(--border-color)', gap: '6px'}}>
                    <span style={{fontSize:14}}>{view.bulkBusy ? <LineIcon name="hourglass"/> : <LineIcon name="brain"/>}</span> {view.bulkBusy ? t('loading') : 'Catégoriser tout (IA)'}
                </button>
                <div id="importAnalysisButtons" style={{display:view.analysis || view.canHide ? 'flex' : 'none', gap: '10px', marginLeft: 'auto', flexWrap: 'wrap'}}>
                    <button className="btn btn-secondary" id="btnImportCancel" onClick={() => wizard.cancelAI()} data-i18n="btn_cancel">{translateUi("btn_cancel", "Annuler")}</button>
                    <button className="btn btn-secondary" id="btnImportHide" onClick={() => wizard.hideImportModal()} style={{display:view.canHide ? 'inline-block' : 'none'}} data-i18n="btn_hide">{translateUi("btn_hide", "Masquer")}</button>
                    <button className="btn btn-primary" onClick={() => wizard.analyzeHeuristic()} id="btnAnalyzeDirect" disabled={view.loading}><IconText text={translateUi("btn_analyze_direct", "⚡ Analyse Directe")}/></button>
                </div>
                <div id="importSaveButtons" style={{display:view.preview ? 'flex' : 'none', gap: '10px', marginLeft: 'auto', flexWrap: 'wrap'}}>
                    <button className="btn btn-secondary" onClick={() => importDialogState.update({open:false})} data-i18n="btn_cancel">{translateUi("btn_cancel", "Annuler")}</button>
                    <button className="btn btn-primary" id="btnSaveImport" onClick={() => wizard.saveImport()} data-i18n="btn_validate_save">{translateUi("btn_validate_save", "Valider et Sauvegarder")}</button>
                </div>
            </div>
        </div>
    </div>
    </>;
}
