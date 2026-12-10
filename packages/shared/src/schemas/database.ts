import { z } from 'zod';
import { IsoDateTime } from './common.js';
import { PageIcon, PageLocationFields, PageTitle, TreeItem } from './page.js';
import { UserRef } from './user.js';
import { PROVISIONAL } from '../defaults/provisional.js';

// M4 데이터베이스 (DB-01~08, TPL-03, 04 §8.7, 05 §3.8·§4.7).
// DB = pages(kind=database) + 속성 + 보기, 행 = pages(kind=row, parent = DB 페이지) + db_values.
// 권한은 DB 페이지 기준(행도 같다, 03 §20 규칙 7). 읽기 page.read, 쓰기(행·셀·속성·보기) db.edit.

/** DB-01 상한 */
export const DB_LIMITS = {
  rowsMax: 100_000,
  propertiesMax: 100,
  viewsMax: 50,
  optionsMax: 200,
  sortsMax: 5,
  filterConditionsMax: 30,
  /** 보기 조회 한 번에 */
  queryPageMax: 100,
  /** 일괄 삭제·변경 한 번에 */
  bulkMax: 1_000,
  /** 이보다 많으면 CSV 가져오기는 worker 작업 (DB-08, D-DB02) */
  csvSyncRowsMax: PROVISIONAL.csv.syncRowsMax,
  /** D-DB02 */
  csvMaxBytes: PROVISIONAL.csv.maxBytes,
  /** 속성 삭제 후 복원 가능 기간 (DB-02) */
  deletedPropertyDays: 30,
  textMax: 10_000,
  /** 새 DB의 빈 행 수 (DB-01) */
  initialRows: 3,
  /** 행 템플릿 수 (DB마다) */
  rowTemplatesMax: 50,
} as const;

