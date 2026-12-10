import { Extension, type Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Translate } from '../messages.js';
import type { UploadedFile } from '../services.js';

// FILE-01 업로드 중 자리 표시: 넣을 자리에 진행률 막대 + 취소 위젯(내 화면에만, 문서·Yjs에는 넣지 않는다).
// 끝나면 그 자리에 이미지·파일 블록을 넣는다.

interface Pending {
  id: string;
  pos: number;
  name: string;
  progress: number;
  abort: AbortController;
}
type Meta = { add: Pending } | { progress: { id: string; value: number } } | { remove: string };

export const uploadKey = new PluginKey<Map<string, Pending>>('libroUpload');

const IMAGE = /^image\/(jpeg|png|gif|webp|svg\+xml)$/;

function widget(p: Pending, t: Translate) {
  const el = document.createElement('div');
  el.className = 'libro-upload';
  el.setAttribute('role', 'status');
  el.setAttribute('contenteditable', 'false');
  const name = document.createElement('span');
  name.className = 'libro-upload-name';
  name.textContent = p.name;
  const label = document.createElement('span');
  label.className = 'libro-upload-label';
  label.textContent = t('upload.progress', { p: Math.round(p.progress * 100) });
  const bar = document.createElement('span');
  bar.className = 'libro-upload-bar';
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  bar.setAttribute('aria-valuenow', String(Math.round(p.progress * 100)));
  bar.setAttribute('aria-label', p.name);
  const fill = document.createElement('span');
  fill.style.width = `${Math.round(p.progress * 100)}%`;
  bar.appendChild(fill);
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'libro-upload-cancel';
  cancel.textContent = t('upload.cancel');
  cancel.addEventListener('mousedown', (e) => e.preventDefault());
  cancel.addEventListener('click', () => p.abort.abort());
  el.append(name, bar, label, cancel);
  return el;
}

export const UploadPlaceholders = Extension.create<{ t: Translate }>({
  name: 'libroUploadPlaceholders',
  addOptions() {
    return { t: (k) => k };
  },
  addProseMirrorPlugins() {
    const t = this.options.t;
    return [
      new Plugin<Map<string, Pending>>({
        key: uploadKey,
        state: {
          init: () => new Map(),
          apply(tr, prev) {
            const meta = tr.getMeta(uploadKey) as Meta | undefined;
            let next = prev;
            if (tr.docChanged || meta) {
              next = new Map();
              for (const [id, p] of prev) next.set(id, { ...p, pos: tr.mapping.map(p.pos) });
            }
            if (meta && 'add' in meta) next.set(meta.add.id, meta.add);
            if (meta && 'progress' in meta) {
              const p = next.get(meta.progress.id);
              if (p) next.set(p.id, { ...p, progress: meta.progress.value });
            }
            if (meta && 'remove' in meta) next.delete(meta.remove);
            return next;
          },
        },
        props: {
          decorations(state) {
            const map = uploadKey.getState(state);
            if (!map?.size) return null;
            return DecorationSet.create(
              state.doc,
              [...map.values()].map((p) =>
                Decoration.widget(p.pos, () => widget(p, t), {
                  key: `${p.id}:${Math.round(p.progress * 20)}`,
                  side: -1,
                }),
              ),
            );
          },
        },
      }),
    ];
  },
});

let seq = 0;

/** 파일들을 pos에 올린다. 업로드 실패·취소는 자리 표시만 지운다 */
export function startUploads(
  editor: Editor,
  files: File[],
  pos: number,
  upload: (
    file: File,
    onProgress: (r: number) => void,
    signal: AbortSignal,
  ) => Promise<UploadedFile>,
  onError: (file: File, err: unknown) => void,
) {
  for (const file of files) {
    const id = `u${++seq}`;
    const abort = new AbortController();
    editor.view.dispatch(
      editor.state.tr.setMeta(uploadKey, {
        add: { id, pos, name: file.name, progress: 0, abort },
      } satisfies Meta),
    );
    let last = 0;
    upload(
      file,
      (r) => {
        if (r - last < 0.02 && r < 1) return;
        last = r;
        if (!editor.isDestroyed)
          editor.view.dispatch(
            editor.state.tr.setMeta(uploadKey, { progress: { id, value: r } } satisfies Meta),
          );
      },
      abort.signal,
    )
      .then((f) => {
        if (editor.isDestroyed) return;
        const at = uploadKey.getState(editor.state)?.get(id)?.pos ?? pos;
        const node = IMAGE.test(f.mime)
          ? { type: 'image', attrs: { fileId: f.fileId, alt: f.name.replace(/\.[^.]+$/, '') } }
          : { type: 'file', attrs: { fileId: f.fileId, name: f.name, size: f.size, mime: f.mime } };
        editor
          .chain()
          .command(({ tr }) => {
            tr.setMeta(uploadKey, { remove: id } satisfies Meta);
            return true;
          })
          .insertContentAt(at, node)
          .run();
      })
      .catch((err: unknown) => {
        if (!editor.isDestroyed)
          editor.view.dispatch(editor.state.tr.setMeta(uploadKey, { remove: id } satisfies Meta));
        if (!abort.signal.aborted) onError(file, err);
      });
  }
}
