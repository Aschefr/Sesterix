import {PrivateText} from '../common/privateText';
import {EmojiIcon, IconText} from '../layout/IconText';
import {LineIcon} from '../layout/LineIcon';
import type {CSSProperties} from 'react';
import {occurrenceFlags, type Occurrence} from './series';

export interface SegmentProps {
    tx: Occurrence;
    closed?: boolean;
    automation?: string;
    money(value: number): string;
    t(key: string): string;
    confirm(): void | Promise<void>;
    skip(): void | Promise<void>;
    reconcile(): void | Promise<void>;
    restore(): void | Promise<void>;
    edit(): void;
    toggleClosed(): void;
}

function Action({icon, label, onClick, style}: {icon: string; label: string; onClick(): void; style?: CSSProperties}) {
    return <button className="gantt-popover-item" style={style} onClick={onClick}><EmojiIcon emoji={icon}/> {label}</button>;
}

export function SegmentMenu({tx, closed, automation, money, t, busy, ...actions}: SegmentProps & {busy?: boolean}) {
    const {skipped, reconciled, adjusted, autoSkipped} = occurrenceFlags(tx);
    const review = reconciled && tx.needs_review;
    const date = tx.date_operation.split('T')[0].split('-').reverse().join('/');
    const label = (name: string) => t('rec_popover_action_' + name);
    const confidence = Math.round(tx.confidence_score || 0);
    return <>
        <div style={{padding:'6px 10px',borderBottom:'1px solid var(--border-color)',marginBottom:4}}>
            <div style={{fontSize:12,fontWeight:700,color:'var(--text-muted)',display:'flex',alignItems:'center',justifyContent:'space-between'}}>
                <span>{t('rec_popover_title')}</span>
                {(adjusted || autoSkipped) && <span style={{display:'inline-block',fontSize:12,background:adjusted ? 'rgba(var(--accent-rgb), .15)' : 'color-mix(in srgb, var(--warning) 15%, transparent)',
                    color:adjusted ? 'var(--accent)' : 'var(--warning)',padding:'1px 6px',borderRadius:4,marginLeft:6}}>
                    <IconText text={adjusted ? '⚡ '+t('rec_status_auto_adjusted') : '⏭️ '+t('rec_status_auto_skipped')}/></span>}
            </div>
            <div style={{fontSize:12,fontWeight:600,color:'var(--text-main)',marginTop:4,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}><PrivateText text={tx.description}/></div>
            <div style={{fontSize:12,color:'var(--text-muted)',marginTop:2}}><LineIcon name="calendar-blank"/> {date} • <span className="privacy-blur">{money(tx.amount)}</span></div>
            {review && <div className="rec-segment-banner review">
                <strong><span><LineIcon name="warning"/></span><span>{t('rec_segment_uncertain').replace('{conf}', String(confidence))}</span></strong>
                <div>{t('rec_segment_verify')}</div></div>}
            {automation && <div className="rec-segment-banner automation">
                <strong><span><LineIcon name="gear-six"/></span><span>{t('rec_popover_automation_title')}</span></strong>
                <div>{automation}</div></div>}
        </div>
        <fieldset disabled={busy} style={{border:0,margin:0,padding:0,minWidth:0}}>
        <div style={{display:'flex',flexDirection:'column',gap:2}}>
            {review && <Action icon="✅" label={label('confirm_recon')} onClick={actions.confirm} style={{color:'var(--success)',fontWeight:700,background:'color-mix(in srgb, var(--success) 8%, transparent)'}}/>}
            {!reconciled && <Action icon={skipped ? '↩️' : '⏭️'} label={label(skipped ? 'unskip' : 'skip')} onClick={actions.skip}/>}
            {!skipped && <Action icon={reconciled ? '🔓' : '✅'} label={label(reconciled ? 'unreconcile' : 'reconcile')} onClick={actions.reconcile}/>}
            {adjusted && <Action icon="↩️" label={label('restore_forecast')} onClick={actions.restore} style={{color:'var(--accent)',fontWeight:600}}/>}
            <Action icon="✏️" label={label('edit')} onClick={actions.edit}/>
            {closed !== undefined && <Action icon={closed ? '🔓' : '🛑'} label={label(closed ? 'reopen_sub' : 'close_sub')} onClick={actions.toggleClosed}/>}
        </div>
        </fieldset>
    </>;
}
