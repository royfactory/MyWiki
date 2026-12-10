import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight';
import { createLowlight } from 'lowlight';

/** BLK-08 코드 블록이 고를 수 있는 언어 (자동 감지 없음, 기본 일반 텍스트). 값은 lowlight 이름 */
export const CODE_LANGUAGES = [
  'plaintext',
  'bash',
  'c',
  'cpp',
  'csharp',
  'css',
  'diff',
  'go',
  'java',
  'javascript',
  'json',
  'kotlin',
  'markdown',
  'python',
  'ruby',
  'rust',
  'sql',
  'swift',
  'typescript',
  'xml',
  'yaml',
] as const;

/**
 * 구문 강조 엔진. 문법은 비어 있는 채로 시작하고 웹 편집기가 쓰는 언어만 그때 불러와 등록한다
 * (@libro/editor/react highlight-loader). 서버(정화·추출·정적 렌더)는 강조가 필요 없다
 */
export const lowlight = createLowlight();

/**
 * 코드 블록 (BLK-08): 구문 강조(lowlight, DOM 없이 동작) + 줄바꿈 토글(wrap).
 * 이름은 codeBlock 그대로 — 저장된 문서와 호환
 */
export const CodeBlock = CodeBlockLowlight.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      wrap: {
        default: false,
        parseHTML: (el: HTMLElement) => el.getAttribute('data-wrap') === 'true',
        renderHTML: (attrs: Record<string, unknown>) => (attrs.wrap ? { 'data-wrap': 'true' } : {}),
      },
    };
  },
}).configure({ lowlight, defaultLanguage: null, enableTabIndentation: true, tabSize: 2 });
