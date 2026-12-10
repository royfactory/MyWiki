import type { Editor, Range } from '@tiptap/core';
import type { EditorMessageKey } from './messages.js';

// 블록 목록 (BLK-01, BLK-02 슬래시, BLK-05 전환). 이름·한글 별칭·영문 별칭으로 거른다.

export type BlockGroup = 'basic' | 'media' | 'advanced' | 'database';

export interface BlockDef {
  id: string;
  label: EditorMessageKey;
  desc: EditorMessageKey;
  group: BlockGroup;
  /** lucide 아이콘 이름 (react/icons.tsx) */
  icon: string;
  aliases: string[];
  /** 텍스트 블록끼리 전환할 수 있는가 (BLK-05) */
  turnInto?: boolean;
  /** 같은 점수일 때 먼저 (DB-01 `/table`·`/board`는 인라인 DB가 단순 표보다 먼저) */
  boost?: number;
  /** 웹 서비스가 필요한 블록 */
  needs?: 'upload' | 'subpage' | 'pageLink' | 'database';
}

export const BLOCKS: BlockDef[] = [
  {
    id: 'paragraph',
    label: 'block.paragraph',
    desc: 'block.paragraph.desc',
    group: 'basic',
    icon: 'type',
    aliases: ['텍스트', '문단', '본문', 'text', 'paragraph', 'p'],
    turnInto: true,
  },
  {
    id: 'heading1',
    label: 'block.heading1',
    desc: 'block.heading1.desc',
    group: 'basic',
    icon: 'heading-1',
    aliases: ['제목', '제목1', '큰제목', 'h1', 'heading', 'heading1', '#'],
    turnInto: true,
  },
  {
    id: 'heading2',
    label: 'block.heading2',
    desc: 'block.heading2.desc',
    group: 'basic',
    icon: 'heading-2',
    aliases: ['제목', '제목2', '중간제목', 'h2', 'heading', 'heading2', '##'],
    turnInto: true,
  },
  {
    id: 'heading3',
    label: 'block.heading3',
    desc: 'block.heading3.desc',
    group: 'basic',
    icon: 'heading-3',
    aliases: ['제목', '제목3', '작은제목', 'h3', 'heading', 'heading3', '###'],
    turnInto: true,
  },
  {
    id: 'bulletList',
    label: 'block.bulletList',
    desc: 'block.bulletList.desc',
    group: 'basic',
    icon: 'list',
    aliases: ['글머리', '목록', '리스트', 'bullet', 'list', 'ul', '-'],
    turnInto: true,
  },
  {
    id: 'orderedList',
    label: 'block.orderedList',
    desc: 'block.orderedList.desc',
    group: 'basic',
    icon: 'list-ordered',
    aliases: ['번호', '번호목록', '목록', 'numbered', 'ordered', 'ol', '1.'],
    turnInto: true,
  },
  {
    id: 'taskList',
    label: 'block.taskList',
    desc: 'block.taskList.desc',
    group: 'basic',
    icon: 'list-checks',
    aliases: ['할일', '체크', '체크박스', 'todo', 'task', 'checkbox', '[]'],
    turnInto: true,
  },
  {
    id: 'toggle',
    label: 'block.toggle',
    desc: 'block.toggle.desc',
    group: 'basic',
    icon: 'chevron-right',
    aliases: ['토글', '접기', 'toggle', 'details', 'collapse', '>>'],
    turnInto: true,
  },
  {
    id: 'quote',
    label: 'block.quote',
    desc: 'block.quote.desc',
    group: 'basic',
    icon: 'quote',
    aliases: ['인용', '인용문', 'quote', 'blockquote', '>'],
    turnInto: true,
  },
  {
    id: 'callout',
    label: 'block.callout',
    desc: 'block.callout.desc',
    group: 'basic',
    icon: 'lightbulb',
    aliases: ['콜아웃', '안내', '강조', '알림상자', 'callout', 'note', 'info'],
    turnInto: true,
  },
  {
    id: 'divider',
    label: 'block.divider',
    desc: 'block.divider.desc',
    group: 'basic',
    icon: 'minus',
    aliases: ['구분선', '선', 'divider', 'hr', 'line', '---'],
  },
  {
    id: 'image',
    label: 'block.image',
    desc: 'block.image.desc',
    group: 'media',
    icon: 'image',
    aliases: ['이미지', '그림', '사진', 'image', 'picture', 'img'],
    needs: 'upload',
  },
  {
    id: 'file',
    label: 'block.file',
    desc: 'block.file.desc',
    group: 'media',
    icon: 'paperclip',
    aliases: ['파일', '첨부', 'file', 'attachment', 'upload'],
    needs: 'upload',
  },
  {
    id: 'code',
    label: 'block.code',
    desc: 'block.code.desc',
    group: 'advanced',
    icon: 'code',
    aliases: ['코드', '코드블록', 'code', 'snippet', '```'],
    turnInto: true,
  },
  {
    id: 'table',
    label: 'block.table',
    desc: 'block.table.desc',
    group: 'advanced',
    icon: 'table',
    aliases: ['표', '테이블', 'table', 'grid'],
  },
  {
    id: 'subpage',
    label: 'block.subpage',
    desc: 'block.subpage.desc',
    group: 'advanced',
    icon: 'file-text',
    aliases: ['페이지', '하위페이지', '새페이지', 'page', 'subpage'],
    needs: 'subpage',
  },
  {
    id: 'pageLink',
    label: 'block.pageLink',
    desc: 'block.pageLink.desc',
    group: 'advanced',
    icon: 'link',
    aliases: ['링크', '페이지링크', '연결', 'link', 'pagelink', '[['],
    needs: 'pageLink',
  },
  {
    id: 'dbTable',
    label: 'block.dbTable',
    desc: 'block.dbTable.desc',
    group: 'database',
    icon: 'sheet',
    aliases: ['표', '데이터베이스', '표보기', '인라인', 'table', 'database', 'db', 'inline'],
    needs: 'database',
    boost: 0.5,
  },
  {
    id: 'dbBoard',
    label: 'block.dbBoard',
    desc: 'block.dbBoard.desc',
    group: 'database',
    icon: 'kanban',
    aliases: ['보드', '칸반', '데이터베이스', 'board', 'kanban', 'database', 'db'],
    needs: 'database',
  },
  {
    id: 'database',
    label: 'block.database',
    desc: 'block.database.desc',
    group: 'database',
    icon: 'database',
    aliases: ['데이터베이스', '전체페이지', 'database', 'db', 'fullpage'],
    needs: 'database',
  },
  {
    id: 'toc',
    label: 'block.toc',
    desc: 'block.toc.desc',
    group: 'advanced',
    icon: 'list-tree',
    aliases: ['목차', '차례', 'toc', 'contents', 'outline'],
  },
];

