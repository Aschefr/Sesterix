import {useLayoutEffect} from 'react';
import {leaveBudgetDialogs} from './budgetDialogsLifecycle';
import {BudgetOutlet} from './BudgetOutlet';
import {SuggestionOutlet} from './SuggestionPanel';
import {BudgetIcon as Icon} from './BudgetIcon';
import { useDismissibleMenu } from '../layout/useDismissibleMenu';

import { BudgetEditor, type BudgetEditorActions } from './BudgetEditor';
import {LineIcon} from '../layout/LineIcon';

export interface BudgetActions extends BudgetEditorActions {
    leaveSuggestions?(): void;
    backToView?: string | null;
    showAddForm(): void; openBudgetAutomationsModal(): void; openSuggestions(): void; openDisplayPrefs(): void; openBulkDelete(): void;
}
export interface BudgetProps { actions: BudgetActions; t(key: string): string; back(): void; org: boolean }
const stripEmoji = (label: string) => label.replace(/^[\s\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]+/u, '').trim();
function Header({ actions, t, back }: BudgetProps) {
    const { open, setOpen, wrapper, trigger } = useDismissibleMenu();
    const tools = [
        ['sliders','budget_automations_btn','openBudgetAutomationsModal'], ['bulb','sg_menu','openSuggestions'],
        ['pin','bv_prefs_menu','openDisplayPrefs'], ['trash','budget_btn_bulk_delete','openBulkDelete'],
    ] as const;
    return <div className="bv-header view-header">
        <div className="view-header-title-group" style={{ display: 'flex', alignItems: 'center', gap: 10 }}><h2><LineIcon name="target" size={20} className="view-title-ico" /> <span>{t('budget_title')}</span></h2>
            <button id="btnBudgetsBackToSource" className={'btn btn-secondary toolbar-btn' + (actions.backToView ? ' visible' : '')}
                style={{ display: actions.backToView ? 'inline-flex' : 'none', alignItems: 'center', gap: 6, fontSize: 12.5, height: 34, borderRadius: 8, padding: '0 12px', fontWeight: 600, cursor: 'pointer' }} onClick={back} title={t('btn_back')}><span><LineIcon name="caret-left"/></span> <span>{t('btn_back')}</span></button>
        </div>
        <div className="bv-header-actions"><div className="bv-tools" ref={wrapper}>
            <button type="button" id="bvToolsBtn" ref={trigger} className="btn btn-secondary bv-tools-btn" aria-haspopup="menu" aria-expanded={open} aria-controls="bvToolsMenu" onClick={() => setOpen(previous => !previous)}>
                <Icon name="sliders" /><span>{t('bv_tools')}</span><Icon name="chevronDown" size={14} /></button>
            <div id="bvToolsMenu" className="bv-tools-menu" role="menu" hidden={!open}>
                {tools.map(([icon, label, action]) => <button key={action} type="button" role="menuitem" className={action === 'openBulkDelete' ? 'bv-tools-danger' : undefined} id={action === 'openSuggestions' ? 'budgetAiBtn' : undefined} onClick={() => { setOpen(false); actions[action](); }}>
                    <Icon name={icon} /><span>{action === 'openBudgetAutomationsModal' ? stripEmoji(t(label)) : t(label)}</span></button>)}
            </div>
        </div><button type="button" className="btn btn-primary bv-btn-new" onClick={() => actions.showAddForm()}><Icon name="plus" /><span className="sx-long">{stripEmoji(t('budget_btn_new').replace(/^\+\s*/, ''))}</span><span className="sx-short">{t('sx_add_envelope')}</span></button></div>
    </div>;
}

export function BudgetsScreen(props: BudgetProps) {
    useLayoutEffect(()=>leaveBudgetDialogs,[]);
    return <div className="bv-page"><Header {...props} /><BudgetOutlet id="budgetStatusContainer" style={{ marginBottom: 30 }} />
        <BudgetEditor {...props} />
        <SuggestionOutlet actions={props.actions} />
    </div>;
}
