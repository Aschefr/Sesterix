import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect,fn,spyOn,waitFor,within} from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import {PurchaseCards} from './PurchaseCards';
import {sendCaptures,splitCaptureBlocks,type PurchaseCard} from './purchaseCaptures';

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
        const previous={i18n:window.i18n,money:window.formatCurrency,api:window.API};
        window.i18n=Object.assign(Object.create(previous.i18n ?? null),{t,tp,lang:'fr'}) as typeof window.i18n;
        window.formatCurrency=(value:number)=>value.toFixed(2).replace('.',',')+' €';
        window.API={...(previous.api ?? {}),get:async()=>[{name:'Maison',type:'expense_var'},{name:'Loisirs',type:'expense_var'},{name:'Salaire',type:'income'}],
            withSession:async(url:string)=>url,fullUrl:(url:string)=>url,openFile:fn(async()=>{})} as unknown as typeof window.API;
        return ()=>{window.i18n=previous.i18n;window.formatCurrency=previous.money;window.API=previous.api;};
    },
    decorators:[Story=><div className="theme-sx" style={{width:380,padding:12}}><Story/></div>],
    args:{cards,msg,t},
} satisfies Meta<typeof PurchaseCards>;

export const ApplyAndChoose:StoryObj<typeof PurchaseCards>={
    args:{msg:{...msg,applied_actions:[]}},
    play:async({canvas,userEvent,args})=>{
        const request=spyOn(window,'fetch').mockImplementation(async(_url,options)=>{
            const body=JSON.parse(String(options?.body));
            return new Response(JSON.stringify({success:true,description:body.keep_label ? 'CB AMAZON PAYMENTS' : 'Étui de téléphone'}),{status:200});
        });
        await expect(canvas.getByText('CB AMAZON PAYMENTS · Compte courant · débité le 10 déc.')).toBeVisible();
        await expect(canvas.getByText(/Aucun débit de 29,99 €/)).toBeVisible();
        await expect(canvas.getByText(/Les articles lus font 27,49 € mais la commande affiche 57,48 €/)).toBeVisible();
        // La catégorie proposée est choisie d'office ; les catégories de revenus ne sont pas proposées
        const selects=canvas.getAllByRole('combobox');
        await waitFor(()=>expect(selects[0]).toHaveDisplayValue('Maison'));
        await expect(canvas.queryAllByRole('option',{name:'Salaire'})).toHaveLength(0);
        // Le libellé qui sera posé est montré : celui des articles est choisi d'office, l'actuel peut être gardé
        const labels=canvas.getAllByRole('group',{name:fr.capture_label_title});
        const [items,current]=within(labels[0]).getAllByRole('radio');
        await expect(items).toBeChecked();
        await expect(within(labels[0]).getByText('Câble USB-C tressé 2 m, Ampoules LED E27')).toBeVisible();
        await userEvent.click(current);
        await expect(current).toBeChecked();
        await userEvent.click(canvas.getByRole('button',{name:fr.capture_apply}));
        await expect(await canvas.findByText(/garde son libellé « CB AMAZON PAYMENTS »/)).toBeVisible();
        const [url,options]=request.mock.calls[0];
        await expect(url).toBe('/api/chat/purchase-captures/apply');
        await expect(JSON.parse(String(options?.body))).toMatchObject({message_id:77,index:0,transaction_id:31,category:'Maison',keep_label:true});
        await expect(args.msg.applied_actions).toEqual(['purchase_0']);
        // Deux débits possibles : l'utilisateur désigne le bon, la catégorie actuelle est gardée
        await userEvent.click(canvas.getAllByRole('button',{name:fr.capture_this_one})[1]);
        await waitFor(()=>expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toMatchObject({index:2,transaction_id:42,category:null,keep_label:false}));
        await expect(await canvas.findByText(/s'appelle maintenant « Étui de téléphone »/)).toBeVisible();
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
        const request=spyOn(window,'fetch').mockImplementation(async()=>new Response(JSON.stringify({success:true,description:'CB AMAZON PAYMENTS'}),{status:200}));
        // Lu sans IA : les noms peuvent être approximatifs, le libellé actuel est choisi d'office (l'autre reste possible)
        const [items,current]=within(canvas.getByRole('group',{name:fr.capture_label_title})).getAllByRole('radio');
        await expect(current).toBeChecked();
        await expect(items).not.toBeChecked();
        // Aucun article reconnu : pas de choix, l'opération garde son libellé
        await expect(canvas.getByText(fr.capture_label_none)).toBeVisible();
        await userEvent.click(canvas.getAllByRole('button',{name:fr.capture_apply})[1]);
        await waitFor(()=>expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({index:1,transaction_id:61,keep_label:true}));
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
        await sendCaptures(7,[png,jpg],'Mes achats',async()=>texts.shift() ?? '');
        const form=request.mock.calls[0][1]?.body as FormData;
        await expect(form.getAll('files')).toHaveLength(2);
        await expect(JSON.parse(String(form.get('ocr')))).toEqual(['TOTAL 7,40 €','']);
        request.mockRestore();
    },
};
