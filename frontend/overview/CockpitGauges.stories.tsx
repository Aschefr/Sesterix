import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import {GaugeCards} from './GaugeCards';
import { AnalogGauge, DonutGauge } from './GaugeGraphics';

function SpendingGauge({ spent, planned }: { spent: number; planned: number }) {
    return <div style={{ width: 180 }}><DonutGauge id="expenses" percent={spent} planned={planned} tooltip="Dépenses prévues" variant="planned-purple" /></div>;
}
export default { title: 'Cockpit/Jauge de dépenses', component: SpendingGauge } satisfies Meta<typeof SpendingGauge>;

export const UpcomingExpenses: StoryObj<typeof SpendingGauge> = {
    args: { spent: 30, planned: 60 },
    play: async ({ canvasElement }) => {
        await expect(canvasElement.querySelector('#cockpitArc_expenses_planned title')).toHaveTextContent('Dépenses prévues');
        await expect(canvasElement.querySelector('#cockpitArc_expenses')).toBeInTheDocument();
    },
};
export const FullySpent: StoryObj<typeof SpendingGauge> = {
    args: { spent: 60, planned: 60 },
    play: async ({ canvasElement }) => {
        await expect(canvasElement.querySelector('#cockpitArc_expenses_planned')).toBeNull();
        await expect(canvasElement.querySelector('#cockpitArc_expenses')).toBeInTheDocument();
    },
};

export const OrganizationRunway: StoryObj = {
    render: () => <AnalogGauge needleAngle={45} labels={{ avg: '6m', zero: '0m', max: '12m', isRunway: true }} />,
    play: async ({ canvasElement }) => {
        const needle = canvasElement.querySelector<SVGGElement>('#cockpitNeedle_cadence');
        await expect(needle?.style.transform).toBe('rotate(45deg)');
        await expect(canvasElement.querySelector('#cockpitRunwayGrad stop')).toHaveAttribute('stop-color', '#ef4444');
    },
};

const openGauge = fn(), openInstallments = fn();
export const InspectGauge: StoryObj = {
    render: () => {
        const ring = {color:'',label:'Dépenses',tooltip:'Ouvrir',amount:'20,17 €',detail:'Prélevées',percent:25,
            planned:50,variant:'planned-purple',plannedTitle:'Prévues',privateDetail:true};
        const cadence = {...ring,label:'Cadence',angle:45,labels:{avg:'6m',zero:'0m',max:'12m'},unit:' €',center:'Jour',status:'OK',
            statusClass:'',cycle:'Décembre',privateCycle:true};
        return <GaugeCards rav={{...ring,label:'Disponible',withIncome:'avec rentrées'}} expenses={ring}
            cadence={cadence} open={openGauge} installments={openInstallments}/>;
    },
    play: async ({canvas,canvasElement,userEvent}) => {
        // Le pied de la tuile dit les deux niveaux de la barre : sans, puis avec les rentrées prévues
        await expect(canvasElement.querySelector('.sx-hero-foot')).toHaveTextContent(/25\s?% \(50\s?% avec rentrées\)/);
        const ring=canvas.getByRole('button',{name:'Dépenses'});
        await userEvent.click(ring);
        ring.focus();
        await userEvent.keyboard('{Enter}');
        await userEvent.keyboard(' ');
        await expect(openGauge).toHaveBeenCalledTimes(3);
        await expect(openGauge).toHaveBeenLastCalledWith('expenses');
    },
};