import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// WS-01 정적 검사 도구: 소스에서 drizzle `sql\`…\`` 태그 템플릿을 꺼내 테넌트 테이블 참조를 찾는다.

export interface SqlFragment {
  file: string;
  line: number;
  /** ${…} 자리를 `$$`로 바꾼 정적 SQL 텍스트 */
  text: string;
  /** 바로 위 줄들의 주석(허용 사유를 찾는다) */
  comment: string;
}

/** 태그 템플릿 `sql\`` 의 본문을 꺼낸다. 중첩된 ${ … `…` … }는 건너뛴다 */
export function extractSql(src: string, file = ''): SqlFragment[] {
  const out: SqlFragment[] = [];
  const re = /\bsql(?:\.raw)?`/g;
  let m: RegExpExecArray | null;
  let prevEnd = 0;
  while ((m = re.exec(src))) {
    let i = m.index + m[0].length;
    let text = '';
    const start = i;
    for (;;) {
      if (i >= src.length) break;
      const ch = src[i]!;
      if (ch === '\\') {
        text += src.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (ch === '`') {
        i++;
        break;
      }
      if (ch === '$' && src[i + 1] === '{') {
        i = skipExpr(src, i + 2);
        text += '$$';
        continue;
      }
      text += ch;
      i++;
    }
    const line = src.slice(0, start).split('\n').length;
    // 허용 사유 주석(`// tenant-scope: <사유>`)은 바로 앞 sql 조각 뒤 ~ 이 태그 사이(최대 12줄)에서만 찾는다
    // (주석 하나가 그 다음 조각 하나에만 적용된다)
    const before = src.slice(prevEnd, m.index).split('\n');
    const comment =
      before
        .slice(Math.max(0, before.length - 12))
        .join('\n')
        .match(/\/\/.*|\/\*[\s\S]*?\*\//g)
        ?.join('\n') ?? '';
    out.push({ file, line, text, comment });
    re.lastIndex = i;
    prevEnd = i;
  }
  return out;
}

/** ${ 다음부터 짝이 맞는 } 다음 위치 (문자열·템플릿 리터럴 안의 괄호는 센다에서 뺀다) */
function skipExpr(src: string, i: number): number {
  let depth = 1;
  while (i < src.length && depth > 0) {
    const ch = src[i]!;
    if (ch === "'" || ch === '"') {
      i = skipQuoted(src, i, ch);
      continue;
    }
    if (ch === '`') {
      i = skipTemplate(src, i + 1);
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    i++;
  }
  return i;
}
function skipQuoted(src: string, i: number, q: string): number {
  i++;
  while (i < src.length && src[i] !== q) i += src[i] === '\\' ? 2 : 1;
  return i + 1;
}
function skipTemplate(src: string, i: number): number {
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') return i + 1;
    if (ch === '$' && src[i + 1] === '{') {
      i = skipExpr(src, i + 2);
      continue;
    }
    i++;
  }
  return i;
}

export function listFiles(dir: string, pred: (p: string) => boolean): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p, pred));
    else if (pred(p)) out.push(p);
  }
  return out;
}

/** 조각이 읽거나 바꾸는 테넌트 테이블 (FROM / JOIN / UPDATE / DELETE FROM) */
export function tenantRefs(text: string, tenant: ReadonlySet<string>): string[] {
  const sqlText = text.replace(/--[^\n]*/g, ' ');
  const refs = new Set<string>();
  const re = /\b(?:FROM|JOIN|UPDATE)\s+(?:ONLY\s+)?"?([a-z_][a-z0-9_]*)"?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sqlText))) {
    const t = m[1]!.toLowerCase();
    if (tenant.has(t)) refs.add(t);
  }
  return [...refs];
}

/** workspace_id가 조건으로 쓰였는가 (SELECT 목록에 열 이름만 있는 것은 아니다): `workspace_id =`, `= x.workspace_id` */
export const hasWorkspaceScope = (text: string) =>
  /\bworkspace_id\s*(?:=|IN\b)/i.test(text) || /=\s*(?:[a-z_]+\.)?workspace_id\b/i.test(text);

export function scan(
  root: string,
  files: string[],
  tenant: ReadonlySet<string>,
): Array<SqlFragment & { tables: string[] }> {
  const out: Array<SqlFragment & { tables: string[] }> = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const frag of extractSql(src, relative(root, f))) {
      const tables = tenantRefs(frag.text, tenant);
      if (tables.length && !hasWorkspaceScope(frag.text)) out.push({ ...frag, tables });
    }
  }
  return out;
}
