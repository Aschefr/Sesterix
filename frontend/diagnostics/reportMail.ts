import {registerPlugin} from '@capacitor/core';
import {copyReportText} from './copyReportText';

export const REPORT_ADDRESS = 'contact@amify-studio.fr';
/** Au-delà, Windows et certaines messageries coupent ou refusent le lien. */
const MAX_LINK = 1900;

interface ReportMailPlugin {
    compose(options: {to: string; subject: string; body: string; fileName: string; report: string}): Promise<{how: 'mail' | 'share'}>;
}
const ReportMail = registerPlugin<ReportMailPlugin>('ReportMail');

const line = (report: string, name: string) => report.match(new RegExp('\\*\\*' + name + ':\\*\\* `([^`]+)`'))?.[1] ?? '';

export function mailDraft(report: string, note: string, ending: string) {
    const version = line(report, 'App Version');
    const subject = `Sesterix ${version} : ${note.replace(/\s+/g, ' ').slice(0, 70) || window.i18n.t('diag_mail_subject')}`.replace(/\s+/g, ' ');
    const system = [version, line(report, 'Execution Mode'), line(report, 'Operating System')].filter(Boolean).join(' · ');
    return {subject, body: [note, system, ending].filter(Boolean).join('\n\n') + '\n\n'};
}

/** Lien de mail. Une description trop longue y est raccourcie : elle est entière dans le rapport. */
export function mailLink(report: string, note: string, ending: string) {
    for (let kept = [...note]; ; kept = kept.slice(0, Math.floor(kept.length * 0.85))) {
        const {subject, body} = mailDraft(report, kept.join('') + (kept.length < [...note].length ? '…' : ''), ending);
        const link = `mailto:${REPORT_ADDRESS}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.replace(/\n/g, '\r\n'))}`;
        if (link.length <= MAX_LINK || !kept.length) return link;
    }
}

/** Prépare le message dans la messagerie de la personne : rien ne part sans elle.
 *  « attached » : rapport joint (appli Android, Thunderbird sous Windows). « copied » : un lien de mail ne peut rien joindre, le rapport est copié et se colle dans le message.
 *  « opened » : la copie a été refusée. */
export async function composeReportMail(report: string, note: string): Promise<'attached' | 'copied' | 'opened'> {
    const t = (key: string) => window.i18n.t(key);
    if (API.isAndroidApp()) {
        const {subject, body} = mailDraft(report, note, t('diag_mail_attached'));
        const day = new Date().toISOString().slice(0, 10);
        await ReportMail.compose({to: REPORT_ADDRESS, subject, body, fileName: `sesterix-rapport-${day}.txt`, report});
        return 'attached';
    }
    const tauri = window.__TAURI_INTERNALS__;
    if (tauri) {
        // Appli Windows : rapport joint quand la messagerie l'accepte (Thunderbird)
        const attached = await tauri.invoke('report_mail', {...mailDraft(report, note, t('diag_mail_attached')), report}).catch(() => false);
        if (attached === true) return 'attached';
    }
    // Un navigateur peut refuser la copie : le message s'ouvre quand même et dit où prendre le rapport
    const copied = await copyReportText(report).then(() => true, () => false);
    const url = mailLink(report, note, t(copied ? 'diag_mail_paste' : 'diag_mail_paste_later'));
    if (tauri) await tauri.invoke('plugin:shell|open', {path: url});
    else {
        const link = document.createElement('a');
        link.href = url;
        link.click();
    }
    return copied ? 'copied' : 'opened';
}
