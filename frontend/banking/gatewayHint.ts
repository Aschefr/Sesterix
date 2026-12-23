// Paiement via un intermédiaire (PayPal, SumUp…) dans les fenêtres de correction : le libellé de la banque ne dit pas qui a
// été payé. Une note explique que le nom donné sera proposé aux paiements suivants du même montant.
export const gatewayHint = {
    _cache: new Map<string,boolean>(),

    async isGateway(rawLabel: string | null | undefined): Promise<boolean> {
        const raw = (rawLabel || '').trim();
        if (!raw) return false;
        if (!this._cache.has(raw)) {
            try {
                const res = await API.post<{is_gateway?: boolean}>('/api/smart-labels/simulate', { raw_label: raw, use_ai_fallback: false });
                this._cache.set(raw, Boolean(res?.is_gateway));
            } catch {
                return false;
            }
        }
        return this._cache.get(raw) ?? false;
    },
};
