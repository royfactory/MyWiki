import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';

// BLK-06 토글 접힘은 사용자별로 기억하고 문서에 저장하지 않는다 → localStorage(페이지별 펼친 blockId 목록)

const key = (pageId: string) => `libro.toggles.${pageId}`;

export function readOpenToggles(pageId: string): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(key(pageId)) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}
function writeOpenToggles(pageId: string, ids: Set<string>) {
  try {
    if (ids.size) localStorage.setItem(key(pageId), JSON.stringify([...ids].slice(-500)));
    else localStorage.removeItem(key(pageId));
  } catch {
    // 기억하지 않는다
  }
}

const detailsId = (el: Element) =>
  el.getAttribute('data-blockid') ?? el.getAttribute('data-block-id');

/** 토글 버튼 클릭을 기록하고, 문서가 그려질 때 기억한 토글을 펼친다 (Details 노드 뷰의 버튼을 대신 눌러 상태를 맞춘다) */
export const ToggleMemory = Extension.create<{ pageId: string }>({
  name: 'libroToggleMemory',
  addOptions() {
    return { pageId: '' };
  },
  addProseMirrorPlugins() {
    const pageId = this.options.pageId;
    if (!pageId) return [];
    const open = readOpenToggles(pageId);
    const sync = (root: HTMLElement) => {
      root.querySelectorAll<HTMLElement>('[data-type="details"]').forEach((el) => {
        const id = detailsId(el);
        if (!id || !open.has(id) || el.classList.contains('is-open')) return;
        el.querySelector<HTMLButtonElement>(':scope > button')?.click();
      });
    };
    return [
      new Plugin({
        key: new PluginKey('libroToggleMemory'),
        view: (view) => {
          const onClick = (e: MouseEvent) => {
            const btn = (e.target as HTMLElement).closest('[data-type="details"] > button');
            if (!btn) return;
            const el = btn.parentElement!;
            const id = detailsId(el);
            if (!id) return;
            // 노드 뷰가 클래스를 바꾼 뒤에 읽는다
            queueMicrotask(() => {
              if (el.classList.contains('is-open')) open.add(id);
              else open.delete(id);
              writeOpenToggles(pageId, open);
            });
          };
          view.dom.addEventListener('click', onClick);
          queueMicrotask(() => sync(view.dom));
          return {
            update: () => sync(view.dom),
            destroy: () => view.dom.removeEventListener('click', onClick),
          };
        },
      }),
    ];
  },
});
