export interface NoticeLink {
    conn_id?:number; session_id?:number; message_id?:number; variant_index?:number;
    conn_label?:string; filename?:string; error?:string; empty?:string[]; partial?:string[]; action?:string; view?:string;
    auto_committed?:number; auto_reconciled?:number; coming?:number; imported?:number;
    matches?:number; new_txs?:number; promoted?:number;
}
export interface Notice {
    id:number; type:string; is_read:boolean; title:string; content:string;
    created_at:string; archived_at?:string; detailed_content?:string; link_data?:string | NoticeLink;
}
export function noticeLink(raw:Notice['link_data']):NoticeLink {
    if (typeof raw !== 'string') return raw ?? {};
    try {return JSON.parse(raw) ?? {};} catch {return {};}
}

export type Grouping = 'date' | 'type';
export const noticePresentation = {
    _translateNotification(n:Notice) {
        let title = n.title || '';
        let content = n.content || '';

        const linkMeta = noticeLink(n.link_data);

        // 1. Notification de 2FA requis
        if (n.type === 'bank_sync_2fa' || title.includes('Validation 2FA requise') || title.includes('2FA validation required')) {
            const connLabel = linkMeta.conn_label || title.replace(/^🔐\s*(?:Validation 2FA requise\s*:|2FA validation required\s*:)\s*/i, '').trim();
            title = `🔐 ${window.i18n ? window.i18n.tp('notif_bank_sync_2fa_title', { label: connLabel }) : title}`;
            content = window.i18n ? window.i18n.tp('notif_bank_sync_2fa_content', { label: connLabel }) : content;
        }
        // 2. Notification d'échec de relevé bancaire
        else if (n.type === 'bank_sync_error' || title.includes('Échec relevé') || title.includes('Sync failed')) {
            const connLabel = linkMeta.conn_label || title.replace(/^⚠️\s*(?:Échec relevé|Sync failed for|Sync failed)\s*/i, '').trim();
            title = `⚠️ ${window.i18n ? window.i18n.tp('notif_bank_sync_failed_title', { label: connLabel }) : title}`;

            let err = linkMeta.error || '';
            if (!err && content.includes(':')) {
                err = content.substring(content.indexOf(':') + 1).trim();
            }
            content = window.i18n ? window.i18n.tp('notif_bank_sync_failed_content', { label: connLabel, error: err || content }) : content;
        }
        // Historique coupé ou non reçu : le relevé a continué, certains comptes sont à redemander
        else if (linkMeta.action === 'history_incomplete') {
            const names = (list?: string[]) => (list || []).map(name => `« ${name} »`).join(', ');
            title = `⚠️ ${window.i18n.tp('notif_history_incomplete_title', { label: linkMeta.conn_label || '' })}`;
            content = [linkMeta.empty?.length && window.i18n.tp('notif_history_incomplete_empty', { accounts: names(linkMeta.empty) }),
                linkMeta.partial?.length && window.i18n.tp('notif_history_incomplete_partial', { accounts: names(linkMeta.partial) })].filter(Boolean).join(' ');
        }
        // 2. Notification de synchronisation réussie
        else if (n.type === 'bank_sync' && (title.includes('Synchronisation') || title.includes('Sync ') || title.includes('Sync:'))) {
            const connLabel = linkMeta.conn_label || title.replace(/^🏦\s*(?:Synchronisation|Sync)\s*/i, '').trim();
            title = `🏦 ${window.i18n ? window.i18n.tp('notif_bank_sync_success_title', { label: connLabel }) : title}`;

            let detailsList = [];
            const matchesCount = typeof linkMeta.matches === 'number' ? linkMeta.matches : 0;
            const comingCount = typeof linkMeta.coming === 'number' ? linkMeta.coming : 0;
            const newCount = typeof linkMeta.new_txs === 'number' ? linkMeta.new_txs : 0;

            if (matchesCount === 1) {
                detailsList.push(window.i18n ? window.i18n.t('notif_bank_sync_details_matches_1') : '1 opération à rapprocher');
            } else if (matchesCount > 1) {
                detailsList.push(window.i18n ? window.i18n.tp('notif_bank_sync_details_matches_n', { count: matchesCount }) : `${matchesCount} opérations à rapprocher`);
            }

            if (comingCount === 1) {
                detailsList.push(window.i18n ? window.i18n.t('notif_bank_sync_details_coming_1') : '1 opération en attente');
            } else if (comingCount > 1) {
                detailsList.push(window.i18n ? window.i18n.tp('notif_bank_sync_details_coming_n', { count: comingCount }) : `${comingCount} opérations en attente`);
            }

            if (newCount === 1) {
                detailsList.push(window.i18n ? window.i18n.t('notif_bank_sync_details_new_1') : '1 nouvelle opération');
            } else if (newCount > 1) {
                detailsList.push(window.i18n ? window.i18n.tp('notif_bank_sync_details_new_n', { count: newCount }) : `${newCount} nouvelles opérations`);
            }

            if (detailsList.length === 0) {
                const matchMatches = content.match(/(\d+)\s+(?:opération[s]?\s+prête[s]?\s+à\s+pointer|opération[s]?\s+à\s+rapprocher|rapprochement)/i);
                const matchComing = content.match(/(\d+)\s+(?:en\s+attente|opération[s]?\s+en\s+attente)/i);
                const matchNew = content.match(/(\d+)\s+(?:nouvelle|opération[s]?\s+à\s+ajouter)/i);
                const mVal = matchMatches ? parseInt(matchMatches[1]) : 0;
                const cVal = matchComing ? parseInt(matchComing[1]) : 0;
                const nVal = matchNew ? parseInt(matchNew[1]) : 0;
                if (mVal === 1) detailsList.push(window.i18n ? window.i18n.t('notif_bank_sync_details_matches_1') : '1 opération à rapprocher');
                else if (mVal > 1) detailsList.push(window.i18n ? window.i18n.tp('notif_bank_sync_details_matches_n', { count: mVal }) : `${mVal} opérations à rapprocher`);
                if (cVal === 1) detailsList.push(window.i18n ? window.i18n.t('notif_bank_sync_details_coming_1') : '1 opération en attente');
                else if (cVal > 1) detailsList.push(window.i18n ? window.i18n.tp('notif_bank_sync_details_coming_n', { count: cVal }) : `${cVal} opérations en attente`);
                if (nVal === 1) detailsList.push(window.i18n ? window.i18n.t('notif_bank_sync_details_new_1') : '1 nouvelle opération');
                else if (nVal > 1) detailsList.push(window.i18n ? window.i18n.tp('notif_bank_sync_details_new_n', { count: nVal }) : `${nVal} nouvelles opérations`);
            }

            if (detailsList.length > 0 && window.i18n) {
                content = window.i18n.tp('notif_bank_sync_success_content', { label: connLabel, details: detailsList.join(', ') });
            }
        }
        // 3. Notification relevé à jour (0 nouvelle opération)
        else if (n.type === 'bank_sync' && (title.includes('À jour') || title.includes('Up to date'))) {
            const connLabel = linkMeta.conn_label || title.replace(/^🏦\s*(?:Relevé|Sync)\s*/i, '').replace(/:\s*(?:À jour|Up to date)\s*$/i, '').trim();
            title = `🏦 ${window.i18n ? window.i18n.tp('notif_bank_sync_uptodate_title', { label: connLabel }) : title}`;
            content = window.i18n ? window.i18n.tp('notif_bank_sync_uptodate_content', { label: connLabel }) : content;
        }
        // 4. Notification d'import de fichier
        else if (n.type === 'file_import' || title.includes('Import Relevé') || title.includes('File Statement')) {
            const fname = linkMeta.filename || 'relevé.csv';
            title = `📊 ${window.i18n ? window.i18n.t('notif_file_import_title') : 'Import Relevé Fichier'}`;
            let detailsList = [];
            const matchesCount = typeof linkMeta.matches === 'number' ? linkMeta.matches : 0;
            const newCount = typeof linkMeta.new_txs === 'number' ? linkMeta.new_txs : 0;
            const impCount = typeof linkMeta.imported === 'number' ? linkMeta.imported : 0;

            if (matchesCount === 1) detailsList.push(window.i18n ? window.i18n.t('notif_file_import_details_reconciled_1') : '1 opération rapprochée');
            else if (matchesCount > 1) detailsList.push(window.i18n ? window.i18n.tp('notif_file_import_details_reconciled_n', { count: matchesCount }) : `${matchesCount} opérations rapprochées`);

            if (newCount === 1) detailsList.push(window.i18n ? window.i18n.t('notif_bank_sync_details_new_1') : '1 nouvelle opération');
            else if (newCount > 1) detailsList.push(window.i18n ? window.i18n.tp('notif_bank_sync_details_new_n', { count: newCount }) : `${newCount} nouvelles opérations`);

            if (impCount === 1) detailsList.push(window.i18n ? window.i18n.t('notif_file_import_details_imported_1') : '1 opération enregistrée');
            else if (impCount > 1) detailsList.push(window.i18n ? window.i18n.tp('notif_file_import_details_imported_n', { count: impCount }) : `${impCount} opérations enregistrées`);

            if (detailsList.length === 0) {
                const matchMatches = content.match(/(\d+)\s+(?:opération[s]?\s+pointée[s]?|opération[s]?\s+rapprochée[s]?|opération[s]?\s+prête[s]?\s+à\s+pointer|opération[s]?\s+à\s+rapprocher|rapprochement)/i);
                const matchNew = content.match(/(\d+)\s+nouvelle/i);
                const matchImp = content.match(/(\d+)\s+opération[s]?\s+enregistrée/i);
                const mVal = matchMatches ? parseInt(matchMatches[1]) : 0;
                const nVal = matchNew ? parseInt(matchNew[1]) : 0;
                const iVal = matchImp ? parseInt(matchImp[1]) : 0;
                if (mVal === 1) detailsList.push(window.i18n ? window.i18n.t('notif_file_import_details_reconciled_1') : '1 opération rapprochée');
                else if (mVal > 1) detailsList.push(window.i18n ? window.i18n.tp('notif_file_import_details_reconciled_n', { count: mVal }) : `${mVal} opérations rapprochées`);
                if (nVal === 1) detailsList.push(window.i18n ? window.i18n.t('notif_bank_sync_details_new_1') : '1 nouvelle opération');
                else if (nVal > 1) detailsList.push(window.i18n ? window.i18n.tp('notif_bank_sync_details_new_n', { count: nVal }) : `${nVal} nouvelles opérations`);
                if (iVal === 1) detailsList.push(window.i18n ? window.i18n.t('notif_file_import_details_imported_1') : '1 opération enregistrée');
                else if (iVal > 1) detailsList.push(window.i18n ? window.i18n.tp('notif_file_import_details_imported_n', { count: iVal }) : `${iVal} opérations enregistrées`);
            }

            if (detailsList.length > 0 && window.i18n) {
                content = window.i18n.tp('notif_file_import_content', { filename: fname, details: detailsList.join(', ') });
            }
        }
        // 5. Notification Auto-Pilote (ingestion / relevé automatique en mode Auto-Pilote)
        else if (n.type === 'autopilot' || title.includes('Auto-Pilote') || title.includes('Autopilot')) {
            const connLabel = linkMeta.conn_label || title.replace(/^🤖\s*(?:Auto-Pilote\s*:|Autopilot\s*:)\s*/i, '').trim();
            title = `🤖 ${window.i18n ? window.i18n.tp('notif_autopilot_sync_title', { label: connLabel }) : title}`;

            let detailsList = [];
            const autoRec = typeof linkMeta.auto_reconciled === 'number' ? linkMeta.auto_reconciled : 0;
            const autoComm = typeof linkMeta.auto_committed === 'number' ? linkMeta.auto_committed : 0;
            const promoRec = typeof linkMeta.promoted === 'number' ? linkMeta.promoted : 0;
            const matchesCount = typeof linkMeta.matches === 'number' ? linkMeta.matches : 0;
            const comingCount = typeof linkMeta.coming === 'number' ? linkMeta.coming : 0;
            const newCount = typeof linkMeta.new_txs === 'number' ? linkMeta.new_txs : 0;

            if (autoRec === 1) {
                detailsList.push(window.i18n ? window.i18n.t('notif_autopilot_details_auto_reconciled_1') : '1 opération auto-rapprochée');
            } else if (autoRec > 1) {
                detailsList.push(window.i18n ? window.i18n.tp('notif_autopilot_details_auto_reconciled_n', { count: autoRec }) : `${autoRec} opérations auto-rapprochées`);
            }

            if (autoComm === 1) {
                detailsList.push(window.i18n ? window.i18n.t('notif_autopilot_details_auto_committed_1') : '1 écriture enregistrée');
            } else if (autoComm > 1) {
                detailsList.push(window.i18n ? window.i18n.tp('notif_autopilot_details_auto_committed_n', { count: autoComm }) : `${autoComm} écritures enregistrées`);
            }

            if (promoRec === 1) {
                detailsList.push(window.i18n ? window.i18n.t('notif_autopilot_details_promoted_1') : '1 récurrence détectée');
            } else if (promoRec > 1) {
                detailsList.push(window.i18n ? window.i18n.tp('notif_autopilot_details_promoted_n', { count: promoRec }) : `${promoRec} récurrences détectées`);
            }

            if (matchesCount === 1) {
                detailsList.push(window.i18n ? window.i18n.t('notif_autopilot_details_matches_1') : '1 opération à rapprocher');
            } else if (matchesCount > 1) {
                detailsList.push(window.i18n ? window.i18n.tp('notif_autopilot_details_matches_n', { count: matchesCount }) : `${matchesCount} opérations à rapprocher`);
            }

            if (comingCount === 1) {
                detailsList.push(window.i18n ? window.i18n.t('notif_autopilot_details_coming_1') : '1 opération en attente');
            } else if (comingCount > 1) {
                detailsList.push(window.i18n ? window.i18n.tp('notif_autopilot_details_coming_n', { count: comingCount }) : `${comingCount} opérations en attente`);
            }

            if (newCount === 1) {
                detailsList.push(window.i18n ? window.i18n.t('notif_autopilot_details_new_1') : '1 opération à classer');
            } else if (newCount > 1) {
                detailsList.push(window.i18n ? window.i18n.tp('notif_autopilot_details_new_n', { count: newCount }) : `${newCount} opérations à classer`);
            }

            if (detailsList.length > 0 && window.i18n) {
                content = window.i18n.tp('notif_autopilot_sync_content', { label: connLabel, details: detailsList.join(', ') });
            }
        }

        return { title, content };
    },

    _parseNotifDate(dateVal?:string | Date) {
        if (!dateVal) return new Date();
        if (dateVal instanceof Date) return dateVal;
        if (typeof dateVal === 'string') {
            let clean = dateVal.trim();
            // If the datetime string has no timezone offset or Z suffix, treat it as UTC
            if (!clean.endsWith('Z') && !clean.includes('+') && !clean.match(/-\d{2}:\d{2}$/)) {
                clean = clean.replace(' ', 'T') + 'Z';
            }
            const parsed = new Date(clean);
            if (!isNaN(parsed.getTime())) return parsed;
        }
        return new Date(dateVal);
    },

    _groupNotifications(notifs:Notice[], groupBy:Grouping) {
        if (groupBy === 'type') {
            const groupMap = {
                bank: {
                    key: 'bank',
                    icon: '🏦',
                    title: window.i18n ? window.i18n.t('notif_group_bank') || 'Banque & Imports' : 'Banque & Imports',
                    items: [] as Notice[]
                },
                ai: {
                    key: 'ai',
                    icon: '🤖',
                    title: window.i18n ? window.i18n.t('notif_group_ai') || 'Analyses & Bilans IA' : 'Analyses & Bilans IA',
                    items: [] as Notice[]
                },
                system: {
                    key: 'system',
                    icon: '⚙️',
                    title: window.i18n ? window.i18n.t('notif_group_system') || 'Système & Alertes' : 'Système & Alertes',
                    items: [] as Notice[]
                }
            };

            notifs.forEach(n => {
                const t = n.type || '';
                if (t === 'bank_sync' || t === 'bank_sync_error' || t === 'file_import') {
                    groupMap.bank.items.push(n);
                } else if (t === 'ai_report' || t === 'ai_chat' || t === 'autopilot' || t.includes('ai') || t.includes('chat') || t.includes('autopilot')) {
                    groupMap.ai.items.push(n);
                } else {
                    groupMap.system.items.push(n);
                }
            });

            return Object.values(groupMap).filter(g => g.items.length > 0);
        }

        // Default: Group by Date
        const now = new Date();
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        const startOfYesterday = startOfToday - 86400000;
        const startOfThisWeek = startOfToday - ((now.getDay() === 0 ? 6 : now.getDay() - 1) * 86400000);
        const startOfThisMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

        const dateGroups = {
            today: {
                key: 'today',
                icon: '📅',
                title: window.i18n ? window.i18n.t('notif_group_today') || "Aujourd'hui" : "Aujourd'hui",
                items: [] as Notice[]
            },
            yesterday: {
                key: 'yesterday',
                icon: '📅',
                title: window.i18n ? window.i18n.t('notif_group_yesterday') || "Hier" : "Hier",
                items: [] as Notice[]
            },
            this_week: {
                key: 'this_week',
                icon: '📅',
                title: window.i18n ? window.i18n.t('notif_group_this_week') || "Cette semaine" : "Cette semaine",
                items: [] as Notice[]
            },
            this_month: {
                key: 'this_month',
                icon: '📅',
                title: window.i18n ? window.i18n.t('notif_group_this_month') || "Ce mois-ci" : "Ce mois-ci",
                items: [] as Notice[]
            },
            older: {
                key: 'older',
                icon: '📦',
                title: window.i18n ? window.i18n.t('notif_group_older') || "Plus ancien" : "Plus ancien",
                items: [] as Notice[]
            }
        };

        notifs.forEach(n => {
            const itemDate = this._parseNotifDate(n.created_at).getTime();
            if (itemDate >= startOfToday) {
                dateGroups.today.items.push(n);
            } else if (itemDate >= startOfYesterday) {
                dateGroups.yesterday.items.push(n);
            } else if (itemDate >= startOfThisWeek) {
                dateGroups.this_week.items.push(n);
            } else if (itemDate >= startOfThisMonth) {
                dateGroups.this_month.items.push(n);
            } else {
                dateGroups.older.items.push(n);
            }
        });

        return Object.values(dateGroups).filter(g => g.items.length > 0);
    },

};
