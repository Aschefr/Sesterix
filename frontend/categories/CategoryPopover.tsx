import {LineIcon} from '../layout/LineIcon';
import {createRoot} from 'react-dom/client';
import {createRef,useImperativeHandle,useEffect,useEffectEvent,useLayoutEffect,useRef,useState} from 'react';
import {createPickerCategory} from './createPickerCategory';
import {showInlinePrompt,showInlineMessage} from '../common/dialogs';
import {PickerResults} from './PickerResults';
import type {PickerSession} from './categoryPicker';

interface Props {
    session: PickerSession;
    t(key:string):string;
    select(name:string):void;
    close():void;

}

const tabs = [
    ['all','cat_picker_all_types','Tout'],
    ['expense_var','cat_picker_variable','Variables'],
    ['expense_fixed','cat_picker_fixed','Fixes'],
];
const directions = {
    debit:['🔴','cat_direction_debit','Sortie (Débit)'],
    credit:['🟢','cat_direction_credit','Entrée (Crédit)'],
    transfer:['🔵','cat_direction_transfer','Virement'],
};

/** Hauteur du sélecteur avec sa liste pleine. */
const HEIGHT = 378;
function position(trigger:HTMLElement) {
    const rect = trigger.getBoundingClientRect();
    const width = Math.max(260,Math.min(320,rect.width));
    const left = Math.max(10,Math.min(rect.left,window.innerWidth-width-10));
    const below = rect.bottom+4;
    const room = window.innerHeight-10;
    // Sous le champ, sinon au-dessus, sinon remonté juste assez pour rester entier à l'écran
    const top = below+HEIGHT <= room ? below : rect.top-HEIGHT-4 > 10 ? rect.top-HEIGHT-4 : Math.max(10,room-HEIGHT);
    return {width,left,top};
}

export const createCategoryRequest=createRef<{open(tab:string):Promise<void>}>();

