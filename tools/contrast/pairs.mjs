// 06 §2.6 대비 검증 대상 쌍. kind: text = 4.5:1, ui = 3:1(비텍스트: 포커스 링·체크박스·커서·테두리)
// bg에 반투명 토큰을 쓰면 under(기본 bg.canvas) 위에 합성한다. 두 테마 모두 검사한다.
const surfaces = ['bg.canvas', 'bg.subtle', 'bg.muted'];
const blockNames = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'];

/** @type {{fg: string, bg: string, kind: 'text'|'ui', under?: string, themes?: ('light'|'dark')[]}[]} */
export const PAIRS = [
  ...surfaces.map((bg) => ({ fg: 'text.primary', bg, kind: 'text' })),
  ...surfaces.map((bg) => ({ fg: 'text.secondary', bg, kind: 'text' })),
  ...surfaces.map((bg) => ({ fg: 'text.tertiary', bg, kind: 'text' })),
  ...surfaces.map((bg) => ({ fg: 'text.placeholder', bg, kind: 'text' })),
  ...surfaces.map((bg) => ({ fg: 'text.danger', bg, kind: 'text' })),
  { fg: 'text.link', bg: 'bg.canvas', kind: 'text' },
  { fg: 'text.link', bg: 'bg.subtle', kind: 'text' },
  { fg: 'text.link', bg: 'bg.mention', kind: 'text' },
  { fg: 'text.page-link', bg: 'bg.canvas', kind: 'text' },
  // 워드마크(06 §0.3, 32px 굵은 글자)도 본문 기준 4.5로 본다
  { fg: 'text.brand', bg: 'bg.canvas', kind: 'text' },
  // 워드마크는 32px 굵은 글자(WCAG 큰 글자) → 3:1
  { fg: 'text.wordmark', bg: 'bg.subtle', kind: 'ui' },
  { fg: 'text.on-tooltip', bg: 'bg.tooltip', kind: 'text' },
  { fg: 'border.floating', bg: 'bg.canvas', kind: 'ui', themes: ['dark'] },
  { fg: 'text.primary', bg: 'bg.selection', kind: 'text' },
  { fg: 'text.primary', bg: 'bg.comment', kind: 'text' },
  { fg: 'text.primary', bg: 'bg.comment-active', kind: 'text' },
  { fg: 'text.primary', bg: 'bg.highlight', kind: 'text' },
  { fg: 'text.primary', bg: 'bg.mention', kind: 'text' },
  { fg: 'text.tertiary', bg: 'bg.highlight', kind: 'text' },
  // 메뉴 선택 행(bg.selection)의 보조 글자·경고 (06 §5.3)
  { fg: 'text.secondary', bg: 'bg.selection', kind: 'text' },
  { fg: 'text.danger', bg: 'bg.selection', kind: 'text' },
  { fg: 'text.danger', bg: 'bg.canvas', kind: 'text' },
  // 댓글 범위 밑줄·블록 댓글 막대 (비텍스트 3:1)
  { fg: 'border.comment-active', bg: 'bg.comment', kind: 'ui' },
  { fg: 'border.comment-active', bg: 'bg.canvas', kind: 'ui' },

  // 사이드바
  { fg: 'text.sidebar', bg: 'bg.sidebar', kind: 'text' },
  { fg: 'text.sidebar-muted', bg: 'bg.sidebar', kind: 'text' },
  { fg: 'text.sidebar', bg: 'bg.sidebar-hover', under: 'bg.sidebar', kind: 'text' },
  { fg: 'text.on-brand', bg: 'bg.sidebar-active', kind: 'text' },
  { fg: 'border.focus-sidebar', bg: 'bg.sidebar', kind: 'ui' },

  // 버튼·배지
  { fg: 'text.on-brand', bg: 'action.primary', kind: 'text' },
  { fg: 'text.on-brand', bg: 'action.primary-hover', kind: 'text' },
  { fg: 'text.on-brand', bg: 'action.primary-active', kind: 'text' },
  { fg: 'text.on-brand', bg: 'action.danger', kind: 'text' },
  { fg: 'text.on-brand', bg: 'action.danger-hover', kind: 'text' },
  { fg: 'text.on-brand', bg: 'bg.mention-me', kind: 'text' },
  { fg: 'text.on-brand', bg: 'badge.count', kind: 'text' },
  { fg: 'text.on-tooltip', bg: 'bg.tooltip', kind: 'text' },
  { fg: 'status.verified', bg: 'status.verified-bg', kind: 'text' },
  // VER-03 버전 비교: 추가(초록 밑줄)·삭제(빨간 취소선)
  { fg: 'diff.added', bg: 'diff.added-bg', kind: 'text' },
  { fg: 'diff.removed', bg: 'diff.removed-bg', kind: 'text' },
  { fg: 'diff.added', bg: 'bg.canvas', kind: 'text' },
  { fg: 'diff.removed', bg: 'bg.canvas', kind: 'text' },
  { fg: 'status.review', bg: 'status.review-bg', kind: 'text' },

  // 비텍스트 3:1
  ...surfaces.map((bg) => ({ fg: 'border.strong', bg, kind: 'ui' })),
  { fg: 'border.focus', bg: 'bg.canvas', kind: 'ui' },
  { fg: 'border.focus', bg: 'bg.subtle', kind: 'ui' },
  // DB-03 선택 행 위 활성 셀 링 (M4 검토 M2)
  { fg: 'border.focus-selected', bg: 'bg.selection', kind: 'ui' },
  { fg: 'action.primary', bg: 'bg.canvas', kind: 'ui', themes: ['light'] },
  { fg: 'editor.handle', bg: 'bg.canvas', kind: 'ui' },
  { fg: 'editor.drop-indicator', bg: 'bg.canvas', kind: 'ui' },

  // 06 §2.5 블록 색: 글자색 / canvas·subtle, 배경색 / text.primary, 태그(같은 계열)
  ...blockNames.flatMap((n) => [
    { fg: `block.${n}`, bg: 'bg.canvas', kind: 'text' },
    { fg: `block.${n}`, bg: 'bg.subtle', kind: 'text' },
    { fg: 'text.primary', bg: `block.${n}-bg`, kind: 'text' },
    { fg: `block.${n}`, bg: `block.${n}-bg`, kind: 'text' },
  ]),

  // 06 §2.4 협업자 색: 이름표 글자 4.5, 커서 막대 / canvas 3.0
  ...[1, 2, 3, 4, 5, 6, 7, 8].flatMap((i) => [
    { fg: 'collab.label-text', bg: `collab.${i}`, kind: 'text' },
    { fg: `collab.${i}`, bg: 'bg.canvas', kind: 'ui' },
  ]),

  // 구문 강조 / 코드 블록 배경
  ...['keyword', 'string', 'number', 'function', 'type', 'comment'].map((n) => ({
    fg: `code.${n}`,
    bg: 'bg.subtle',
    kind: 'text',
  })),
];
