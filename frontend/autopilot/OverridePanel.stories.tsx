import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect,fireEvent,fn,waitFor} from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import en from '../../static/i18n/en.json';
import {OverridePanelHost,overridePanel,type OverrideSession} from './OverridePanel';
import {pilotOverrides} from './overrides';

const decision:OverrideSession = {
    mode:'decision', description:'Courses', category:'Alimentation', amount:-12.75,
    isDebit:true, aiEnabled:false, classify:async () => undefined, submit:async () => true,
};

function Harness({session,english=false,open}:{session:OverrideSession;english?:boolean;open?():void}) {
    const labels = english ? en : fr;
    return <>
        <button onClick={open ?? (() => overridePanel.current?.open(session))}>Open correction</button>
        <OverridePanelHost t={key => (labels as Record<string,string>)[key] ?? key}/>
    </>;
}

const meta = {
    title:'Auto-Pilote/Correction',
    component:Harness,
    args:{session:decision},
    beforeEach() {
        const previousApp = window.app;
        const previousToast = Object.getOwnPropertyDescriptor(window,'showToast');
        window.app = {...previousApp,categoriesList:[
            {name:'Alimentation',type:'expense_var'},
            {name:'Transport',type:'expense_fixed'},
            {name:'Salaire',type:'income'},
        ]} as typeof window.app;
        Object.defineProperty(window,'showToast',{value:fn(), configurable:true});
        return () => {
            window.app = previousApp;
            if (previousToast) Object.defineProperty(window,'showToast',previousToast);
            else Reflect.deleteProperty(window,'showToast');
        };
    },
} satisfies Meta<typeof Harness>;
export default meta;
type Story = StoryObj<typeof meta>;

export const DismissalAndFocus:Story = {
    decorators:[Story => <div className="override-focus-story">
        <style>{'.override-focus-story .ap-override-modal { animation: none; }'}</style>
        <Story/>
    </div>],
    play:async ({canvas,userEvent}) => {
        const open = canvas.getByRole('button',{name:'Open correction'});
        await userEvent.click(open);
        const label = canvas.getByRole('textbox',{name:fr.autopilot_override_field_label}) as HTMLInputElement;
        await expect(label).toHaveFocus();
        await expect([label.selectionStart,label.selectionEnd]).toEqual([0,'Courses'.length]);
        const category = canvas.getByRole('combobox');
        await userEvent.click(category);
        await expect(category).toHaveAttribute('aria-expanded','true');
        await userEvent.keyboard('{Escape}');
        await expect(category).toHaveAttribute('aria-expanded','false');
        await expect(category).toHaveFocus();
        await waitFor(() => expect(canvas.getByRole('dialog')).toBeVisible());
        await userEvent.keyboard('{Escape}');
        await expect(canvas.queryByRole('dialog')).not.toBeInTheDocument();
        await expect(open).toHaveFocus();

        await userEvent.click(open);
        await userEvent.click(canvas.getByRole('heading',{name:fr.autopilot_override_modal_title}));
        await waitFor(() => expect(canvas.getByRole('dialog')).toBeVisible());
        const backdrop = canvas.getByRole('dialog').parentElement!;
        fireEvent.click(backdrop);
        await expect(canvas.queryByRole('dialog')).not.toBeInTheDocument();
        await expect(open).toHaveFocus();

        await userEvent.click(open);
        await userEvent.click(canvas.getByRole('button',{name:fr.btn_cancel}));
        await expect(canvas.queryByRole('dialog')).not.toBeInTheDocument();
        await expect(open).toHaveFocus();
    },
};

const classify = fn<OverrideSession['classify']>();
const submit = fn<OverrideSession['submit']>(async () => true);

