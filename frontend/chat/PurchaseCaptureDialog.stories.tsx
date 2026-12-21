import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect,fn,waitFor} from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import {PurchaseCaptureDialog} from './PurchaseCaptureDialog';
import type {PurchaseCard} from './purchaseCaptures';

const dict=fr as Record<string,string>;
const t=(key:string)=>dict[key] || key;
const tp=(key:string,params:Record<string,string|number>)=>Object.entries(params).reduce((text,[name,value])=>text.split('{'+name+'}').join(String(value)),t(key));
const card:PurchaseCard={kind:'parcel',status:'matched',shop:'',number:'402-5518230-7741296',capture:'uploads/captures/abc.png',order_date:'2026-12-09',
    date:'2026-12-11',amount:27.49,new_label:'Câble USB-C tressé 2 m',items:[{label:'Câble USB-C tressé 2 m',price:27.49}],
    candidates:[{id:31,description:'CB AMAZON PAYMENTS',amount:27.49,date:'2026-12-10',account:'Compte courant',category:'Divers'}]};
const reply='1 commande lue.\n\n1 débit retrouvé.\n\n```purchase\n'+JSON.stringify({cards:[card]})+'\n```';
const png=()=>new File([new Uint8Array([137,80,78,71])],'capture.png',{type:'image/png'});

export default {
    title:'Assistant/Relier un achat',component:PurchaseCaptureDialog,
    beforeEach:()=>{
        const previous={i18n:window.i18n,money:window.formatCurrency,api:window.API,app:window.app};
        window.app={categoriesList:[]} as unknown as typeof window.app;
        window.i18n=Object.assign(Object.create(previous.i18n ?? null),{t,tp,lang:'fr'}) as typeof window.i18n;
        window.formatCurrency=(value:number)=>value.toFixed(2).replace('.',',')+' €';
        window.API={...(previous.api ?? {}),get:async()=>[{name:'Maison',type:'expense_var'}]} as unknown as typeof window.API;
        return ()=>{window.i18n=previous.i18n;window.formatCurrency=previous.money;window.API=previous.api;window.app=previous.app;};
    },
    decorators:[Story=><div className="theme-sx theme-dark"><Story/></div>],
    args:{t,close:fn(),send:fn(async()=>({content:reply,messageId:77}))},
} satisfies Meta<typeof PurchaseCaptureDialog>;

export const ChooseThenRead:StoryObj<typeof PurchaseCaptureDialog>={
    play:async({canvas,userEvent,args})=>{
        const read=canvas.getByRole('button',{name:fr.capture_link_read});
        await expect(read).toBeDisabled();
        const input=document.querySelector<HTMLInputElement>('.capture-dialog input[type=file]')!;
        await userEvent.upload(input,png());
        await expect(canvas.getByRole('button',{name:fr.capture_link_more})).toBeVisible();
        await userEvent.click(read);
        await waitFor(()=>expect(canvas.getByText('1 débit retrouvé.')).toBeVisible());
        await expect(args.send).toHaveBeenCalledTimes(1);
        await expect(canvas.getByRole('button',{name:fr.capture_apply})).toBeVisible();
        await userEvent.click(canvas.getByRole('button',{name:fr.capture_link_again}));
        await expect(canvas.getByRole('button',{name:fr.capture_link_read})).toBeDisabled();
    },
};

/** Image collée ou glissée sur le Journal, ou partagée depuis une autre appli : la lecture démarre seule. */
export const ProvidedImagesAreReadAtOnce:StoryObj<typeof PurchaseCaptureDialog>={
    args:{initial:[png()]},
    play:async({canvas,args})=>{
        await waitFor(()=>expect(canvas.getByText('1 commande lue.')).toBeVisible());
        await expect(args.send).toHaveBeenCalledTimes(1);
    },
};

export const PastedScreenshotIsAdded:StoryObj<typeof PurchaseCaptureDialog>={
    play:async({canvas})=>{
        const data=new DataTransfer();
        data.items.add(png());
        document.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
        await waitFor(()=>expect(canvas.getByRole('button',{name:fr.capture_remove})).toBeVisible());
        await expect(canvas.getByRole('button',{name:fr.capture_link_read})).toBeEnabled();
    },
};

