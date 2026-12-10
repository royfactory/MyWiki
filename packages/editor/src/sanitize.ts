import type { JSONContent } from '@tiptap/core';
import type { Mark, MarkType, Node as PMNode, NodeType, Schema } from '@tiptap/pm/model';
import { isBlockId } from './block-id.js';
import { isAllowedHref, isExternalUrl } from './href.js';
import { isUuid } from './schema/attrs.js';
import {
  HEADING_LEVELS,
  IMAGE_ALIGNS,
  isBlockColor,
  isBlockColorValue,
  MENTION_KINDS,
  PAGE_REF_KINDS,
} from './schema/constants.js';
import { getSchema } from './schema/schema.js';

// 03 BLK-01·BLK-03, 04 §6.3: 저장 전 정화. 스키마 밖 노드·마크·속성을 버리고 링크 href를 허용 목록으로 거른다.
// - 모르는 노드: 그 노드만 벗기고 안의 내용은 살린다(지원하지 않는 서식은 버리고 텍스트는 유지, BLK-07)
// - 구조가 스키마에 안 맞으면(예: 표 안에 표 행이 아닌 것) 가능한 만큼 고쳐 넣는다
// - 결과가 원본과 다르면 removed에 이유를 남긴다(collab이 경고 로그, 악성 클라이언트 탐지)

export interface SanitizeResult {
  doc: JSONContent;
  /** 하나라도 버리거나 고쳤으면 true */
  changed: boolean;
  /** 버린·고친 것 (예: "node:script", "mark:link.href", "attr:image.fileId") — 최대 50개 */
  removed: string[];
}

const INVALID = Symbol('invalid');
type Check = (v: unknown) => unknown | typeof INVALID;

const str =
  (max: number, re?: RegExp): Check =>
  (v) =>
    v === null
      ? null
      : typeof v === 'string' && v.length <= max && (!re || re.test(v))
        ? v
        : INVALID;
const oneOf =
  (xs: readonly (string | number)[]): Check =>
  (v) =>
    xs.includes(v as never) ? v : INVALID;
const nullable =
  (c: Check): Check =>
  (v) =>
    v === null || v === undefined ? null : c(v);
const posInt =
  (min: number, max: number): Check =>
  (v) =>
    v === null
      ? null
      : Number.isInteger(v) && (v as number) >= min && (v as number) <= max
        ? v
        : INVALID;

