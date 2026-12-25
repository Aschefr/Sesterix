import {PrivateText} from '../common/privateText';
import {IconText} from '../layout/IconText';
import {LineIcon} from '../layout/LineIcon';
import {useRef,useState} from 'react';
import type {Simulation, smartLabels} from './smartLabels';
import {SmartLabelSource} from './SmartLabelSource';

export function SmartLabelSandbox({actions,t}: {
    actions: Pick<typeof smartLabels,'runSandboxTest' | 'forgetOldName'>;
    t(key:string):string;
}) {
    const [raw,setRaw] = useState('');
    const [response,setResponse] = useState<{raw:string; result:Simulation} | null>(null);
    const [pending,setPending] = useState<'simulate' | 'forget' | null>(null);
    const input = useRef<HTMLInputElement>(null);
    const result = response?.result;
    async function simulate() {
        if (pending) return;
        const label = raw.trim();
        if (!label) { input.current?.focus(); return; }
        setResponse(null);
        setPending('simulate');
        try {
            const result = await actions.runSandboxTest(label);
            if (result) setResponse({raw:label,result});
        } finally { setPending(null); }
    }
    async function forget(id: number) {
        if (pending) return;
        setPending('forget');
        try { if (await actions.forgetOldName(id)) setResponse(null); }
        finally { setPending(null); }
    }
    return <div id="smartLabelSandbox" className="smart-label-sandbox-box" style={{marginBottom: '18px', background: 'linear-gradient(135deg, rgba(var(--accent-rgb),  0.05) 0%, rgba(168, 85, 247, 0.05) 100%)', border: '1px solid rgba(var(--accent-rgb),  0.25)', borderRadius: '10px', padding: '14px 16px'}}>
    <div style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px'}}>
        <span style={{fontWeight: '700', fontSize: '13px', color: 'var(--accent)', display: 'flex', alignItems: 'center', gap: '6px'}}>
            <span>{t('smart_label_sandbox_title')}</span>
        </span>
        <span className="badge" style={{fontSize: '12px', fontWeight: '600', background: 'rgba(var(--accent-rgb),  0.12)', color: 'var(--accent)', padding: '2px 6px', borderRadius: '6px'}}>{t('smart_label_sandbox_live')}</span>
    </div>
    <p style={{fontSize: '12px', color: 'var(--text-muted)', margin: '0 0 10px 0', lineHeight: '1.35'}}>
        {t('smart_label_sandbox_desc')}
    </p>
    <div style={{display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap'}}>
        <input type="text" id="sandboxRawInput" className="inline-input" placeholder={t('smart_label_sandbox_placeholder')} style={{flex: '1', minWidth: '220px', fontSize: '12px', padding: '8px 12px', border: '1px solid var(--border-color)', borderRadius: '6px', background: 'var(--bg-surface)'}} value={raw} onChange={event => setRaw(event.currentTarget.value)} ref={input} onKeyDown={event => { if (event.key === 'Enter') void simulate(); }} />
        <button id="btnRunSandboxTest" className="btn btn-secondary" disabled={pending !== null} onClick={() => void simulate()} style={{minWidth: '195px', justifyContent: 'center', fontSize: '12px', padding: '8px 14px', borderRadius: '6px', fontWeight: '700', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: '6px', borderColor: 'var(--accent)', color: 'var(--accent)'}}>
            <span><IconText text={pending === 'simulate' ? '⏳' : '🧪'}/></span> <span>{t(pending === 'simulate' ? 'smart_label_sandbox_testing' : 'smart_label_sandbox_btn')}</span>
        </button>
    </div>
    {response && result && <div id="sandboxResultCard" style={{animation:'configFadeIn 0.25s ease-out', marginTop: '12px', padding: '12px 14px', background: 'var(--bg-surface)', border: '1px solid var(--border-color)', borderRadius: '8px', boxShadow: 'var(--shadow-sm)'}}>
        <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '8px'}}>
            <strong style={{fontSize: '12px', display: 'flex', alignItems: 'center', gap: '6px'}}>
                <span><LineIcon name="clipboard-text"/></span> <span>{t('smart_label_result_heading')}</span>
            </strong>
            <button type="button" disabled={pending !== null} onClick={() => setResponse(null)} style={{background: 'none', border: 'none', fontSize: '14px', color: 'var(--text-muted)', cursor: 'pointer', padding: '0 4px'}} title={t('btn_close')}>✕</button>
        </div>
        <div style={{display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px', fontSize: '12px', marginBottom: '10px'}}>
            <div style={{background: 'var(--bg-base)', padding: '6px 10px', borderRadius: '6px', border: '1px solid var(--border-color)'}}>
                <div style={{fontSize: '12px', color: 'var(--text-muted)', fontWeight: '700'}}>{t('smart_label_sandbox_res_raw')}</div>
                <div id="sandboxResRaw" style={{fontFamily: 'monospace', fontWeight: '600', color: 'var(--text-main)', wordBreak: 'break-all', marginTop: '2px'}}>{result.raw_label || response.raw}</div>
            </div>
            <div style={{background: 'var(--bg-base)', padding: '6px 10px', borderRadius: '6px', border: '1px solid var(--border-color)'}}>
                <div style={{fontSize: '12px', color: 'var(--text-muted)', fontWeight: '700'}}>{t('smart_label_sandbox_res_name')}</div>
                <div id="sandboxResName" style={{fontWeight: '700', color: 'var(--accent)', marginTop: '2px'}}><PrivateText text={result.description || response.raw}/></div>
            </div>
            <div style={{background: 'var(--bg-base)', padding: '6px 10px', borderRadius: '6px', border: '1px solid var(--border-color)'}}>
                <div style={{fontSize: '12px', color: 'var(--text-muted)', fontWeight: '700'}}>{t('smart_label_sandbox_res_cat')}</div>
                <div id="sandboxResCat" style={{fontWeight: '600', color: 'var(--text-main)', marginTop: '2px'}}>{result.is_multi_category ? <span className="badge" style={{background:'rgba(168,85,247,0.15)',color:'#a855f7',fontWeight:700}}><LineIcon name="arrows-left-right"/> {t('smart_label_multi_category')}</span>
                        : result.category ? <span className="badge" style={{background:'color-mix(in srgb, var(--success) 15%, transparent)',color:'var(--success)',fontWeight:700}}><LineIcon name="tag"/> {result.category}</span>
                        : <span style={{color:'var(--text-muted)',fontStyle:'italic'}}>{t('smart_label_no_cat')}</span>}</div>
            </div>
            <div style={{background: 'var(--bg-base)', padding: '6px 10px', borderRadius: '6px', border: '1px solid var(--border-color)'}}>
                <div style={{fontSize: '12px', color: 'var(--text-muted)', fontWeight: '700'}}>{t('smart_label_sandbox_res_source')}</div>
                <div id="sandboxResSource" style={{marginTop: '2px'}}><SmartLabelSource result={result} labels={{gateway:t('smart_label_sandbox_gateway'),operations:t('sandbox_source_operations'),old:t('sandbox_source_old')}}/></div>
            </div>
        </div>
        <div id="sandboxResExplanation" style={{fontSize: '12px', color: 'var(--text-muted)', fontStyle: 'italic', marginBottom: '12px', padding: '4px 8px', background: 'rgba(var(--accent-rgb),  0.04)', borderLeft: '3px solid var(--accent)', borderRadius: '0 4px 4px 0'}}>{result.is_gateway ? t('smart_label_sandbox_gateway_expl') : result.explanation}</div>
        {!!result.operations?.length && <div id="sandboxOperations" className="sandbox-operations">
            <strong>{t('sandbox_operations_title')}</strong>
            <ul>{result.operations.map(item => <li key={item.id}>
                <span>{new Date(item.date + 'T00:00').toLocaleDateString(document.documentElement.lang || undefined)}</span>
                <b><PrivateText text={item.description}/></b><span>{item.category}</span>
            </li>)}</ul>
            <p>{t('sandbox_operations_hint')}</p>
        </div>}
        {result.source === 'rule' && !!result.mapping_id && <button type="button" className="btn btn-secondary" disabled={pending !== null}
            onClick={() => void forget(result.mapping_id!)}>{t('label_old_name_forget')}</button>}
    </div>}
</div>;
}
