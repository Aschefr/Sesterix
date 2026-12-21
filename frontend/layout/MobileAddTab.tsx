import {usePhoneSheet} from '../PhoneSheet';
import {openPurchaseCaptures} from '../chat/PurchaseCaptureDialog';
import {takePhoto} from '../chat/capturePhoto';
import {LineIcon} from './LineIcon';

/** Bouton « Ajouter » au centre de la barre du bas : photographier un ticket, relier un achat, saisir une opération, importer un relevé. */
export function MobileAddTab({t}:{t:(key:string)=>string}) {
    const sheet=usePhoneSheet();
    return <>
        <button type="button" className="tabbar-btn tabbar-add" aria-haspopup="menu" onClick={event=>sheet.open({
            trigger:event.currentTarget,
            header:<b>{t('nav_add')}</b>,
            actions:[
                {label:t('capture_photo_receipt'),icon:<LineIcon name="camera" size={18}/>,run:()=>takePhoto(file=>openPurchaseCaptures([file],true))},
                {label:t('capture_link_title'),icon:<LineIcon name="receipt" size={18}/>,run:()=>openPurchaseCaptures()},
                {label:t('btn_add_operation'),icon:<LineIcon name="plus" size={18}/>,run:()=>window.FormView?.open()},
                {label:t('btn_import_statement'),icon:<LineIcon name="upload-simple" size={18}/>,run:()=>window.ImportWizard?.open()},
            ],
        })}>
            <span className="tabbar-pill"><svg className="nav-ico" aria-hidden="true"><use href="#ni-plus"/></svg></span>
            <span>{t('nav_add')}</span>
        </button>
        {sheet.element}
    </>;
}
