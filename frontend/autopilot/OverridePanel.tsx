import {createRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState} from 'react';
import {CategoryTrigger} from '../categories/CategoryTrigger';
import {categoryPicker} from '../categories/categoryPicker';
import {gatewayHint} from '../banking/gatewayHint';
import {Icon} from './AutomationSettings';
import {ForecastChoices} from './ForecastChoices';
import type {Forecast} from './ReviewQueue';

export interface OverrideValues {
    description:string|null;
    category:string|null;
    amount:number|null;
    forecastId:number|null;
}

interface Classification {category?:string; source?:string}

export interface OverrideSession {
    mode:'decision'|'review';
    description:string;
    category:string;
    amount:number;
    rawLabel?:string|null;
    isDebit:boolean;
    aiEnabled:boolean;
    forecasts?:Forecast[];
    link?(id:number):Promise<void>;
    classify(description:string, amount:number|null):Promise<Classification|undefined>;
    submit(values:OverrideValues):Promise<boolean>;
}

interface PanelActions {
    submit():Promise<void>;
    classify():Promise<void>;
    selectForecast(id:number, description:string, category?:string):void;
}

const panelActions = createRef<PanelActions>();
export const overridePanel = createRef<PanelActions & {open(session:OverrideSession):void; close():void}>();

export function OverridePanelHost({t}:{t(key:string):string}) {
    const [active,setActive] = useState<{session:OverrideSession; revision:number}|null>(null);
    const revision = useRef(0);

    useImperativeHandle(overridePanel, () => ({
        open:session => setActive({session, revision:++revision.current}),
        close:() => setActive(null),
        submit:async () => { await panelActions.current?.submit(); },
        classify:async () => { await panelActions.current?.classify(); },
        selectForecast:(...args) => panelActions.current?.selectForecast(...args),
    }), []);

    if (!active) return null;
    return <OverridePanel key={active.revision} session={active.session} t={t}
        close={() => setActive(current => current === active ? null : current)}/>;
}

const expenseTypes = ['expense_var','expense_fixed'];
const incomeTypes = ['income'];

function parseAmount(value:string) {
    const amount = parseFloat(value);
    return Number.isNaN(amount) ? null : amount;
}

