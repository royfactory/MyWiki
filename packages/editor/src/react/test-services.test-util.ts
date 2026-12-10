import type { EditorServices } from './services.js';

export function testServices(over: Partial<EditorServices> = {}): EditorServices {
  return {
    lang: 'ko',
    pageId: '0193b6a0-0000-7000-8000-000000000001',
    resolveFileUrl: async (id) => `blob:${id}`,
    uploadFile: async (f) => ({
      fileId: '0193b6a0-0000-7000-8000-0000000000f1',
      name: f.name,
      size: f.size,
      mime: f.type,
    }),
    usePageInfo: () => ({ title: '대상 페이지', emoji: null, missing: false }),
    navigate: () => {},
    pageHref: (id) => `/base/p/${id}`,
    blockLinkUrl: (b) => `http://x/p/1#b-${b}`,
    internalPageId: () => null,
    notify: () => {},
    ...over,
  };
}
