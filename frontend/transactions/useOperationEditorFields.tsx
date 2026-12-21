import type {PendingTransfer} from './PendingTransfers';
import {initialSchedule, type Schedule} from './recurrenceFields';
import type {AttachmentProps} from './OperationAttachments';
import type {EnvelopeProps} from './OperationEnvelope';
import type {Category} from '../categories/types';
import {permissiveMatch} from '../common/format';
import {categoryOptions} from './OperationOptions';
import type {DescriptionProps} from './OperationDescription';
import {useEffect, useMemo, useRef, useState} from 'react';
import {offsetDate} from './offsetDate';
import {convertAmount, findExchangeRate, type ExchangeRate} from './operationCurrency';
import type {TransferDestinationProps} from './TransferDestination';

type Profile = TransferDestinationProps['profiles'][number];
export interface EditorAccount {id: number; name: string; currency?: string; is_closed?: boolean}
interface ReviewSource {id: number; raw?: string; type?: string}
export interface ReviewContext {isManual?:boolean;
    decisionId?:number; txId?:number | null; batchId?:string; decisionType?:string; action?:string;
    confidenceScore?:number; inferredType?:string; isReview?:boolean; targetForecastId?:number;
}
export interface EditorServices {
    attachment?: Pick<AttachmentProps,'upload'|'report'|'url'|'open'>;
    money?(amount: number, currency?: string): string;
    savePreference?(key: 'form_keep_open' | 'form_clear_after_save', enabled: boolean): void;
    labelKind?(label: string): Promise<{gateway: boolean; generalist: boolean}>;
    rates(): Promise<ExchangeRate[]>;
    recipientAccounts: TransferDestinationProps['accounts'];
    t(key: string): string;
    pendingWarning(name: string): string;
    baseCurrency(): string;
}

const defaults: EditorServices = {
    rates: async () => [], recipientAccounts: async () => [],
    t: key => key === 'error_loading' ? 'Erreur de chargement' : key,
    pendingWarning: name => name ? `Ce virement sera en attente de validation sur le profil ${name}.`
        : 'Ce virement sera en attente de validation sur le profil destinataire.',
    baseCurrency: () => 'EUR',
};

interface Fields {
    pendingTransfers: PendingTransfer[] | null;
    schedule: Schedule;
    bimonthly: boolean;
    seriesId?: number;
    reconciledSeries: boolean;
    propagation: boolean;
    budgets: EnvelopeProps['budgets'];
    budget: string;
    attachments: string;
    attachmentRevision: number;
    attachmentsEnabled: boolean;
    discrepancy: boolean;
    advanced: boolean;
    saving: boolean;
    keepOpen: boolean;
    clearAfterSave: boolean;
    lastSavedId: number | null;
    saved: boolean;
    recurring: boolean;
    skipped: boolean;
    categories: Category[];
    category: string;
    categorySearch: string;
    creatingCategory: boolean;
    newCategoryName: string;
    categoryBusy: boolean;
    categoryAiEnabled: boolean;
    description: string;
    history: DescriptionProps['history'];
    original?: DescriptionProps['original'];
    operationDate: string;
    entryDate: string;
    reconciliationDate: string;
    salary: boolean;
    checkSlip: string;
    checkSlipEnabled: boolean;
    ghost: boolean;
    reviewSource?: ReviewSource;
    reviewContext: ReviewContext | null;
    reviewRevision: number;
    gateway: boolean;
    generalist: boolean;
    learnRule: boolean;
    open: boolean;
    /** Champs remplis d'après une capture, à vérifier */
    filled: boolean;
    type: string;
    typeLabel: string;
    amount: string;
    symbol: string;
    accounts: EditorAccount[];
    from: string;
    to: string;
    closedSuffix: string;
    profiles: Profile[];
    cross: boolean;
    recipient?: {profile: string; name: string; account: string};
    foreign: boolean;
    originalAmount: string;
    originalCurrency: string;
    rateInput: string;
    effectiveRate?: number;
    rateTarget: string;
    busy: boolean;
    rateError: boolean;
}

