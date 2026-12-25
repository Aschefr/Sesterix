import {wholeText} from '../../.storybook/wholeText';
import type {Meta, StoryObj} from '@storybook/react-vite';
import {expect, fireEvent, waitFor, within} from 'storybook/test';
import {useLayoutEffect, useState} from 'react';
import en from '../../static/i18n/en.json';
import {seriesDetails} from './details';
import type {Occurrence} from './series';
import {seriesDialogs} from './seriesDialogs';
import {SegmentPopover} from './SegmentPopover';
import {timelineActions} from './timelineActions';
import styles from './recurrences.css?inline';

const t=(key:string)=>(en as Record<string,string>)[key] ?? key;
const initial:Occurrence={id:8,recurrence_id:4,description:'Music & books',amount:-12.75,date_operation:'2026-02-01'};
const template={id:4,description:initial.description,frequency:'Monthly',amount:initial.amount,is_closed:false};
const paths={
    skip:'/api/transactions/8/toggle_skip',
    reconcile:'/api/transactions/8/toggle_reconciliation',
    confirm:'/api/autopilot/review/8/validate?force_keep_current=true',
    restore:'/api/recurrences/transactions/8/restore-amount',
    close:'/api/recurrences/4/close',
    reopen:'/api/recurrences/4/reopen',
};

function Workflow({adjusted=false}:{adjusted?:boolean}) {
    const [fixture]=useState(()=>{
        const tx:Occurrence=adjusted ? {...initial,amount:-12.79,comment:'Auto-adjusted',needs_review:true,confidence_score:72,
            reconciliation_date:'2026-02-02'} : {...initial};
        return {
            tx, series:{...template}, calls:[] as {path:string;payload:unknown}[],
            release:undefined as (()=>void) | undefined,
        };
    });
    const [display,setDisplay]=useState({...fixture.tx});
    const [closed,setClosed]=useState(false);
    const [edited,setEdited]=useState<Occurrence>();
    const [undo,setUndo]=useState<number>();
    const [calls,setCalls]=useState<typeof fixture.calls>([]);
    const [host]=useState(()=>({
        ...timelineActions,...seriesDetails,...seriesDialogs,
        allTransactions:[{...fixture.tx}],templates:[{...fixture.series}],getAutoSkipStatus:()=>null,
        async loadData() {
            this.allTransactions=[{...fixture.tx}];
            this.templates=[{...fixture.series}];
            setDisplay(this.allTransactions[0]);
            setClosed(this.templates[0].is_closed);
        },
    }));
    useLayoutEffect(()=>{
        const stubs={
            API:{async post(path:string,payload:unknown) {
                fixture.calls.push({path,payload});
                setCalls([...fixture.calls]);
                switch (path) {
                case paths.skip:
                    if(fixture.calls.length===1) await new Promise<void>(resolve=>{fixture.release=resolve;});
                    fixture.tx.is_skipped=!fixture.tx.is_skipped;
                    fixture.tx.reconciliation_date=fixture.tx.is_skipped ? '2026-02-02' : null;
                    break;
                case paths.reconcile:
                    fixture.tx.reconciliation_date=fixture.tx.reconciliation_date ? null : '2026-02-02';
                    break;
                case paths.confirm: fixture.tx.needs_review=false; break;
                case paths.restore:
                    fixture.tx.amount=fixture.series.amount;
                    fixture.tx.comment=`Rétabli montant prévu (${fixture.series.amount.toFixed(2)} €)`;
                    break;
                case paths.close: fixture.series.is_closed=true; break;
                case paths.reopen: fixture.series.is_closed=false; break;
                default: throw new Error(`Requête inattendue ${path}`);
                }
                return {action_id:fixture.calls.length};
            }},
            i18n:{t},formatCurrency:(value:number)=>value.toFixed(2),
            app:{refreshSidebar:async()=>{}},BankSyncView:undefined,
            FormView:{openEdit:setEdited},showToast:()=>{},
            showUndoToast:(_message:string,id:number)=>setUndo(id),
        };
        const previous=new Map(Object.keys(stubs).map(key=>[key,Object.getOwnPropertyDescriptor(window,key)]));
        Object.assign(window,stubs);
        return ()=>{
            for(const [key,descriptor] of previous) {
                if(descriptor) Object.defineProperty(window,key,descriptor);
                else Reflect.deleteProperty(window,key);
            }
        };
    },[fixture]);
    return <>
        <style>{styles}</style>
        <SegmentPopover/>
        <button onClick={event=>host.showSegmentPopover(8,4,event.currentTarget)}>Occurrence</button>
        <button onClick={event=>{event.stopPropagation();fixture.release?.();}}>Finish request</button>
        <output aria-label="Occurrence state">
            {display.amount.toFixed(2)} | {display.is_skipped ? 'Skipped' : display.reconciliation_date ? 'Reconciled' : 'Pending'}
            {display.needs_review ? ' | Review' : ''} | {closed ? 'Closed' : 'Open'}
        </output>
        <output aria-label="Requests">{JSON.stringify(calls)}</output>
        <output aria-label="Editor input">{edited && JSON.stringify(edited)}</output>
        <output aria-label="Undo action">{undo}</output>
    </>;
}

