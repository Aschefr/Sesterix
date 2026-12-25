import {wholeText} from '../../.storybook/wholeText';
import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect,fn,within} from 'storybook/test';
import {prepareReply} from './messageContent';
import {FormattedReply,refreshStreamingReply,type ReplyActions} from './FormattedReply';

const actions:ReplyActions={
    prepareReply:()=>({html:'<p>Transport</p>',cards:[{action:{id:42,updates:{amount:12.75}},id:'act_msg_903_0',applied:false,
        description:'Modifier #42',label:'Vérifier',bank:false,showDiff:true}],prompts:[{label:'Voir le budget',prompt:'Budget <A>'}]}),
    openActionModal:fn(),sendQuickSuggestion:fn(),recoverActionsForMessage:fn(async()=>{}),
    actionDifferences:async()=>[{label:'Montant',before:'9.50 €',after:'12.75 €'}],
};
export default {title:'Assistant/Réponse et actions',component:FormattedReply,args:{msg:{id:903,role:'assistant',content:''},actions,t:key=>key}} satisfies Meta<typeof FormattedReply>;
export const ReviewAndFollowUp:StoryObj<typeof FormattedReply>={
    play:async({canvas,userEvent})=>{
        await expect(await canvas.findByText('9.50 €')).toBeVisible();
        await expect(canvas.getByText('12.75 €')).toBeVisible();
        await userEvent.click(canvas.getByRole('button',{name:'Vérifier'}));
        await expect(actions.openActionModal).toHaveBeenCalledWith('act_msg_903_0');
        await userEvent.click(canvas.getByRole('button',{name:/Voir le budget/}));
        await expect(actions.sendQuickSuggestion).toHaveBeenCalledOnce();
        await expect(actions.sendQuickSuggestion).toHaveBeenCalledWith('Budget <A>');
    },
};
export const ReasoningDisclosure: StoryObj<typeof FormattedReply> = {
    args: {actions: {...actions, prepareReply: () => ({
        html: '', cards: [], prompts: [], think: {title: 'Raisonnement', html: '<p>Calcul de <span class="privacy-blur">12,75 €</span></p>'},
    })}},
    play: async ({canvas, userEvent}) => {
        const toggle = canvas.getByText('Raisonnement').closest('summary')!;
        const details = toggle.parentElement!;
        toggle.focus();
        await userEvent.keyboard('{Enter}');
        await expect(details).toHaveAttribute('open');
        await expect(canvas.getByText(wholeText('Calcul de 12,75 €'))).toBeVisible();
        await userEvent.click(toggle);
        await expect(details).not.toHaveAttribute('open');
    },
};
/** Un modèle qui réfléchit avant chaque consultation : le panneau montre tous les passages, la réponse aucun. */
export const EveryThinkingPassage: StoryObj<typeof FormattedReply> = {
    render: args => {
        const page = window as unknown as Record<string, unknown>;
        page.marked ??= {parse: (text: string) => `<p>${text}</p>`};
        page.DOMPurify ??= {sanitize: (html: string) => html};
        const host = {pendingActions: {}, isStreaming: true, _hasPromisedAction: () => false, prepareEntityMarkup: (html: string) => ({html, badges: []})};
        const real: ReplyActions = {...actions, prepareReply: msg => prepareReply.call(host, msg)};
        const done = '<think>\nLire les comptes\n</think>\n\n<think>\n</think>\n\nVoici le point.\n\n<think>\nComparer au budget\n</think>\n\nReste 30,25 €';
        return <>
            <div data-testid="done"><FormattedReply {...args} msg={{role: 'assistant', content: done}} actions={real}/></div>
            <div data-testid="again"><FormattedReply {...args} msg={{role: 'assistant', content: done + '\n\n<think>\nVérifier', _streaming: true}} actions={real}/></div>
        </>;
    },
    play: async ({canvas, userEvent}) => {
        const passages = (id: string) => [...canvas.getByTestId(id).querySelectorAll('.ai-think-passage')].map(node => node.textContent?.trim());
        await expect(passages('done')).toEqual(['Lire les comptes', 'Comparer au budget']);
        await expect(passages('again')).toEqual(['Lire les comptes', 'Comparer au budget', 'Vérifier']);
        const done = canvas.getByTestId('done');
        await expect(within(done).getByText(/Phase de réflexion/)).toBeVisible();
        await expect(within(canvas.getByTestId('again')).getByText(/Réflexion en cours/)).toBeVisible();
        await expect(within(done).getByText(wholeText(/Reste 30,25 €/))).toBeVisible();
        await expect(within(done).getByText('Comparer au budget')).not.toBeVisible();
        await userEvent.click(within(done).getByText(/Phase de réflexion/));
        await expect(within(done).getByText('Comparer au budget')).toBeVisible();
    },
};
export const RecoverAction:StoryObj<typeof FormattedReply>={
    args:{actions:{...actions,prepareReply:()=>({html:'<p>Action préparée</p>',recover:903,prompts:[],cards:[]})}},
    play:async({canvas,userEvent})=>{
        await userEvent.click(canvas.getByRole('button',{name:/chat_btn_recover_action/}));
        await expect(actions.recoverActionsForMessage).toHaveBeenCalledWith(903);
    },
};
export const BankSyncRetry:StoryObj<typeof FormattedReply>={
    args:{actions:{...actions,
        prepareReply:()=>({html:'',prompts:[],cards:[{action:{action:'trigger_bank_sync'},id:'bank',applied:false,
            description:'Relevé bancaire',label:'Synchroniser',bank:true,showDiff:false}]}),
        openActionModal:fn(),
    }},
    play:async({canvas,userEvent,args})=>{
        const request = args.actions.openActionModal as ReturnType<typeof fn<ReplyActions['openActionModal']>>;
        request.mockImplementationOnce(async (_id, change) => {change?.('retry');});
        let finish = () => {};
        request.mockImplementationOnce(async (_id, change) => {
            change?.('syncing');
            await new Promise<void>(resolve => {finish=resolve;});
            change?.('started');
        });
        await userEvent.click(canvas.getByRole('button',{name:/Synchroniser/}));
        await userEvent.click(await canvas.findByRole('button',{name:/chat_btn_sync_retry/}));
        await expect(canvas.getByRole('button',{name:/chat_sync_in_progress/})).toBeDisabled();
        finish();
        await expect(await canvas.findByRole('button',{name:/chat_sync_success_btn/})).toBeDisabled();
        await expect(request).toHaveBeenCalledTimes(2);
    },
};

