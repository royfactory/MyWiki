// 노드 속성 정의 도우미. parseHTML(붙여넣기)에서 읽는 값도 허용 목록으로 거른다.

/** data-* 속성 하나를 그대로 읽고 쓰는 문자열 속성 */
export function dataAttr(name: string, def: string | null = null, valid?: (v: string) => boolean) {
  return {
    default: def,
    parseHTML: (el: HTMLElement) => {
      const v = el.getAttribute(`data-${name}`);
      if (v === null) return def;
      return valid && !valid(v) ? def : v;
    },
    renderHTML: (attrs: Record<string, unknown>) => {
      const v = attrs[toCamel(name)];
      return v === null || v === undefined ? {} : { [`data-${name}`]: String(v) };
    },
  };
}

/** data-* 숫자 속성 */
export function dataNumberAttr(name: string) {
  return {
    default: null as number | null,
    parseHTML: (el: HTMLElement) => {
      const n = Number(el.getAttribute(`data-${name}`));
      return Number.isFinite(n) && n > 0 ? n : null;
    },
    renderHTML: (attrs: Record<string, unknown>) => {
      const v = attrs[toCamel(name)];
      return typeof v === 'number' ? { [`data-${name}`]: String(v) } : {};
    },
  };
}

const toCamel = (s: string) => s.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);