export default {title:'Écrans/Récurrences/Actions de l’échéance',component:Workflow,parameters:{privacyExample:'output'}} satisfies Meta<typeof Workflow>;
type Story=StoryObj<typeof Workflow>;

function menuTools({canvasElement,canvas,userEvent}:Parameters<NonNullable<Story['play']>>[0]) {
    const body=within(canvasElement.ownerDocument.body);
    return {
        body,
        async select(action:string) {
            await userEvent.click(canvas.getByRole('button',{name:'Occurrence'}));
            const menu=await body.findByRole('dialog',{name:t('rec_popover_title')});
            await userEvent.click(within(menu).getByRole('button',{name:new RegExp(t('rec_popover_action_'+action).replace(/[()]/g,'\\$&')+'$','i')}));
        },
        gone:()=>waitFor(()=>expect(body.queryByRole('dialog')).toBeNull()),
        state:()=>canvas.getByLabelText('Occurrence state'),
        requests:()=>JSON.parse(canvas.getByLabelText('Requests').textContent || '[]'),
    };
}

export const SkipRestoreReconcileAndUndo:Story={
    play:async context=>{
        const {canvas,userEvent}=context;
        const {body,select,gone,state,requests}=menuTools(context);
        await select('skip');
        const pending=body.getByRole('dialog',{name:t('rec_popover_title')});
        await expect(pending).toHaveAttribute('aria-busy','true');
        await expect(within(pending).getByRole('button',{name:/skip/i})).toBeDisabled();
        await expect(state()).toHaveTextContent('-12.75 | Pending');
        await userEvent.click(canvas.getByRole('button',{name:'Finish request'}));
        await gone();
        await expect(state()).toHaveTextContent('-12.75 | Skipped');
        await select('unskip');
        await gone();
        await expect(state()).toHaveTextContent('-12.75 | Pending');
        await select('reconcile');
        await gone();
        await expect(state()).toHaveTextContent('-12.75 | Reconciled');
        await expect(canvas.getByLabelText('Undo action')).toHaveTextContent('3');
        await select('unreconcile');
        await gone();
        await expect(state()).toHaveTextContent('-12.75 | Pending');
        await expect(requests().map(({path}:{path:string})=>path)).toEqual([paths.skip,paths.skip,paths.reconcile,paths.reconcile]);
    },
};

export const ConfirmRestoreAmountAndEdit:Story={
    args:{adjusted:true},
    play:async context=>{
        const {canvas}=context;
        const {select,gone,state,requests}=menuTools(context);
        await select('confirm_recon');
        await gone();
        await expect(state()).toHaveTextContent('-12.79 | Reconciled | Open');
        await select('restore_forecast');
        await gone();
        await expect(state()).toHaveTextContent('-12.75 | Reconciled | Open');
        await select('edit');
        await gone();
        await expect(JSON.parse(canvas.getByLabelText('Editor input').textContent || '{}')).toMatchObject({
            id:8,recurrence_id:4,date_operation:'2026-02-01',amount:-12.75,reconciliation_date:'2026-02-02',
        });
        await expect(requests()).toEqual([{path:paths.confirm,payload:{}},{path:paths.restore}]);
    },
};

export const CancelCloseAndReopen:Story={
    play:async context=>{
        const {userEvent,canvas}=context;
        const {body,select,gone,state,requests}=menuTools(context);
        await select('close_sub');
        let dialog=within(await body.findByRole('dialog',{name:t('rec_close_title')}));
        await userEvent.click(dialog.getByRole('button',{name:t('btn_cancel')}));
        await gone();
        await expect(requests()).toEqual([]);

        await select('close_sub');
        dialog=within(await body.findByRole('dialog',{name:t('rec_close_title')}));
        await expect(dialog.getByText(wholeText('Music & books (-12.75)'))).toBeVisible();
        await userEvent.click(dialog.getByRole('radio',{name:t('rec_close_option_custom')}));
        const date=dialog.getByLabelText(t('rec_close_option_custom'),{selector:'input[type=date]'});
        const closureDate='2026-03-15';
        await fireEvent.change(date,{target:{value:closureDate}});
        await userEvent.click(dialog.getByRole('button',{name:t('rec_close_confirm_btn')}));
        await gone();
        await expect(state()).toHaveTextContent('-12.75 | Pending | Closed');
        await expect(requests()).toEqual([{path:paths.close,payload:{closure_date:closureDate}}]);

        await select('reopen_sub');
        await body.findByRole('dialog',{name:t('rec_reopen_confirm_title')});
        await userEvent.keyboard('{Escape}');
        await gone();
        await expect(requests()).toHaveLength(1);
        await select('reopen_sub');
        dialog=within(await body.findByRole('dialog',{name:t('rec_reopen_confirm_title')}));
        await userEvent.click(dialog.getByRole('button',{name:t('btn_confirm')}));
        await gone();
        await expect(state()).toHaveTextContent('-12.75 | Pending | Open');
        await expect(canvas.getByLabelText('Undo action')).toHaveTextContent('2');
        await expect(requests()).toEqual([{path:paths.close,payload:{closure_date:closureDate}},{path:paths.reopen}]);
    },
};
