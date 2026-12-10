import {
  cellSchemaFor,
  type CellValue,
  type DateValue,
  type DbPropertyType,
  type PropertyConfig,
  PROVISIONAL,
} from '@libro/shared';
import { DomainError } from '../../common/errors/domain-error.js';

// DB-02·07 셀 값 ↔ db_values 열 (05 §3.8). 필터·정렬은 타입별 열만 쓴다.

export type PropertyRow = {
  id: string;
  database_id: string;
  name: string;
  type: DbPropertyType;
  config: PropertyConfig;
  sort_key: string;
  deleted_at: Date | string | null;
  converting: boolean;
};

export type EncodedValue = {
  value: CellValue;
  v_text: string | null;
  v_num: number | null;
  v_date: string | null;
  v_date_end: string | null;
  v_bool: boolean | null;
  v_ids: string[] | null;
};

/** 날짜 값의 시작·끝 → timestamptz 문자열 (날짜만이면 KST 자정, D-DB 잠정) */
export function dateToTs(v: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00${PROVISIONAL.dbDateOnlyOffset}` : v;
}

const optionsOf = (c: PropertyConfig) => c.options ?? [];
const optionName = (c: PropertyConfig, id: string) => optionsOf(c).find((o) => o.id === id)?.name;

/**
 * 값 검증 + 열 채우기. null·빈 값은 null(행 삭제). 없는 옵션 ID는 400
 */
export function encodeValue(
  p: Pick<PropertyRow, 'type' | 'config' | 'name'>,
  raw: unknown,
): EncodedValue | null {
  const parsed = cellSchemaFor(p.type).safeParse(raw);
  if (!parsed.success)
    throw new DomainError('VALIDATION_FAILED', `'${p.name}' 값이 올바르지 않습니다`);
  const v = parsed.data;
  if (v === null || v === '' || (Array.isArray(v) && v.length === 0)) return null;
  const base: EncodedValue = {
    value: v,
    v_text: null,
    v_num: null,
    v_date: null,
    v_date_end: null,
    v_bool: null,
    v_ids: null,
  };
  switch (p.type) {
    case 'text':
    case 'url':
    case 'title':
      return { ...base, v_text: v as string };
    case 'number':
      return { ...base, v_num: v as number };
    case 'checkbox':
      return v === false ? null : { ...base, v_bool: true };
    case 'select':
    case 'status': {
      const name = optionName(p.config, v as string);
      if (name === undefined)
        throw new DomainError('VALIDATION_FAILED', `'${p.name}'에 없는 옵션입니다`);
      return { ...base, v_text: name, v_ids: [v as string] };
    }
    case 'multi_select': {
      const ids = [...new Set(v as string[])];
      const names = ids.map((id) => optionName(p.config, id));
      if (names.some((n) => n === undefined))
        throw new DomainError('VALIDATION_FAILED', `'${p.name}'에 없는 옵션입니다`);
      return { ...base, value: ids, v_text: names.join(', '), v_ids: ids };
    }
    case 'person': {
      const ids = [...new Set((v as string[]).map((x) => x.toLowerCase()))];
      return { ...base, value: ids, v_ids: ids };
    }
    case 'date': {
      const d = v as DateValue;
      return { ...base, v_date: dateToTs(d.start), v_date_end: d.end ? dateToTs(d.end) : null };
    }
    default:
      throw new DomainError('VALIDATION_FAILED', `'${p.name}'은(는) 직접 바꿀 수 없습니다`);
  }
}

/**
 * DB-02 타입 변환: 옛 값을 새 타입 값으로. 변환할 수 없으면 null(비움).
 * names: 사람 이름 → ID (텍스트 → 사람)
 */
export function convertValue(
  from: Pick<PropertyRow, 'type' | 'config'>,
  to: Pick<PropertyRow, 'type' | 'config'>,
  value: CellValue,
  ctx: { textOf?: (v: CellValue) => string } = {},
): CellValue {
  if (value === null) return null;
  const text = ctx.textOf ? ctx.textOf(value) : textOfValue(from, value);
  switch (to.type) {
    case 'text':
      return text || null;
    case 'url':
      return /^(https?:\/\/|mailto:)[^\s]+$/i.test(text.trim()) ? text.trim() : null;
    case 'number': {
      if (typeof value === 'number') return value;
      if (typeof value === 'boolean') return value ? 1 : 0;
      const n = Number(text.replace(/[,\s₩%]/g, ''));
      return text.trim() !== '' && Number.isFinite(n) ? n : null;
    }
    case 'checkbox':
      if (typeof value === 'boolean') return value;
      return /^(true|yes|y|1|on|예|o|✓|v)$/i.test(text.trim())
        ? true
        : /^(false|no|n|0|off|아니오|x)$/i.test(text.trim())
          ? false
          : null;
    case 'select':
    case 'status': {
      const names = text
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const opt = (to.config.options ?? []).find((o) => o.name === names[0]);
      return opt ? opt.id : null;
    }
    case 'multi_select': {
      const names = text
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const ids = names
        .map((n) => (to.config.options ?? []).find((o) => o.name === n)?.id)
        .filter((x): x is string => !!x);
      return ids.length ? ids : null;
    }
    case 'person':
      return Array.isArray(value) && from.type === 'person' ? value : null;
    case 'date': {
      if (typeof value === 'object' && !Array.isArray(value)) return value;
      const m = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/.exec(text.trim());
      if (!m) return null;
      const d = `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`;
      return Number.isNaN(Date.parse(d)) ? null : { start: d };
    }
    default:
      return null;
  }
}

/** 값의 글자 표현 (CSV·검색·변환) */
export function textOfValue(
  p: Pick<PropertyRow, 'type' | 'config'>,
  v: CellValue | undefined,
  userName?: (id: string) => string,
): string {
  if (v === null || v === undefined) return '';
  switch (p.type) {
    case 'select':
    case 'status':
      return optionName(p.config, v as string) ?? '';
    case 'multi_select':
      return (v as string[])
        .map((id) => optionName(p.config, id) ?? '')
        .filter(Boolean)
        .join(', ');
    case 'person':
    case 'created_by':
    case 'updated_by':
      return (Array.isArray(v) ? v : [v as string])
        .map((id) => (userName ? userName(id) : id))
        .join(', ');
    case 'date': {
      const d = v as DateValue | string;
      if (typeof d === 'string') return d;
      return d.end ? `${d.start} → ${d.end}` : d.start;
    }
    case 'checkbox':
      return v ? 'true' : 'false';
    default:
      return String(v);
  }
}
