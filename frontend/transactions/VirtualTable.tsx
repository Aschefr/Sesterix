import {IconText} from '../layout/IconText';
import {Fragment, useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref} from 'react';
import {groupedItems, type GroupOrder, type LedgerItem} from './ledgerGroups';

interface ScrollTarget {
    scrollToIndex?: number;
    anchors?: Record<number, string>;
}
type HighlightStyle = 'timeline' | 'highlight-flash' | 'overdraft-flash';
export interface VirtualTable<T> {
    setData(rows:T[], target?:ScrollTarget):void;
    setError(message:string):void;
    refresh():void;
    reveal(id:number|string, style:HighlightStyle):boolean;
}
// Lignes regroupées (par catégorie) : un en-tête par groupe, les lignes d'un groupe replié ne sont pas affichées
export interface RowGroups<T> {
    of(row:T):string;
    compare:GroupOrder<T>;
    open(key:string):boolean;
    expand(key:string):void;
    header(key:string, rows:T[]):ReactNode;
}
interface VirtualRowsProps<T> {
    groups?:RowGroups<T>;
    control:Ref<VirtualTable<T>>;
    id:string;
    selector?:string;
    rowHeight?:number;
    buffer?:number;
    columns?:number;
    empty:string;
    render(row:T, anchor?:string, highlight?:string):ReactNode;
    /** Lignes reçues par le tableau, après recherche et filtres. */
    onRows?(rows:T[]):void;
}

export function VirtualRows<T extends {id:number}>({control,id,selector='.app-main',rowHeight=38,buffer=20,columns=15,empty,render,groups,onRows}:VirtualRowsProps<T>) {
    const body = useRef<HTMLTableSectionElement>(null);
    const [data, setData] = useState<{rows:T[]; target:ScrollTarget; error?:string}>({rows:[],target:{}});
    const latest = useRef(data);
    const items = useMemo<LedgerItem<T>[]>(() => groups ? groupedItems(data.rows, groups.of, groups.compare, groups.open) : data.rows.map(row => ({row})), [data.rows, groups]);
    const shown = useRef(items);
    shown.current = items;
    const position = (id:string) => shown.current.findIndex(item => 'row' in item && String(item.row.id) === id);
    const [height, setHeight] = useState(rowHeight);
    const [range, setRange] = useState({start:0,end:buffer*2});
    const [highlight,setHighlight] = useState<{id:string; style:HighlightStyle}>();
    const [mobile,setMobile] = useState(() => matchMedia('(max-width: 1024px)').matches);
    const scrollOrigin = () => body.current?.closest<HTMLElement>(selector);
    const measure = useCallback(() => {
        const section = body.current;
        const container = section?.closest<HTMLElement>(selector);
        if (!section || !container) return;
        const measured = section.querySelector<HTMLTableRowElement>('tr[data-id]')?.offsetHeight;
        const size = measured && Math.abs(measured-height)>2 ? measured : height;
        if (size !== height) setHeight(size);
        const offset = container.getBoundingClientRect().top-section.getBoundingClientRect().top;
        const count = shown.current.length;
        const start = Math.min(count, Math.max(0, Math.floor(offset/size)-buffer));
        const end = Math.min(count, Math.max(start, Math.ceil((offset+container.clientHeight)/size)+buffer+1));
        setRange(prev => prev.start===start && prev.end===end ? prev : {start,end});
    }, [selector,height,buffer]);
    useLayoutEffect(() => {
        const scroller = scrollOrigin();
        const media = matchMedia('(max-width: 1024px)');
        let frame = 0;
        const scroll = () => {
            if (!media.matches && !frame) frame=requestAnimationFrame(() => {frame=0; measure();});
        };
        const resize = () => {setMobile(media.matches);measure();};
        scroller?.addEventListener('scroll',scroll,{passive:true});
        window.addEventListener('resize',resize);
        media.addEventListener('change',resize);
        return () => {
            scroller?.removeEventListener('scroll',scroll);
            window.removeEventListener('resize',resize);
            media.removeEventListener('change',resize);
            cancelAnimationFrame(frame);
        };
    }, [measure,selector]);
    useLayoutEffect(() => { if (!mobile && data.rows.length) measure(); }, [range,data,items,mobile,measure]);
    function center(index:number) {
        const section=body.current;
        const scroller=scrollOrigin();
        if (!scroller || !section) return;
        const top=section.getBoundingClientRect().top-scroller.getBoundingClientRect().top+scroller.scrollTop;
        scroller.scrollTop=Math.max(0,top+(index+.5)*height-scroller.clientHeight/2);
        measure();
    }
    // Vue regroupée : pas de recentrage automatique sur une ligne, la lecture part du premier groupe
    const grouped = !!groups;
    useLayoutEffect(() => {
        const index=data.target.scrollToIndex;
        if (index!=null && data.rows[index] && !grouped) {
            if (mobile) body.current?.querySelector('tr[data-id="'+data.rows[index].id+'"]')?.scrollIntoView({block:'center'});
            else center(index);
        }
        measure();
    }, [data,mobile,measure]);
    useLayoutEffect(() => {
        if (!highlight) return;
        if (!mobile) {
            const index=position(highlight.id);
            if (index>=0) center(index);
        }
        const row=body.current?.querySelector('tr[data-id="'+CSS.escape(highlight.id)+'"]');
        row?.scrollIntoView({block:'center',behavior:mobile ? 'auto' : 'smooth'});
        const timer=window.setTimeout(()=>setHighlight(undefined),highlight.style==='timeline'?3100:4300);
        return ()=>clearTimeout(timer);
    },[highlight,mobile]);
    useImperativeHandle(control, () => ({
        setData(rows,target={}) {
            const next={rows,target};
            latest.current=next;
            setData(next);
            onRows?.(rows);
        },
        setError(error) {
            const next={rows:[],target:{},error};
            latest.current=next;
            setData(next);
        },
        refresh:measure,
        reveal(id,style) {
            const row=latest.current.rows.find(row=>String(row.id)===String(id));
            if (!row) return false;
            // Une opération à montrer dans un groupe replié : le groupe s'ouvre
            if (groups && !groups.open(groups.of(row))) groups.expand(groups.of(row));
            setHighlight({id:String(id),style});
            return true;
        },
    }));
    const {rows,error,target}=data;
    const start=mobile?0:Math.min(items.length,range.start);
    const end=mobile?items.length:range.end;
    const spacer=(size:number)=>size>0 && <tr className="vt-spacer" aria-hidden="true"><td colSpan={columns} style={{height:size,padding:0,border:'none'}}/></tr>;
    return <tbody id={id} ref={body} style={{overflowAnchor:'none'}}>{rows.length ? <>
        {spacer(start*height)}
        {items.slice(start,end).map(item=>'row' in item
            ? <Fragment key={item.row.id}>{render(item.row,target.anchors?.[item.row.id],highlight?.id===String(item.row.id)?'vt-highlight '+highlight.style:undefined)}</Fragment>
            : <tr key={'group:'+item.group} className="ledger-group-row" data-group={item.group} style={mobile ? undefined : {height}}>
                <td colSpan={columns}>{groups?.header(item.group, item.rows)}</td></tr>)}
        {spacer((items.length-end)*height)}
    </> : <tr className="table-empty-row"><td className={error?'row-marker':undefined}/><td colSpan={error?15:13} style={{textAlign:'center',padding:error?25:20,color:'var(--text-muted)',fontStyle:error?'italic':undefined}}><IconText text={error?'⚠️ '+error:empty}/></td></tr>}</tbody>;
}
