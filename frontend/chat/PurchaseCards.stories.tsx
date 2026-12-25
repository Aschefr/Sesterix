import {wholeText} from '../../.storybook/wholeText';
import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect,fn,screen,spyOn,waitFor,within} from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import {PurchaseCards} from './PurchaseCards';
import {sendCaptures,splitCaptureBlocks,type PurchaseCard,type PurchaseDraft} from './purchaseCaptures';

const dict=fr as Record<string,string>;
const t=(key:string)=>dict[key] || key;
const tp=(key:string,params:Record<string,string|number>)=>Object.entries(params).reduce((text,[name,value])=>text.split('{'+name+'}').join(String(value)),t(key));
const capture='uploads/captures/abc.png';
const base={shop:'',number:'402-5518230-7741296',capture,order_date:'2026-12-09'};
const cards:PurchaseCard[]=[
    {...base,kind:'parcel',status:'matched',date:'2026-12-11',amount:27.49,category:'Maison',new_label:'Câble USB-C tressé 2 m, Ampoules LED E27',
        items:[{label:'Câble USB-C tressé 2 m',price:12.99},{label:'Ampoules LED E27, lot de 4',price:14.5}],
        candidates:[{id:31,description:'CB AMAZON PAYMENTS',amount:27.49,date:'2026-12-10',account:'Compte courant',category:'Divers'}]},
    {...base,kind:'parcel',status:'not_found',date:'2026-12-14',amount:29.99,items:[{label:'Puzzle 1000 pièces',price:29.99}],candidates:[]},
    {...base,kind:'order',status:'ambiguous',number:'',order_date:'2026-12-06',date:'2026-12-06',amount:14.99,items:[{label:'Étui de téléphone',price:14.99}],new_label:'Étui de téléphone',
        candidates:[{id:41,description:'AMAZON PAYMENTS',amount:14.99,date:'2026-12-06',account:'',category:'Divers'},
            {id:42,description:'AMZN MKTP FR',amount:14.99,date:'2026-12-08',account:'',category:'Divers'}]},
    {...base,kind:'order',status:'incomplete',date:'2026-12-09',amount:57.48,items_sum:27.49,items:[{label:'Câble USB-C tressé 2 m',price:12.99}],candidates:[]},
];
const msg={id:77,role:'assistant',content:'',applied_actions:[] as string[]};

export default {
    title:'Assistant/Captures d’achats',component:PurchaseCards,
    beforeEach:()=>{
        const previous={i18n:window.i18n,money:window.formatCurrency,api:window.API,app:window.app};
        window.app={categoriesList:[]} as unknown as typeof window.app;
        window.i18n=Object.assign(Object.create(previous.i18n ?? null),{t,tp,lang:'fr'}) as typeof window.i18n;
        window.formatCurrency=(value:number)=>value.toFixed(2).replace('.',',')+' €';
        window.API={...(previous.api ?? {}),get:async()=>[{name:'Maison',type:'expense_var'},{name:'Loisirs',type:'expense_var'},{name:'Salaire',type:'income'}],
            withSession:async(url:string)=>url,fullUrl:(url:string)=>url,openFile:fn(async()=>{})} as unknown as typeof window.API;
        return ()=>{window.i18n=previous.i18n;window.formatCurrency=previous.money;window.API=previous.api;window.app=previous.app;};
    },
    decorators:[Story=><div className="theme-sx" style={{width:380,padding:12}}><Story/></div>],
    args:{cards,msg,t},
} satisfies Meta<typeof PurchaseCards>;

/** Réponse du serveur : chaque choix reçu est appliqué. */
const applyAll=()=>spyOn(window,'fetch').mockImplementation(async(_url,options)=>{
    const {choices}=JSON.parse(String(options?.body)) as {choices:{index:number;keep_label:boolean;label:string | null}[]};
    return new Response(JSON.stringify({success:true,results:choices.map(c=>({index:c.index,description:c.keep_label ? 'CB AMAZON PAYMENTS' : c.label}))}),{status:200});
});
const sentBy=(request:ReturnType<typeof applyAll>)=>JSON.parse(String(request.mock.calls[0][1]?.body));