/** 06 §2.5 태그 색 (이름만 저장) */
export const TAG_COLORS = [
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
export const TagColor = z.enum(TAG_COLORS);

export const DB_PROPERTY_TYPES = [
  'title',
  'text',
  'number',
  'select',
  'multi_select',
  'status',
  'date',
  'person',
  'checkbox',
  'url',
  'created_time',
  'created_by',
  'updated_time',
  'updated_by',
] as const;
export const DbPropertyType = z.enum(DB_PROPERTY_TYPES);
export type DbPropertyType = z.infer<typeof DbPropertyType>;
/** 값을 db_values에 두지 않고 pages에서 읽는 타입 (제목 포함) */
export const COMPUTED_PROPERTY_TYPES = [
  'title',
  'created_time',
  'created_by',
  'updated_time',
  'updated_by',
] as const;
/** 사용자가 값을 못 바꾸는 타입 */
export const READONLY_PROPERTY_TYPES = [
  'created_time',
  'created_by',
  'updated_time',
  'updated_by',
] as const;

// ── 속성 설정 ────────────────────────────────────────────

export const SelectOption = z.object({
  id: z.string().regex(/^[\w-]{1,40}$/),
  name: z.string().trim().min(1).max(100),
  color: TagColor,
});
export type SelectOption = z.infer<typeof SelectOption>;
export const StatusGroup = z.enum(['todo', 'in_progress', 'done']);
export const StatusOption = SelectOption.extend({ group: StatusGroup });
export type StatusOption = z.infer<typeof StatusOption>;

export const NumberFormat = z.enum(['integer', 'decimal', 'percent', 'krw']);
/**
 * 타입별 설정. 모르는 키는 버린다. number.format, select/multi_select.options, status.options(group 포함),
 * date.includeTime·withEnd
 */
export const PropertyConfig = z.object({
  format: NumberFormat.optional(),
  options: z
    .array(z.union([StatusOption, SelectOption]))
    .max(DB_LIMITS.optionsMax)
    .optional(),
  includeTime: z.boolean().optional(),
  withEnd: z.boolean().optional(),
});
export type PropertyConfig = z.infer<typeof PropertyConfig>;

/** 상태 속성의 기본 옵션 (새로 만들 때) */
export const DEFAULT_STATUS_OPTIONS: ReadonlyArray<{
  name: string;
  color: (typeof TAG_COLORS)[number];
  group: 'todo' | 'in_progress' | 'done';
}> = [
  { name: '시작 전', color: 'gray', group: 'todo' },
  { name: '진행 중', color: 'blue', group: 'in_progress' },
  { name: '완료', color: 'green', group: 'done' },
];

// ── 셀 값 ───────────────────────────────────────────────

/** 날짜: YYYY-MM-DD 또는 ISO 시각(includeTime). end는 withEnd일 때 */
export const DateValue = z.object({
  start: z.union([z.iso.date(), z.iso.datetime({ offset: true })]),
  end: z
    .union([z.iso.date(), z.iso.datetime({ offset: true })])
    .nullable()
    .optional(),
});
export type DateValue = z.infer<typeof DateValue>;

/**
 * 셀 값 (null = 비움). 타입별 모양:
 * title·text·url = string, number = number, select·status = 옵션 id, multi_select = 옵션 id[], person = 사용자 id[],
 * date = DateValue, checkbox = boolean. created_*·updated_*는 읽기 전용(행 메타에서 온다)
 */
export const CellValue = z.union([
  z.string().max(DB_LIMITS.textMax),
  z.number(),
  z.boolean(),
  z.array(z.string().max(100)).max(100),
  DateValue,
  z.null(),
]);
export type CellValue = z.infer<typeof CellValue>;

/** 타입별 셀 검증 (서버가 쓰기 전에, 웹이 입력 전에 같이 쓴다) */
export function cellSchemaFor(type: DbPropertyType): z.ZodType<CellValue> {
  switch (type) {
    case 'title':
      return PageTitle.nullable() as z.ZodType<CellValue>;
    case 'text':
      return z.string().max(DB_LIMITS.textMax).nullable();
    case 'url':
      return z
        .string()
        .trim()
        .max(2048)
        .refine(
          (v) => v === '' || /^(https?:\/\/|mailto:)[^\s]+$/i.test(v),
          'http·https·mailto 주소만',
        )
        .nullable();
    case 'number':
      return z.number().finite().nullable();
    case 'select':
    case 'status':
      return z.string().min(1).max(40).nullable();
    case 'multi_select':
      return z.array(z.string().min(1).max(40)).max(100).nullable();
    case 'person':
      return z.array(z.uuid()).max(100).nullable();
    case 'date':
      return DateValue.nullable();
    case 'checkbox':
      return z.boolean().nullable();
    default:
      return z.never() as unknown as z.ZodType<CellValue>;
  }
}

// ── 보기 설정 ────────────────────────────────────────────

/** 필터 연산자 (타입별 허용은 FILTER_OPERATORS) */
export const FilterOperator = z.enum([
  'equals',
  'not_equals',
  'contains',
  'not_contains',
  'starts_with',
  'ends_with',
  'is_empty',
  'is_not_empty',
  'gt',
  'gte',
  'lt',
  'lte',
  'before',
  'after',
  'on_or_before',
  'on_or_after',
  'this_week',
  'past_week',
  'next_week',
  'is_me',
  'is_not_me',
]);
export type FilterOperator = z.infer<typeof FilterOperator>;

const TEXT_OPS = [
  'equals',
  'not_equals',
  'contains',
  'not_contains',
  'starts_with',
  'ends_with',
  'is_empty',
  'is_not_empty',
] as const;
const DATE_OPS = [
  'equals',
  'before',
  'after',
  'on_or_before',
  'on_or_after',
  'this_week',
  'past_week',
  'next_week',
  'is_empty',
  'is_not_empty',
] as const;
const PEOPLE_OPS = [
  'contains',
  'not_contains',
  'is_me',
  'is_not_me',
  'is_empty',
  'is_not_empty',
] as const;
/** DB-05 속성 타입별 필터 조건 */
export const FILTER_OPERATORS: Record<DbPropertyType, readonly FilterOperator[]> = {
  title: TEXT_OPS,
  text: TEXT_OPS,
  url: TEXT_OPS,
  number: ['equals', 'not_equals', 'gt', 'gte', 'lt', 'lte', 'is_empty', 'is_not_empty'],
  select: ['equals', 'not_equals', 'is_empty', 'is_not_empty'],
  status: ['equals', 'not_equals', 'is_empty', 'is_not_empty'],
  multi_select: ['contains', 'not_contains', 'is_empty', 'is_not_empty'],
  person: PEOPLE_OPS,
  date: DATE_OPS,
  checkbox: ['equals'],
  created_time: DATE_OPS,
  updated_time: DATE_OPS,
  created_by: PEOPLE_OPS,
  updated_by: PEOPLE_OPS,
};

/**
 * 조건 하나. value: 텍스트 string, 숫자 number, 선택·상태 옵션 id, 다중 선택·사람 id 하나,
 * 날짜 YYYY-MM-DD(사용자 시간대 기준 날짜), 체크박스 boolean. is_empty·this_week 등은 value 없음
 */
export const FilterCondition = z.object({
  propertyId: z.uuid(),
  operator: FilterOperator,
  value: z
    .union([z.string().max(500), z.number(), z.boolean()])
    .nullable()
    .optional(),
});
export type FilterCondition = z.infer<typeof FilterCondition>;
/** 1단계 그룹: 최상위 AND/OR 안에 조건 또는 (AND/OR 조건 묶음) */
export const FilterSubGroup = z.object({
  op: z.enum(['and', 'or']),
  conditions: z.array(FilterCondition).max(DB_LIMITS.filterConditionsMax),
});
export const ViewFilter = z.object({
  op: z.enum(['and', 'or']),
  conditions: z
    .array(z.union([FilterCondition, FilterSubGroup]))
    .max(DB_LIMITS.filterConditionsMax),
});
export type ViewFilter = z.infer<typeof ViewFilter>;
export const ViewSort = z.object({ propertyId: z.uuid(), dir: z.enum(['asc', 'desc']) });
export type ViewSort = z.infer<typeof ViewSort>;
export const CalcKind = z.enum(['count', 'empty', 'not_empty', 'sum', 'avg', 'min', 'max']);
export type CalcKind = z.infer<typeof CalcKind>;

/** 보기 설정 (모두 선택). 빠진 값은 기본값 */
export const ViewConfig = z.object({
  filter: ViewFilter.nullable().optional(),
  sorts: z.array(ViewSort).max(DB_LIMITS.sortsMax).optional(),
  /** 표 보기 그룹화 (그룹 헤더) */
  groupBy: z.uuid().nullable().optional(),
  /** 보이는 속성과 순서 (없으면 전부, 정렬 키 순) */
  visibleProps: z.array(z.uuid()).max(DB_LIMITS.propertiesMax).optional(),
  propWidths: z.record(z.string(), z.number().int().min(40).max(2000)).optional(),
  /** 첫 열 고정 (DB-03) */
  freezeFirst: z.boolean().optional(),
  /** 하단 계산 행 (DB-03) */
  calcs: z.record(z.string(), CalcKind).optional(),
  /** 보드: 열을 나눌 속성(select·status·person) */
  boardGroupProp: z.uuid().nullable().optional(),
  /** 숨긴·접은 그룹 키 (보드·표 그룹) */
  hiddenGroups: z.array(z.string().max(100)).max(500).optional(),
  collapsedGroups: z.array(z.string().max(100)).max(500).optional(),
  /** 보드 카드에 보일 속성 */
  cardProps: z.array(z.uuid()).max(DB_LIMITS.propertiesMax).optional(),
});
export type ViewConfig = z.infer<typeof ViewConfig>;

// ── DTO ─────────────────────────────────────────────────

export const DbPropertyDto = z.object({
  id: z.uuid(),
  name: z.string(),
  type: DbPropertyType,
  config: PropertyConfig,
  sortKey: z.string(),
  /** 타입 변환 작업 중 (DB-02, 이 동안 읽기 전용) */
  converting: z.boolean(),
});
export type DbPropertyDto = z.infer<typeof DbPropertyDto>;
export const DeletedPropertyDto = DbPropertyDto.extend({
  deletedAt: IsoDateTime,
  restorableUntil: IsoDateTime,
});
export type DeletedPropertyDto = z.infer<typeof DeletedPropertyDto>;

export const DbViewDto = z.object({
  id: z.uuid(),
  name: z.string(),
  type: z.enum(['table', 'board']),
  config: ViewConfig,
  sortKey: z.string(),
});
export type DbViewDto = z.infer<typeof DbViewDto>;

export const RowTemplateDto = z.object({
  id: z.uuid(),
  name: z.string(),
  contentJson: z.looseObject({ type: z.literal('doc') }),
  /** propertyId → 값. 사람은 '$me', 날짜는 '$today'도 쓸 수 있다 */
  defaultValues: z.record(z.string(), z.union([CellValue, z.literal('$me'), z.literal('$today')])),
  isDefault: z.boolean(),
  sortKey: z.string(),
});
export type RowTemplateDto = z.infer<typeof RowTemplateDto>;

/** GET /databases/:id (page.read) */
export const DatabaseDto = z.object({
  id: z.uuid(),
  title: z.string(),
  icon: PageIcon.nullable(),
  isInline: z.boolean(),
  /** 인라인 DB가 있는 페이지 (권한을 그 페이지에서 상속) */
  hostPageId: z.uuid().nullable(),
  properties: z.array(DbPropertyDto),
  views: z.array(DbViewDto),
  rowCount: z.number().int().nonnegative(),
  /** db.edit (행·셀·속성·보기 쓰기). false면 보기 설정은 overrides로만 임시 적용 */
  canEdit: z.boolean(),
});
export type DatabaseDto = z.infer<typeof DatabaseDto>;

export const RowDto = z.object({
  id: z.uuid(),
  title: z.string(),
  icon: PageIcon.nullable(),
  /** propertyId → 값 (비어 있으면 없음). created_*·updated_*도 여기 */
  values: z.record(z.string(), CellValue),
  createdAt: IsoDateTime,
  createdBy: z.uuid().nullable(),
  updatedAt: IsoDateTime,
  updatedBy: z.uuid().nullable(),
  /** 보드·그룹 보기에서 이 행의 그룹 키 */
  groupKey: z.string().nullable().optional(),
});
export type RowDto = z.infer<typeof RowDto>;

// ── 요청 · 응답 ──────────────────────────────────────────

/**
 * POST /databases — 전체 페이지 DB(위치 parentId|teamspaceId|private) 또는 인라인 DB(inlineIn = 블록이 있는 페이지, page.edit).
 * 새 DB = 제목 속성 "이름" + 표 보기 + 빈 행 3개 (DB-01)
 */
export const CreateDatabaseBody = PageLocationFields.extend({
  title: PageTitle.optional(),
  inlineIn: z.uuid().optional(),
  view: z.enum(['table', 'board']).default('table'),
}).refine(
  (v) =>
    [v.parentId, v.teamspaceId, v.private, v.inlineIn].filter((x) => x !== undefined).length === 1,
  'parentId, teamspaceId, private, inlineIn 중 하나만',
);
export type CreateDatabaseBody = z.input<typeof CreateDatabaseBody>;
export const CreateDatabaseResponse = z.object({
  database: DatabaseDto,
  /** 인라인 DB는 트리에 안 나오므로 null */
  treeItem: TreeItem.nullable(),
  seq: z.number().int(),
});
export type CreateDatabaseResponse = z.infer<typeof CreateDatabaseResponse>;

/** POST /databases/:id/properties (db.edit) */
export const CreatePropertyBody = z.object({
  name: z.string().trim().min(1).max(100),
  type: DbPropertyType.exclude(['title']),
  config: PropertyConfig.optional(),
  afterPropertyId: z.uuid().nullable().optional(),
});
export type CreatePropertyBody = z.infer<typeof CreatePropertyBody>;
/** PATCH /databases/:id/properties/:pid — 이름·설정(선택 옵션 추가·변경·삭제·순서 = options 배열 통째)·순서 */
export const UpdatePropertyBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    config: PropertyConfig,
    afterPropertyId: z.uuid().nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, '바꿀 값이 없습니다');
