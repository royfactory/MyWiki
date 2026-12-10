import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { lowlight } from '../../schema/nodes/code-block.js';

// BLK-08 구문 강조 문법을 쓸 때만 불러온다(언어마다 작은 chunk). 등록되면 그 코드 블록을 다시 칠한다.
// 코어의 lowlight는 빈 채로 시작한다(서버·첫 화면 번들을 가볍게)

type Grammar = Parameters<typeof lowlight.register>[1];
const LOADERS: Record<string, () => Promise<{ default: Grammar }>> = {
  bash: () => import('highlight.js/lib/languages/bash'),
  c: () => import('highlight.js/lib/languages/c'),
  cpp: () => import('highlight.js/lib/languages/cpp'),
  csharp: () => import('highlight.js/lib/languages/csharp'),
  css: () => import('highlight.js/lib/languages/css'),
  diff: () => import('highlight.js/lib/languages/diff'),
  go: () => import('highlight.js/lib/languages/go'),
  java: () => import('highlight.js/lib/languages/java'),
  javascript: () => import('highlight.js/lib/languages/javascript'),
  json: () => import('highlight.js/lib/languages/json'),
  kotlin: () => import('highlight.js/lib/languages/kotlin'),
  markdown: () => import('highlight.js/lib/languages/markdown'),
  python: () => import('highlight.js/lib/languages/python'),
  ruby: () => import('highlight.js/lib/languages/ruby'),
  rust: () => import('highlight.js/lib/languages/rust'),
  sql: () => import('highlight.js/lib/languages/sql'),
  swift: () => import('highlight.js/lib/languages/swift'),
  typescript: () => import('highlight.js/lib/languages/typescript'),
  xml: () => import('highlight.js/lib/languages/xml'),
  yaml: () => import('highlight.js/lib/languages/yaml'),
};

const loading = new Map<string, Promise<boolean>>();

/** 언어 문법을 불러와 등록한다. 모르는 언어·실패면 false (일반 텍스트로 둔다) */
export function ensureLanguage(lang: string): Promise<boolean> {
  if (lowlight.registered(lang)) return Promise.resolve(true);
  const load = LOADERS[lang];
  if (!load) return Promise.resolve(false);
  let p = loading.get(lang);
  if (!p) {
    p = load()
      .then((m) => {
        lowlight.register(lang, m.default);
        return true;
      })
      .catch(() => false);
    loading.set(lang, p);
  }
  return p;
}

export const HighlightLoader = Extension.create({
  name: 'libroHighlightLoader',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('libroHighlightLoader'),
        view: (view) => {
          const scan = () => {
            const missing = new Set<string>();
            view.state.doc.descendants((n) => {
              if (n.type.name !== 'codeBlock') return true;
              const lang = n.attrs.language as string | null;
              if (lang && !lowlight.registered(lang) && LOADERS[lang]) missing.add(lang);
              return false;
            });
            for (const lang of missing)
              void ensureLanguage(lang).then((ok) => {
                if (!ok || view.isDestroyed) return;
                // 같은 속성으로 다시 써서 그 코드 블록의 강조를 다시 계산하게 한다 (문서 내용은 그대로, 실행 취소에 남기지 않음)
                const tr = view.state.tr;
                view.state.doc.descendants((n, pos) => {
                  if (n.type.name === 'codeBlock' && n.attrs.language === lang)
                    tr.setNodeMarkup(pos, undefined, n.attrs);
                  return n.type.name !== 'codeBlock';
                });
                if (tr.docChanged) view.dispatch(tr.setMeta('addToHistory', false));
              });
          };
          scan();
          return { update: (v, prev) => v.state.doc !== prev.doc && scan() };
        },
      }),
    ];
  },
});
