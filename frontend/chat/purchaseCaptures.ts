/** Captures d'achats envoyées à l'assistant : blocs des messages, préparation des images, appels au serveur.
 *  Message de l'utilisateur : son texte + ```captures [chemins]```. Réponse : un bilan + ```purchase {cards}```. */

import {readCapture} from './captureOcr';

export interface PurchaseCandidate {id:number; description:string; amount:number; date:string | null; account:string; category:string}
export interface PurchaseItem {label:string; price:number | null}
export interface PurchaseCard {
    kind:'parcel' | 'order';
    status:'matched' | 'ambiguous' | 'not_found' | 'noted' | 'incomplete';
    shop:string; number:string; capture:string; order_date:string | null; date:string | null;
    amount:number; items:PurchaseItem[]; candidates:PurchaseCandidate[]; category?:string; items_sum?:number;
    /** Libellé que prendra l'opération (boutique + articles) ; vide si aucun article n'a été reconnu */
    new_label?:string;
    /** ai : lu par le modèle ; ocr : lu sans IA, à partir du texte de la capture */
    source?:'ai' | 'ocr';
    /** Achat sans débit : compte habituel de la boutique, s'il est connu */
    account_id?:number;
}
/** Valeurs lues sur une capture, posées dans la fenêtre « Ajouter ». Rien n'est créé avant « Enregistrer ». */
export interface PurchaseDraft {
    description:string; amount:number; date:string; category:string; account:number | null; capture:string;
    /** L'opération vient d'être enregistrée */
    created?(id:number):void;
    /** La fenêtre « Ajouter » s'est refermée, enregistrée ou non */
    closed?():void;
}
export interface CaptureBlocks {content:string; captures:string[]; cards:PurchaseCard[]}

const CAPTURES_RE = /```captures\s*([\s\S]*?)```\n?/;
const PURCHASE_RE = /```purchase\s*([\s\S]*?)```\n?/;
export const MAX_CAPTURES = 4;
const MAX_BYTES = 10 * 1024 * 1024;

function parse<T>(text:string, pick:(value:unknown) => T | undefined, fallback:T):T {
    try { return pick(JSON.parse(text)) ?? fallback; } catch { return fallback; }
}

/** Retire les blocs de captures du texte affiché et les rend à part. */
export function splitCaptureBlocks(raw:string):CaptureBlocks {
    let content = raw || '';
    let captures:string[] = [];
    let cards:PurchaseCard[] = [];
    content = content.replace(CAPTURES_RE, (_match, block:string) => {
        captures = parse(block, value => Array.isArray(value) ? value.filter((p):p is string => typeof p === 'string') : undefined, []);
        return '';
    });
    content = content.replace(PURCHASE_RE, (_match, block:string) => {
        cards = parse(block, value => {
            const list = (value as {cards?:unknown})?.cards;
            return Array.isArray(list) ? list as PurchaseCard[] : undefined;
        }, []);
        return '';
    });
    return {content:content.trimEnd(), captures, cards};
}

function readImage(file:File):Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const image = new Image();
        image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
        image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image')); };
        image.src = url;
    });
}

/** Petit côté gardé pour une photo : assez pour lire un ticket, sans les 12 millions de pixels d'un téléphone. */
const PHOTO_SIDE = 2000;

/** Une photo porte des données de l'appareil (sens de prise, parfois le lieu) ; une capture d'écran n'en a pas. */
async function hasCameraData(file:File):Promise<boolean> {
    const start = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
    return start.some((_, i) => start[i] === 0x45 && start[i + 1] === 0x78 && start[i + 2] === 0x69 && start[i + 3] === 0x66 && start[i + 4] === 0);
}

/** PNG et JPEG partent tels quels ; les autres formats (WebP, GIF…) et les fichiers trop lourds sont réencodés.
 *  Les photos aussi : redressées (le modèle les verrait couchées), réduites, et sans le lieu de prise de vue. */
