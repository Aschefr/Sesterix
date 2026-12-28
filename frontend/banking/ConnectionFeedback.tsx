import {LineIcon} from '../layout/LineIcon';

export function MappingLoading({message}:{message?:string}) {
    return <div style={{textAlign:'center',padding:'30px 20px',color:'var(--text-muted)'}}>
        <div style={{fontSize:28,marginBottom:10,animation:'spin 1.5s linear infinite',display:'inline-block'}}><LineIcon name="arrows-clockwise"/></div>
        <div id="mappingModalLoadingText" style={{fontSize:13,fontWeight:600,color:'var(--text-main)'}}>{message || window.i18n.t('bank_mapping_connecting')}</div>
        <div style={{fontSize:12,color:'var(--text-muted)',marginTop:6}}>{window.i18n.t('bank_mapping_retrieving')}</div>
    </div>;
}

export interface ErrorProps {message:string;report:string;close():void;retry?():void}
export function ConnectionError({message,report,close,retry,t}:ErrorProps & {t(key:string):string}) {
    const secondary = {fontSize:12,padding:retry ? '5px 12px' : '3px 8px',borderRadius:retry ? 6 : 5,display:'inline-flex',alignItems:'center',gap:retry ? 5 : 4};
    const content = <>
        <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:retry ? 10 : 8,marginBottom:retry ? 8 : 6,flexWrap:retry ? 'wrap' : undefined}}>
            <span style={{fontWeight:700,color:'var(--danger)'}}><LineIcon name="warning"/> {t(retry ? 'bank_sync_cannot_fetch_remote' : 'title_error')}</span>
            <button type="button" className="btn btn-secondary" onClick={() => {close(); window.app.navigateToDiagnostics();}}
                style={{...secondary,padding:retry ? '4px 10px' : '2px 8px',color:'var(--text-main)',border:'1px solid var(--border-color)',background:'var(--bg-surface)',cursor:'pointer'}}><LineIcon name="gear-six"/> {t('bank_sync_btn_config_diag')}</button>
        </div>
        <div style={{color:'var(--text-main)',fontSize:12.5,lineHeight:1.4,marginBottom:retry ? 14 : 8}}>{message}</div>
        <div style={{display:'flex',gap:retry ? 8 : 6,flexWrap:'wrap',alignItems:'center',paddingTop:retry ? 10 : 6,borderTop:'1px dashed color-mix(in srgb, var(--danger) 20%, transparent)'}}>
            {retry && <button type="button" className="btn btn-primary" style={{fontSize:12,padding:'5px 12px',borderRadius:6,fontWeight:600}} onClick={retry}><LineIcon name="arrows-clockwise"/> {t('bank_sync_btn_retry')}</button>}
            <button type="button" className="btn btn-secondary" style={secondary} onClick={() => void window.ErrorReporter?.mailReport(report+' - '+message)}><LineIcon name="envelope-simple"/> {t('config_diag_mail_btn')}</button>
            <button type="button" className="btn btn-secondary" style={secondary} title={t('bank_sync_btn_copy_report')} onClick={() => window.ErrorReporter?.copyReportToClipboard(report+' - '+message)}><LineIcon name="clipboard-text"/> {t('bank_sync_btn_copy_report')}</button>
            <button type="button" className="btn btn-secondary" style={secondary} title={t('bank_sync_btn_github_issue')} onClick={() => window.ErrorReporter?.openGitHubIssue(report)}> {t('bank_sync_btn_github_issue')}</button>
        </div>
    </>;
    return retry ? <div style={{padding:'16px 18px',background:'color-mix(in srgb, var(--danger) 8%, transparent)',border:'1px solid color-mix(in srgb, var(--danger) 25%, transparent)',borderRadius:8,fontSize:13,margin:'10px 0'}}>{content}</div> : content;
}