export type UpdatePropertyBody = z.infer<typeof UpdatePropertyBody>;
export const PropertyMutationResponse = z.object({
  property: DbPropertyDto,
  seq: z.number().int(),
});
export type PropertyMutationResponse = z.infer<typeof PropertyMutationResponse>;

/** GET /databases/:id/properties/:pid/convert-preview?type= — 바꾸면 비워질 행 수 */
export const ConvertPreviewQuery = z.object({ type: DbPropertyType.exclude(['title']) });
export const ConvertPreviewResponse = z.object({
  total: z.number().int(),
  kept: z.number().int(),
  cleared: z.number().int(),
});
export type ConvertPreviewResponse = z.infer<typeof ConvertPreviewResponse>;
/** POST /databases/:id/properties/:pid/convert {type, config?} → 202 {jobId}. 끝나면 db.schema_changed */
export const ConvertPropertyBody = z.object({
  type: DbPropertyType.exclude(['title']),
  config: PropertyConfig.optional(),
});
export type ConvertPropertyBody = z.infer<typeof ConvertPropertyBody>;
export const JobAccepted = z.object({ jobId: z.uuid() });
export type JobAccepted = z.infer<typeof JobAccepted>;

/** GET /databases/:id/properties/deleted — 30일 안 삭제된 속성 (db.edit) */
export const DeletedPropertiesResponse = z.object({ items: z.array(DeletedPropertyDto) });

