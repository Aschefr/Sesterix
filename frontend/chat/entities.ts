import type {EntityKind,PopoverData} from './EntityPopover';
import type {chatMessageControls} from './messageControls';
import {controllerMethods} from '../controllerMethods';
import {CHAT_SANITIZE_OPTIONS} from './chatSanitize';
interface Budget {id:number;name:string;envelope_type?:string; period?:string;expenses?:number;budget_amount?:number;percent?:number;balance?:number}
interface Account {id:number;name:string;type?:string;initial_balance?:number}
type Category = string | {id:number; name:string};
interface ChatTransaction {
    id:number;description:string;amount:number;date_operation?:string;date?:string;category?:string;is_income?:boolean;
    reconciliation_date?:string;from_account_name?:string;to_account_name?:string;
}
interface Recurrence extends ChatTransaction {frequency?:string;day_of_month?:number}
export interface Snapshot {
    id?:number; envelope_type?:string;period?:string; snapshot_year?:number;snapshot_month?:number;snapshot_date?:string;
    spent?:number;limit?:number;percent?:number;balance?:number;recent_txs?:ChatTransaction[];is_future?:boolean;
    balance_reconciled?:number;balance_projected?:number;account_type?:string;description?:string;amount?:number;
    frequency?:string;day_of_month?:number;category?:string;from_account?:string;to_account?:string;date_operation?:string;is_reconciled?:boolean;
    mention?:string;
}
interface Cache {budgets:Budget[];accounts:Account[];categories:Category[];recurrences:Recurrence[];transactions:ChatTransaction[]}
interface Badge {type:EntityKind;id:number;name:string;icon:string}
export interface EntityBadgeData extends Badge {label:string;snapshot?:Snapshot}
export interface EntityReplyMarkup {html:string;badges:EntityBadgeData[]}
interface Host {messages?:unknown[];_activeAbortController?:AbortController|null;renderHistory():void}
export function formatEntityAmount(value:number) {return window.formatCurrency?.(value) ?? `${Number(value).toFixed(2)} €`;}
export const chatEntities = controllerMethods<Host & Pick<typeof chatMessageControls,'navigateToBudget'|'navigateToHistory'|'navigateToTransaction'|'navigateToRecurrences'>>()({
    // ─── Smart Entity Badges & Interactive Popover Engine ───
    _entityCache: null as Cache | null,
    _entityLoadingPromise: null as Promise<Cache | undefined> | null,

    async loadEntityCache(force = false) {
        if (this._entityCache && !force && this._entityCache.recurrences && this._entityCache.transactions) return this._entityCache;
        if (this._entityLoadingPromise && !force) return this._entityLoadingPromise;

        this._entityLoadingPromise = (async () => {
            try {
                const [bRes, aRes, cRes, rRes, tRes] = await Promise.all([
                    API.get<{budgets:Budget[]}>('/api/budgets/status').catch(() => null),
                    API.get<Account[]>('/api/accounts/').catch(() => null),
                    API.get<Category[]>('/api/categories/').catch(() => null),
                    API.get<Recurrence[]>('/api/recurrences/').catch(() => null),
                    API.get<ChatTransaction[]>('/api/transactions/?limit=100').catch(() => null)
                ]);
                this._entityCache = {
                    budgets: (bRes?.budgets || []).filter(b => b.name && b.name.trim().length >= 3),
                    accounts: (aRes || []).filter(a => a.name && a.name.trim().length >= 3),
                    categories: (cRes || []).filter(c => (typeof c === 'string' ? c : c.name).trim().length >= 3),
                    recurrences: (rRes || []).filter(r => r.description && r.description.trim().length >= 3),
                    transactions: (tRes || []).filter(t => t.description && t.description.trim().length >= 3)
                };
                // If messages are already displayed without full badges, trigger a re-render
                if (this.messages && this.messages.length > 0 && !this._activeAbortController) {
                    this.renderHistory();
                }
                return this._entityCache;
            } catch (e) {
                console.warn('[Chat] Échec du chargement des entités:', e);
            } finally {
                this._entityLoadingPromise = null;
            }
        })();
        return this._entityLoadingPromise;
    },

    // Badges contextuels : seuls les éléments que le serveur a retenus pour cette réponse (ceux que le modèle a lus et
    // qu'elle cite, avec le passage exact). Sans eux (réponse en cours d'écriture), pas de badge : chercher tous les noms
    // connus dans le texte faisait de « l'assurance habitation » un badge de la catégorie « Assurance ».
    prepareEntityMarkup(html:string, entitySnapshots:Record<string,Snapshot> | null = null):EntityReplyMarkup {
        const badges:EntityBadgeData[] = [];
        if (!html || typeof html !== 'string' || !entitySnapshots || typeof entitySnapshots !== 'object') return {html,badges};

        const entities:(Badge & {patterns:RegExp[]})[] = [];
        const kinds:EntityKind[] = ['budget','account','category','recurrence','transaction'];
        const icons:Record<EntityKind,string> = {budget:'🏷️',account:'🏦',category:'🛒',recurrence:'🔄',transaction:'💳'};
        const escape = (value:string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const word = (value:string, flags:string) => new RegExp(`(?<![\\wÀ-ÿ])(${escape(value)})(?![\\wÀ-ÿ])`, flags);
        for (const [snapKey, snapData] of Object.entries(entitySnapshots)) {
            if (!snapData) continue;
            const sep = snapKey.indexOf(':');
            const type = kinds.find(kind => kind === snapKey.substring(0, sep)) ?? 'category';
            const name = sep >= 0 ? snapKey.substring(sep + 1) : snapKey;
            // Un même nom en récurrence et en opération (anciennes réponses) : un seul badge, le premier enregistré
            if (!name || name.length < 3 || entities.some(e => e.name.toLowerCase() === name.toLowerCase())) continue;
            // Un nom d'un seul mot n'est un badge qu'écrit tel quel : en minuscules, c'est un mot de la phrase
            const single = !/[\s\-–—]/.test(name.trim());
            const patterns = [word(name.trim(), single ? '' : 'i')];
            if (snapData.mention && snapData.mention.toLowerCase() !== name.toLowerCase()) patterns.unshift(word(snapData.mention, 'i'));
            const icon = type === 'budget' && snapData.envelope_type === 'savings' ? '🎯' : icons[type];
            entities.push({type,id:snapData.id || 0,name,icon,patterns});
        }
        if (entities.length === 0) return {html,badges};
        entities.sort((a, b) => b.name.length - a.name.length);
        const exactNames = new Set(Object.entries(entitySnapshots).flatMap(([key, snap]) =>
            [key.substring(key.indexOf(':') + 1), snap?.mention ?? ''].map(value => value.trim().toLowerCase()).filter(Boolean)));

        // Safe DOM parsing & text replacement
        try {
            const parser = new DOMParser();
            const doc = parser.parseFromString(`<div>${html}</div>`, 'text/html');
            const container = doc.body.firstElementChild;

            if (!container) return {html,badges};
            container.querySelectorAll('[data-chat-entity-slot]').forEach(slot => slot.removeAttribute('data-chat-entity-slot'));
            const walkTextNodes = (node:Node) => {
                if (!node) return;
                if (node instanceof Element) {
                    const tag = node.tagName.toLowerCase();
                    const isHeadingTag = tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6' || tag === 'th';
                    // Un gras qui est exactement le nom d'un élément cité (« **Divers et Imprévus** : … ») reste un badge
                    const boldText = (node.textContent || '').trim().replace(/\s*:$/, '').toLowerCase();
                    const isPseudoHeading = (tag === 'strong' || tag === 'b') && !exactNames.has(boldText) && (
                        /^\s*(?:\d+[\.\)]|[A-ZÀ-ÿ\s]{4,}|[^\n\r]{15,}:?\s*$)/.test(node.textContent || '') ||
                        (node.textContent && node.textContent.trim().length > 25)
                    );

                    if (tag === 'pre' || tag === 'code' || tag === 'a' || tag === 'button' || tag === 'summary' ||
                        isHeadingTag || isPseudoHeading ||
                        node.classList.contains('ai-entity-badge') ||
                        node.classList.contains('ai-action-box') ||
                        node.classList.contains('ai-status-indicator') ||
                        node.classList.contains('tool-badge') ||
                        node.classList.contains('ai-think-details') ||
                        node.classList.contains('ai-think-summary')) {
                        return;
                    }
                    Array.from(node.childNodes).forEach(walkTextNodes);
                } else if (node.nodeType === Node.TEXT_NODE) {
                    const text = node.textContent;
                    if (!text || !text.trim()) return;

                    for (const ent of entities) {
                        const match = ent.patterns.map(regex => text.match(regex)).find(Boolean);
                        if (match) {
                            const matchIndex = match.index ?? 0;
                            const matchStr = match[0];

                            const beforeText = text.substring(0, matchIndex);
                            const afterText = text.substring(matchIndex + matchStr.length);

                            const key = `${ent.type}:${ent.name}`;
                            const snapshot = entitySnapshots?.[key] ||
                                Object.entries(entitySnapshots ?? {}).find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1];
                            const slot = doc.createElement('span');
                            slot.dataset.chatEntitySlot = String(badges.length);
                            badges.push({...ent,label:matchStr,snapshot});

                            const parent = node.parentNode;
                            if (!parent) return;
                            if (beforeText) {
                                const preceding = doc.createTextNode(beforeText);
                                parent.insertBefore(preceding, node);
                                walkTextNodes(preceding);
                            }
                            parent.insertBefore(slot, node);
                            if (afterText) {
                                const remainingNode = doc.createTextNode(afterText);
                                parent.insertBefore(remainingNode, node);
                                walkTextNodes(remainingNode);
                            }
                            parent.removeChild(node);
                            return;
                        }
                    }
                }
            };

            walkTextNodes(container);
            // Re-sérialiser du HTML déjà nettoyé peut le transformer (mutation XSS) : on le renettoie.
            return {html:DOMPurify.sanitize(container.innerHTML,CHAT_SANITIZE_OPTIONS),badges};
        } catch (e) {
            console.warn('[Chat] Erreur de rendu des badges:', e);
            return {html,badges:[]};
        }
    },

    loadEntityPopover({type,id,name,snapshot}:EntityBadgeData):Promise<PopoverData> {
        switch(type) {
            case 'budget': return this.budgetPopover(id,name,snapshot);
            case 'account': return this.accountPopover(id,name,snapshot);
            case 'transaction': return this.transactionPopover(id,name,snapshot);
            case 'recurrence': return this.recurrencePopover(id,name,snapshot);
            case 'category': return this.categoryPopover(name,snapshot);
        }
    },

    async budgetPopover(budgetId:number, budgetName:string, snapshot: Snapshot | null = null):Promise<PopoverData> {
        const now = new Date();
        const y = snapshot?.snapshot_year || now.getFullYear();
        const m = snapshot?.snapshot_month || (now.getMonth() + 1);

        let budget:Budget | undefined;
        let spent = 0.0, limit = 0.0, pct = 0.0, recent3: ChatTransaction[] = [];
        let isHistorical = false;

        if (snapshot) {
            isHistorical = true;
            spent = snapshot.spent || 0.0;
            limit = snapshot.limit || 0.0;
            pct = snapshot.percent !== undefined ? snapshot.percent : (limit > 0 ? (spent / limit * 100) : 0);

            recent3 = snapshot.recent_txs || [];
        } else {
            // Live fallback (Option A)
            budget = (this._entityCache?.budgets || []).find(b => b.id === budgetId || b.name === budgetName);
            if (!budget) {
                const statusRes = await API.get<{budgets:Budget[]}>('/api/budgets/status');
                budget = (statusRes?.budgets || []).find(b => b.id === budgetId || b.name === budgetName);
            }

            spent = budget?.expenses || 0.0;
            limit = budget?.budget_amount || 0.0;
            pct = budget?.percent || (limit > 0 ? (spent / limit * 100) : 0);


            const isYearly = budget?.period === 'yearly';
            try {
                const txUrl = isYearly
                    ? `/api/budgets/${budgetId || budget?.id}/transactions?year=${y}`
                    : `/api/budgets/${budgetId || budget?.id}/transactions?year=${y}&month=${m}`;
                const txs = await API.get<ChatTransaction[]>(txUrl);
                if (txs && txs.length > 0) {
                    recent3 = txs.slice(0, 3);
                }
            } catch (e) {}
        }

        const isYearly = (budget?.period === 'yearly') || (snapshot?.period === 'yearly');
        const isFuture = snapshot?.is_future || (y > now.getFullYear() || (y === now.getFullYear() && m > (now.getMonth() + 1)));

        let barColor = 'var(--success)';
        if (pct >= 100) barColor = 'var(--danger)';
        else if (pct >= 80) barColor = 'var(--warning)';

        const spentLabel=isFuture ? window.i18n.t('chat_entity_committed_planned') : isYearly ? 'Dépensé (Exercice)' : window.i18n.t('chat_entity_spent');
        return {kind:'budget',name:budgetName,budget:{pct,color:barColor,annual:isYearly,future:isFuture,historical:isHistorical,year:y,month:m},
            fields:[{label:spentLabel,value:formatEntityAmount(spent)},{label:window.i18n.t('chat_entity_limit'),value:formatEntityAmount(limit)}],recent:recent3,
            actions:[{label:'📊 '+window.i18n.t('chat_entity_open_budget'),run:()=>this.navigateToBudget(budgetId || snapshot?.id || 0,budgetName,y,m)},
                {label:'🔍 '+window.i18n.t('chat_entity_filter_ops'),run:()=>this.navigateToHistory(budgetName,{snapshot_year:y,...(!isYearly && {snapshot_month:m}),is_yearly:isYearly})}]};
    },

    async accountPopover(accountId:number, accountName:string, snapshot: Snapshot | null = null):Promise<PopoverData> {
        let balanceReconciled = 0, balanceProjected = 0, accountType = 'Compte', isHistorical = false;
        let snapshotDate = '';

        if (snapshot) {
            isHistorical = true;
            balanceReconciled = snapshot.balance_reconciled || 0;
            balanceProjected = snapshot.balance_projected || 0;
            accountType = snapshot.account_type || 'Compte';
            snapshotDate = snapshot.snapshot_date || '';
        } else {
            const accounts = this._entityCache?.accounts || (await API.get<Account[]>('/api/accounts/').catch(() => []));
            const acc = accounts.find(a => a.id === accountId || a.name === accountName);
            accountType = acc?.type || 'Compte';
            balanceReconciled = acc?.initial_balance || 0;
        }

        const fields=[{label:window.i18n.t('chat_entity_reconciled_bal'),value:formatEntityAmount(balanceReconciled),weight:700}];
        if(balanceProjected) fields.push({label:'Solde projeté',value:formatEntityAmount(balanceProjected),weight:700});
        return {kind:'account',name:accountName,tag:accountType,date:isHistorical ? snapshotDate : undefined,fields,
            actions:[{label:'🏦 '+window.i18n.t('chat_entity_open_account'),run:()=>window.app.loadView('accounts')}]};
    },

    async categoryPopover(categoryName:string, snapshot: Snapshot | null = null):Promise<PopoverData> {
        let matchingTxs:ChatTransaction[] = [], isHistorical = false, snapshotDate = '';

        if (snapshot) {
            isHistorical = true;
            matchingTxs = snapshot.recent_txs || [];
            snapshotDate = snapshot.snapshot_date || '';
        } else {
            const txs = await API.get<ChatTransaction[]>(`/api/transactions/?search=${encodeURIComponent(categoryName)}&limit=15`);
            matchingTxs = (txs || []).filter(t =>
                (t.category && t.category.toLowerCase() === categoryName.toLowerCase()) ||
                (t.description && t.description.toLowerCase().includes(categoryName.toLowerCase()))
            );
        }

        return {kind:'category',name:categoryName,tag:'Catégorie',date:isHistorical ? snapshotDate : undefined,recent:matchingTxs.slice(0,4),
            empty:matchingTxs.length ? undefined : window.i18n.t('chat_entity_no_txs'),actions:[{label:'🔍 '+window.i18n.t('chat_entity_filter_ops'),
                run:()=>this.navigateToHistory(categoryName,isHistorical && snapshotDate ? {snapshot_date:snapshotDate} : null)}]};
    },

    async recurrencePopover(recId:number, recName:string, snapshot: Snapshot | null = null):Promise<PopoverData> {
        let desc = recName, amount = 0, frequency = 'monthly', day = 1, category = '', fromAcc = '', toAcc = '', isHistorical = false;
        let snapshotDate = '';

        if (snapshot) {
            isHistorical = true;
            desc = snapshot.description || recName;
            amount = snapshot.amount || 0;
            frequency = snapshot.frequency || 'monthly';
            day = snapshot.day_of_month || 1;
            category = snapshot.category || '';
            fromAcc = snapshot.from_account || '';
            toAcc = snapshot.to_account || '';
            snapshotDate = snapshot.snapshot_date || '';
        } else {
            const recs = this._entityCache?.recurrences || (await API.get<Recurrence[]>('/api/recurrences/').catch(() => []));
            const rec = recs.find(r => r.id === recId || (r.description && r.description.toLowerCase() === recName.toLowerCase()));
            if (rec) {
                desc = rec.description || recName;
                amount = rec.amount || 0;
                frequency = rec.frequency || 'monthly';
                day = rec.day_of_month || 1;
                category = rec.category || '';
                fromAcc = rec.from_account_name || '';
                toAcc = rec.to_account_name || '';
            }
        }

        const freqMap:Record<string,string> = {
            'monthly': 'Mensuel',
            'weekly': 'Hebdomadaire',
            'quarterly': 'Trimestriel',
            'yearly': 'Annuel'
        };
        const freqLabel = freqMap[(frequency || 'monthly').toLowerCase()] || frequency;

        const accounts=[fromAcc,toAcc].filter(Boolean).join(' ➔ ');
        return {kind:'recurrence',name:desc,tag:'Récurrence',date:isHistorical ? snapshotDate : undefined,fields:[
            {label:'Montant',value:formatEntityAmount(amount)+' / '+freqLabel.toLowerCase(),weight:700},
            ...(category ? [{label:'Catégorie',value:category}] : []),...(accounts ? [{label:'Compte',value:accounts,weight:500}] : []),
            {label:"Jour d'échéance",value:'Le '+day+' du mois',weight:500,color:'var(--text-muted)'}],
            actions:[{label:'🔄 Gérer dans Récurrences',run:()=>this.navigateToRecurrences(recId || snapshot?.id || 0,desc)},
                {label:'🔍 Voir opérations',run:()=>this.navigateToHistory(desc)}]};
    },

    async transactionPopover(txId:number, txDescription:string, snapshot: Snapshot | null = null):Promise<PopoverData> {
        let desc = txDescription, amount = 0, dateOp = '', category = '', fromAcc = '', toAcc = '', isReconciled = false, isHistorical = false;
        let snapshotDate = '';

        if (snapshot) {
            isHistorical = true;
            desc = snapshot.description || txDescription;
            amount = snapshot.amount || 0;
            dateOp = snapshot.date_operation || '';
            category = snapshot.category || '';
            fromAcc = snapshot.from_account || '';
            toAcc = snapshot.to_account || '';
            isReconciled = !!snapshot.is_reconciled;
            snapshotDate = snapshot.snapshot_date || '';
        } else {
            const txs = this._entityCache?.transactions || (await API.get<ChatTransaction[]>(`/api/transactions/?search=${encodeURIComponent(txDescription)}&limit=10`).catch(() => []));
            const tx = txs.find(t => t.id === txId || (t.description && t.description.toLowerCase() === txDescription.toLowerCase()));
            if (tx) {
                desc = tx.description || txDescription;
                amount = tx.amount || 0;
                dateOp = tx.date_operation ? tx.date_operation.split('T')[0] : '';
                category = tx.category || '';
                fromAcc = tx.from_account_name || '';
                toAcc = tx.to_account_name || '';
                isReconciled = !!tx.reconciliation_date;
            }
        }

        const accounts=[fromAcc,toAcc].filter(Boolean).join(' ➔ ');
        return {kind:'transaction',name:desc,tag:'Opération',date:isHistorical ? snapshotDate : undefined,fields:[
            {label:'Montant',value:(amount>0 ? '+' : '-')+formatEntityAmount(Math.abs(amount)),weight:700,color:amount>0 ? 'var(--success)' : 'var(--danger)'},
            ...(dateOp ? [{label:'Date opération',value:dateOp}] : []),...(category ? [{label:'Catégorie',value:category}] : []),
            ...(accounts ? [{label:'Compte',value:accounts,weight:500}] : []),
            {label:'État',value:isReconciled ? '✓ Rapprochée' : '⏳ Non pointée',weight:500,color:isReconciled ? 'var(--success)' : 'var(--warning)'}],
            actions:[{label:"🔍 Voir dans l'historique",run:()=>this.navigateToTransaction(txId || snapshot?.id || 0,desc,dateOp)}]};
    },

});
