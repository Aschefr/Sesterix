import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor } from 'storybook/test';
import { cockpitAutopilot } from './cockpitAutopilot';
import fr from '../../static/i18n/fr.json';
import { OverviewScreen } from './OverviewScreen';
import type {ChartConfiguration} from 'chart.js';

const chart = {date:(iso:string) => iso, locale:'fr-FR', data:{
    available:true, kind:'period', status:'below', period_start:'2026-11-01', is_first_day:false,
    gap:300, created_on:'2026-11-01', recent_history:false,
    real:[{date:'2026-11-01',balance:125.75}],
    points:[{date:'2026-11-01',balance:150.25,tolerance:5},{date:'2026-11-02',balance:160.50,tolerance:5}],
}};

export default { title: 'Écrans/Cockpit', component: OverviewScreen, args: {
    t: key => (fr as Record<string,string>)[key] ?? key, sync: fn(), money:n=>n.toFixed(2)+' €',
    actions: { selectAccount: fn(), showAddModal: fn(), toggleAutopilotState:fn(async()=>{}), _renderAutopilotWidget:fn(async()=>{}) },
    tracking: { title: 'Suivi des prévisions', hint: 'Détails du calcul', status: 'below', statusText: '300 €', open: true,
        chart, exercise: false, note: '1er novembre', pace: { level: 'warning', text: 'Rythme élevé' } },
} } satisfies Meta<typeof OverviewScreen>;
export const Forecast: StoryObj<typeof OverviewScreen> = {
    play: async ({ canvas, userEvent }) => {
        await expect(canvas.getByText('300 €').closest('.is-below')).not.toBeNull();
        const toggle = canvas.getByRole('button', {name:fr.cockpit_track_hide});
        toggle.focus();
        await userEvent.keyboard('{Enter}');
        await expect(toggle).toHaveAttribute('aria-expanded','false');
        await expect(canvas.queryByRole('img',{name:/Suivi des prévisions/})).not.toBeInTheDocument();
        const help = canvas.getByRole('button', {name:'Détails du calcul'});
        await userEvent.click(help);
        await expect(help).toHaveAttribute('aria-expanded','true');
        await waitFor(() => expect(canvas.getByText('Détails du calcul')).toBeVisible());
    },
};

export const AutopilotPopover: StoryObj<typeof OverviewScreen> = {
    decorators:[Story=><><style>{'#overviewRoot, #overviewRoot * { animation: none !important; transition: none !important; }'}</style><Story/></>],
    play: async ({ canvas }) => {
        const button = canvas.getByRole('button', { name: /Auto-Pilote/i });
        try {
            cockpitAutopilot.showAutopilotPopover();
            await waitFor(() => expect(button).toHaveAttribute('aria-expanded','true'));
            const dialog=await canvas.findByRole('dialog');
            await expect(dialog).toBeVisible();
        } finally {
            cockpitAutopilot.closeAutopilotPopover();
        }
        await waitFor(() => expect(button).toHaveAttribute('aria-expanded','false'));
    },
};

export const CollapsedExerciseTracking: StoryObj<typeof OverviewScreen> = {
    args: {tracking:{title:'Suivi de l’exercice', hint:'Détail', status:'first-day',
        statusText:'Premier jour', open:false, exercise:true, note:'', chart}},
    play: async ({canvas, userEvent}) => {
        const destroy = fn();
        const config = fn();
        class FixtureChart {
            constructor(canvas:HTMLCanvasElement, options:ChartConfiguration<'line'>) {
                config(canvas,options);
            }
            destroy = destroy;
        }
        const host = globalThis as typeof globalThis & {Chart?:typeof FixtureChart};
        const previous = host.Chart;
        host.Chart = FixtureChart;
        const toggle = canvas.getByRole('button', {name:fr.cockpit_track_show});
        try {
            await expect(toggle).toHaveAttribute('aria-expanded','false');
            await userEvent.click(toggle);
            const element = canvas.getByRole('img',{name:/Suivi de l’exercice/}) as HTMLCanvasElement;
            const options:ChartConfiguration<'line'> = config.mock.calls[0][1];
            await expect(options.data.datasets[3].data).toEqual([125.75,null]);
            await expect(options.data.datasets[2].data).toEqual([150.25,160.50]);
            await userEvent.click(toggle);
            await expect(element).not.toBeInTheDocument();
            await expect(destroy).toHaveBeenCalledOnce();
        } finally {
            host.Chart = previous;
        }
    },
};

export const AccountSelection:StoryObj<typeof OverviewScreen>={
    args:{accounts:{selected:'',accounts:[
        {id:11,name:'Club <local>',type:'checking',balance:-12.45},
        {id:12,name:'Livret',type:'Livret',balance:0.01},
        {id:13,name:'Closed',type:'loan',is_closed:true,balance:7},
    ]}},
    play:async({canvas,userEvent,args})=>{
        const trigger=canvas.getByRole('button',{name:/Tous les comptes/});
        await userEvent.click(trigger);
        await expect(canvas.queryByText('Closed')).toBeNull();
        const item=canvas.getByRole('option',{name:/Club <local>/});
        item.focus();
        await userEvent.keyboard('{Enter}');
        await expect(args.actions.selectAccount).toHaveBeenCalledWith('11');
        await expect(trigger).toHaveTextContent('Club <local> (-12.45 €)');
        await expect(trigger).toHaveFocus();
        await expect(trigger).toHaveAttribute('aria-expanded','false');
        await userEvent.click(trigger);
        await userEvent.keyboard('{Escape}');
        await expect(trigger).toHaveFocus();
        await expect(trigger).toHaveAttribute('aria-expanded', 'false');
        await userEvent.click(trigger);
        await userEvent.click(canvas.getByTitle(fr.btn_add_operation));
        await expect(trigger).toHaveAttribute('aria-expanded', 'false');
        await expect(args.actions.showAddModal).toHaveBeenCalledOnce();
    },
};