/** POST /databases/:id/views · PATCH /databases/:id/views/:vid · PUT /databases/:id/views/order */
export const CreateViewBody = z.object({
  name: z.string().trim().min(1).max(100),
  type: z.enum(['table', 'board']),
  config: ViewConfig.optional(),
  /** 복제할 보기 */
  duplicateOf: z.uuid().optional(),
});
export type CreateViewBody = z.infer<typeof CreateViewBody>;
export const UpdateViewBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    type: z.enum(['table', 'board']),
    config: ViewConfig,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, '바꿀 값이 없습니다');
export type UpdateViewBody = z.infer<typeof UpdateViewBody>;
export const ViewOrderBody = z.object({
  viewIds: z.array(z.uuid()).min(1).max(DB_LIMITS.viewsMax),
});
export const ViewMutationResponse = z.object({ view: DbViewDto, seq: z.number().int() });
export type ViewMutationResponse = z.infer<typeof ViewMutationResponse>;

/**
 * POST /databases/:id/query (page.read). 보기 설정을 화이트리스트 SQL로 컴파일. overrides는 이번 조회에만 적용
 * (편집 미만 권한자의 임시 필터·정렬, 저장 안 함). groupKey를 주면 그 그룹(보드 열)만
 */
export const QueryDatabaseBody = z.object({
  viewId: z.uuid(),
  cursor: z.string().max(500).optional(),
  limit: z.number().int().min(1).max(DB_LIMITS.queryPageMax).default(DB_LIMITS.queryPageMax),
  overrides: ViewConfig.optional(),
  groupKey: z.string().max(100).nullable().optional(),
  /** 첫 쪽에서만: 계산 행·그룹별 개수 */
  withSummary: z.boolean().default(true),
});
export type QueryDatabaseBody = z.input<typeof QueryDatabaseBody>;
export const GroupCount = z.object({ key: z.string().nullable(), count: z.number().int() });
export const QueryDatabaseResponse = z.object({
  rows: z.array(RowDto),
  nextCursor: z.string().nullable(),
  /** 필터 뒤 전체 행 수 */
  total: z.number().int(),
  /** 그룹 보기(boardGroupProp 또는 groupBy)면 그룹별 개수 (키 null = 값 없음) */
  groups: z.array(GroupCount).nullable(),
  /** 계산 행: propertyId → 값 */
  calcs: z.record(z.string(), z.number().nullable()),
  /** 행 값에 나온 사람 */
  users: z.record(z.string(), UserRef),
});
export type QueryDatabaseResponse = z.infer<typeof QueryDatabaseResponse>;

