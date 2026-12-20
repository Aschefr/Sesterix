import {chatActivity,type TokenUsage} from './activity';
import {memoryUpdatedEvent} from './memory';
import {submitChatDraft} from './reportDraft';
import {refreshStreamingReply} from './FormattedReply';
import {controllerMethods} from '../controllerMethods';
import {errorMessage} from '../banking/vault';
import type {HistoryMessage} from './history';
import type {Snapshot} from './entities';
import {captureError,sendCaptures} from './purchaseCaptures';


interface ChatEvent {
    error?:string; content?:string; status?:string; token_usage?:TokenUsage; fact_update?:{key:string};
    entity_snapshots?:Record<string,Snapshot>; clear_text?:boolean; compressing?:boolean;
    compressed_context?:string; last_compressed_message_id?:number; bubble_after_id?:number; compression_stack?:string;
}
interface Host {
    activeSessionId:number | null; messages:HistoryMessage[];
    isStreaming:boolean; _stopRequested:boolean; _streamDetached:boolean;
    _activeAbortController:AbortController | null; _streamReader:ReadableStreamDefaultReader<Uint8Array> | null;
    userHasScrolledUp:boolean; autoScrollEnabled:boolean; isCompressing:boolean;
    tokenUsage:TokenUsage; bubbleAfterMsgId:number | null;
    compressedContext:string | null; compressionStack:string | null; lastCompressedMessageId:number | null;
    _compressionPollTimer:number | null; _routeRevision:number; refreshGeneratedTitle(route:number):void;
    loadMessages():Promise<void>; loadSessions(restore:boolean):Promise<void>;
    renderHistory():void; renderMath():void;
    scrollToBottom():void;
}

export async function* streamLines(reader:ReadableStreamDefaultReader<Uint8Array>) {
    const decoder = new TextDecoder();
    let pending = '';
    for (;;) {
        const {value,done} = await reader.read();
        pending += decoder.decode(value,{stream:!done});
        const lines = pending.split('\n');
        pending = lines.pop() ?? '';
        if (done && pending) lines.push(pending);
        if (lines.length) yield lines;
        if (done) return;
    }
}

export async function persistStoppedReply(host:Pick<Host,'messages'|'activeSessionId'|'renderHistory'|'_stopRequested'>, index:number) {
    const message = host.messages[index];
    const previous = message.content || '';
    const label = window.i18n.t('chat_generation_stopped') || 'Generation stopped';
    message.content = (previous.includes('typing-indicator') || !previous.trim() ? '' : previous + '\n\n') + '🛑 _' + label + '_';
    delete message.status;
    delete message._isError;
    host._stopRequested = false;
    host.renderHistory();
    try {
        await API.post(`/api/chat/sessions/${host.activeSessionId}/system-message`, {
            content:message.content, role:'assistant', update_last_assistant:true
        });
    } catch (error) { console.error("Échec de l’enregistrement de l’arrêt",error); }
}

function isDisconnect(host:Host,error:unknown) {
    return window._isPageUnloading || host._streamDetached || host._stopRequested ||
        (error instanceof Error && error.name === 'AbortError') ||
        /input stream|aborted|cancel|failed to fetch|networkerror|load failed/i.test(errorMessage(error));
}

