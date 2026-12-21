/** Photo prise sur le moment (ticket, note de restaurant). Sur téléphone, `capture` ouvre directement l'appareil photo :
 *  celui du système, sans autorisation à demander. À appeler pendant un appui, sinon le navigateur refuse. */
export function takePhoto(onPhoto:(file:File)=>void) {
    const input=document.createElement('input');
    input.type='file';
    input.accept='image/*';
    input.setAttribute('capture','environment');
    input.hidden=true;
    input.addEventListener('change',()=>{
        const file=input.files?.[0];
        input.remove();
        if(file) onPhoto(file);
    });
    input.addEventListener('cancel',()=>input.remove());
    document.body.append(input);
    input.click();
}