/** GET /databases/:id/rows/:rowId (page.read) — 행 하나 + 속성 값 + 값에 나온 사람. 없거나 다른 DB의 행이면 404 */
export const RowDetailResponse = z.object({
  row: RowDto,
  users: z.record(z.string(), UserRef),
});
export type RowDetailResponse = z.infer<typeof RowDetailResponse>;

/** POST /databases/:id/rows (db.edit) — 위치(보기 수동 순서·그룹), 템플릿, 처음 값 */
export const CreateRowBody = z.object({
  id: z.uuid().optional(),
  title: PageTitle.optional(),
  values: z.record(z.string(), CellValue).optional(),
  /** 없으면 기본 행 템플릿, null이면 템플릿 없이 */
  templateId: z.uuid().nullable().optional(),
  viewId: z.uuid().optional(),
  groupKey: z.string().max(100).nullable().optional(),
  afterRowId: z.uuid().optional(),
  beforeRowId: z.uuid().optional(),
});
export type CreateRowBody = z.infer<typeof CreateRowBody>;
export const RowMutationResponse = z.object({ row: RowDto, seq: z.number().int() });
export type RowMutationResponse = z.infer<typeof RowMutationResponse>;

/** PATCH /databases/:id/rows/:rowId/values {values: {propertyId: 값|null}} — LWW (서버 시각), 제목은 행 페이지 제목 */
export const UpdateRowValuesBody = z.object({
  values: z
    .record(z.string(), CellValue)
    .refine(
      (v) => Object.keys(v).length > 0 && Object.keys(v).length <= DB_LIMITS.propertiesMax,
      '값이 없습니다',
    ),
});
export type UpdateRowValuesBody = z.infer<typeof UpdateRowValuesBody>;

