/** Changement de serveur : jeton du coffre et aperçus de l'ancien ne partent pas vers le nouveau. */
export function forgetBankSecretsOfServer() {
    try {
        const own = /(^|_)vault_token$|_sync_(preview|rejected|forced)_|^omnibank_remote_accounts_/;
        for (const store of [localStorage, sessionStorage]) {
            Object.keys(store).filter(key => own.test(key)).forEach(key => store.removeItem(key));
        }
    } catch { /* stockage indisponible : rien n'y est gardé */ }
}

/**
 * Aperçus de relevé et listes de comptes gardés par le navigateur : effacés au verrouillage d'un profil protégé par un
 * PIN et quand on le quitte. Le serveur garde le relevé en attente, il est relu au déverrouillage.
 */
export function forgetBankCaches(profileId: string) {
    try {
        const prefixes = [`omnibank_${profileId}_sync_preview_`, `omnibank_remote_accounts_${profileId}_`];
        for (const store of [localStorage, sessionStorage]) {
            Object.keys(store).filter(key => prefixes.some(prefix => key.startsWith(prefix))).forEach(key => store.removeItem(key));
        }
    } catch { /* stockage indisponible : rien n'y est gardé */ }
}