export function CategoryPopover({session,t,select,close}:Props) {
    const {categories,allowedTypes,direction,currentVal,triggerEl} = session;
    const [activeTab,changeTab] = useState('all');
    const [searchQuery,search] = useState('');
    const [highlightIndex,highlight] = useState(-1);
    const [placement,setPlacement] = useState(() => position(triggerEl));
    const root = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const creating=useRef(false);
    const mounted=useRef(false);
    useLayoutEffect(()=>{
        mounted.current=true;
        return ()=>{mounted.current=false;};
    },[]);
    async function create(tab:string) {
        if (creating.current) return;
        creating.current=true;
        try {
            const name=await showInlinePrompt(t('cat_picker_prompt_name'));
            if (!name?.trim() || !mounted.current) return;
            const category=await createPickerCategory(name,session,tab);
            if (mounted.current) {
                showToast(t('cat_picker_created_success'),'success');
                select(category.name);
            }
        } catch(error) {
            if (mounted.current) await showInlineMessage(t('title_error'),error instanceof Error?error.message:t('msg_save_error'));
        } finally {
            creating.current=false;
            if (mounted.current) input.current?.focus();
        }
    }
    useImperativeHandle(createCategoryRequest,()=>({open:create}));
    const visibleItems = categories.filter(category => (activeTab === 'all' || category.type === activeTab) &&
        (!searchQuery.trim() || (window.permissiveMatch ? window.permissiveMatch(category.name,searchQuery) :
            category.name.toLowerCase().includes(searchQuery.toLowerCase()))));
    const closeDetached = useEffectEvent(() => { if (!triggerEl.isConnected) close(); });
    useLayoutEffect(() => {
        input.current?.focus();
        const observer = new MutationObserver(closeDetached);
        observer.observe(document.body,{childList:true,subtree:true});
        const reposition = () => setPlacement(position(triggerEl));
        window.addEventListener('scroll',reposition,true);
        window.addEventListener('resize',reposition);
        return () => {
            observer.disconnect();
            window.removeEventListener('scroll',reposition,true);
            window.removeEventListener('resize',reposition);
        };
    },[triggerEl]);
    useLayoutEffect(() => {
        if (highlightIndex >= 0) root.current?.querySelector('.is-highlighted')?.scrollIntoView({block:'nearest'});
    },[highlightIndex]);
    const outside = useEffectEvent((event:MouseEvent) => {
        if (!creating.current && event.target instanceof Node && !root.current?.contains(event.target) && !triggerEl.contains(event.target)) close();
    });
    const navigate = useEffectEvent((event:KeyboardEvent) => {
        if (creating.current) return;
        const count = visibleItems.length;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (count) highlight(index => {
                const next = index + (event.key === 'ArrowDown' ? 1 : -1);
                return next < 0 ? count-1 : next % count;
            });
        } else if (event.key === 'Enter' && (document.activeElement === input.current || document.activeElement?.getAttribute('role') === 'option')) {
            event.preventDefault();
            const selected = visibleItems[highlightIndex] ?? (count === 1 ? visibleItems[0] : undefined);
            if (selected) select(selected.name);
        }
    });
    useEffect(() => {
        document.addEventListener('click',outside);
        document.addEventListener('keydown',navigate);
        return () => {
            document.removeEventListener('click',outside);
            document.removeEventListener('keydown',navigate);
        };
    },[]);
    const allows = (type:string) => !!allowedTypes?.includes(type);
    let label: keyof typeof directions | undefined;
    if (direction === 'debit' || ((allows('expense_var') || allows('expense_fixed')) && !allows('income'))) label = 'debit';
    else if (direction === 'credit' || (allows('income') && !allows('expense_var'))) label = 'credit';
    else if (direction === 'transfer' || allows('transfer')) label = 'transfer';
    const showTabs = !allowedTypes || (allows('expense_var') && allows('expense_fixed') && !allows('income'));
    return <div ref={root} id="categoryPickerPopover" style={{...placement,display:'flex'}}>
        <div className="cat-picker-header">
            <div className="cat-picker-direction-banner">
                {label && <span className={'direction-pill direction-'+label}>{directions[label][0]} {t(directions[label][1]) || directions[label][2]}</span>}
                <button className="cat-picker-clear-btn" onClick={() => select('')} title="Désélectionner">✕ {t('cat_picker_no_category') || 'Sans catégorie'}</button>
            </div>
            {showTabs && <div className="cat-picker-type-tabs">{tabs.map(([id,key,fallback]) =>
                <button key={id} className={'cat-picker-tab-btn'+(activeTab === id ? ' active' : '')}
                    aria-pressed={activeTab === id} onClick={() => {changeTab(id);highlight(-1);}}>
                    {t(key) || fallback} ({id === 'all' ? categories.length : categories.filter(c => c.type === id).length})
                </button>)}</div>}
        </div>
        <div className="cat-picker-search-wrap">
            <span className="cat-picker-search-icon"><LineIcon name="magnifying-glass"/></span>
            <input ref={input} type="text" className="cat-picker-search-input" placeholder={t('cat_picker_search_placeholder') || 'Rechercher une catégorie...'}
                value={searchQuery} onChange={event => {search(event.target.value);highlight(-1);}}/>
            <button className="cat-picker-search-clear" style={{display:searchQuery ? 'block':'none'}} onClick={() => {
                search('');highlight(-1);
                input.current?.focus();
            }}>✕</button>
        </div>
        <div className="cat-picker-list" id="categoryPickerList" role="listbox">
            <PickerResults items={visibleItems} current={currentVal} highlight={highlightIndex} t={t} select={select}/>
        </div>
        <div className="cat-picker-footer"><button className="cat-picker-new-btn" onClick={() => create(activeTab)}>
            <span><LineIcon name="plus"/></span> <span>{t('cat_picker_new_category') || '+ Nouvelle catégorie...'}</span>
        </button></div>
    </div>;
}

// Programmatic callers can anchor a picker to an element outside a React tree.
export function mountAnchoredPopover(props:Props) {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const trigger = props.session.triggerEl;
    trigger.classList.add('is-open');
    trigger.setAttribute('aria-expanded','true');
    root.render(<CategoryPopover {...props}/>);
    return () => {
        root.unmount();
        host.remove();
        trigger.classList.remove('is-open');
        trigger.setAttribute('aria-expanded','false');
    };
}