/** POST /databases/:id/rows/bulk — 다중 선택 후 삭제(휴지통)·속성 일괄 변경 */
export const BulkRowsBody = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('delete'),
    rowIds: z.array(z.uuid()).min(1).max(DB_LIMITS.bulkMax),
  }),
  z.object({
    action: z.literal('update'),
    rowIds: z.array(z.uuid()).min(1).max(DB_LIMITS.bulkMax),
    values: z.record(z.string(), CellValue),
  }),
]);
export type BulkRowsBody = z.infer<typeof BulkRowsBody>;
export const BulkRowsResponse = z.object({
  count: z.number().int(),
  seq: z.number().int().nullable(),
});
export type BulkRowsResponse = z.infer<typeof BulkRowsResponse>;

/** POST /databases/:id/views/:vid/move-row — 보드 카드 이동: 그룹 값 변경 + 그 보기의 순서 (한 트랜잭션) */
export const MoveRowBody = z.object({
  rowId: z.uuid(),
  groupKey: z.string().max(100).nullable().optional(),
  afterRowId: z.uuid().nullable().optional(),
  beforeRowId: z.uuid().nullable().optional(),
});
export type MoveRowBody = z.infer<typeof MoveRowBody>;

/** 행 템플릿 (TPL-03): GET/POST /databases/:id/row-templates, PATCH/DELETE …/:tid */
export const CreateRowTemplateBody = z.object({
  name: z.string().trim().min(1).max(100),
  contentJson: z.looseObject({ type: z.literal('doc') }).optional(),
  defaultValues: RowTemplateDto.shape.defaultValues.optional(),
  isDefault: z.boolean().optional(),
});
export type CreateRowTemplateBody = z.infer<typeof CreateRowTemplateBody>;
export const UpdateRowTemplateBody = CreateRowTemplateBody.partial().refine(
  (v) => Object.keys(v).length > 0,
  '바꿀 값이 없습니다',
);
export type UpdateRowTemplateBody = z.infer<typeof UpdateRowTemplateBody>;
export const RowTemplateListResponse = z.object({ items: z.array(RowTemplateDto) });