/** 속성 값 검사 (`노드.속성` 또는 `*.속성`). 없으면 스키마에 있는 속성인지만 본다 */
const ATTR_CHECKS: Record<string, Check> = {
  '*.blockId': (v) => (v === null || isBlockId(v) ? v : INVALID),
  '*.blockColor': (v) => (v === null || isBlockColorValue(v) ? v : INVALID),
  'heading.level': oneOf(HEADING_LEVELS),
  'callout.icon': (v) =>
    typeof v === 'string' && v.length > 0 && [...v].length <= 8 ? v : INVALID,
  'callout.color': (v) => (v === null || isBlockColorValue(v) ? v : INVALID),
  'pageRef.pageId': (v) => (isUuid(v) ? v.toLowerCase() : INVALID),
  'pageRef.kind': oneOf(PAGE_REF_KINDS),
  'mention.kind': oneOf(MENTION_KINDS),
  'mention.id': str(64, /^[\w-]+$/),
  'mention.label': str(200),
  'mention.date': str(10, /^\d{4}-\d{2}-\d{2}$/),
  'image.fileId': (v) => (isUuid(v) ? v.toLowerCase() : INVALID),
  'image.alt': str(1000),
  'image.caption': str(2000),
  'image.width': nullable(posInt(80, 4000)),
  'image.align': oneOf(IMAGE_ALIGNS),
  'codeBlock.wrap': (v) => (typeof v === 'boolean' ? v : INVALID),
  'bookmark.url': (v) => (isExternalUrl(v) ? (v as string).trim() : INVALID),
  'databaseView.databaseId': (v) => (isUuid(v) ? v.toLowerCase() : INVALID),
  'databaseView.viewId': (v) =>
    v === null || v === undefined ? null : isUuid(v) ? v.toLowerCase() : INVALID,
  'file.fileId': (v) => (isUuid(v) ? v.toLowerCase() : INVALID),
  'file.name': str(255),
  'file.size': nullable(posInt(0, Number.MAX_SAFE_INTEGER)),
  'file.mime': str(127, /^[\w.+-]+\/[\w.+-]+$/),
  'codeBlock.language': str(32, /^[a-z0-9+#._-]+$/i),
  'taskItem.checked': (v) => (typeof v === 'boolean' ? v : INVALID),
  'orderedList.start': posInt(0, 100000),
  'tableCell.colspan': posInt(1, 50),
  'tableCell.rowspan': posInt(1, 500),
  'tableHeader.colspan': posInt(1, 50),
  'tableHeader.rowspan': posInt(1, 500),
  'tableCell.colwidth': (v) =>
    v === null || (Array.isArray(v) && v.every((n) => Number.isInteger(n) && n > 0 && n < 4000))
      ? v
      : INVALID,
  'tableHeader.colwidth': (v) =>
    v === null || (Array.isArray(v) && v.every((n) => Number.isInteger(n) && n > 0 && n < 4000))
      ? v
      : INVALID,
};
const MARK_CHECKS: Record<string, Check> = {
  'link.href': (v) => (isAllowedHref(v) ? (v as string).trim() : INVALID),
  // 대상·rel·class는 사용자가 정하지 않는다: 항상 스키마 기본값(rel=noopener…)
  'link.target': () => null,
  'link.rel': () => INVALID,
  'link.class': () => null,
  'link.title': str(500),
  'textStyle.color': (v) => (v === null || isBlockColor(v) ? v : INVALID),
  'highlight.color': (v) => (v === null || isBlockColor(v) ? v : INVALID),
};
/** 이 속성이 없거나 틀리면 노드·마크 전체를 버린다 */
const REQUIRED = new Set([
  'pageRef.pageId',
  'image.fileId',
  'file.fileId',
  'bookmark.url',
  'databaseView.databaseId',
  'link.href',
]);

const MAX_DEPTH = 64;

export function sanitize(input: unknown, schema: Schema = getSchema()): SanitizeResult {
  const removed: string[] = [];
  const note = (why: string) => {
    if (removed.length < 50 && !removed.includes(why)) removed.push(why);
  };
  const s = new Sanitizer(schema, note);
  let doc: PMNode | null = null;
  if (isObj(input) && input.type === 'doc') {
    const children = s.children(schema.topNodeType, input.content, 1);
    doc = s.build(schema.topNodeType, {}, children, []);
  } else note('doc:invalid');
  doc ??= schema.topNodeType.createAndFill()!;
  if (doc.childCount === 0) doc = schema.topNodeType.createAndFill()!;
  return { doc: doc.toJSON() as JSONContent, changed: removed.length > 0, removed };
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

class Sanitizer {
  constructor(
    private readonly schema: Schema,
    private readonly note: (why: string) => void,
  ) {}

  attrs(
    kind: 'node' | 'mark',
    type: NodeType | MarkType,
    raw: unknown,
  ): Record<string, unknown> | null {
    const spec = (type.spec.attrs ?? {}) as Record<string, unknown>;
    const checks = kind === 'node' ? ATTR_CHECKS : MARK_CHECKS;
    const out: Record<string, unknown> = {};
    const given = isObj(raw) ? raw : {};
    for (const key of Object.keys(given))
      if (!(key in spec)) this.note(`${kind === 'node' ? 'attr' : 'mark'}:${type.name}.${key}`);
    for (const key of Object.keys(spec)) {
      const name = `${type.name}.${key}`;
      if (!(key in given)) {
        if (REQUIRED.has(name)) return null;
        continue;
      }
      const check = checks[name] ?? checks[`*.${key}`];
      const value = check ? check(given[key]) : given[key];
      if (value === INVALID) {
        this.note(`${kind === 'node' ? 'attr' : 'mark'}:${name}`);
        if (REQUIRED.has(name)) return null;
        continue;
      }
      out[key] = value;
    }
    return out;
  }

  marks(raw: unknown): Mark[] {
    if (!Array.isArray(raw)) return [];
    const out: Mark[] = [];
    for (const m of raw) {
      if (!isObj(m) || typeof m.type !== 'string') continue;
      const type = this.schema.marks[m.type];
      if (!type) {
        this.note(`mark:${m.type}`);
        continue;
      }
      const attrs = this.attrs('mark', type, m.attrs);
      if (!attrs) {
        this.note(`mark:${m.type}`);
        continue;
      }
      try {
        const mark = type.create(attrs);
        if (!mark.isInSet(out)) out.push(mark);
      } catch {
        this.note(`mark:${m.type}`);
      }
    }
    return out;
  }

  /** JSON 노드 하나 → ProseMirror 노드 0개 이상 (모르는 노드는 벗기고 내용을 올린다) */
  node(raw: unknown, depth: number): PMNode[] {
    if (!isObj(raw) || typeof raw.type !== 'string') {
      this.note('node:invalid');
      return [];
    }
    if (raw.type === 'text') {
      if (typeof raw.text !== 'string' || raw.text === '') return [];
      return [this.schema.text(raw.text, this.marks(raw.marks))];
    }
    const type = this.schema.nodes[raw.type];
    if (!type || type === this.schema.topNodeType) {
      this.note(`node:${raw.type}`);
      return depth < MAX_DEPTH ? this.flat(raw.content, depth + 1) : [];
    }
    const attrs = this.attrs('node', type, raw.attrs);
    if (!attrs) {
      this.note(`node:${raw.type}`);
      return [];
    }
    if (depth >= MAX_DEPTH) {
      this.note('node:too-deep');
      return [];
    }
    const children = this.children(type, raw.content, depth + 1);
    const built = this.build(type, attrs, children, this.marks(raw.marks));
    if (built) return [built];
    // 고칠 수 없으면 노드를 벗기고 안의 블록을 올린다
    this.note(`structure:${type.name}`);
    return children;
  }

  flat(content: unknown, depth: number): PMNode[] {
    if (!Array.isArray(content)) return [];
    return content.flatMap((c) => this.node(c, depth));
  }

  /** 자식 목록을 부모에 맞춘다: 블록 자리의 인라인은 문단으로 묶고, 인라인 자리의 블록은 글자만 */
  children(parent: NodeType, content: unknown, depth: number): PMNode[] {
    const nodes = this.flat(content, depth);
    if (parent.inlineContent) {
      const out: PMNode[] = [];
      for (const n of nodes) {
        if (n.isInline) out.push(n.mark(n.marks.filter((m) => parent.allowsMarkType(m.type))));
        else {
          const text = n.textBetween(0, n.content.size, ' ', ' ');
          if (text) out.push(this.schema.text(text));
          this.note(`structure:${n.type.name}-in-${parent.name}`);
        }
      }
      return out;
    }
    const out: PMNode[] = [];
    let run: PMNode[] = [];
    const flush = () => {
      if (!run.length) return;
      const p = this.schema.nodes.paragraph!.createAndFill(null, run);
      if (p) out.push(p);
      this.note(`structure:inline-in-${parent.name}`);
      run = [];
    };
    for (const n of nodes) {
      if (n.isInline) run.push(n);
      else {
        flush();
        out.push(n);
      }
    }
    flush();
    return out;
  }

  build(
    type: NodeType,
    attrs: Record<string, unknown>,
    children: PMNode[],
    marks: Mark[],
  ): PMNode | null {
    try {
      const n = type.create(attrs, children, marks);
      n.check();
      return n;
    } catch {
      // 맞지 않는 자식만 빼고 다시, 그래도 안 되면 빈 자리를 채워 본다
      const fitting = children.filter(
        (c) => type.contentMatch.matchType(c.type) || allowedAnywhere(type, c),
      );
      try {
        const filled = type.createAndFill(attrs, fitting, marks);
        if (filled) {
          filled.check();
          if (fitting.length !== children.length) this.note(`structure:${type.name}`);
          return filled;
        }
      } catch {
        // 아래에서 null
      }
      return null;
    }
  }
}

function allowedAnywhere(type: NodeType, child: PMNode): boolean {
  let match = type.contentMatch;
  for (;;) {
    if (match.matchType(child.type)) return true;
    const next = match.edgeCount ? match.edge(0).next : null;
    if (!next || next === match) return false;
    match = next;
  }
}
