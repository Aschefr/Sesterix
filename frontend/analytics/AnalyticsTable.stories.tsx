import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect,fn,fireEvent} from 'storybook/test';
import en from '../../static/i18n/en.json';
import {AnalyticsTable,AnalyticsTables} from './AnalyticsTable';

export default {title:'Écrans/Analyses/Tableau par catégorie',component:AnalyticsTable,args:{
    type:'transfer',title:'Transfers',emoji:'🔁',sign:'±',defaultColor:'#6366f1',savedColor:null,initialGradient:1,width:140,fit:null,initiallyExpanded:false,
    months:['2026-01','2026-02'],years:['2026'],data:{signed:true,grand_total:16.25,categories:{'Books <local>':{'2026-01':22.5,'2026-02':-6.25}},
        totals_per_cat:{'Books <local>':16.25},totals_per_month:{'2026-01':22.5,'2026-02':-6.25},annual_by_cat:{'Books <local>':{'2026':16.25}},
        annual_totals_per_year:{'2026':16.25},inactive_by_cat:{'Old plan':{'2026':-1.25}}},
    t:key=>(en as Record<string,string>)[key] ?? key,money:value=>value.toFixed(2),monthLabel:key=>key,savedWidth:null,saveWidth:fn(),drill:fn(),setPreference:fn(),
},parameters:{privacyExample:'.gradient-label-value'}} satisfies Meta<typeof AnalyticsTable>;

export const ReviewCategory:StoryObj<typeof AnalyticsTable> = {
    play:async ({canvas,userEvent,args})=>{
        await userEvent.click(canvas.getByText('+22.50',{selector:'tr[data-category] .privacy-blur'}));
        await expect(args.drill).toHaveBeenCalledWith('Books <local>','2026-01',false);
        await userEvent.click(canvas.getByRole('button',{name:new RegExp(en.analytics_inactive_cats)}));
        const annual=canvas.getByText('-1.25');
        await expect(annual).toBeVisible();
        await userEvent.click(annual);
        await expect(args.drill).toHaveBeenCalledWith('Old plan','2026',true);
        await fireEvent.change(canvas.getByRole('slider'),{target:{value:'1.03'}});
        await expect(args.setPreference).toHaveBeenCalledWith('gradient','1.03');
        await userEvent.click(await canvas.findByRole('button',{name:'Réinitialiser (Proportionnel)'}));
        await expect(args.setPreference).toHaveBeenCalledWith('gradient','1.0');
        await fireEvent.change(canvas.getByRole('slider'),{target:{value:'0.75'}});
        (await canvas.findByRole('button',{name:'Réinitialiser (Proportionnel)'})).focus();
        await userEvent.keyboard('{Enter}');
        await expect(canvas.getByRole('slider')).toHaveValue('1');
        const color=canvas.getByTitle('Changer la couleur du tableau');
        await fireEvent.input(color,{target:{value:'#ab1234'}});
        await expect(args.setPreference).toHaveBeenCalledWith('color','#ab1234');
        canvas.getByRole('button',{name:'Restaurer la couleur par défaut'}).focus();
        await userEvent.keyboard('[Space]');
        await expect(color).toHaveValue('#6366f1');
        await expect(args.setPreference).toHaveBeenCalledWith('color',null);
    },
};

export const ResizeColumns:StoryObj<typeof AnalyticsTable> = {
    render:args => <AnalyticsTables tables={[args,{...args,type:'income'}]}/>,
    play:async ({canvasElement,userEvent,args}) => {
        const handle = canvasElement.querySelector<HTMLElement>('.col-resize-handle')!;
        // userEvent simule les événements sans créer de pointeur natif actif.
        const capture = handle.setPointerCapture;
        handle.setPointerCapture = fn();
        try {
            await userEvent.pointer([
                {target:handle,keys:'[MouseLeft>]',coords:{x:120,y:10}},
                {target:handle,coords:{x:180,y:10}},
                {target:handle,keys:'[/MouseLeft]'},
            ]);
            await expect(args.saveWidth).toHaveBeenCalledOnce();
            await expect(args.saveWidth).toHaveBeenCalledWith(220);
            for (const column of canvasElement.querySelectorAll<HTMLElement>('[data-col-type="cat"]')) {
                await expect(column.style.width).toBe('220px');
            }
        } finally {
            handle.setPointerCapture = capture;
        }
    },
};