// ── CSV (DB-08) ─────────────────────────────────────────

/**
 * POST /databases/csv-uploads — 본문 = CSV 그대로(Content-Type text/csv, 50MB까지, UTF-8). 1시간 보관되는 uploadId와
 * 미리 보기(첫 줄 = 속성 이름, 타입 추정)를 준다. 올린 사람만 쓸 수 있다
 */
export const CsvColumnGuess = z.object({
  index: z.number().int(),
  name: z.string(),
  type: DbPropertyType,
  samples: z.array(z.string()).max(5),
});
export const CsvPreviewResponse = z.object({
  uploadId: z.uuid(),
  columns: z.array(CsvColumnGuess),
  rowCount: z.number().int(),
});
export type CsvPreviewResponse = z.infer<typeof CsvPreviewResponse>;
/**
 * POST /databases/import — 새 DB. columns: 사용자가 확인한 이름·타입(titleIndex 열이 제목). 1만 행 이하는 바로
 * (201 {mode:'done', databaseId, rows}), 넘으면 202 {mode:'job', jobId} → job.completed 이벤트 + job_done 알림(csv_import)
 */
export const CsvImportBody = PageLocationFields.extend({
  uploadId: z.uuid(),
  title: PageTitle.optional(),
  titleIndex: z.number().int().min(0),
  columns: z
    .array(
      z.object({
        index: z.number().int().min(0),
        name: z.string().trim().min(1).max(100),
        type: DbPropertyType.exclude([
          'title',
          'created_time',
          'created_by',
          'updated_time',
          'updated_by',
        ]),
      }),
    )
    .max(DB_LIMITS.propertiesMax - 1),
});
export type CsvImportBody = z.infer<typeof CsvImportBody>;
/** POST /databases/:id/import {uploadId, mapping:[{index, propertyId|null}]} — 기존 DB에 행 추가 (db.edit) */
export const CsvAppendBody = z.object({
  uploadId: z.uuid(),
  mapping: z
    .array(z.object({ index: z.number().int().min(0), propertyId: z.uuid().nullable() }))
    .max(DB_LIMITS.propertiesMax),
});
export type CsvAppendBody = z.infer<typeof CsvAppendBody>;
/** POST /databases/import · /databases/:id/import — 바로 끝나면 201 `{mode:'done'}`, 1만 행 초과는 202 `{mode:'job'}` + 끝나면 job.completed·job_done 알림(jobKind csv_import) */
export const CsvImportResponse = z.union([
  z.object({ mode: z.literal('done'), databaseId: z.uuid(), rows: z.number().int() }),
  z.object({ mode: z.literal('job'), jobId: z.uuid() }),
]);
export type CsvImportResponse = z.infer<typeof CsvImportResponse>;
/** GET /databases/:id/export.csv?viewId= (page.export) — 보기 기준(필터·정렬·보이는 속성), UTF-8 BOM, text/csv */
export const CsvExportQuery = z.object({ viewId: z.uuid() });