const initialFields: Fields = {
    pendingTransfers:null, schedule:initialSchedule(undefined), bimonthly:false, seriesId:undefined, reconciledSeries:false, propagation:false,
    budgets: [], budget: '', attachments: '', attachmentRevision: 0, attachmentsEnabled: false, discrepancy: false,
    advanced: false, saving: false, keepOpen: false, clearAfterSave: false, saved: false, lastSavedId: null, recurring: false, skipped: false,
    categories: [], category: '', categorySearch: '', creatingCategory: false, newCategoryName: '', categoryBusy: false, categoryAiEnabled: false,
    description: '', history: {}, original: undefined,
    operationDate: '', entryDate: '', reconciliationDate: '',
    salary: false, checkSlip: '', checkSlipEnabled: false,
    ghost: false, reviewSource: undefined, reviewContext: null, reviewRevision: 0, gateway: false, generalist: false, learnRule: true,
    open: false, filled: false, type: 'neutral', typeLabel: 'neutral',
    amount: '', symbol: '€', accounts: [], from: '', to: '', closedSuffix: ' (Fermé)',
    profiles: [], cross: false, foreign: false, originalAmount: '', originalCurrency: 'USD',
    rateInput: '', rateTarget: 'EUR', busy: false, rateError: false,
};

export type EditorFields = ReturnType<typeof useOperationEditorFields>['adapter'];