export const blockById = (id: string) => BLOCKS.find((b) => b.id === id);

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '');

/** BLK-02 이름(지금 언어)·별칭(한·영)으로 거른다. 앞에서 일치하는 것을 먼저 */
export function filterBlocks(
  blocks: BlockDef[],
  query: string,
  labelOf: (b: BlockDef) => string,
): BlockDef[] {
  const q = norm(query);
  if (!q) return blocks;
  const scored: { b: BlockDef; score: number }[] = [];
  for (const b of blocks) {
    const names = [labelOf(b), ...b.aliases].map(norm);
    let score = -1;
    for (const n of names) {
      if (n === q) score = Math.max(score, 3);
      else if (n.startsWith(q)) score = Math.max(score, 2);
      else if (n.includes(q)) score = Math.max(score, 1);
    }
    if (score >= 0) scored.push({ b, score: score + (b.boost ?? 0) });
  }
  return scored.sort((a, z) => z.score - a.score).map((s) => s.b);
}

// ── 최근 사용 5개 (BLK-02) ───────────────────────────────
const RECENT_KEY = 'libro.slash.recent';
export function readRecentBlocks(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 5) : [];
  } catch {
    return [];
  }
}
export function pushRecentBlock(id: string) {
  try {
    const next = [id, ...readRecentBlocks().filter((x) => x !== id)].slice(0, 5);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // 저장소를 못 쓰면 기억하지 않는다
  }
}

/**
 * 지금 커서가 있는 텍스트 블록을 바꾼다(BLK-05 전환: 내용 유지). range를 주면 그 부분(슬래시 명령 글자)을 먼저 지운다.
 * 텍스트 블록이 아닌 것(구분선·표·목차·이미지)은 아래에 새로 넣는다.
 */
export function applyBlock(editor: Editor, id: string, range?: Range): boolean {
  let chain = editor.chain().focus();
  if (range) chain = chain.deleteRange(range);
  switch (id) {
    case 'paragraph':
      return chain.clearNodes().setParagraph().run();
    case 'heading1':
    case 'heading2':
    case 'heading3':
      return chain
        .clearNodes()
        .setHeading({ level: Number(id.slice(-1)) as 1 | 2 | 3 })
        .run();
    case 'bulletList':
      return chain.clearNodes().toggleBulletList().run();
    case 'orderedList':
      return chain.clearNodes().toggleOrderedList().run();
    case 'taskList':
      return chain.clearNodes().toggleTaskList().run();
    case 'quote':
      return chain.clearNodes().toggleBlockquote().run();
    case 'toggle':
      return chain.clearNodes().setDetails().run();
    case 'callout':
      return chain.clearNodes().wrapIn('callout').run();
    case 'code':
      return chain.clearNodes().setCodeBlock().run();
    case 'divider':
      return chain.setHorizontalRule().run();
    case 'table':
      return chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
    case 'toc': {
      // QA B10: 목차(atom)만 넣으면 커서가 갈 곳이 없어(노드 선택) 바로 친 글자가 목차를 지운다 →
      // 뒤에 블록이 없으면 빈 문단을 붙이고 커서를 거기로
      const $from = editor.state.selection.$from;
      const last = $from.depth === 0 || $from.index(0) >= editor.state.doc.childCount - 1;
      return chain
        .insertContent(last ? [{ type: 'toc' }, { type: 'paragraph' }] : { type: 'toc' })
        .run();
    }
    default:
      return chain.run();
  }
}

/** 지금 커서 블록의 종류 id (선택 툴바·블록 메뉴 표시용) */
export function currentBlockId(editor: Editor): string {
  if (editor.isActive('heading', { level: 1 })) return 'heading1';
  if (editor.isActive('heading', { level: 2 })) return 'heading2';
  if (editor.isActive('heading', { level: 3 })) return 'heading3';
  if (editor.isActive('taskList')) return 'taskList';
  if (editor.isActive('bulletList')) return 'bulletList';
  if (editor.isActive('orderedList')) return 'orderedList';
  if (editor.isActive('codeBlock')) return 'code';
  if (editor.isActive('details')) return 'toggle';
  if (editor.isActive('callout')) return 'callout';
  if (editor.isActive('blockquote')) return 'quote';
  return 'paragraph';
}