export const chatStream = controllerMethods<Host>()({
    stopGeneration() {
        this.isStreaming = false;
        this._stopRequested = true;
        if (this.activeSessionId) {
            fetch(`/api/chat/sessions/${this.activeSessionId}/stop`, { method: 'POST' }).catch(() => {});
        }
        if (this._streamReader) {
            try { this._streamReader.cancel(); } catch (e) {}
            this._streamReader = null;
        }
        if (this._activeAbortController) {
            this._activeAbortController.abort();
            this._activeAbortController = null;
        }
        chatActivity.finish(true);
    },

    async regenerateAiResponse(messageId: number) {
        const sessionId = this.activeSessionId;
        const message = this.messages.at(-1);
        if (!sessionId || this.isStreaming || this._activeAbortController ||
            message?.role !== 'assistant' || Number(message.id) !== messageId) return;
        this.userHasScrolledUp = false; // Reset scroll lock on user action

        // Set last AI message bubble to typing indicator while preserving previous versions
        const aiMsgIndex = this.messages.length - 1;
        if (aiMsgIndex >= 0 && this.messages[aiMsgIndex].role === 'assistant') {
            const aiMsg = this.messages[aiMsgIndex];
            if (!aiMsg.variants || aiMsg.variants.length === 0) {
                aiMsg.variants = [{
                    content: aiMsg.content,
                    timestamp: aiMsg.timestamp,
                    origin: 'initial'
                }];
            }
            aiMsg.variants.push({
                content: '',
                timestamp: new Date().toISOString(),
                origin: 'regenerated'
            });
            aiMsg.active_variant_index = aiMsg.variants.length - 1;
            aiMsg.content = '';
            aiMsg.awaitingFirstToken = true;
            aiMsg._streaming = true;
            this.renderHistory();
        }

        const finish = chatActivity.begin();
        if (window.app && typeof window.app.setFastNotificationsPolling === 'function') {
            window.app.setFastNotificationsPolling(true);
        }
        try {
            this.isStreaming = true;
            this._activeAbortController = new AbortController();
            this._streamDetached = false;
            const response = await fetch(`/api/chat/sessions/${sessionId}/regenerate?lang=${encodeURIComponent(window.i18n.lang || 'fr')}`, {
                method: 'POST',
                signal: this._activeAbortController.signal
            });
            await this.handleStreamingResponse(response, aiMsgIndex);
            this._activeAbortController = null;
        } catch (e) {
            this._activeAbortController = null;
            if (isDisconnect(this,e)) {
                console.log('[Chat] Flux de régénération interrompu:', errorMessage(e));
                return;
            }
            console.error(e);
            if (aiMsgIndex >= 0 && this.messages && this.messages[aiMsgIndex]) {
                this.messages[aiMsgIndex].content = `*${window.i18n.t('chat_error_connection') || "Erreur de connexion"}: ${errorMessage(e)}*`;
                this.messages[aiMsgIndex]._isError = true;
                this.renderHistory();
            }
        } finally {
            this.isStreaming = false;
            if (aiMsgIndex >= 0 && this.messages && this.messages[aiMsgIndex]) {
                delete this.messages[aiMsgIndex]._streaming;
            }
            if (window.app && typeof window.app.setFastNotificationsPolling === 'function') {
                window.app.setFastNotificationsPolling(false);
            }
            if (this._streamDetached) {
                if (window.app && typeof window.app.loadNotifications === 'function') {
                    window.app.loadNotifications(true);
                    setTimeout(() => window.app.loadNotifications?.(true), 1500);
                }
                window.dispatchEvent(new CustomEvent('notifications-updated'));
            } else {
                finish(false);
                if (this._stopRequested) {
                    if (aiMsgIndex >= 0 && this.messages && this.messages[aiMsgIndex]) {
                        await persistStoppedReply(this,aiMsgIndex);
                        await this.loadMessages();
                    }
                } else {
                    // Do not persist client-side transport errors into SQLite DB
                    await this.loadMessages();
                }
            }
        }
    },


    updateTokenUsageIndicator() {
        if (!this._streamDetached) chatActivity.updateUsage(this.isCompressing,this.tokenUsage);
    },

    async deleteCompressedContext() {
        const sessionId = this.activeSessionId;
        if (!sessionId) return false;
        try {
            const resp = await fetch(`/api/chat/sessions/${sessionId}/compressed-context`, {
                method: 'DELETE'
            });
            if (!resp.ok) return false;
            if (this.activeSessionId === sessionId) {
                this.bubbleAfterMsgId = null;
                await this.loadMessages();
            }
            return true;
        } catch (e) {
            console.error("Échec de la suppression du contexte:", e);
            return false;
        }
    },

    async regenerateContext(instruction:string) {
        const sessionId = this.activeSessionId;
        if (!sessionId) return false;
        try {
            const response = await fetch(`/api/chat/sessions/${sessionId}/regenerate-compressed-context?lang=${encodeURIComponent(window.i18n.lang || 'fr')}`, {
                method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({instruction}),
            });
            if (!response.ok) return false;
            const data = await response.json();
            if (this.activeSessionId === sessionId) {
                this.compressedContext = data.compressed_context;
                this.renderHistory();
            }
            return true;
        } catch (error) {
            console.error('Échec de la régénération du contexte',error);
            return false;
        }
    },

    _checkCompressionStatus() {
        if (!this.activeSessionId || !this.isCompressing) return;
        this._stopCompressionPolling();
        this._startCompressionPolling();
    },

    _startCompressionPolling() {
        if (this._compressionPollTimer) return;
        const sessionId = this.activeSessionId;
        const timer = window.setInterval(async () => {
            try {
                const resp = await fetch(`/api/chat/sessions/${sessionId}/compression-status`);
                if (resp.ok) {
                    const data = await resp.json();
                    if (this.activeSessionId !== sessionId || this._compressionPollTimer !== timer) return;
                    if (!data.compressing) {
                        this.isCompressing = false;
                        this._stopCompressionPolling();
                        await this.loadMessages();
                    }
                }
            } catch (e) {
                console.error("Échec de la lecture de la compression:", e);
            }
        }, 2000);
        this._compressionPollTimer = timer;
    },

    _stopCompressionPolling() {
        if (this._compressionPollTimer) {
            clearInterval(this._compressionPollTimer);
            this._compressionPollTimer = null;
        }
    },


    _markLastUserPending() {
        // Mark the last user message and its AI placeholder as "pending" (compression in progress)
        // The bubble shows grayed out with an "en attente" badge instead of being removed
        if (!this.messages || this.messages.length < 2) return;
        const msg = this.messages[this.messages.length - 2];
        if (msg && msg.role === 'user') {
            msg._pending = true;
        }
    },

    _unmarkLastUserPending() {
        // Remove the pending marker from the last user message
        for (let i = this.messages.length - 1; i >= 0; i--) {
            if (this.messages[i].role === 'user' && this.messages[i]._pending) {
                this.messages[i]._pending = false;
                break;
            }
        }
    },

    async sendMessage(draft?:string, accepted?:() => void) {
        if (draft === undefined) { submitChatDraft(); return; }
        if (!this.activeSessionId) return;
        if (this.autoScrollEnabled) {
            this.userHasScrolledUp = false;
        }

        const text = draft.trim();
        if (!text) return;

        this.messages.push({ role: 'user', content: text });
        accepted?.();
        this.messages.push({ role: 'assistant', content: '', awaitingFirstToken: true, _streaming: true });
        const aiMsgIndex = this.messages.length - 1;
        const route = this._routeRevision;
        const isFirstExchange = (this.messages.length <= 2);
        this.renderHistory();

        const finish = chatActivity.begin();
        if (window.app && typeof window.app.setFastNotificationsPolling === 'function') {
            window.app.setFastNotificationsPolling(true);
        }
        try {
            this.isStreaming = true;
            this._activeAbortController = new AbortController();
            this._streamDetached = false;
            const response = await fetch(`/api/chat/sessions/${this.activeSessionId}/message`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    content: text,
                    lang: window.i18n.lang || 'fr'
                }),
                signal: this._activeAbortController.signal
            });

            await this.handleStreamingResponse(response, aiMsgIndex);
            this._activeAbortController = null;

        } catch (e) {
            this._activeAbortController = null;
            this._unmarkLastUserPending();
            if (isDisconnect(this,e)) {
                console.log('[Chat] Flux interrompu:', errorMessage(e));
                return;
            }
            console.error(e);
            if (this.messages && this.messages[aiMsgIndex]) {
                this.messages[aiMsgIndex].content = `*${window.i18n.t('chat_error_connection') || "Erreur de connexion"}: ${errorMessage(e)}*`;
                this.messages[aiMsgIndex]._isError = true;
                this.renderHistory();
            }
        } finally {
            this.isStreaming = false;
            if (aiMsgIndex >= 0 && this.messages && this.messages[aiMsgIndex]) {
                delete this.messages[aiMsgIndex]._streaming;
            }
            if (window.app && typeof window.app.setFastNotificationsPolling === 'function') {
                window.app.setFastNotificationsPolling(false);
            }
            if (this._streamDetached) {
                if (window.app && typeof window.app.loadNotifications === 'function') {
                    window.app.loadNotifications(true);
                    setTimeout(() => window.app.loadNotifications?.(true), 1500);
                }
                window.dispatchEvent(new CustomEvent('notifications-updated'));
            } else {
                if (this.activeSessionId) {
                    fetch(`/api/chat/sessions/${this.activeSessionId}/cancel-notify-on-complete`, { method: 'POST' }).catch(() => {});
                }
                finish(true);
                if (this._stopRequested) {
                    if (this.messages && this.messages[aiMsgIndex]) {
                        await persistStoppedReply(this,aiMsgIndex);

                        if (isFirstExchange) {
                            await this.loadSessions(false);
                            this.refreshGeneratedTitle(route);
                        } else {
                            await this.loadMessages();
                        }
                    }
                } else {
                    // Do not persist client-side transport errors into SQLite DB
                    const hasError = this.messages && this.messages[aiMsgIndex] && !!this.messages[aiMsgIndex]._isError;
                    if (isFirstExchange) {
                        await this.loadSessions(hasError);
                        this.refreshGeneratedTitle(route);
                    } else {
                        await this.loadMessages();
                    }
                }
            }
            this._unmarkLastUserPending();
        }
    },

    /** Captures d'achats : le serveur les lit, cherche les débits et enregistre l'échange (pas de flux). */
    async sendCaptures(files:File[], draft:string, accepted?:() => void) {
        if (!this.activeSessionId || !files.length) return;
        const text = draft.trim();
        this.messages.push({ role: 'user', content: text || window.i18n.t('capture_default_prompt') });
        accepted?.();
        this.messages.push({ role: 'assistant', content: '', awaitingFirstToken: true, status: window.i18n.t('capture_reading'), _streaming: true });
        const aiMsgIndex = this.messages.length - 1;
        const route = this._routeRevision;
        const isFirstExchange = this.messages.length <= 2;
        this.renderHistory();
        const finish = chatActivity.begin();
        let failed = false;
        try {
            const response = await sendCaptures(this.activeSessionId, files, text);
            if (!response.ok) throw new Error(await captureError(response));
        } catch (e) {
            failed = true;
            const reply = this.messages[aiMsgIndex];
            if (reply) {
                reply.content = '⚠️ ' + errorMessage(e);
                reply._isError = true;
                delete reply.status;
                reply.awaitingFirstToken = false;
            }
        } finally {
            if (this.messages[aiMsgIndex]) delete this.messages[aiMsgIndex]._streaming;
            finish(true);
            if (failed) this.renderHistory();
            else if (isFirstExchange) {
                await this.loadSessions(false);
                this.refreshGeneratedTitle(route);
            } else await this.loadMessages();
        }
    },

    async handleStreamingResponse(response:Response, aiMsgIndex:number) {
        if (!response.ok) {
            let errMsg = `Erreur serveur (HTTP ${response.status})`;
            try {
                const err = await response.json();
                errMsg = err.detail || errMsg;
            } catch (_) {
                try {
                    const text = await response.text();
                    errMsg = text || errMsg;
                } catch (__) {}
            }
            throw new Error(errMsg);
        }

        if (!response.body) throw new Error('Flux de réponse absent');
        const reader = response.body.getReader();
        this._streamReader = reader;
        this.isStreaming = true;


        let aiText = '';
        this.userHasScrolledUp = false;

        try {
            let complete = false;
            for await (const lines of streamLines(reader)) {
                for (const line of lines) {
                    if (line.startsWith('data: ')) {
                        const dataStr = line.substring(6).trim();
                        if (dataStr === '[DONE]') {
                            complete = true;
                            break;
                        }
                        let streamError = null;
                        try {
                            const data: ChatEvent = JSON.parse(dataStr);
                            if (data.error) {
                                streamError = data.error;
                                aiText += `\n**Erreur:** ${data.error}`;
                            } else if (data.content) {
                                if (!this._streamDetached && this.messages[aiMsgIndex]) {
                                    delete this.messages[aiMsgIndex].status;
                                }
                                aiText += data.content;
                            } else if (data.status) {
                                if (!this._streamDetached && this.messages[aiMsgIndex]) {
                                    this.messages[aiMsgIndex].status = data.status;
                                    this.renderHistory();
                                }
                            } else if (data.token_usage) {
                                this.tokenUsage = data.token_usage;
                            } else if (data.fact_update) {
                                window.dispatchEvent(new Event(memoryUpdatedEvent));
                                showToast(`🧠 IA : Information mémorisée (${data.fact_update.key}) !`, "success", 3000);
                            } else if (data.entity_snapshots) {
                                if (!this._streamDetached && this.messages[aiMsgIndex]) {
                                    this.messages[aiMsgIndex].entity_snapshots = data.entity_snapshots;
                                }
                            } else if (data.clear_text) {
                                // Backend started a new tool iteration — reset the visible bubble
                                // to avoid showing stale "thinking" text from the previous round.
                                aiText = '';
                                if (!this._streamDetached && this.messages[aiMsgIndex]) {
                                    this.messages[aiMsgIndex].content = '';
                                    delete this.messages[aiMsgIndex].status;
                                }
                            } else if (data.compressing === true) {
                                this._markLastUserPending();
                                this.isCompressing = true;
                                this.updateTokenUsageIndicator();
                                this.renderHistory();
                            } else if (data.compressing === false) {
                                this.isCompressing = false;
                                this._unmarkLastUserPending();
                                if (data.compressed_context) {
                                    this.compressedContext = data.compressed_context;
                                }
                                if (data.last_compressed_message_id) {
                                    this.lastCompressedMessageId = data.last_compressed_message_id;
                                }
                                if (data.bubble_after_id) {
                                    this.bubbleAfterMsgId = data.bubble_after_id;
                                }
                                if (data.compression_stack) {
                                    this.compressionStack = data.compression_stack;
                                }
                                this.updateTokenUsageIndicator();
                                this.renderHistory();
                            }
                        } catch (e) {
                            console.error("Événement de flux illisible", e);
                        }
                        if (streamError && !this._streamDetached) {
                            throw new Error(streamError);
                        }
                    }
                }

                if (this._streamDetached) {
                    if (complete) break;
                    continue;
                }

                if (this.messages[aiMsgIndex]) {
                    this.messages[aiMsgIndex].awaitingFirstToken = false;
                    this.messages[aiMsgIndex].content = aiText;
                    this.messages[aiMsgIndex]._streaming = true;
                }

                refreshStreamingReply(this.messages[aiMsgIndex]);
                this.renderMath();

                if (!this.userHasScrolledUp && this.autoScrollEnabled) {
                    this.scrollToBottom();
                }
                this.updateTokenUsageIndicator();
                if (complete) break;
            }

        // Auto-refresh sidebar and active view if a write tool was used
        if (aiText.includes('TOOLS_USED:')) {
            const match = aiText.match(/<!-- TOOLS_USED: ([^>]+) -->/);
            if (match && match[1]) {
                const usedTools = match[1].split(',');
                const writeTools = [
                    'apply_transaction_correction', 'create_budget_envelope', 'update_budget_envelope',
                    'delete_budget_envelope', 'allocate_savings_funds', 'create_recurrence_template',
                    'update_recurrence_template', 'close_recurrence_template', 'delete_recurrence_template', 'create_category',
                    'delete_category', 'set_predicted_paycheck'
                ];
                const hasWriteTool = usedTools.some(t => writeTools.includes(t.trim()));
                if (hasWriteTool) {
                    console.log("[Chat] Modification détectée, actualisation de la vue...");
                    if (window.app && typeof window.app.refreshSidebar === 'function') {
                        await window.app.refreshSidebar();
                    }

                }
            }
        }

        // Bug 1 fix: Show error if AI returned nothing (only if not detached and not stopped by user)
        if (!this._streamDetached && !this._stopRequested && !aiText.trim() && this.messages[aiMsgIndex]) {
            this.messages[aiMsgIndex].content = `⚠️ ${window.i18n.t('chat_error_empty_response') || "L'IA n'a pas répondu. Vérifiez votre configuration Ollama dans les paramètres."}`;
            this.messages[aiMsgIndex]._isError = true;
            this.renderHistory();
        }
        } finally {
            this._streamReader = null;
            this.isStreaming = false;
            if (this.messages && this.messages[aiMsgIndex]) {
                delete this.messages[aiMsgIndex]._streaming;
                refreshStreamingReply(this.messages[aiMsgIndex]);
                this.renderMath();
                // Les suggestions de fin agrandissent la réponse : la vue qui suivait le texte reste en bas
                if (!this._streamDetached && !this.userHasScrolledUp && this.autoScrollEnabled) {
                    this.scrollToBottom();
                }
            }
        }
    }
});
