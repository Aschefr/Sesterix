/** Lecture du texte des captures d'achats sur l'appareil (OCR tesseract.js, fichiers livrés avec Sesterix sous
 *  /static/vendor/tesseract : aucun appel extérieur). Le texte part avec l'image : sans IA, Sesterix retrouve les
 *  paiements à partir de ce texte ; avec IA, il aide le modèle à recopier montants, dates et noms.
 *  Banc du 20/12/2026 : les petites images (ticket de 374 px) donnaient des chiffres faux (6,90 lu 6,00) ; agrandies
 *  avant lecture, elles sont lues juste. */

interface OcrWorker {recognize(image:Blob | HTMLCanvasElement):Promise<{data:{text:string}}>; terminate():Promise<unknown>}
interface TesseractGlobal {createWorker(langs:string[], oem:number, options:Record<string,unknown>):Promise<OcrWorker>}

const BASE = '/static/vendor/tesseract';
/** En dessous de cette largeur, l'image est agrandie avant la lecture. */
const MIN_WIDTH = 1200;
const MAX_SCALE = 3;
const TIMEOUT_MS = 90_000;

let worker:Promise<OcrWorker> | null = null;

function absolute(path:string):string {
    return new URL(path, window.location.href).href;
}

function loadScript(src:string):Promise<void> {
    return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = src;
        script.onload = () => resolve();
        script.onerror = () => reject(new Error('ocr script'));
        document.head.appendChild(script);
    });
}

async function startWorker():Promise<OcrWorker> {
    const global = window as unknown as {Tesseract?:TesseractGlobal};
    if (!global.Tesseract) await loadScript(`${BASE}/tesseract.min.js`);
    if (!global.Tesseract) throw new Error('ocr');
    return global.Tesseract.createWorker(['fra', 'eng'], 1, {
        workerPath: absolute(`${BASE}/worker.min.js`),
        corePath: absolute(`${BASE}/core`),
        langPath: absolute(`${BASE}/lang`),
        gzip: true,
    });
}

function getWorker():Promise<OcrWorker> {
    worker ??= startWorker().catch(error => { worker = null; throw error; });
    return worker;
}

function readImage(blob:Blob):Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(blob);
        const image = new Image();
        image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
        image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image')); };
        image.src = url;
    });
}

/** Les petites images sont agrandies : l'OCR lit mal les chiffres de quelques pixels. */
async function enlarged(blob:Blob):Promise<Blob | HTMLCanvasElement> {
    const image = await readImage(blob);
    const scale = Math.min(MAX_SCALE, MIN_WIDTH / Math.max(1, image.naturalWidth));
    if (scale <= 1.2) return blob;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    const context = canvas.getContext('2d');
    if (!context) return blob;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
}

function withTimeout<T>(promise:Promise<T>):Promise<T> {
    return new Promise((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error('ocr timeout')), TIMEOUT_MS);
        promise.then(value => { window.clearTimeout(timer); resolve(value); },
            error => { window.clearTimeout(timer); reject(error); });
    });
}

/** Texte lu sur la capture ; chaîne vide si la lecture échoue (le serveur fait alors sans). */
export async function readCaptureText(blob:Blob):Promise<string> {
    try {
        const ocr = await withTimeout(getWorker());
        const {data} = await withTimeout(ocr.recognize(await enlarged(blob)));
        return (data.text || '').trim();
    } catch (error) {
        console.warn('[Captures] Texte non lu sur l\'appareil', error);
        return '';
    }
}