export const ErrorKeepsTheChoice:StoryObj<typeof PurchaseCaptureDialog>={
    args:{initial:[png()],send:fn(async()=>{throw new Error(fr.capture_err_generic);})},
    play:async({canvas})=>{
        await waitFor(()=>expect(canvas.getByText(fr.capture_err_generic)).toBeVisible());
        await expect(canvas.getByRole('button',{name:fr.capture_link_read})).toBeEnabled();
    },
};

/** Échap ferme le sélecteur ouvert par-dessus, pas la fenêtre ; un clic à côté ne perd pas les réglages. */
export const SettingsAreNotLostByMistake:StoryObj<typeof PurchaseCaptureDialog>={
    args:{initial:[png()]},
    play:async({canvas,userEvent,args})=>{
        await userEvent.click(await canvas.findByRole('combobox'));
        await waitFor(()=>expect(document.getElementById('categoryPickerPopover')).not.toBeNull());
        await userEvent.keyboard('{Escape}');
        await waitFor(()=>expect(document.getElementById('categoryPickerPopover')).toBeNull());
        await userEvent.click(document.querySelector('.capture-dialog-overlay')!);
        await expect(args.close).not.toHaveBeenCalled();
        await userEvent.keyboard('{Escape}');
        await expect(args.close).toHaveBeenCalledTimes(1);
    },
};

const unpaid:PurchaseCard={...card,status:'not_found',candidates:[],category:'Maison'};
const replyWith=(cards:PurchaseCard[])=>fn(async()=>({content:'Lu.\n\n```purchase\n'+JSON.stringify({cards})+'\n```',messageId:77}));
const form=()=>({openFromPurchase:fn(),close:fn()});

/** Depuis « Ajouter » : un seul achat sans débit remplit la fenêtre, sans étape de plus. */
export const OnePurchaseFillsTheForm:StoryObj<typeof PurchaseCaptureDialog>={
    args:{initial:[png()],fill:true,send:replyWith([unpaid]),form:form()},
    play:async({args})=>{
        await waitFor(()=>expect(args.close).toHaveBeenCalledTimes(1));
        await expect(args.form!.openFromPurchase).toHaveBeenCalledWith(expect.objectContaining({amount:27.49,date:'2026-12-09',account:null,category:'Maison'}));
    },
};

/** Depuis « Ajouter » : l'achat est déjà débité, il est proposé à relier au lieu d'être saisi en double. */
export const PaidPurchaseIsNotAddedTwice:StoryObj<typeof PurchaseCaptureDialog>={
    args:{initial:[png()],fill:true,form:form()},
    play:async({canvas,args})=>{
        await expect(await canvas.findByRole('button',{name:fr.capture_apply})).toBeVisible();
        await expect(args.form!.openFromPurchase).not.toHaveBeenCalled();
        await expect(args.close).not.toHaveBeenCalled();
    },
};

/** La fenêtre des captures se cache pendant la saisie, revient tant qu'il reste un achat, puis se ferme. */
export const PurchasesAreCreatedOneByOne:StoryObj<typeof PurchaseCaptureDialog>={
    args:{initial:[png()],send:replyWith([unpaid,{...unpaid,amount:12}]),form:form()},
    play:async({canvas,userEvent,args})=>{
        Object.assign(window.API!,{get:async()=>({}),post:async()=>({})});
        const open=args.form!.openFromPurchase as ReturnType<typeof fn>;
        const overlay=()=>document.querySelector<HTMLElement>('.capture-dialog-overlay')!;
        await canvas.findAllByRole('button',{name:fr.capture_create});
        for(const left of [1,0]) {
            await userEvent.click(canvas.getAllByRole('button',{name:fr.capture_create})[0]);
            await waitFor(()=>expect(overlay()).not.toBeVisible());
            const draft=open.mock.lastCall![0];
            draft.created(600+left);
            draft.closed();
            if(left) await waitFor(()=>expect(overlay()).toBeVisible());
        }
        await waitFor(()=>expect(args.close).toHaveBeenCalledTimes(1));
    },
};
