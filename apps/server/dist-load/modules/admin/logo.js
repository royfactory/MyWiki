import { avatarExp } from '../users/user-refs.js';
export const LOGO_SIZE = 256;
/** ADM-03 워크스페이스 로고 서명 URL (아바타와 같은 방식, 정시 단위로 같은 URL). logoKey 끝 조각 = 버전 */
export function workspaceLogoUrl(signer, ws, logoKey) {
    if (!logoKey)
        return null;
    const v = logoKey.split('/').at(-1);
    const exp = avatarExp();
    const sig = signer.sign(['logo', ws, v], exp);
    return `${signer.apiBase()}/workspaces/${ws}/logo?v=${v}&exp=${exp}&sig=${sig}`;
}
//# sourceMappingURL=logo.js.map