function OverridePanel({session,close,t}:{session:OverrideSession;close():void;t(key:string):string}) {
    const [description,setDescription] = useState(session.description);
    const [category,setCategory] = useState(session.category);
    const [amount,setAmount] = useState(String(Math.abs(session.amount || 0)));
    const [forecastId,setForecastId] = useState<number|null>(null);
    const [gateway,setGateway] = useState(false);
    const [classifying,setClassifying] = useState(false);
    const [saving,setSaving] = useState(false);
    const descriptionRef = useRef<HTMLInputElement>(null);
    const overlay = useRef<HTMLDivElement>(null);
    const live = useRef(false);
    const requests = useRef({classify:false, submit:false});
    const isIncome = !session.isDebit;
    const allowedTypes = isIncome ? incomeTypes : expenseTypes;
    const review = session.mode === 'review';

    useLayoutEffect(() => {
        live.current = true;
        const opener = document.activeElement;
        const panel = overlay.current;
        descriptionRef.current?.focus();
        descriptionRef.current?.select();
        return () => {
            live.current = false;
            const focused = document.activeElement;
            if (opener instanceof HTMLElement && opener.isConnected &&
                (focused === document.body || panel?.contains(focused) || focused?.closest('#categoryPickerPopover'))) opener.focus();
        };
    }, []);

    useEffect(() => {
        const onEscape = (event:KeyboardEvent) => {
            if (event.key !== 'Escape' || event.defaultPrevented) return;
            const picker = categoryPicker._current;
            if (picker && !overlay.current?.contains(picker.triggerEl)) return;
            event.preventDefault();
            event.stopPropagation();
            if (picker) {
                categoryPicker.close();
                picker.triggerEl.focus();
            } else {
                close();
            }
        };
        window.addEventListener('keydown',onEscape,true);
        return () => window.removeEventListener('keydown',onEscape,true);
    }, [close]);

    useEffect(() => {
        if (!session.rawLabel?.trim()) return;
        let current = true;
        void gatewayHint.isGateway(session.rawLabel).then(result => { if (current) setGateway(result); });
        return () => { current = false; };
    }, [session.rawLabel]);

    function applyCategory(value:string) {
        const match = categoryPicker._findCategory(value);
        if (match && !allowedTypes.includes(match.type)) return;
        categoryPicker.setValue('overrideCategory', value, true);
        setCategory(value);
    }

    function selectForecast(id:number, label:string, forecastCategory?:string) {
        setForecastId(id);
        setDescription(label);
        if (forecastCategory) applyCategory(forecastCategory);
        showToast(t('autopilot_toast_forecast_selected').replace('{desc}',label),'info');
    }

    async function classify() {
        if (requests.current.classify) return;
        const label = description.trim();
        if (!label) {
            showToast(t('smart_label_enter_name_first'),'warning');
            return;
        }
        requests.current.classify = true;
        setClassifying(true);
        try {
            const result = await session.classify(label,parseAmount(amount));
            if (!live.current || !result) return;
            if (!result.category) {
                showToast(t('smart_label_no_category_found'),'info');
                return;
            }
            const match = categoryPicker._findCategory(result.category);
            if (match && !allowedTypes.includes(match.type)) {
                const message = t(isIncome ? 'autopilot_override_incompatible_income' : 'autopilot_override_incompatible_expense');
                showToast(message.replace('{category}',result.category),'warning');
                return;
            }
            applyCategory(result.category);
            showToast(t(result.source === 'ai' ? 'smart_label_ai_suggested' : 'smart_label_suggested_success'),'success');
        } catch {
            if (live.current) showToast(t('autopilot_toast_ai_error'),'error');
        } finally {
            requests.current.classify = false;
            if (live.current) setClassifying(false);
        }
    }

    async function submit() {
        if (requests.current.submit) return;
        requests.current.submit = true;
        setSaving(true);
        try {
            if (await session.submit({
                description:description.trim() || null,
                category:category.trim() || null,
                amount:parseAmount(amount),
                forecastId,
            }) && live.current) close();
        } finally {
            requests.current.submit = false;
            if (live.current) setSaving(false);
        }
    }

    useImperativeHandle(panelActions, () => ({submit,classify,selectForecast}));

    const submitOnEnter = (event:React.KeyboardEvent) => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) void submit();
    };

    return <div ref={overlay} id="apOverrideModal" className="modal-overlay ap-override-overlay" style={{display:'flex'}}
        onClick={event => { if (event.target === event.currentTarget) close(); }}>
        <div className="modal modal-content ap-override-modal" role="dialog" aria-modal="true"
            aria-labelledby="apOverrideTitle" aria-describedby="apOverrideSubtitle">
            <div className="ap-override-header">
                <div className="ap-override-title-group">
                    <div className="ap-override-icon-badge"><Icon name="pencil-simple" size={14}/></div>
                    <div>
                        <h3 id="apOverrideTitle" className="ap-override-title">{t(review ? 'autopilot_review_modal_title' : 'autopilot_override_modal_title')}</h3>
                        <p id="apOverrideSubtitle" className="ap-override-subtitle">{t(review ? 'autopilot_review_modal_subtitle' : 'autopilot_override_modal_subtitle')}</p>
                    </div>
                </div>
                <button type="button" className="ap-override-close-btn" onClick={close} title={t('btn_close')} aria-label={t('btn_close')}>&times;</button>
            </div>

            <div className="ap-override-body">
                {!!session.forecasts?.length && session.link && <div id="overrideCandidateForecastsContainer" style={{marginBottom:16}}>
                    <ForecastChoices forecasts={session.forecasts} link={session.link} t={t}
                        select={forecast => selectForecast(forecast.id,forecast.description,forecast.category)}/>
                </div>}
                <div className="ap-override-field">
                    <div className="ap-override-label-row">
                        <label htmlFor="overrideDescription" className="ap-override-label">{t('autopilot_override_field_label')}</label>
                        <span className="ap-override-label-hint">{t('autopilot_override_label_hint')}</span>
                    </div>
                    <div className="ap-override-input-wrap">
                        <input ref={descriptionRef} id="overrideDescription" className="input-styled" autoComplete="off"
                            value={description} onChange={event => setDescription(event.target.value)} onKeyDown={submitOnEnter}/>
                    </div>
                </div>
                <div className="ap-override-field">
                    <div className="ap-override-label-row">
                        <span id="overrideCategoryLabel" className="ap-override-label">{t('autopilot_override_field_category')}</span>
                        <span className="ap-override-label-hint">{t('autopilot_override_cat_hint')}</span>
                    </div>
                    <div style={{display:'flex',gap:8,alignItems:'center'}}>
                        <div id="overrideCategoryContainer" role="group" aria-labelledby="overrideCategoryLabel" style={{flex:1}}>
                            <CategoryTrigger picker={categoryPicker} options={{
                                id:'overrideCategory', value:session.category, onChange:setCategory, allowedTypes,
                                direction:isIncome ? 'credit' : 'debit', inputClass:'input-styled', placeholder:t('cat_picker_select'),
                            }}/>
                        </div>
                        <button type="button" id="btnOverrideAiClassify" className="ap-override-ai-btn" disabled={classifying}
                            onClick={() => void classify()} title={t(session.aiEnabled ? 'smart_label_ai_suggest_cat_tooltip' : 'smart_label_auto_classify_tooltip')}>
                            <Icon name={classifying ? 'hourglass' : 'sparkle'} size={14}/>
                        </button>
                    </div>
                </div>
                <div className="ap-override-field">
                    <div className="ap-override-label-row">
                        <label htmlFor="overrideAmount" className="ap-override-label">{t('autopilot_override_field_amount')}</label>
                        <span className="ap-override-label-hint">{t('autopilot_override_amount_hint')}</span>
                    </div>
                    <div className="ap-override-input-wrap">
                        <input type="number" id="overrideAmount" step="0.01" className="input-styled privacy-blur"
                            style={{paddingRight:32,fontWeight:600}} value={amount} onChange={event => setAmount(event.target.value)} onKeyDown={submitOnEnter}/>
                        <span className="ap-override-input-icon" style={{fontWeight:700}}>€</span>
                    </div>
                </div>
                {gateway && <div id="overrideGatewayNote" className="gw-note">
                    <Icon name="info" size={15}/><div>
                        <div className="gw-note-title">{t('gateway_learn_title')}</div>
                        <div className="gw-note-text">{t('gateway_learn_text')}</div>
                    </div>
                </div>}
            </div>
            <div className="ap-override-footer">
                <button type="button" className="btn btn-secondary" onClick={close}>{t('btn_cancel')}</button>
                <button type="button" id="btnSubmitOverride" className={saving ? 'btn btn-primary is-loading' : 'btn btn-primary'}
                    disabled={saving} onClick={() => void submit()} style={{display:'inline-flex',alignItems:'center',gap:6}}>
                    <Icon name="floppy-disk" size={14}/><span>{t('btn_save')}</span>
                </button>
            </div>
        </div>
    </div>;
}