export function useOperationEditorFields(services = defaults, onAccountsChanged?: () => void) {
    const [fields, setFields] = useState(initialFields);
    // Le contrôleur lit le brouillon avant la prochaine validation du rendu React.
    const draft = useRef(fields);
    const revision = useRef(0);
    const reviewRevision = useRef(0);
    const callbacks = useRef({services, onAccountsChanged});
    useEffect(() => { callbacks.current = {services, onAccountsChanged}; }, [services, onAccountsChanged]);
    useEffect(() => () => { revision.current++; reviewRevision.current++; }, []);

    const adapter = useMemo(() => {
        function update(change: Partial<Fields>) {
            draft.current = {...draft.current, ...change};
            setFields(draft.current);
        }

        function targetCurrency() {
            const {accounts, from} = draft.current;
            return accounts.find(account => String(account.id) === from)?.currency || callbacks.current.services.baseCurrency();
        }

        function applyRate(change: Pick<Fields, 'effectiveRate'> & Partial<Fields>) {
            const amount = convertAmount(change.originalAmount ?? draft.current.originalAmount, change.effectiveRate);
            update(amount === undefined ? change : {...change, amount});
        }

        async function refreshRate(pairChanged = false) {
            const {foreign, originalCurrency: from} = draft.current;
            if (!foreign) return;
            const to = targetCurrency();
            const request = ++revision.current;
            update({
                rateTarget: to, busy: true, rateError: false,
                ...(pairChanged ? {effectiveRate: undefined, rateInput: ''} : {}),
            });
            try {
                const rows = from === to ? [] : await callbacks.current.services.rates();
                if (revision.current !== request) return;
                const rate = findExchangeRate(rows, from, to);
                if (rate) applyRate({effectiveRate: rate, rateInput: rate.toFixed(4)});
            } catch (error) {
                if (revision.current === request) {
                    update({rateError: true});
                    console.error('Échec du chargement des taux de change locaux', error);
                }
            } finally {
                if (revision.current === request) update({busy: false});
            }
        }

        function setAccounts(change: Partial<Pick<Fields, 'from' | 'to' | 'accounts' | 'closedSuffix'>>) {
            const previous = targetCurrency();
            const accounts = change.accounts ?? draft.current.accounts;
            const available = (id: string) => accounts.some(account => String(account.id) === id) ? id : '';
            update({...change,
                from: available(change.from ?? draft.current.from),
                to: available(change.to ?? draft.current.to),
            });
            if (draft.current.foreign && targetCurrency() !== previous) void refreshRate(true);
        }

        function resetCurrency(originalAmount?: number | null, originalCurrency?: string | null) {
            revision.current++;
            const amount = parseFloat(draft.current.amount);
            const rate = originalAmount && Number.isFinite(amount) ? Math.abs(amount / originalAmount) : undefined;
            update({
                foreign: originalAmount != null, originalAmount: originalAmount == null ? '' : String(originalAmount),
                originalCurrency: originalCurrency || 'USD', effectiveRate: rate, rateInput: rate?.toFixed(4) ?? '',
                rateTarget: targetCurrency(), busy: false, rateError: false,
            });
        }

        function setReviewSource(source: ReviewSource | undefined, context: ReviewContext | null) {
            const request = ++reviewRevision.current;
            update({reviewSource: source, reviewContext: context, reviewRevision: request, gateway: false, generalist: false, learnRule: true});
            if (context && source?.raw && callbacks.current.services.labelKind) {
                void callbacks.current.services.labelKind(source.raw).then(({gateway, generalist}) => {
                    if (request !== reviewRevision.current) return;
                    // Enseigne généraliste : la règle n'est créée que si l'utilisateur coche la case
                    if (gateway || generalist) update({gateway, generalist: !gateway && generalist, learnRule: false});
                });
            }
        }

        return {
            read: () => draft.current,
            setReviewSource,
            loadPreferences: (keepOpen: boolean, clearAfterSave: boolean) => update({keepOpen, clearAfterSave}),
            setKeepOpen(keepOpen: boolean) {
                update({keepOpen, lastSavedId: keepOpen ? draft.current.lastSavedId : null});
                callbacks.current.services.savePreference?.('form_keep_open', keepOpen);
            },
            toggleClearAfterSave() {
                const clearAfterSave = !draft.current.clearAfterSave;
                update({clearAfterSave});
                callbacks.current.services.savePreference?.('form_clear_after_save', clearAfterSave);
            },
            setLastSavedId: (lastSavedId: number | null) => update({lastSavedId}),
            setSaved: (saved: boolean) => update({saved}),
            setOccurrence: (recurring: boolean, skipped: boolean) => update({recurring, skipped}),
            toggleSkipped: () => update({skipped: !draft.current.skipped}),
            setPendingTransfers: (pendingTransfers: PendingTransfer[] | null) => update({pendingTransfers}),
            initializeSchedule(tx: Parameters<typeof initialSchedule>[0], bimonthly: boolean, reconciledSeries = false) {
                update({schedule: initialSchedule(tx, draft.current.schedule.frequency, bimonthly), bimonthly,
                    seriesId:tx?.recurrence_id ?? undefined, reconciledSeries});
            },
            changeSchedule(patch: Partial<Schedule>) {
                update({schedule: {...draft.current.schedule, ...patch}});
                if ('enabled' in patch || 'limit' in patch) callbacks.current.onAccountsChanged?.();
            },
            setPropagation: (propagation:boolean) => update({propagation}),
            setBudgets: (budgets: EnvelopeProps['budgets']) => update({budgets}),
            setBudget: (budget: string) => update({budget}),
            resetAttachments: (attachments = '') => update({attachments, attachmentRevision: draft.current.attachmentRevision + 1}),
            setAttachments: (attachments: string) => update({attachments}),
            setAttachmentsEnabled: (attachmentsEnabled: boolean) => update({attachmentsEnabled}),
            setDiscrepancy: (discrepancy: boolean) => update({discrepancy}),
            setCategories: (categories: Category[]) => update({categories}),
            setCategory: (category: string) => update({category}),
            setCategorySearch: (categorySearch: string) => update({categorySearch}),
            editCategory: (creatingCategory: boolean, newCategoryName = '') => update({creatingCategory, newCategoryName}),
            setNewCategoryName: (newCategoryName: string) => update({newCategoryName}),
            setCategoryAiEnabled: (categoryAiEnabled: boolean) => update({categoryAiEnabled}),
            setCategoryBusy: (categoryBusy: boolean) => update({categoryBusy}),
            categoryOptions() {
                const {categories, category, categorySearch, type} = draft.current;
                return categoryOptions(categories, type, category, callbacks.current.services.t('opt_no_category'),
                    name => !categorySearch || permissiveMatch(name, categorySearch));
            },
            setDescription: (description: string) => update({description}),
            setDescriptionHistory: (history: DescriptionProps['history']) => update({history}),
            setOriginalDescription: (original: DescriptionProps['original']) => update({original}),
            setDates: (dates: Partial<Pick<Fields, 'operationDate' | 'entryDate' | 'reconciliationDate'>>) => update(dates),
            stepDate(field: 'operationDate' | 'reconciliationDate', days: number) {
                const value = offsetDate(draft.current[field] || new Date().toISOString().slice(0, 10), days);
                if (value) update({[field]: value});
            },
            setSalary: (salary: boolean) => update({salary}),
            setCheckSlip: (checkSlip: string) => update({checkSlip}),
            setCheckSlipEnabled: (checkSlipEnabled: boolean) => update({checkSlipEnabled}),
            setGhost: () => update({ghost: true}),
            setFilled: (filled: boolean) => update({filled}),
            toggleReview() {
                const {reviewSource: source, reviewContext} = draft.current;
                if (source) setReviewSource(source, reviewContext ? null : {txId: source.id, isManual: true, inferredType: source.type || 'expense_var'});
            },
            setLearnRule(learnRule: boolean) { if (!draft.current.gateway) update({learnRule}); },
            reset() {
                revision.current++;
                reviewRevision.current++;
                const {open, accounts, closedSuffix, symbol, history, categories, budgets, pendingTransfers} = draft.current;
                update({...initialFields, open, accounts, closedSuffix, symbol, history, categories, budgets, pendingTransfers, schedule:initialSchedule(undefined,draft.current.schedule.frequency,draft.current.bimonthly), attachmentRevision:draft.current.attachmentRevision + 1});
            },
            setOpen(open: boolean, extraAdvanced = false) {
                const {salary, keepOpen, reconciliationDate, checkSlip} = draft.current;
                update({open, advanced: open && !!(extraAdvanced || salary || keepOpen || reconciliationDate || checkSlip)});
            },
            toggleAdvanced: () => update({advanced:!draft.current.advanced}),
            setSaving: (saving: boolean) => update({saving}),
            setType(type: string, typeLabel: string) {
                const {category, categories} = draft.current;
                const valid = type === 'neutral' || categories.some(row => row.name === category && row.type === type);
                update({type, typeLabel, category: valid ? category : ''});
            },
            updateAmount: (amount: string) => update({amount}),
            updateSymbol: (symbol: string) => update({symbol}),
            setAccounts,
            setProfiles: (profiles: Profile[]) => update({profiles}),
            selectAccount(field: 'from' | 'to', value: string) {
                setAccounts({[field]: value});
                callbacks.current.onAccountsChanged?.();
            },
            setCross(cross: boolean) {
                update({cross, recipient: undefined});
                callbacks.current.onAccountsChanged?.();
            },
            setRecipient(name: string, profile: string, account: string) {
                if (!draft.current.cross) return;
                const selected = draft.current.recipient;
                if (selected?.profile === profile && selected.account === account && selected.name === name) return;
                update({recipient: {name, profile, account}});
                callbacks.current.onAccountsChanged?.();
            },
            resetCurrency,
            refreshRate,
            async toggleCurrency() {
                if (draft.current.foreign) {
                    revision.current++;
                    update({foreign: false, busy: false});
                } else {
                    const changed = draft.current.rateTarget !== targetCurrency();
                    update({foreign: true});
                    if (changed || draft.current.effectiveRate === undefined) await refreshRate(changed);
                }
            },
            setCurrency(originalCurrency: string) {
                update({originalCurrency});
                return refreshRate(true);
            },
            setOriginalAmount(originalAmount: string) {
                applyRate({originalAmount, effectiveRate: draft.current.effectiveRate});
            },
            setRateInput(rateInput: string) {
                revision.current++;
                const rate = parseFloat(rateInput);
                applyRate({rateInput, effectiveRate: rate > 0 ? rate : undefined, busy: false, rateError: false});
            },
            originalValues() {
                const {originalAmount, originalCurrency, foreign} = draft.current;
                const value = parseFloat(originalAmount);
                return {
                    original_amount: foreign && Number.isFinite(value) ? value : null,
                    original_currency: foreign ? originalCurrency || null : null,
                };
            },
        };
    }, []);

    return {fields, adapter, services};
}
