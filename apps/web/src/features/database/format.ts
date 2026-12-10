import {
  READONLY_PROPERTY_TYPES,
  type CellValue,
  type DateValue,
  type DbPropertyDto,
  type DbPropertyType,
  type RowDto,
  type SelectOption,
  type StatusOption,
  type TAG_COLORS,
} from '@libro/shared';
import {
  AlignLeft,
  Calendar,
  CircleChevronDown,
  CircleDot,
  Clock,
  Hash,
  History,
  Link,
  List,
  SquareCheck,
  Type,
  User,
  UserPen,
  UserPlus,
  type LucideIcon,
} from 'lucide-react';
import { LOCALE, t, type MessageKey } from '../../i18n';
import { fmtDateTime, userTimeZone, zonedDayStartIso } from '../../lib/format';

// DB 값 표시 규격 (06 §5.6 "속성 값 표시")와 타입 도우미

export type TagColor = (typeof TAG_COLORS)[number];

export const TYPE_ICON: Record<DbPropertyType, LucideIcon> = {
  title: Type,
  text: AlignLeft,
  number: Hash,
  select: CircleChevronDown,
  multi_select: List,
  status: CircleDot,
  date: Calendar,
  person: User,
  checkbox: SquareCheck,
  url: Link,
  created_time: Clock,
  created_by: UserPlus,
  updated_time: History,
  updated_by: UserPen,
};

export const typeLabel = (type: DbPropertyType) => t(`db.type.${type}` as MessageKey);
export const colorLabel = (c: TagColor) => t(`db.color.${c}` as MessageKey);

/** 06 §2.5 태그: 배경 + 같은 계열 글자 (Tailwind는 글자 그대로의 클래스만 만든다 → 표로 둔다) */
export const TAG_CLASS: Record<TagColor, string> = {
  gray: 'bg-block-gray-bg text-block-gray',
  brown: 'bg-block-brown-bg text-block-brown',
  orange: 'bg-block-orange-bg text-block-orange',
  yellow: 'bg-block-yellow-bg text-block-yellow',
  green: 'bg-block-green-bg text-block-green',
  blue: 'bg-block-blue-bg text-block-blue',
  purple: 'bg-block-purple-bg text-block-purple',
  pink: 'bg-block-pink-bg text-block-pink',
  red: 'bg-block-red-bg text-block-red',
};
/** 다른 사람이 편집 중인 셀 테두리 (06 §2.4 collab-1~8) */
export const COLLAB_OUTLINE = [
  'outline-collab-1',
  'outline-collab-2',
  'outline-collab-3',
  'outline-collab-4',
  'outline-collab-5',
  'outline-collab-6',
  'outline-collab-7',
  'outline-collab-8',
];
export const COLLAB_BG = [
  'bg-collab-1',
  'bg-collab-2',
  'bg-collab-3',
  'bg-collab-4',
  'bg-collab-5',
  'bg-collab-6',
  'bg-collab-7',
  'bg-collab-8',
];

export const isReadonlyType = (type: DbPropertyType) =>
  (READONLY_PROPERTY_TYPES as readonly string[]).includes(type);

/** 편집할 수 있는 속성인가 (권한·변환 중·읽기 전용 타입) */
export const canEditProp = (p: DbPropertyDto, canEdit: boolean) =>
  canEdit && !p.converting && !isReadonlyType(p.type);

export const options = (p: DbPropertyDto): (SelectOption | StatusOption)[] =>
  p.config.options ?? [];
export const optionById = (p: DbPropertyDto, id: string) => options(p).find((o) => o.id === id);

/** 셀 값 (제목은 행 제목, 생성·수정은 행 메타) */
export function cellValue(row: RowDto, p: DbPropertyDto): CellValue {
  switch (p.type) {
    case 'title':
      return row.title;
    case 'created_time':
      return row.values[p.id] ?? row.createdAt;
    case 'updated_time':
      return row.values[p.id] ?? row.updatedAt;
    case 'created_by':
      return row.values[p.id] ?? (row.createdBy ? [row.createdBy] : null);
    case 'updated_by':
      return row.values[p.id] ?? (row.updatedBy ? [row.updatedBy] : null);
    default:
      return row.values[p.id] ?? null;
  }
}

export const isEmptyValue = (v: CellValue | undefined) =>
  v === null || v === undefined || v === '' || v === false || (Array.isArray(v) && v.length === 0);

export const asIds = (v: CellValue | undefined): string[] =>
  Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : [];

export const isDateValue = (v: unknown): v is DateValue =>
  !!v && typeof v === 'object' && !Array.isArray(v) && 'start' in v;

