import { YDOC_FIELDS } from '@libro/shared';

// 편집기 스키마 상수 (06 §2.5, §5.3, 03 BLK-01). 웹·서버(collab 정화·worker)가 같이 쓴다.

/**
 * 스키마 버전. 노드·마크·속성을 추가·변경하면 올리고 문서 마이그레이션을 검토한다
 * (05 page_documents.schema_version, packages/editor/CLAUDE.md)
 */
export const SCHEMA_VERSION = 2;

/**
 * Y.Doc 안 본문 fragment 이름과 제목 Y.Text 이름. 계약(@libro/shared YDOC_FIELDS)을 그대로 쓴다 —
 * collab 서버·시드와 이름이 어긋나면 서로의 문서를 빈 문서로 읽는다
 */
export const YDOC_FRAGMENT = YDOC_FIELDS.content;
export const YDOC_TITLE = YDOC_FIELDS.title;

/** 06 §2.5 블록 색 9종. 문서에는 이 이름만 저장한다(테마에 따라 값이 바뀜) */
export const BLOCK_COLORS = [
  'gray',
  'brown',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
  'red',
] as const;
export type BlockColor = (typeof BLOCK_COLORS)[number];
/** 블록 색 값: 글자색 'red' 또는 배경색 'red-bg' */
export type BlockColorValue = BlockColor | `${BlockColor}-bg`;

export const isBlockColor = (v: unknown): v is BlockColor =>
  typeof v === 'string' && (BLOCK_COLORS as readonly string[]).includes(v);
export const isBlockColorValue = (v: unknown): v is BlockColorValue =>
  typeof v === 'string' && isBlockColor(v.endsWith('-bg') ? v.slice(0, -3) : v);

/** 03 BLK-01 모든 블록 노드는 blockId(ULID)를 가진다. 구조 노드(행·셀·토글 머리/내용)는 제외 */
export const BLOCK_ID_TYPES = [
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'listItem',
  'taskList',
  'taskItem',
  'details',
  'blockquote',
  'callout',
  'codeBlock',
  'horizontalRule',
  'image',
  'file',
  'table',
  'pageRef',
  'toc',
  'bookmark',
  'databaseView',
] as const;

/** 블록 색(BLK-05 "색")을 칠할 수 있는 블록 */
export const BLOCK_COLOR_TYPES = [
  'paragraph',
  'heading',
  'blockquote',
  'listItem',
  'taskItem',
  'details',
] as const;

export const MENTION_KINDS = ['user', 'page', 'date'] as const;
export type MentionKind = (typeof MENTION_KINDS)[number];

/** pageRef: 하위 페이지 블록 / 페이지 링크 블록 (04 §5.2) */
export const PAGE_REF_KINDS = ['subpage', 'link'] as const;
export type PageRefKind = (typeof PAGE_REF_KINDS)[number];

export const HEADING_LEVELS = [1, 2, 3] as const;

/** 06 §5.3 콜아웃 기본 아이콘 */
export const DEFAULT_CALLOUT_ICON = '📌';

/** FILE-02 이미지 정렬 */
export const IMAGE_ALIGNS = ['left', 'center', 'right'] as const;
export type ImageAlign = (typeof IMAGE_ALIGNS)[number];