export async function prepareCapture(file:File):Promise<Blob> {
    const heavy = file.size > MAX_BYTES;
    if (file.type === 'image/png' && !heavy) return file;
    const jpeg = file.type === 'image/jpeg';
    const camera = jpeg && await hasCameraData(file);
    const image = await readImage(file).catch(error => {
        if (jpeg && !heavy) return null;        // illisible ici : le serveur en jugera
        throw error;
    });
    if (!image) return file;
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    if (jpeg && !heavy && !camera && side <= PHOTO_SIDE) return file;
    const scale = Math.min(1, jpeg ? PHOTO_SIDE / side : 1,
        heavy ? 4000 / Math.max(image.naturalWidth, image.naturalHeight) : 1);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('image')), 'image/jpeg', 0.92));
}

interface ServerError {detail?:{key?:string; values?:Record<string,string|number>} | string}
/** Message lisible d'une réponse en erreur (code de traduction envoyé par le serveur). */
export async function captureError(response:Response):Promise<string> {
    const body = await response.json().catch(() => ({})) as ServerError;
    const detail = body.detail;
    if (detail && typeof detail === 'object' && detail.key) return window.i18n.tp(detail.key, detail.values || {});
    return typeof detail === 'string' && detail ? detail : window.i18n.t('capture_err_generic');
}

/** Envoie les captures avec le texte lu sur l'appareil (une entrée par image, vide si la lecture a échoué). */
export async function sendCaptures(sessionId:number, files:File[], prompt:string,
    read:typeof readCapture = readCapture):Promise<Response> {
    const form = new FormData();
    form.append('session_id', String(sessionId));
    form.append('prompt', prompt);
    form.append('lang', window.i18n.lang || 'fr');
    const texts:string[] = [];
    for (const [i, file] of files.entries()) {
        const {text, image:blob} = await read(await prepareCapture(file));
        form.append('files', blob, `capture-${i + 1}.${blob.type === 'image/png' ? 'png' : 'jpg'}`);
        texts.push(text);
    }
    form.append('ocr', JSON.stringify(texts));
    return fetch('/api/chat/purchase-captures', {method:'POST', body:form});
}

/** Aucun débit ne correspond : l'achat peut devenir une nouvelle opération. */
export const withoutPayment = (card:PurchaseCard) =>
    (card.status === 'not_found' || card.status === 'incomplete') && !card.candidates.length;

/** Opération à créer d'après une carte ; une fois enregistrée, la carte ne la propose plus. */
export function draftOf(card:PurchaseCard, messageId:unknown, index:number):PurchaseDraft {
    return {
        description:card.new_label || card.shop, amount:card.amount,
        date:card.order_date || card.date || new Date().toLocaleDateString('sv-SE'),
        category:card.category || '', account:card.account_id ?? null, capture:card.capture,
        created:id => void API.post('/api/chat/purchase-captures/created', {message_id:Number(messageId), index, transaction_id:id})
            .catch(error => console.warn('[Captures] Création non notée sur la carte', error)),
    };
}

export interface PurchaseChoice {index:number; transaction_id:number; category:string; keep_label:boolean; label:string | null}
export interface AppliedPurchase {index:number; transaction_id?:number; description?:string}

/** Applique ensemble les achats retenus : tous, ou aucun si le serveur en refuse un. */
export async function applyCards(messageId:number, choices:PurchaseChoice[]):Promise<AppliedPurchase[]> {
    const headers:Record<string,string> = {'Content-Type':'application/json'};
    if (window.app?.currentUser) headers['X-User-Name'] = encodeURIComponent(window.app.currentUser);
    const response = await fetch('/api/chat/purchase-captures/apply-all', {method:'POST', headers,
        body:JSON.stringify({message_id:messageId, choices})});
    if (!response.ok) throw new Error(await captureError(response));
    return ((await response.json()) as {results?:AppliedPurchase[]}).results || [];
}
