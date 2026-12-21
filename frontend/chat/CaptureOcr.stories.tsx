import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect,fn} from 'storybook/test';
import {readCapture} from './captureOcr';

export default {title:'Assistant/Lecture du texte des captures',render:()=><div/>} satisfies Meta;

/** Android renomme les fichiers de langue sans « .gz » ; un fichier introuvable échoue aussitôt, sans attendre le délai. */
export const AndroidLanguageFiles:StoryObj={
    play:async()=>{
        const target=window as unknown as {Tesseract?:unknown};
        const previous={api:window.API,tesseract:target.Tesseract};
        window.API={...(previous.api ?? {}),isAndroidApp:()=>true} as unknown as typeof window.API;
        const missing=fn((_langs:string[],_mode:number,options:{errorHandler(error:unknown):void})=>{
            options.errorHandler('404');
            return new Promise(()=>{});
        });
        const canvas=document.createElement('canvas');
        canvas.width=canvas.height=8;
        const image=await new Promise<Blob>(done=>canvas.toBlob(blob=>done(blob!)));
        try {
            target.Tesseract={createWorker:missing};
            await expect((await readCapture(image)).text).toBe('');
            await expect(missing.mock.calls[0][2]).toMatchObject({gzip:false});
            // Photo couchée : illisible telle quelle, lue une fois tournée ; l'image envoyée est redressée
            const recognize=fn(async(source:Blob | HTMLCanvasElement)=>{
                const {width,height}=source instanceof Blob ? await createImageBitmap(source) : source;
                return {data:height>width ? {text:' TOTAL 12,00 ',confidence:88} : {text:'iS; 0Z',confidence:21}};
            });
            target.Tesseract={createWorker:async()=>({recognize})};
            const lying=document.createElement('canvas');
            lying.width=1600; lying.height=1300;
            const photo=await new Promise<Blob>(done=>lying.toBlob(blob=>done(blob!),'image/jpeg'));
            const read=await readCapture(photo);
            await expect(read.text).toBe('TOTAL 12,00');
            const sent=await createImageBitmap(read.image);
            await expect([sent.width,sent.height]).toEqual([1300,1600]);
            // Bien lue du premier coup : une seule lecture, image inchangée
            recognize.mockClear();
            await expect((await readCapture(read.image)).image).toBe(read.image);
            await expect(recognize).toHaveBeenCalledTimes(1);
        } finally {
            window.API=previous.api;
            target.Tesseract=previous.tesseract;
        }
    },
};