export const StreamSubscription: StoryObj<typeof FormattedReply> = {
    render: args => {
        const one = {role:'assistant', content:'', awaitingFirstToken:true};
        const two = {role:'assistant', content:'Second message'};
        const streamed: ReplyActions = {...actions, prepareReply:msg=>({html:'',text:msg.content,cards:[],prompts:[]})};
        return <>
            <FormattedReply {...args} msg={one} actions={streamed}/>
            <FormattedReply {...args} msg={two} actions={streamed}/>
            <button onClick={() => {
                one.content = 'Solde 1250,75 €';
                two.content = 'En attente de mise à jour';
                refreshStreamingReply(one);
            }}>Premier fragment</button>
            <button onClick={() => refreshStreamingReply(two)}>Second fragment</button>
        </>;
    },
    play: async ({canvas,canvasElement,userEvent}) => {
        await expect(canvasElement.querySelector('.typing-indicator')).toBeVisible();
        await userEvent.click(canvas.getByText('Premier fragment'));
        await expect(canvas.getByText(wholeText('Solde 1250,75 €'))).toBeVisible();
        await expect(canvas.getByText('Second message')).toBeVisible();
        await expect(canvasElement.querySelector('.typing-indicator')).toBeNull();
        await userEvent.click(canvas.getByText('Second fragment'));
        await expect(canvas.getByText('En attente de mise à jour')).toBeVisible();
    },
};

// Pendant l'écriture d'une réponse, les suggestions des réponses précédentes restent affichées :
// les masquer changeait la hauteur de la conversation et faisait sauter la vue en fin de réponse.
export const FollowUpsDuringAnotherReply: StoryObj<typeof FormattedReply> = {
    render: args => {
        const page = window as unknown as Record<string, unknown>;
        page.marked ??= {parse: (text: string) => `<p>${text}</p>`};
        page.DOMPurify ??= {sanitize: (html: string) => html};
        const host = {pendingActions: {}, isStreaming: true, _hasPromisedAction: () => false, prepareEntityMarkup: (html: string) => ({html, badges: []})};
        const reply = (text: string) => `${text}\n\`\`\`suggestions\n- Voir le budget transport\n\`\`\``;
        const earlier = {role: 'assistant', content: reply('Transport 12,75 €')};
        const current = {role: 'assistant', content: reply('Budget 30,25 €'), _streaming: true};
        const partial = {role: 'assistant', content: "Épargne 40,50 €\n```suggestions\n- Voir l'épargne", _streaming: true};
        const real: ReplyActions = {...actions, prepareReply: msg => prepareReply.call(host, msg)};
        return <>
            <div data-testid="earlier"><FormattedReply {...args} msg={earlier} actions={real}/></div>
            <div data-testid="current"><FormattedReply {...args} msg={current} actions={real}/></div>
            <div data-testid="partial"><FormattedReply {...args} msg={partial} actions={real}/></div>
        </>;
    },
    play: async ({canvas}) => {
        await expect(within(canvas.getByTestId('earlier')).getByRole('button', {name: /Voir le budget transport/})).toBeVisible();
        await expect(within(canvas.getByTestId('current')).queryByRole('button', {name: /Voir le budget transport/})).toBeNull();
        await expect(within(canvas.getByTestId('partial')).getByText(wholeText(/Épargne 40,50 €/))).toBeVisible();
        await expect(within(canvas.getByTestId('partial')).queryByText(/Voir l'épargne|suggestions/)).toBeNull();
    },
};
