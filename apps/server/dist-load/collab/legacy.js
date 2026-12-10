import { LEGACY_CONTENT_FRAGMENT, YDOC_FIELDS } from '@libro/shared';
import { replaceContent, sanitize } from '@libro/editor';
import { yXmlFragmentToProsemirrorJSON } from 'y-prosemirror';
/**
 * 기반 단계 시드 문서(본문 fragment `prosemirror`)를 editor fragment(`default`)로 옮긴다.
 * editor 스키마로 정화한 뒤 넣고, 옛 fragment는 비운다. 옮겼으면 true
 */
export function migrateLegacyFragment(document) {
    const target = document.getXmlFragment(YDOC_FIELDS.content);
    if (target.length > 0 || !document.share.has(LEGACY_CONTENT_FRAGMENT))
        return false;
    const legacy = document.getXmlFragment(LEGACY_CONTENT_FRAGMENT);
    if (legacy.length === 0)
        return false;
    const json = sanitize(yXmlFragmentToProsemirrorJSON(legacy)).doc;
    replaceContent(document, json, 'legacy-migration');
    document.transact(() => legacy.delete(0, legacy.length), 'legacy-migration');
    return true;
}
//# sourceMappingURL=legacy.js.map