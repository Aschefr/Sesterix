import {blurAmounts} from '../common/privateText';
import type { EntityBadgeData, EntityReplyMarkup, Snapshot } from './entities';
import {CHAT_SANITIZE_OPTIONS} from './chatSanitize';
import {splitCaptureBlocks,type PurchaseCard} from './purchaseCaptures';

export interface Action {
    id?: string | number;
    action?: string;
    params?: Record<string, unknown>;
    updates?: Record<string, unknown>;
    _actionId?: string;
    _messageId?: string | number | null;
}
export interface Message {
    role: string;
    content: string;
    id?: string | number;
    _streaming?: boolean;
    awaitingFirstToken?: boolean;
    status?: string;
    entity_snapshots?: Record<string, Snapshot>;
    applied_actions?: string[];
}
interface Host {
    pendingActions: Record<string, Action>;
    _hasPromisedAction(content: string): boolean;
    prepareEntityMarkup(html: string, snapshots?: Record<string, Snapshot>): EntityReplyMarkup;
}
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseAction(source: string): Action | undefined {
    const sanitized = source.replace(/"([^"\\]*(?:\\.[^"\\]*)*)"/g, (_, value: string) =>
        '"' + value.replace(/\r?\n/g, ' ').trim() + '"');
    const parsed: unknown = JSON.parse(sanitized);
    if (!isRecord(parsed)) return;
    const {action, id, params, updates} = parsed;
    if (typeof action !== 'string' && typeof id !== 'string' && typeof id !== 'number') return;
    return {
        ...parsed,
        action: typeof action === 'string' ? action : undefined,
        id: typeof id === 'string' || typeof id === 'number' ? id : undefined,
        params: isRecord(params) ? params : undefined,
        updates: isRecord(updates) ? updates : undefined,
    };
}

export function extractActions(rawContent: string) {
    const actions: Action[] = [];
    // Robust multi-pass action extractor (supports code-fenced blocks and balanced inline JSON with nested objects)
    // 1. First, extract actions from ```action ... ``` or ```json ... ``` blocks
    rawContent = rawContent.replace(/```(?:action|json)?\s*([\s\S]*?)\s*```/g, (match, code) => {
        const trimmed = code.trim();
        if (trimmed.startsWith('{') && (trimmed.includes('"action"') || trimmed.includes('"id"'))) {
            try {
                const parsed = parseAction(trimmed);
                if (parsed) {
                    actions.push(parsed);
                    return '';
                }
            } catch(e) {}
        }
        return match;
    });

    // Clean up any stray backtick wrappers
    rawContent = rawContent.replace(/```(?:action|json)?\s*\n?/g, '').replace(/\n?\s*```/g, '');

    // 2. Scan for inline JSON objects starting with {"action" or {"id" with balanced braces
    let scanIdx = 0;
    while (scanIdx < rawContent.length) {
        const matchPos = rawContent.slice(scanIdx).search(/\{\s*"(?:action|id)"\s*:/);
        if (matchPos === -1) break;

        const startIdx = scanIdx + matchPos;
        let depth = 0;
        let inStr = false;
        let escape = false;
        let endIdx = -1;

        for (let j = startIdx; j < rawContent.length; j++) {
            const ch = rawContent[j];
            if (escape) {
                escape = false;
                continue;
            }
            if (ch === '\\') {
                escape = true;
                continue;
            }
            if (ch === '"') {
                inStr = !inStr;
                continue;
            }
            if (!inStr) {
                if (ch === '{') depth++;
                else if (ch === '}') {
                    depth--;
                    if (depth === 0) {
                        endIdx = j;
                        break;
                    }
                }
            }
        }

        if (endIdx !== -1) {
            const candidate = rawContent.slice(startIdx, endIdx + 1);
            try {
                const parsed = parseAction(candidate);
                if (parsed) {
                    actions.push(parsed);
                    rawContent = rawContent.slice(0, startIdx) + rawContent.slice(endIdx + 1);
                    scanIdx = startIdx;
                    continue;
                }
            } catch (e) {}
        }
        scanIdx = startIdx + 1;
    }

    // Un simple { "id": … } cité par le modèle ne demande rien : une suppression doit être nommée
    const named = actions.filter(act => act.action || Object.keys(act.updates ?? {}).length);
    actions.splice(0, actions.length, ...named);
    for (let k = 0; k < actions.length; k++) {
        const act = actions[k];
        if (act.id !== undefined && !act.action) {
            actions[k] = {
                action: 'apply_transaction_correction',
                params: { transaction_id: act.id, ...act.updates }
            };
        } else if (act.action === 'apply_transaction_correction' && act.params) {
            const p = act.params;
            if (isRecord(p.updates)) {
                if (p.updates.category && !p.category) p.category = p.updates.category;
                if (p.updates.description && !p.description) p.description = p.updates.description;
                if (p.updates.amount !== undefined && p.amount === undefined) p.amount = p.updates.amount;
                if (p.updates.type && !p.type) p.type = p.updates.type;
            }
            if (p.category && typeof p.category === 'string') {
                p.category = p.category.replace(/[\r\n]+/g, ' ').trim();
            }
            if (p.description && typeof p.description === 'string') {
                p.description = p.description.replace(/[\r\n]+/g, ' ').trim();
            }
        }
    }
    return {content: rawContent, actions};
}

export interface ActionCard {action:Action;id:string;applied:boolean;description:string;label:string;bank:boolean;showDiff:boolean}
export interface ReplyContent {
    badges?:EntityBadgeData[];
    html:string;text?:string;think?:{title:string;html:string};error?:string;cards:ActionCard[];recover?:number;
    prompts:{label:string;prompt:string}[];
    /** Captures d'achats jointes par l'utilisateur, propositions de l'assistant qui en découlent */
    captures?:string[];purchases?:PurchaseCard[];
}
export function prepareReply(this: Host, msg: Message):ReplyContent {
    const blocks = splitCaptureBlocks(msg.content || '');
    const result:ReplyContent={html:'',cards:[],prompts:[],captures:blocks.captures,purchases:blocks.cards};
    // Seule la réponse en cours d'écriture attend la fin du flux : les suggestions des réponses précédentes
    // restent affichées, sinon la conversation change de hauteur et la vue saute en fin de réponse.
    const isStreamingMsg = !!msg._streaming;
    const isUser = msg.role === 'user';
    let displayContent = blocks.content;
    const suggestions: (string | {label: string; prompt: string})[] = [];

    if (!isUser && window.marked && window.DOMPurify) {
        let rawContent = blocks.content;

        // Automatically clean and unwrap legacy or raw AI report JSON blocks into pure Markdown
        if (rawContent.includes('"detailed_analysis"') || (rawContent.includes('"summary"') && rawContent.includes('{'))) {
            const detMatch = rawContent.match(/"detailed_analysis"\s*:\s*"([\s\S]*?)(?<!\\)"/);
            const sumMatch = rawContent.match(/"summary"\s*:\s*"([\s\S]*?)(?<!\\)"/);
            let extractedMd = '';
            if (detMatch && detMatch[1]) {
                extractedMd = detMatch[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').trim();
            } else if (sumMatch && sumMatch[1]) {
                extractedMd = sumMatch[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').trim();
            }
            if (extractedMd) {
                // Dedent lines so leading spaces don't trigger Markdown indented code blocks (<pre>)
                extractedMd = extractedMd.split('\n').map(line => line.trimStart()).join('\n');
                // Replace the full codeblock or the JSON object with the extracted clean Markdown
                rawContent = rawContent.replace(/```(?:json)?[\s\S]*?(?:```|$)/g, extractedMd);
                rawContent = rawContent.replace(/\{[\s\S]*"summary"[\s\S]*\}/g, extractedMd);
            }
        }

        // Strip literal \n if present in raw string
        rawContent = rawContent.replace(/\\n/g, '\n');

        // Strip TOOLS_USED comment (badges are rendered in renderHistory meta-row)
        rawContent = rawContent.replace(/<!--\s*TOOLS_USED:\s*[^>]+?\s*-->\n?/, '');

        // Extract suggestions from ```suggestions ... ``` or ```suggest ... ``` blocks
        rawContent = rawContent.replace(/```(?:suggestions?|questions?|suggest)\s*([\s\S]*?)\s*```/g, (_match, block: string) => {
            const trimmed = block.trim();
            if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
                try {
                    const parsed = JSON.parse(trimmed);
                    if (Array.isArray(parsed)) {
                        for (const item of parsed) {
                            if (typeof item === 'string' && item.trim().length > 2) {
                                suggestions.push(item.trim());
                            }
                        }
                        return '';
                    }
                } catch(e) {}
            }
            const lines = trimmed.split('\n')
                .map(l => l.trim())
                .filter(l => l.length > 0)
                .map(l => l.replace(/^[-*•\d.]+\s*/, '').replace(/^["']|["']$/g, '').trim())
                .filter(l => l.length > 2);
            suggestions.push(...lines);
            return '';
        });
        // Un bloc de suggestions encore ouvert ne s'affiche pas en texte brut : ses boutons arrivent à la fin
        if (isStreamingMsg) rawContent = rawContent.replace(/```(?:suggestions?|questions?|suggest)\b[\s\S]*$/, '');

        const extracted = extractActions(rawContent);
        rawContent = extracted.content;
        const actions = extracted.actions;

        // Normalize legacy or raw placeholders if any
        rawContent = rawContent
            .replace(/___THINK_START___/g, '<think>')
            .replace(/___THINK_END(?:_ACTIVE)?___/g, '</think>');

        if (rawContent.includes('<think>')) {
            // Un modèle peut réfléchir avant chaque consultation : tous les passages sont montrés, dans l'ordre
            const passages = [...rawContent.matchAll(/<think>([\s\S]*?)(?:<\/think>|$)/g)].map(match => match[1].trim()).filter(Boolean);
            const isOpenThink = rawContent.lastIndexOf('<think>') > rawContent.lastIndexOf('</think>');
            const defaultInProgress = '🧠 Réflexion en cours...';
            const defaultPhase = '🧠 Phase de réflexion';
            const thinkTitle = isOpenThink
                ? (window.i18n ? (window.i18n.t('chat_thinking_in_progress') || defaultInProgress) : defaultInProgress)
                : (window.i18n ? (window.i18n.t('chat_thinking_phase') || defaultPhase) : defaultPhase);
            if (passages.length) {
                result.think = {title:thinkTitle,html:passages.map(passage =>
                    `<div class="ai-think-passage">${DOMPurify.sanitize(blurAmounts(marked.parse(passage)),CHAT_SANITIZE_OPTIONS)}</div>`).join('')};
            }
            rawContent = rawContent.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, '').trimStart();
        }

        // Check if this content is a standard connection or stream error
        if (rawContent.includes('**Erreur:**') || (rawContent.startsWith('*') && rawContent.endsWith('*') && rawContent.includes('Erreur')) || rawContent.startsWith('⚠️')) {
            const cleanErr = rawContent.replace(/\*\*Erreur:\*\*/g, '').replace(/^\*/, '').replace(/\*$/, '').replace(/⚠️/g, '').trim();
            result.error=cleanErr;
            displayContent='';
        } else {
            // Tableaux défilants. Le nettoyage passe en dernier : après lui, le HTML n'est plus modifié
            const markup = marked.parse(rawContent)
                .replace(/<table>([\s\S]*?)<\/table>/g, '<div class="chat-table-wrapper"><table class="chat-markdown-table">$1</table></div>');
            displayContent = DOMPurify.sanitize(blurAmounts(markup),CHAT_SANITIZE_OPTIONS);

            // Smart fallback: extract closing questions ending with '?' if no explicit suggestions block
            if (suggestions.length === 0) {
                const textWithoutCode = rawContent
                    .replace(/```[\s\S]*?```/g, '')
                    .trim();
                const paragraphs = textWithoutCode.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
                if (paragraphs.length > 0) {
                    const trailingText = paragraphs.slice(-2).join('\n\n');
                    const questionRegex = /(?:(?:Souhaitez|Voulez|Préférez)-vous|Est-ce que vous souhaitez|Désirez-vous|Do you want(?: me)? to|Would you like(?: me)? to)\s+([^?]+)\?/gi;
                    let qMatch;
                    while ((qMatch = questionRegex.exec(trailingText)) !== null) {
                        const fullQ = qMatch[0].trim();
                        let cleanAction = fullQ.replace(/\*\*/g, '').trim();
                        if (/^souhaitez-vous que nous\s+/i.test(cleanAction)) {
                            cleanAction = cleanAction.replace(/^souhaitez-vous que nous\s+/i, 'Oui, regardons ');
                        } else if (/^souhaitez-vous que je\s+/i.test(cleanAction)) {
                            cleanAction = cleanAction.replace(/^souhaitez-vous que je\s+/i, 'Oui, faites ');
                        } else if (/^souhaitez-vous qu'on\s+/i.test(cleanAction)) {
                            cleanAction = cleanAction.replace(/^souhaitez-vous qu'on\s+/i, 'Oui, regardons ');
                        } else if (/^souhaitez-vous\s+/i.test(cleanAction)) {
                            cleanAction = cleanAction.replace(/^souhaitez-vous\s+/i, 'Oui, ');
                        } else if (/^voulez-vous que (?:nous|on)\s+/i.test(cleanAction)) {
                            cleanAction = cleanAction.replace(/^voulez-vous que (?:nous|on)\s+/i, 'Oui, regardons ');
                        } else if (/^voulez-vous que je\s+/i.test(cleanAction)) {
                            cleanAction = cleanAction.replace(/^voulez-vous que je\s+/i, 'Oui, faites ');
                        } else if (/^voulez-vous\s+/i.test(cleanAction)) {
                            cleanAction = cleanAction.replace(/^voulez-vous\s+/i, 'Oui, ');
                        } else if (/^désirez-vous\s+/i.test(cleanAction)) {
                            cleanAction = cleanAction.replace(/^désirez-vous\s+/i, 'Oui, ');
                        } else if (/^do you want(?: me)? to\s+/i.test(cleanAction)) {
                            cleanAction = cleanAction.replace(/^do you want(?: me)? to\s+/i, 'Yes, please ');
                        } else if (/^would you like(?: me)? to\s+/i.test(cleanAction)) {
                            cleanAction = cleanAction.replace(/^would you like(?: me)? to\s+/i, 'Yes, please ');
                        }
                        cleanAction = cleanAction.replace(/\s*\?$/, '').trim();
                        suggestions.push({
                            label: cleanAction,
                            prompt: cleanAction
                        });
                    }
                }
            }

            for (let actionIdx = 0; actionIdx < actions.length; actionIdx++) {
                const actionObj = actions[actionIdx];
                const msgKey = (msg && msg.id) ? `msg_${msg.id}` : 'temp';
                const actionId = `act_${msgKey}_${actionIdx}`;
                actionObj._actionId = actionId;
                actionObj._messageId = (msg && msg.id) ? msg.id : null;
                this.pendingActions[actionId] = actionObj;

                const isApplied = !!(msg && Array.isArray(msg.applied_actions) && msg.applied_actions.includes(actionId));

                let desc: string;
                let bank = false;
                let btnLabel = window.i18n.t('chat_btn_review_generic');
                let showDiff = true;
                if (actionObj.id !== undefined) {
                    this.pendingActions[actionObj.id] = actionObj;
                    desc = window.i18n.t('chat_ai_propose_modify') + ' #' + window.escapeHtml(String(actionObj.id));
                    btnLabel = window.i18n.t('chat_btn_review');
                } else if (actionObj.action !== undefined) {
                    showDiff = ['apply_transaction_correction', 'update_budget_envelope', 'update_recurrence_template', 'set_predicted_paycheck'].includes(actionObj.action);
                    // Paramètres écrits par l'IA (noms, libellés) : échappés, car les traductions qui les reçoivent contiennent du HTML
                    const escParams = Object.fromEntries(Object.entries(actionObj.params || {}).map(([k, v]) => [k, window.escapeHtml(typeof v === 'string' ? v : String(v))]));
                    desc = window.i18n.tp('chat_action_generic_propose', { action: window.escapeHtml(actionObj.action) });
                    if (actionObj.action === 'create_budget_envelope') {
                        desc = window.i18n.tp('chat_action_propose_create_budget', { name: escParams.name, amount: escParams.monthly_amount });
                    } else if (actionObj.action === 'update_budget_envelope') {
                        desc = window.i18n.tp('chat_action_propose_update_budget', { name: escParams.name || escParams.budget_id });
                    } else if (actionObj.action === 'delete_budget_envelope') {
                        desc = window.i18n.tp('chat_action_propose_delete_budget', { id: escParams.budget_id });
                    } else if (actionObj.action === 'allocate_savings_funds') {
                        const actKey = Number(escParams.amount) >= 0 ? 'chat_action_propose_allocate_savings_action_deposit' : 'chat_action_propose_allocate_savings_action_withdraw';
                        const actName = window.i18n.t(actKey);
                        desc = window.i18n.tp('chat_action_propose_allocate_savings', { action: actName, amount: Math.abs(Number(escParams.amount)), id: escParams.budget_id });
                    } else if (actionObj.action === 'create_recurrence_template') {
                        desc = window.i18n.tp('chat_action_propose_create_recurrence', { desc: escParams.description, amount: escParams.amount });
                    } else if (actionObj.action === 'update_recurrence_template') {
                        const recName = escParams.description ? `"${escParams.description}"` : ('#' + (escParams.template_id || ''));
                        if (actionObj.params?.is_active === true) {
                            desc = window.i18n.tp ? window.i18n.tp('chat_action_propose_reactivate_recurrence', { desc: recName }) : `Réactivation de la charge récurrente ${recName}`;
                        } else if (actionObj.params?.is_active === false) {
                            desc = window.i18n.tp ? window.i18n.tp('chat_action_propose_deactivate_recurrence', { desc: recName }) : `Désactivation de la charge récurrente ${recName}`;
                        } else {
                            desc = window.i18n.tp('chat_action_propose_update_recurrence', { desc: recName });
                        }
                    } else if (actionObj.action === 'close_recurrence_template') {
                        const recName = escParams.description ? `"${escParams.description}"` : ('#' + (escParams.template_id || ''));
                        desc = window.i18n.tp ? window.i18n.tp('chat_action_propose_close_recurrence', { desc: recName }) : `Clôture de la charge récurrente ${recName} : arrêt des échéances futures et conservation de l'historique`;
                    } else if (actionObj.action === 'delete_recurrence_template') {
                        const recName = escParams.description ? `"${escParams.description}"` : ('#' + (escParams.template_id || ''));
                        desc = window.i18n.tp ? window.i18n.tp('chat_action_propose_delete_recurrence_def', { desc: recName }) : `Suppression définitive de la charge récurrente ${recName}`;
                    } else if (actionObj.action === 'store_financial_fact') {
                        desc = window.i18n.tp('chat_action_propose_store_fact', { value: escParams.value, key: escParams.key });
                    } else if (actionObj.action === 'forget_financial_fact') {
                        desc = window.i18n.tp('chat_action_propose_forget_fact', { key: escParams.key });
                    } else if (actionObj.action === 'create_category') {
                        desc = window.i18n.tp('chat_action_propose_create_category', { name: escParams.name });
                    } else if (actionObj.action === 'delete_category') {
                        desc = window.i18n.tp('chat_action_propose_delete_category', { name: escParams.name });
                    } else if (actionObj.action === 'set_predicted_paycheck') {
                        desc = window.i18n.tp('chat_action_propose_set_paycheck', { amount: escParams.amount, day: escParams.day_of_month });
                    } else if (actionObj.action === 'delete_transaction') {
                        desc = window.i18n.tp('chat_action_propose_delete_transaction', { id: escParams.transaction_id });
                    } else if (actionObj.action === 'apply_transaction_correction') {
                        const txId = escParams.transaction_id || escParams.id;
                        const parts = [];
                        if (escParams.category) parts.push(`${window.i18n.t('field_label_category') || 'Catégorie'} : ${escParams.category}`);
                        if (escParams.description) parts.push(`${window.i18n.t('field_label_description') || 'Libellé'} : ${escParams.description}`);
                        if (escParams.amount !== undefined) parts.push(`${window.i18n.t('field_label_amount') || 'Montant'} : ${escParams.amount} €`);
                        const fieldsStr = parts.join(', ');
                        desc = window.i18n.tp ? window.i18n.tp('chat_action_propose_apply_correction', { id: txId, fields: fieldsStr }) : `Correction de l'opération #${txId} (${fieldsStr})`;
                    } else if (actionObj.action === 'create_planned_transfer') {
                        const fromA = escParams.from_account || 'Compte source';
                        const toA = escParams.to_account || 'Compte destination';
                        const amt = escParams.amount !== undefined ? `${escParams.amount} €` : '';
                        desc = window.i18n.tp ? window.i18n.tp('chat_action_propose_create_transfer', { amount: amt, from: fromA, to: toA }) : `Enregistrement d'un virement prévisionnel de ${amt} (${fromA} ➔ ${toA})`;
                    } else if (actionObj.action === 'trigger_bank_sync') {
                        desc = window.i18n.t('chat_action_propose_sync_bank') || `Lancement d'une synchronisation et d'un relevé bancaire en ligne (rapprochement Auto-Pilote)`;
                    }

                    if (actionObj.action === 'trigger_bank_sync') {
                        bank = true;
                        btnLabel = window.i18n.t('chat_btn_sync_now') || 'Synchroniser maintenant';
                    }

                } else {
                    continue;
                }
                result.cards.push({action:actionObj,id:actionId,applied:isApplied,description:DOMPurify.sanitize(blurAmounts(desc),{FORBID_TAGS:CHAT_SANITIZE_OPTIONS.FORBID_TAGS}),label:btnLabel,bank,showDiff});
            }

            // Check if assistant promised an action in text but no action card was emitted
            // IMPORTANT: Never display the recovery button while streaming or on unpersisted messages.
            // The AI often outputs the action block at the end of its response, or the backend auto-recovers it upon completion.

            const hasValidPersistedId = !!(msg && msg.id && typeof msg.id === 'number' && msg.id > 0);
            const wasStoppedByUser = rawContent.includes('🛑');

            if (!isStreamingMsg && hasValidPersistedId && !wasStoppedByUser && actions.length === 0 && this._hasPromisedAction(rawContent)) {
                result.recover=Number(msg.id);
            }
        }
    } else {
        result.text=displayContent;
        return result;
    }

    if (!isUser) {
        const markup = this.prepareEntityMarkup(displayContent, msg.entity_snapshots);
        displayContent = markup.html;
        result.badges = markup.badges;

        if (!isStreamingMsg) {
            for (const item of suggestions) {
                const label=typeof item==='string' ? item : item.label || item.prompt || '';
                const prompt=typeof item==='string' ? item : item.prompt || item.label || '';
                if (label.trim()) result.prompts.push({label,prompt});
            }
        }
    }
    result.html=displayContent;
    return result;
}
