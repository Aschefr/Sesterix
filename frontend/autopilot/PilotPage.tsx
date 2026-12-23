import {createRef,useImperativeHandle,useState,type Ref} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {PilotShell,type PilotShellProps} from './PilotShell';
import {AutonomyDrawer,type DrawerActions} from './AutonomyDrawer';
import {DecisionFeed,type DecisionFeedProps} from './DecisionFeed';
import {PerformanceCounters,type PilotMetrics} from './PerformanceCounters';
import {ReviewQueue,type ReviewProps} from './ReviewQueue';
import type {AutomationProps} from './AutomationSettings';

type Status = AutomationProps['status'];
type PageProps = Pick<AutomationProps,'change'> & {
    t(key:string):string;
    drawer:DrawerActions;
    feed:DecisionFeedProps;
    review:Omit<ReviewProps,'t'|'items'>;
};
interface PageHandle {
    updateReview(items:ReviewProps['items'],failed?:boolean):void;
    updateFeed(feed:DecisionFeedProps):void;
    updateCounters(metrics:PilotMetrics|null):void;
    updateAutomations(status:Status):void;
    openSettings():void;
}

function PilotPage({actions,initial,handle,reviewRef}:{actions:PilotShellProps['actions'];initial:PageProps;handle:Ref<PageHandle>;reviewRef:PilotShellProps['reviewRef']}) {
    const [feed,updateFeed] = useState(initial.feed);
    const [review,updateReview] = useState<Pick<ReviewProps,'items'|'failed'>>({items:null});
    const [metrics,updateCounters] = useState<PilotMetrics|null>(null);
    const [status,updateAutomations] = useState<Status>(null);
    const [drawer,setDrawer] = useState(false);
    useImperativeHandle(handle,() => ({
        updateFeed,updateCounters,updateAutomations,
        updateReview:(items,failed=false) => updateReview({items,failed}),
        openSettings:() => setDrawer(true),
    }),[]);
    const {t}=initial;
    return <PilotShell actions={actions} reviewRef={reviewRef} statement={initial.review.statement} t={t} panels={{
        feed:<DecisionFeed {...feed}/>,
        review:<ReviewQueue {...initial.review} {...review} t={t}/>,
        metrics:<PerformanceCounters data={metrics} t={t}/>,
        drawer:<AutonomyDrawer {...initial.drawer} open={drawer} status={status} close={() => setDrawer(false)} change={initial.change} t={t}/>,
    }}/>;
}

export function mountAutopilotPage(container:HTMLElement,actions:PilotShellProps['actions'],initial:PageProps) {
    const root=createRoot(container);
    const handle=createRef<PageHandle>();
    const reviewRef=createRef<{reveal():void}>();
    flushSync(() => root.render(<PilotPage actions={actions} initial={initial} handle={handle} reviewRef={reviewRef}/>));
    return {...handle.current!,revealReview:() => reviewRef.current?.reveal(),unmount:() => root.unmount()};
}