export const ClassifyAndSave:Story = {
    args:{session:{...decision,classify,submit}},
    play:async ({canvas,userEvent}) => {
        let resolveClassification!:(result:{category:string;source:string})=>void;
        classify.mockImplementationOnce(() => new Promise(resolve => {resolveClassification = resolve;}));
        classify.mockResolvedValueOnce({category:'Salaire',source:'ai'});
        await userEvent.click(canvas.getByRole('button',{name:'Open correction'}));
        const button = canvas.getByRole('button',{name:fr.smart_label_auto_classify_tooltip});
        const label = canvas.getByRole('textbox',{name:fr.autopilot_override_field_label});
        await userEvent.clear(label);
        await userEvent.click(button);
        await expect(classify).not.toHaveBeenCalled();
        await expect(showToast).toHaveBeenCalledWith(fr.smart_label_enter_name_first,'warning');
        await userEvent.type(label,'  Abonnement  ');
        await userEvent.click(button);
        await expect(classify).toHaveBeenCalledWith('Abonnement',12.75);
        await expect(button).toBeDisabled();
        resolveClassification({category:'Transport',source:'ai'});
        await waitFor(() => expect(button).toBeEnabled());
        await expect(canvas.getByRole('combobox')).toHaveTextContent('Transport');
        await userEvent.click(button);
        await waitFor(() => expect(showToast).toHaveBeenCalledWith(
            fr.autopilot_override_incompatible_expense.replace('{category}','Salaire'),'warning'));
        await expect(canvas.getByRole('combobox')).toHaveTextContent('Transport');
        await expect(canvas.queryByRole('checkbox')).not.toBeInTheDocument();
        await userEvent.click(label);
        await userEvent.keyboard('{Enter}');
        await expect(submit).toHaveBeenCalledWith({
            description:'Abonnement', category:'Transport', amount:12.75, forecastId:null,
        });
        await expect(canvas.queryByRole('dialog')).not.toBeInTheDocument();
    },
};

const submitReview = fn<OverrideSession['submit']>(async () => true);

export const SelectReviewForecast:Story = {
    args:{english:true,session:{
        ...decision, mode:'review', forecasts:[{id:42,description:'Train ticket',category:'Transport',amount:12.75}],
        submit:submitReview, link:async () => {},
    }},
    play:async ({canvas,userEvent}) => {
        await userEvent.click(canvas.getByRole('button',{name:'Open correction'}));
        await waitFor(() => expect(canvas.getByRole('dialog',{name:en.autopilot_review_modal_title})).toBeVisible());
        await userEvent.click(canvas.getByText('Train ticket'));
        await expect(canvas.getByRole('textbox',{name:en.autopilot_override_field_label})).toHaveValue('Train ticket');
        await expect(canvas.getByRole('combobox')).toHaveTextContent('Transport');
        await userEvent.click(canvas.getByRole('button',{name:en.btn_save}));
        await expect(submitReview).toHaveBeenCalledWith({
            description:'Train ticket',category:'Transport',amount:12.75,forecastId:42,
        });
    },
};

const refresh = fn(async () => {});
const controller = {...pilotOverrides, refresh, linkReviewItem:async () => {}, _decisions:[], _reviewQueue:[{
    id:27, date_operation:'2026-11-16', description:'Papeterie', raw_description:'PAYPAL *PAPETERIE',
    category:'Alimentation', amount:-12.75, type:'expense_var',
}]};

export const GatewayReviewService:Story = {
    args:{open:() => void controller.openReviewModal(27)},
    play:async ({canvas,userEvent}) => {
        const previousApi = Object.getOwnPropertyDescriptor(window,'API');
        const post = fn(async (url:string) => url === '/api/smart-labels/simulate' ? {is_gateway:true} : {propagated:0});
        Object.defineProperty(window,'API',{value:{post},configurable:true});
        const updated = fn();
        window.addEventListener('transactions_updated',updated);
        try {
            await userEvent.click(canvas.getByRole('button',{name:'Open correction'}));
            await canvas.findByText(fr.gateway_learn_title);
            await expect(canvas.queryByRole('checkbox')).not.toBeInTheDocument();
            await userEvent.click(canvas.getByRole('button',{name:fr.btn_save}));
            await expect(post).toHaveBeenCalledWith('/api/smart-labels/simulate',{raw_label:'PAYPAL *PAPETERIE',use_ai_fallback:false});
            await expect(post).toHaveBeenCalledWith('/api/autopilot/review/27/update',{
                description:'Papeterie', category:'Alimentation', amount:12.75, target_forecast_id:null,
            });
            await expect(refresh).toHaveBeenCalledOnce();
            await expect(updated).toHaveBeenCalledOnce();
            await expect(canvas.queryByRole('dialog')).not.toBeInTheDocument();
        } finally {
            window.removeEventListener('transactions_updated',updated);
            if (previousApi) Object.defineProperty(window,'API',previousApi);
            else Reflect.deleteProperty(window,'API');
        }
    },
};
