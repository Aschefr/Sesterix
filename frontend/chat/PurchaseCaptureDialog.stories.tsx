import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect,fn,waitFor} from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import {PurchaseCaptureDialog} from './PurchaseCaptureDialog';
import {prepareCapture,type PurchaseCard} from './purchaseCaptures';
import {takePhoto} from './capturePhoto';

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

/** Téléphone : la photo part de l'appareil et, pour « Ajouter », la lecture démarre aussitôt. */
export const PhotoIsReadAtOnce:StoryObj<typeof PurchaseCaptureDialog>={
    args:{fill:true,send:replyWith([unpaid]),form:form()},
    play:async({canvas,userEvent,args})=>{
        const button=canvas.queryByRole('button',{name:fr.capture_photo});
        if(!window.matchMedia('(max-width: 768px)').matches) {
            await expect(button).toBeNull();
            takePhoto(()=>{});
        } else await userEvent.click(button!);
        const camera=document.querySelector<HTMLInputElement>('input[type=file][capture=environment]')!;
        await expect(camera).not.toBeNull();
        if(!button) {camera.remove(); return;}
        await userEvent.upload(camera,png());
        await waitFor(()=>expect(args.form!.openFromPurchase).toHaveBeenCalledTimes(1));
    },
};

/** Photo couchée (sens de prise noté par l'appareil) : redressée et sans données de l'appareil. */
export const PhotoIsStraightened:StoryObj<typeof PurchaseCaptureDialog>={
    play:async()=>{
        const canvas=document.createElement('canvas');
        canvas.width=60; canvas.height=40;
        const plain=new Uint8Array(await (await new Promise<Blob>(done=>canvas.toBlob(blob=>done(blob!),'image/jpeg'))).arrayBuffer());
        const exif=[0xff,0xe1,0,34,0x45,0x78,0x69,0x66,0,0, 0x4d,0x4d,0,0x2a,0,0,0,8, 0,1, 1,0x12,0,3,0,0,0,1,0,6,0,0, 0,0,0,0];
        const photo=new File([plain.slice(0,2),new Uint8Array(exif),plain.slice(2)],'photo.jpg',{type:'image/jpeg'});
        const sent=await createImageBitmap(await prepareCapture(photo));
        await expect([sent.width,sent.height]).toEqual([40,60]);
        // Une image sans données d'appareil part telle quelle
        const screenshot=new File([plain],'capture.jpg',{type:'image/jpeg'});
        await expect(await prepareCapture(screenshot)).toBe(screenshot);
    },
};

/** « Documents joints » coupé : garder les images est proposé, jamais fait sans un clic. */
export const KeepingImagesIsOnlyOffered:StoryObj<typeof PurchaseCaptureDialog>={
    args:{initial:[png()]},
    play:async({canvas,userEvent})=>{
        const post=fn(async()=>({}));
        Object.assign(window.API!,{post});
        const keep=await canvas.findByRole('button',{name:fr.capture_keep_many});
        await expect(post).not.toHaveBeenCalled();
        await userEvent.click(keep);
        await expect(await canvas.findByText(fr.capture_keep_done_many)).toBeVisible();
        await expect(post).toHaveBeenCalledWith('/api/config/',{enable_attachments:'true'});
        await expect(window.app.config.enable_attachments).toBe('true');
    },
};
