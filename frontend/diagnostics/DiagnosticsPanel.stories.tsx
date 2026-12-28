import {useState} from 'react';
import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect,fn,waitFor,spyOn} from 'storybook/test';
import en from '../../static/i18n/en.json';
import {DiagnosticsPanel,requestDiagnosticsFocus} from './DiagnosticsPanel';
import {errorReporter} from './errorReporter';

const t=(key:string) => (en as Record<string,string>)[key] ?? key;
const actions={mailReport:fn(async (_note:string) => {}),copyReport:fn(async (_note:string) => true),openGitHub:fn(async (_note:string) => {}),
    refreshPreview:fn(async (note:string) => '## Report '+note),clearLogs:fn(async () => {})};
export default {title:'Configuration/Diagnostics',component:DiagnosticsPanel,args:{actions},beforeEach() {
    const prev=window.i18n;window.i18n={...prev,t} as typeof prev;
    return () => {window.i18n=prev;};
}} satisfies Meta<typeof DiagnosticsPanel>;
export const ReportActions:StoryObj<typeof DiagnosticsPanel> = {
    play:async ({canvas,userEvent}) => {
        const note=canvas.getByRole('textbox',{name:en.config_diag_note_label});
        await userEvent.type(note,'Local & offline');
        await userEvent.click(canvas.getByText(en.config_diag_preview_btn));
        await expect(await canvas.findByText('## Report Local & offline')).toBeVisible();
        await userEvent.type(note,' only');
        await userEvent.click(canvas.getByText(en.config_diag_refresh_preview));
        await expect(await canvas.findByText('## Report Local & offline only')).toBeVisible();
        await userEvent.click(canvas.getByText(en.config_diag_clear_btn));
        await expect(actions.clearLogs).toHaveBeenCalledOnce();
        await expect(actions.refreshPreview).toHaveBeenCalledTimes(3);
        await userEvent.click(canvas.getByText(en.config_diag_copy_btn));
        await expect(actions.copyReport).toHaveBeenCalledWith('Local & offline only');
        await userEvent.click(canvas.getByRole('button',{name:en.config_diag_mail_btn}));
        await expect(actions.mailReport).toHaveBeenCalledWith('Local & offline only');
        await userEvent.click(canvas.getByText(en.config_diag_github_btn));
        await expect(actions.openGitHub).toHaveBeenCalledWith('Local & offline only');
        await userEvent.click(canvas.getByText(en.config_diag_hide_preview));
        await expect(canvas.getByRole('button',{name:en.config_diag_preview_btn})).toHaveAttribute('aria-expanded','false');
    },
};
export const OpenIssueDraft:StoryObj<typeof DiagnosticsPanel> = {
    args:{actions:{...actions,openGitHub:note => errorReporter.openGitHubIssue(note)}},
    play:async ({canvas,userEvent}) => {
        const prev=window.open, generate=errorReporter.generateMarkdownReport;
        const open=fn(() => null);
        try {
            window.open=open;errorReporter.generateMarkdownReport=fn(async () => 'Report #1');
            await userEvent.type(canvas.getByRole('textbox'),'Local & private');
            await userEvent.click(canvas.getByText(en.config_diag_github_btn));
            await waitFor(() => expect(open).toHaveBeenCalledOnce());
            await expect(open).toHaveBeenCalledWith('https://github.com/Aschefr/Sesterix/issues/new?title=%5BBug%20Report%5D%20Local%20%26%20private&body=Report%20%231','_blank','noopener,noreferrer');
        } finally {window.open=prev;errorReporter.generateMarkdownReport=generate;}
    },
};

export const BrowserCaptureLifecycle:StoryObj<typeof DiagnosticsPanel> = {
    play:async () => {
        const reporter = {...errorReporter,dispose:null as (()=>void) | null,_consoleLogs:[],_frontendErrors:[],_breadcrumbs:[]};
        const attach = spyOn(window,'addEventListener');
        const output = {warn:fn(),error:fn()};
        const original = output.warn;
        try {
            reporter.init(output);
            const signals = attach.mock.calls.filter(([type]) => ['error','unhandledrejection','pagehide'].includes(type))
                .map(call => (call[2] as AddEventListenerOptions).signal);
            await expect(signals).toHaveLength(3);
            reporter.init(output);
            await expect(reporter._breadcrumbs).toHaveLength(1);
            await expect(output.warn).not.toBe(original);
            reporter.dispose?.();
            await expect(output.warn).toBe(original);
            await expect(signals.every(signal => signal?.aborted)).toBe(true);
        } finally {reporter.dispose?.();attach.mockRestore();}
    },
};

export const NavigationHighlight:StoryObj<typeof DiagnosticsPanel>={
    render:args=>{
        const [mounted,setMounted]=useState(true);
        return <><button onClick={requestDiagnosticsFocus}>Find diagnostics</button>
            <button onClick={()=>setMounted(false)}>Leave settings</button>{mounted && <DiagnosticsPanel {...args}/>}</>;
    },
    play:async({canvas,canvasElement,userEvent})=>{
        const panel=canvasElement.querySelector<HTMLElement>('#configDiagSection')!;
        const scroll=spyOn(panel,'scrollIntoView');
        try {
            await userEvent.click(canvas.getByRole('button',{name:'Find diagnostics'}));
            await waitFor(()=>expect(scroll).toHaveBeenCalledOnce());
            const active=panel.getAnimations()[0];
            await userEvent.click(canvas.getByRole('button',{name:'Leave settings'}));
            if (active) await expect(active.playState).toBe('idle');
        } finally {scroll.mockRestore();}
    },
};
