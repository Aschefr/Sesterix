import {LineIcon} from '../layout/LineIcon';
import {createRef,useEffect,useImperativeHandle,useState} from 'react';
import {useBankDialogFocus} from './useBankDialogFocus';
import {BankApprovalHost} from './BankApproval';
import {BankDialogFrame, type BankDialogProps} from './BankDialogFrame';

interface Progress {title:string;message:string;percent:number;visible:boolean}
export const bankProgress=createRef<(change:Partial<Progress>|null)=>void>();
const initial:Progress={title:'',message:'',percent:25,visible:true};

export function BankProgressDialogs({bank}: BankDialogProps) {
    const [progress,setProgress]=useState<Progress|null>(null);
    const cancel=()=>void bank.cancel2FA();
    const cancelButton=useBankDialogFocus(cancel,!!progress?.visible);
    useImperativeHandle(bankProgress,()=>change=>setProgress(previous=>change && {...(previous ?? initial),...change}),[]);
    useEffect(()=>()=>bank.abortSync(),[bank]);
    return <>
        <BankApprovalHost/>
        <BankDialogFrame id="syncProgressModal" level={10050} opacity={0.7} open={!!progress?.visible} labelledBy="syncProgressTitle">
            <div style={{background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: '10px', width: '95%', maxWidth: '500px', padding: '28px', textAlign: 'center', boxShadow: '0 20px 40px rgba(0,0,0,0.4)'}}>
            <div style={{fontSize: '40px', marginBottom: '14px', display: 'inline-block', animation: 'spin 2s linear infinite'}}><LineIcon name="arrows-clockwise"/></div>
            <h3 id="syncProgressTitle" style={{margin: '0 0 8px 0', fontSize: '18px', fontWeight: '700', color: 'var(--text-main)'}} >
                {progress?.title}
            </h3>
            <p id="syncProgressMsg" style={{fontSize: '13px', color: 'var(--text-muted)', margin: '0 0 20px 0'}} >
                {progress?.message}
            </p>
            <div style={{width: '100%', height: '8px', background: 'var(--bg-base)', borderRadius: '4px', overflow: 'hidden', marginBottom: '20px'}}>
                <div id="syncProgressBar" style={{width: (progress?.percent ?? 25)+'%', height: '100%', background: 'linear-gradient(90deg, var(--accent), #8b5cf6)', transition: 'width 0.3s ease'}}></div>
            </div>
            <button className="btn btn-secondary" ref={cancelButton} onClick={cancel} style={{fontSize: '12px'}} data-i18n="bank_sync_btn_cancel">
                {window.i18n.t('bank_sync_btn_cancel')}
            </button>
        </div>
        </BankDialogFrame>
    </>;
}