export const EverythingIsAppliedAtOnce:StoryObj<typeof PurchaseCards>={
    args:{msg:{...msg,applied_actions:[]}},
    play:async({canvas,userEvent,args})=>{
        const request=applyAll();
        await expect(canvas.getByText('CB AMAZON PAYMENTS · Compte courant · débité le 10 déc.')).toBeVisible();
        await expect(canvas.getByText(wholeText(/Aucun débit de 29,99 €/))).toBeVisible();
        await expect(canvas.getByText(wholeText(/Les articles lus font 27,49 € mais la commande affiche 57,48 €/))).toBeVisible();
        // Un débit à désigner n'est retenu qu'une fois choisi
        await expect(canvas.getByText('Retenus : 1 sur 2')).toBeVisible();
        await userEvent.click(canvas.getByRole('radio',{name:/AMZN MKTP FR/}));
        await expect(canvas.getByText('Retenus : 2 sur 2')).toBeVisible();
        // Libellé modifiable
        const label=canvas.getAllByRole('textbox',{name:fr.capture_label_title})[0];
        await expect(label).toHaveValue('Câble USB-C tressé 2 m, Ampoules LED E27');
        await userEvent.clear(label);
        await userEvent.type(label,'Câble et ampoules');
        await userEvent.click(canvas.getByRole('button',{name:fr.capture_apply_all}));
        await expect(await canvas.findByText(/s'appelle maintenant « Câble et ampoules »/)).toBeVisible();
        await expect(request).toHaveBeenCalledTimes(1);
        await expect(request.mock.calls[0][0]).toBe('/api/chat/purchase-captures/apply-all');
        await expect(sentBy(request)).toEqual({message_id:77,choices:[
            {index:0,transaction_id:31,category:'Maison',keep_label:false,label:'Câble et ampoules'},
            {index:2,transaction_id:42,category:'Divers',keep_label:false,label:'Étui de téléphone'}]});
        await expect(args.msg.applied_actions).toEqual(['purchase_0','purchase_2']);
        await expect(canvas.queryByRole('button',{name:fr.capture_apply_all})).toBeNull();
        request.mockRestore();
    },
};

/** Garder le libellé actuel ramène la catégorie actuelle, qui reste modifiable. */
export const KeptLabelKeepsItsCategory:StoryObj<typeof PurchaseCards>={
    args:{cards:cards.slice(0,1),msg:{...msg,applied_actions:[]}},
    play:async({canvas,userEvent})=>{
        const request=applyAll();
        const [items,current]=within(canvas.getByRole('group',{name:fr.capture_label_title})).getAllByRole('radio');
        await expect(items).toBeChecked();
        await expect(canvas.getByRole('combobox')).toHaveTextContent('Maison');
        await userEvent.click(current);
        await expect(canvas.getByRole('combobox')).toHaveTextContent('Divers');
        // Le sélecteur commun de l'appli : dépenses fixes et variables, jamais les revenus
        await waitFor(()=>expect(window.app.categoriesList).toHaveLength(3));
        await userEvent.click(canvas.getByRole('combobox'));
        const picker=await waitFor(()=>{
            const node=document.getElementById('categoryPickerPopover');
            if(!node) throw new Error('sélecteur fermé');
            return node;
        });
        await expect(within(picker).queryByText('Salaire')).toBeNull();
        await userEvent.click(within(picker).getByText('Loisirs'));
        await expect(canvas.getByRole('combobox')).toHaveTextContent('Loisirs');
        await expect(screen.queryByText('Salaire')).toBeNull();
        await userEvent.click(canvas.getByRole('button',{name:fr.capture_apply}));
        await expect(await canvas.findByText(/garde son libellé « CB AMAZON PAYMENTS »/)).toBeVisible();
        await expect(sentBy(request).choices).toEqual([{index:0,transaction_id:31,category:'Loisirs',keep_label:true,label:null}]);
        request.mockRestore();
    },
};

export const ExcludedPurchaseIsLeftAlone:StoryObj<typeof PurchaseCards>={
    args:{cards:[cards[0],{...cards[0],candidates:[{...cards[0].candidates[0],id:32}]}],msg:{...msg,applied_actions:[]}},
    play:async({canvas,userEvent,args})=>{
        const request=applyAll();
        await userEvent.click(canvas.getAllByRole('checkbox',{name:fr.capture_include})[0]);
        await expect(canvas.getByText(fr.capture_excluded)).toBeVisible();
        await userEvent.click(canvas.getByRole('button',{name:fr.capture_apply}));
        await waitFor(()=>expect(args.msg.applied_actions).toEqual(['purchase_1']));
        await expect(sentBy(request).choices).toHaveLength(1);
        // L'achat exclu peut encore être repris
        await userEvent.click(canvas.getByRole('checkbox',{name:fr.capture_include}));
        await expect(canvas.getByRole('button',{name:fr.capture_apply})).toBeEnabled();
        request.mockRestore();
    },
};

export const RefusedByServer:StoryObj<typeof PurchaseCards>={
    args:{cards:cards.slice(0,1),msg:{...msg,applied_actions:[]}},
    play:async({canvas,userEvent})=>{
        const request=spyOn(window,'fetch').mockImplementation(async()=>new Response(JSON.stringify({detail:{key:'capture_err_card',values:{}}}),{status:400}));
        await userEvent.click(canvas.getByRole('button',{name:fr.capture_apply}));
        await expect(await canvas.findByText(fr.capture_err_card)).toBeVisible();
        await expect(canvas.getByRole('button',{name:fr.capture_apply})).toBeEnabled();
        request.mockRestore();
    },
};

export const AlreadyApplied:StoryObj<typeof PurchaseCards>={
    args:{cards:cards.slice(0,1),msg:{...msg,applied_actions:['purchase_0']}},
    play:async({canvas})=>{
        await expect(canvas.getByText(fr.capture_applied_generic)).toBeVisible();
        await expect(canvas.queryByRole('button',{name:fr.capture_apply})).toBeNull();
    },
};

export const BlocksAreSplitFromTheText:StoryObj<typeof PurchaseCards>={
    play:async()=>{
        const user=splitCaptureBlocks('Voici mes achats\n\n```captures\n["uploads/captures/a.png"]\n```');
        await expect(user).toEqual({content:'Voici mes achats',captures:['uploads/captures/a.png'],cards:[]});
        const reply=splitCaptureBlocks('1 commande lue.\n\n```purchase\n'+JSON.stringify({cards:cards.slice(0,1)})+'\n```');
        await expect(reply.content).toBe('1 commande lue.');
        await expect(reply.cards[0].candidates[0].id).toBe(31);
        await expect(splitCaptureBlocks('```purchase\n{cassé\n```').cards).toEqual([]);
    },
};

const ocrCard:PurchaseCard={...base,kind:'order',status:'matched',source:'ocr',date:'2026-12-16',amount:53.45,shop:'BRICO DU VAL',
    new_label:'BRICO DU VAL : VIS AGGLO 4X40 X200, CHEVILLES NYLON X50 +2',
    items:[{label:'VIS AGGLO 4X40 X200',price:6.9},{label:'CHEVILLES NYLON X50',price:3.45}],
    candidates:[{id:51,description:'CB BRICO DU VAL',amount:53.45,date:'2026-12-16',account:'Compte courant',category:'Maison'}]};
const bareCard:PurchaseCard={...base,kind:'order',status:'matched',source:'ocr',date:'2026-12-08',amount:7.4,new_label:'',items:[],
    candidates:[{id:61,description:'CB AMAZON PAYMENTS',amount:7.4,date:'2026-12-08',account:'Compte courant',category:'Divers'}]};

export const ReadWithoutAi:StoryObj<typeof PurchaseCards>={
    args:{cards:[ocrCard,bareCard],msg:{...msg,applied_actions:[]}},
    play:async({canvas,userEvent})=>{
        const request=applyAll();
        // Lu sans IA : les noms peuvent être approximatifs, le libellé actuel est choisi d'office (l'autre reste possible)
        const [items,current]=within(canvas.getAllByRole('group',{name:fr.capture_label_title})[0]).getAllByRole('radio');
        await expect(current).toBeChecked();
        await expect(items).not.toBeChecked();
        // Aucun article reconnu : l'opération garde son libellé, sauf si un autre est écrit
        await expect(canvas.getByText(fr.capture_label_none)).toBeVisible();
        await userEvent.click(canvas.getByRole('button',{name:fr.capture_apply_all}));
        await waitFor(()=>expect(sentBy(request).choices).toMatchObject([{index:0,transaction_id:51,category:'Maison',keep_label:true},{index:1,transaction_id:61,keep_label:true}]));
        request.mockRestore();
    },
};

export const TextReadOnTheDeviceIsSent:StoryObj<typeof PurchaseCards>={
    args:{cards:[]},
    play:async()=>{
        const request=spyOn(window,'fetch').mockImplementation(async()=>new Response('{}',{status:200}));
        const png=new File([new Uint8Array([137,80,78,71])],'a.png',{type:'image/png'});
        const jpg=new File([new Uint8Array([255,216,255])],'b.jpg',{type:'image/jpeg'});
        const texts=['TOTAL 7,40 €',''];
        await sendCaptures(7,[png,jpg],'Mes achats',async image=>({text:texts.shift() ?? '',image}));
        const form=request.mock.calls[0][1]?.body as FormData;
        await expect(form.getAll('files')).toHaveLength(2);
        await expect(JSON.parse(String(form.get('ocr')))).toEqual(['TOTAL 7,40 €','']);
        request.mockRestore();
    },
};

/** Aucun débit : « Créer l'opération » pré-remplit « Ajouter », et la carte s'en souvient une fois l'opération enregistrée. */
export const UnpaidPurchaseBecomesAnOperation:StoryObj<typeof PurchaseCards>={
    args:{cards:[{...cards[1],new_label:'Puzzle 1000 pièces',category:'Loisirs',account_id:3},cards[3],{...cards[3],candidates:cards[0].candidates}],msg:{...msg,applied_actions:[]}},
    play:async({canvas,userEvent,args})=>{
        const previous=window.FormView;
        const openFromPurchase=fn(async()=>{}), post=fn(async()=>({success:true}));
        window.FormView={openFromPurchase} as unknown as typeof window.FormView;
        Object.assign(window.API!,{post});
        // La lecture incomplète dont le total est déjà débité ne se crée pas
        await expect(canvas.getByText(/Un débit de ce montant existe déjà : CB AMAZON PAYMENTS/)).toBeVisible();
        await expect(canvas.getAllByRole('button',{name:fr.capture_create})).toHaveLength(2);
        await userEvent.click(canvas.getAllByRole('button',{name:fr.capture_create})[0]);
        const draft=(openFromPurchase.mock.calls as unknown as [PurchaseDraft][])[0][0];
        await expect(draft).toMatchObject({description:'Puzzle 1000 pièces',amount:29.99,date:'2026-12-09',category:'Loisirs',account:3,capture});
        await expect(canvas.queryByText(fr.capture_created)).toBeNull();
        draft.created?.(512);
        await expect(await canvas.findByText(fr.capture_created)).toBeVisible();
        await expect(canvas.getAllByRole('button',{name:fr.capture_create})).toHaveLength(1);
        await expect(post).toHaveBeenCalledWith('/api/chat/purchase-captures/created',{message_id:77,index:0,transaction_id:512});
        await expect(args.msg.applied_actions).toEqual(['created_0_512']);
        // Opération annulée : l'achat peut être créé à nouveau
        Object.assign(window.API!,{get:async()=>{throw Object.assign(new Error('absente'),{status:404});}});
        await waitFor(()=>{
            window.dispatchEvent(new CustomEvent('transactions_updated'));
            return expect(args.msg.applied_actions).toEqual([]);
        });
        await waitFor(()=>expect(canvas.getAllByRole('button',{name:fr.capture_create})).toHaveLength(2));
        await expect(args.msg.applied_actions).toEqual([]);
        window.FormView=previous;
    },
};

/** Le débit proposé n'est pas le bon : l'achat écarté peut être créé. */
export const ExcludedPurchaseCanBeCreated:StoryObj<typeof PurchaseCards>={
    args:{cards:cards.slice(0,1),msg:{...msg,applied_actions:[]}},
    play:async({canvas,userEvent})=>{
        await expect(canvas.queryByRole('button',{name:fr.capture_create})).toBeNull();
        await userEvent.click(canvas.getByRole('checkbox',{name:fr.capture_include}));
        await expect(canvas.getByRole('button',{name:fr.capture_create})).toBeVisible();
    },
};
