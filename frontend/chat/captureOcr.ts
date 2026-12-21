/** Lecture du texte des captures d'achats sur l'appareil (OCR tesseract.js, fichiers livrés avec Sesterix sous
 *  /static/vendor/tesseract : aucun appel extérieur). Le texte part avec l'image : sans IA, Sesterix retrouve les
 *  paiements à partir de ce texte ; avec IA, il aide le modèle à recopier montants, dates et noms.
 *  Banc du 20/12/2026 : les petites images (ticket de 374 px) donnaient des chiffres faux (6,90 lu 6,00) ; agrandies
 *  avant lecture, elles sont lues juste. */

interface OcrWorker {recognize(image:Blob | HTMLCanvasElement):Promise<{data:{text:string; confidence?:number}}>; terminate():Promise<unknown>}
interface TesseractGlobal {createWorker(langs:string[], oem:number, options:Record<string,unknown>):Promise<OcrWorker>}

const BASE = '/static/vendor/tesseract';
/** En dessous de cette largeur, l'image est agrandie avant la lecture. */
const MIN_WIDTH = 1200;
const MAX_SCALE = 3;
const TIMEOUT_MS = 90_000;
/** Confiance (sur 100) sous laquelle la photo est peut-être couchée ou à l'envers : téléphone tenu à plat au-dessus
 *  d'une table, l'appareil note parfois un mauvais sens. Un autre sens n'est retenu que s'il est nettement meilleur. */
const DOUBTFUL = 70;
const CLEARLY_BETTER = 15;
/** Petit côté de l'image réduite qui sert à comparer les sens. */
const PROBE_SIDE = 1000;
type Turn = 0 | 90 | 180 | 270;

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
    const {createWorker} = global.Tesseract;
    // Sans errorHandler, un fichier de langue introuvable laisse la promesse en attente jusqu'au délai maximal
    return new Promise((resolve, reject) => {
        createWorker(['fra', 'eng'], 1, {
            workerPath: absolute(`${BASE}/worker.min.js`),
            corePath: absolute(`${BASE}/core`),
            langPath: absolute(`${BASE}/lang`),
            // Android décompresse les .gz en construisant l'application : ils y portent leur nom sans « .gz »
            gzip: !window.API?.isAndroidApp?.(),
            errorHandler: (error:unknown) => reject(error instanceof Error ? error : new Error(String(error))),
        }).then(resolve, reject);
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

async function turned(blob:Blob, turn:Turn, side = Infinity):Promise<HTMLCanvasElement> {
    const image = await readImage(blob);
    const scale = Math.min(1, side / Math.min(image.naturalWidth, image.naturalHeight));
    const width = Math.round(image.naturalWidth * scale), height = Math.round(image.naturalHeight * scale);
    const canvas = document.createElement('canvas');
    canvas.width = turn % 180 ? height : width;
    canvas.height = turn % 180 ? width : height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('canvas');
    context.translate(canvas.width / 2, canvas.height / 2);
    context.rotate(turn * Math.PI / 180);
    context.drawImage(image, -width / 2, -height / 2, width, height);
    return canvas;
}

/** Sens dans lequel le texte se lit le mieux, essayé sur une image réduite. */
async function bestTurn(ocr:OcrWorker, blob:Blob, confidence:number):Promise<Turn> {
    let best:Turn = 0, score = confidence + CLEARLY_BETTER;
    for (const turn of [90, 270, 180] as const) {
        const {data} = await withTimeout(ocr.recognize(await turned(blob, turn, PROBE_SIDE)));
        if (!data.text?.trim() || (data.confidence ?? 0) < score) continue;
        best = turn;
        score = data.confidence ?? 0;
        if (score >= DOUBTFUL) break;
    }
    return best;
}

const toJpeg = (canvas:HTMLCanvasElement) => new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('image')), 'image/jpeg', 0.92));

/** Texte lu sur la capture, et l'image, redressée si elle était couchée ou à l'envers. Le texte est vide si la lecture
 *  échoue (le serveur fait alors sans). */
export async function readCapture(blob:Blob):Promise<{text:string; image:Blob}> {
    let image = blob;
    try {
        const ocr = await withTimeout(getWorker());
        let {data} = await withTimeout(ocr.recognize(await enlarged(blob)));
        // Seule une photo (JPEG) peut être mal tournée : une capture d'écran est toujours droite
        if (blob.type === 'image/jpeg' && (data.confidence ?? 100) < DOUBTFUL) {
            const turn = await bestTurn(ocr, blob, data.confidence ?? 0);
            if (turn) {
                image = await toJpeg(await turned(blob, turn));
                ({data} = await withTimeout(ocr.recognize(await enlarged(image))));
            }
        }
        return {text:(data.text || '').trim(), image};
    } catch (error) {
        console.warn('[Captures] Texte non lu sur l\'appareil', error);
        return {text:'', image};
    }
}
