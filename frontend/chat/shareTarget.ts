import {registerPlugin} from '@capacitor/core';
import {sessionLock} from '../settings/sessionLock';
import {openPurchaseCaptures} from './PurchaseCaptureDialog';

interface SharedFile {name:string; type:string; data:string}
interface ShareTargetPlugin {
    takeShared(): Promise<{files:SharedFile[]}>;
    addListener(event:'shared', listener:() => void): Promise<unknown>;
}
const ShareTarget = registerPlugin<ShareTargetPlugin>('ShareTarget');
let started = false;

function toFile(shared:SharedFile):File {
    const bytes = Uint8Array.from(atob(shared.data), c => c.charCodeAt(0));
    const extension = shared.type.split('/')[1]?.replace('jpeg', 'jpg') || 'img';
    return new File([bytes], `${shared.name}.${extension}`, {type:shared.type});
}

/** Attend que le code PIN soit saisi avant d'ouvrir quoi que ce soit. */
function whenUnlocked(run:() => void) {
    if (!sessionLock.snapshot().lock) { run(); return; }
    const stop = sessionLock.subscribe(() => {
        if (sessionLock.snapshot().lock) return;
        stop();
        run();
    });
}

async function openShared() {
    const {files} = await ShareTarget.takeShared();
    if (files.length) openPurchaseCaptures(files.map(toFile));
}

/** Android : une image partagée vers Sesterix (« Partager » d'une autre appli) s'ouvre dans « Relier un achat ». */
export function initShareTarget() {
    if (started || window.Capacitor?.getPlatform?.() !== 'android') return;
    started = true;
    const take = () => whenUnlocked(() => void openShared().catch(error => console.warn('[Partage]', error)));
    void ShareTarget.addListener('shared', take);
    take();
}