/** YYYY-MM-DD는 그 날 0시(현지), ISO 시각은 그대로 */
export function parseDate(s: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(s);
}

// 날짜만(YYYY-MM-DD)은 달력 날짜라 시간대와 무관하게 그 날로, 시각(ISO)은 사용자 프로필 시간대로 (lib/format)
const dateOnlyFmt = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeZone: 'UTC' });

/** 06 §5.6 날짜: `YYYY. M. D.`(ko) / `MMM D, YYYY`(en). 시각이 있으면 사용자 시간대 시:분 */
export function formatDate(s: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m)
    return dateOnlyFmt.format(new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))));
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : fmtDateTime(d);
}
export function formatDateValue(v: CellValue): string {
  if (typeof v === 'string') return formatDate(v);
  if (!isDateValue(v)) return '';
  return v.end ? `${formatDate(v.start)} → ${formatDate(v.end)}` : formatDate(v.start);
}

/** 사용자 시간대의 벽시계 값 (YYYY-MM-DD, HH:mm) */
function zonedParts(d: Date): { day: string; time: string } {
  const tz = userTimeZone();
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...(tz ? { timeZone: tz } : {}),
  }).formatToParts(d);
  const n = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return { day: `${n('year')}-${n('month')}-${n('day')}`, time: `${n('hour')}:${n('minute')}` };
}

/** 오늘 (사용자 시간대 기준 YYYY-MM-DD) */
export function todayIso(now = new Date()): string {
  return zonedParts(now).day;
}

/** ISO 시각 → datetime-local 입력값 (사용자 시간대 벽시계) */
export function isoToZonedInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const z = zonedParts(d);
  return `${z.day}T${z.time}`;
}

/** datetime-local 입력값(사용자 시간대 벽시계) → ISO */
export function zonedInputToIso(local: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return null;
  const start = new Date(zonedDayStartIso(m[1]!)).getTime();
  return new Date(start + (Number(m[2]) * 60 + Number(m[3])) * 60_000).toISOString();
}

const intFmt = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
const decFmt = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 4 });
const krwFmt = new Intl.NumberFormat(LOCALE, { style: 'currency', currency: 'KRW' });

/** 숫자 형식 (정수·소수·퍼센트(값 그대로 + %)·원화) */
export function formatNumber(n: number, format?: string): string {
  switch (format) {
    case 'integer':
      return intFmt.format(n);
    case 'percent':
      return `${decFmt.format(n)}%`;
    case 'krw':
      return krwFmt.format(n);
    default:
      return decFmt.format(n);
  }
}

/** 값 → 글자 (검색·CSV·스크린리더 라벨·필터 칩) */
export function valueText(
  p: DbPropertyDto,
  v: CellValue,
  users: Record<string, { name: string }> = {},
): string {
  if (isEmptyValue(v)) return '';
  switch (p.type) {
    case 'number':
      return typeof v === 'number' ? formatNumber(v, p.config.format) : '';
    case 'select':
    case 'status':
    case 'multi_select':
      return asIds(v)
        .map((id) => optionById(p, id)?.name ?? '')
        .filter(Boolean)
        .join(', ');
    case 'person':
    case 'created_by':
    case 'updated_by':
      return asIds(v)
        .map((id) => users[id]?.name ?? t('db.unknownUser'))
        .join(', ');
    case 'date':
    case 'created_time':
    case 'updated_time':
      return formatDateValue(v);
    case 'checkbox':
      return v === true ? t('db.checked') : '';
    default:
      return typeof v === 'string' ? v : String(v);
  }
}

/** 보드·그룹으로 나눌 수 있는 속성 (서버 compileView와 같다) */
export const BOARD_GROUP_TYPES: DbPropertyType[] = ['select', 'status', 'person'];
export const TABLE_GROUP_TYPES: DbPropertyType[] = [
  'select',
  'status',
  'person',
  'multi_select',
  'checkbox',
  'created_by',
  'updated_by',
];

/** 그룹 키 → 셀 값 (보드 이동·그룹 안 새 행) */
export function groupKeyToValue(p: DbPropertyDto, key: string | null): CellValue {
  if (key === null) return null;
  if (p.type === 'select' || p.type === 'status') return key;
  if (p.type === 'checkbox') return key === 'true';
  return [key];
}

/** 새 옵션 ID (서버 정규식 [\w-]{1,40}) */
export const newOptionId = () => `o${Math.random().toString(36).slice(2, 10)}`;
export const TAG_COLOR_LIST: TagColor[] = [
  'gray',
  'brown',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
  'red',
];
export const nextColor = (i: number): TagColor => TAG_COLOR_LIST[(i + 1) % TAG_COLOR_LIST.length]!;
