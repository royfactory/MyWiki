import {
  BulkRowsResponse,
  ConvertPreviewResponse,
  CreateDatabaseResponse,
  CsvImportResponse,
  CsvPreviewResponse,
  DatabaseDto,
  DeletedPropertiesResponse,
  JobAccepted,
  PropertyMutationResponse,
  QueryDatabaseResponse,
  RowMutationResponse,
  RowDetailResponse,
  RowTemplateDto,
  RowTemplateListResponse,
  ViewMutationResponse,
  type BulkRowsBody,
  type CellValue,
  type ConvertPropertyBody,
  type CreateDatabaseBody,
  type CreatePropertyBody,
  type CreateRowBody,
  type CreateRowTemplateBody,
  type CreateViewBody,
  type CsvAppendBody,
  type CsvImportBody,
  type DbPropertyDto,
  type DbPropertyType,
  type DbViewDto,
  type MoveRowBody,
  type RowDto,
  type UpdatePropertyBody,
  type UpdateRowTemplateBody,
  type UpdateViewBody,
  type UserRef,
  type ViewConfig,
} from '@libro/shared';
import {
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { uuidv7 } from 'uuidv7';
import { apiUrl } from '../lib/basePath';
import { api, ApiError, getAccessToken, refreshSession } from './client';
import { qk } from './keys';

// M4 데이터베이스 (DB-01~08, TPL-03, 04 §8.7). 응답은 @libro/shared Zod로 파싱한다.
// 행 목록은 보기·설정마다 무한 쿼리(오프셋 커서, 100행씩). 실시간 db.* 이벤트와 낙관적 셀 변경은 아래 캐시 도우미로만 바꾼다

export type RowsPage = QueryDatabaseResponse;
export type RowsData = InfiniteData<RowsPage>;

/** 쿼리 키에 넣을 보기 설정 지문 (설정이 바뀌면 다른 캐시) */
export const configKey = (c: ViewConfig | undefined | null) => (c ? JSON.stringify(c) : '');

// ── 읽기 ────────────────────────────────────────────────

const fetchDatabase = async (id: string) => DatabaseDto.parse(await api('GET', `/databases/${id}`));

export function useDatabase(id: string | null | undefined) {
  return useQuery({
    queryKey: qk.database(id ?? ''),
    enabled: !!id,
    queryFn: () => fetchDatabase(id!),
    retry: (n, e) => n < 1 && !(e instanceof ApiError && e.status < 500),
    staleTime: 30_000,
  });
}

export async function queryRows(
  dbId: string,
  body: {
    viewId: string;
    cursor?: string | null;
    limit?: number;
    overrides?: ViewConfig;
    groupKey?: string | null;
    withSummary?: boolean;
  },
  signal?: AbortSignal,
): Promise<RowsPage> {
  const { cursor, ...rest } = body;
  return QueryDatabaseResponse.parse(
    await api('POST', `/databases/${dbId}/query`, {
      body: { ...rest, ...(cursor ? { cursor } : {}) },
      ...(signal ? { signal } : {}),
    }),
  );
}

/** 보기 행 캐시 키 (useRows와 같은 규칙) */
export function rowsKey(
  dbId: string,
  view: DbViewDto,
  overrides: ViewConfig | undefined,
  groupKey?: string | null,
) {
  const cfg = { ...view.config, ...(overrides ?? {}) };
  return qk.dbRows(dbId, view.id, `${view.type}:${configKey(cfg)}`, groupKey);
}

/** NFR-05 첫 쪽은 화면에 보이는 만큼(약 20줄 + 여유)만 받아 먼저 그리고, 이어지는 쪽은 100개씩 */
export const ROWS_FIRST_PAGE = 50;
export const ROWS_PAGE = 100;

/**
 * 보기 행 (DB-03 표·DB-05 그룹). overrides = 편집 미만 권한자의 임시 설정(저장 안 됨).
 * groupKey를 주면 그 그룹(보드 열)만. undefined면 전체
 */
export function useRows(
  dbId: string,
  view: DbViewDto | undefined,
  opts: {
    overrides?: ViewConfig;
    groupKey?: string | null;
    limit?: number;
    enabled?: boolean;
  } = {},
) {
  return useInfiniteQuery({
    queryKey: view
      ? rowsKey(dbId, view, opts.overrides, opts.groupKey)
      : qk.dbRows(dbId, '', '', opts.groupKey),
    enabled: !!view && opts.enabled !== false,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      queryRows(
        dbId,
        {
          viewId: view!.id,
          cursor: pageParam,
          limit: opts.limit ?? (pageParam ? ROWS_PAGE : ROWS_FIRST_PAGE),
          // 화면이 보는 설정 그대로 보낸다: 방금 바꾼 보기 설정의 저장(PATCH)이 끝나기 전에 조회해도
          // 키(설정 지문)와 결과가 어긋나지 않게 (편집 미만의 임시 설정도 같은 길)
          overrides: { ...view!.config, ...(opts.overrides ?? {}) },
          ...(opts.groupKey !== undefined ? { groupKey: opts.groupKey } : {}),
          withSummary: !pageParam,
        },
        signal,
      ),
    getNextPageParam: (last) => last.nextCursor,
    staleTime: 30_000,
  });
}

/** 첫 쪽 조회 (useRows와 같은 요청·키) */
const firstPageFn =
  (dbId: string, viewId: string) =>
  ({ pageParam, signal }: { pageParam: string | null; signal: AbortSignal }) =>
    queryRows(
      dbId,
      {
        viewId,
        cursor: pageParam,
        limit: pageParam ? ROWS_PAGE : ROWS_FIRST_PAGE,
        withSummary: !pageParam,
      },
      signal,
    );

// 첫 화면 대기 줄이기: DB 페이지로 알려진 id면 GET /pages와 동시에 DB·첫 보기 행을 받아 둔다
const KNOWN_KEY = 'libro.db.known';
function knownDbIds(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KNOWN_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
/** 열어 본 DB를 기억 (다음에 새로 고침해도 페이지와 같이 받는다, 최근 200개) */
export function rememberDatabase(id: string) {
  try {
    const list = [id, ...knownDbIds().filter((x) => x !== id)].slice(0, 200);
    localStorage.setItem(KNOWN_KEY, JSON.stringify(list));
  } catch {
    // 저장소를 못 쓰면 기억하지 않는다
  }
}
export const isKnownDatabase = (id: string) => knownDbIds().includes(id);

/** DB와 첫 보기 첫 쪽(임시 설정 없음)을 미리 받는다. 이미 캐시에 있으면 요청하지 않는다 */
export async function prefetchDatabase(qc: QueryClient, dbId: string) {
  try {
    const db = await qc.ensureQueryData({
      queryKey: qk.database(dbId),
      queryFn: () => fetchDatabase(dbId),
      staleTime: 30_000,
    });
    const view = db.views[0];
    if (!view || view.type !== 'table') return;
    await qc.prefetchInfiniteQuery({
      queryKey: rowsKey(dbId, view, undefined),
      initialPageParam: null as string | null,
      queryFn: firstPageFn(dbId, view.id),
      getNextPageParam: (last: RowsPage) => last.nextCursor,
      staleTime: 30_000,
    });
  } catch {
    // 일반 페이지였거나 볼 수 없다 → 화면이 평소대로 받는다
  }
}

/** 받은 행을 하나로 (각 쪽의 users도 합친다). 첫 쪽의 total·groups·calcs가 요약 */
export function flattenRows(data: RowsData | undefined) {
  const rows: RowDto[] = [];
  const users: Record<string, UserRef> = {};
  const seen = new Set<string>();
  for (const p of data?.pages ?? []) {
    Object.assign(users, p.users);
    for (const r of p.rows) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      rows.push(r);
    }
  }
  const first = data?.pages[0];
  return {
    rows,
    users,
    total: first?.total ?? 0,
    groups: first?.groups ?? null,
    calcs: first?.calcs ?? {},
  };
}

/** GET /databases/:id/rows/:rowId — 행 하나 + 값에 나온 사람 (DB-06 행 피크·행 페이지) */
export const fetchRow = async (dbId: string, rowId: string, signal?: AbortSignal) =>
  RowDetailResponse.parse(
    await api('GET', `/databases/${dbId}/rows/${rowId}`, signal ? { signal } : {}),
  );

export function useRowTemplates(dbId: string | null) {
  return useQuery({
    queryKey: qk.rowTemplates(dbId ?? ''),
    enabled: !!dbId,
    queryFn: async () =>
      RowTemplateListResponse.parse(await api('GET', `/databases/${dbId}/row-templates`)).items,
    staleTime: 60_000,
  });
}

export function useDeletedProperties(dbId: string, enabled: boolean) {
  return useQuery({
    queryKey: qk.deletedProps(dbId),
    enabled,
    queryFn: async () =>
      DeletedPropertiesResponse.parse(await api('GET', `/databases/${dbId}/properties/deleted`))
        .items,
  });
}

// ── 쓰기 ────────────────────────────────────────────────

export async function createDatabase(body: CreateDatabaseBody) {
  return CreateDatabaseResponse.parse(await api('POST', '/databases', { body }));
}

export const addProperty = async (dbId: string, body: CreatePropertyBody) =>
  PropertyMutationResponse.parse(await api('POST', `/databases/${dbId}/properties`, { body }));
export const updateProperty = async (dbId: string, pid: string, body: UpdatePropertyBody) =>
  PropertyMutationResponse.parse(
    await api('PATCH', `/databases/${dbId}/properties/${pid}`, { body }),
  );
export const deleteProperty = (dbId: string, pid: string) =>
  api('DELETE', `/databases/${dbId}/properties/${pid}`);
export const restoreProperty = async (dbId: string, pid: string) =>
  PropertyMutationResponse.parse(await api('POST', `/databases/${dbId}/properties/${pid}/restore`));
export const convertPreview = async (dbId: string, pid: string, type: DbPropertyType) =>
  ConvertPreviewResponse.parse(
    await api(
      'GET',
      `/databases/${dbId}/properties/${pid}/convert-preview?${new URLSearchParams({ type })}`,
    ),
  );
export const convertProperty = async (dbId: string, pid: string, body: ConvertPropertyBody) =>
  JobAccepted.parse(await api('POST', `/databases/${dbId}/properties/${pid}/convert`, { body }));

export const createView = async (dbId: string, body: CreateViewBody) =>
  ViewMutationResponse.parse(await api('POST', `/databases/${dbId}/views`, { body }));
export const updateView = async (dbId: string, vid: string, body: UpdateViewBody) =>
  ViewMutationResponse.parse(await api('PATCH', `/databases/${dbId}/views/${vid}`, { body }));
export const deleteView = (dbId: string, vid: string) =>
  api('DELETE', `/databases/${dbId}/views/${vid}`);
export const orderViews = (dbId: string, viewIds: string[]) =>
  api('PUT', `/databases/${dbId}/views/order`, { body: { viewIds } });
export const moveRow = async (dbId: string, vid: string, body: MoveRowBody) =>
  RowMutationResponse.parse(
    await api('POST', `/databases/${dbId}/views/${vid}/move-row`, { body }),
  );

export async function createRow(dbId: string, body: CreateRowBody) {
  const id = body.id ?? uuidv7();
  return RowMutationResponse.parse(
    await api('POST', `/databases/${dbId}/rows`, {
      body: { ...body, id },
      headers: { 'idempotency-key': id },
    }),
  );
}
export const updateValues = async (
  dbId: string,
  rowId: string,
  values: Record<string, CellValue>,
) =>
  RowMutationResponse.parse(
    await api('PATCH', `/databases/${dbId}/rows/${rowId}/values`, { body: { values } }),
  );
export const bulkRows = async (dbId: string, body: BulkRowsBody) =>
  BulkRowsResponse.parse(await api('POST', `/databases/${dbId}/rows/bulk`, { body }));

export const createRowTemplate = async (dbId: string, body: CreateRowTemplateBody) =>
  RowTemplateDto.parse(await api('POST', `/databases/${dbId}/row-templates`, { body }));
export const updateRowTemplate = async (dbId: string, tid: string, body: UpdateRowTemplateBody) =>
  RowTemplateDto.parse(await api('PATCH', `/databases/${dbId}/row-templates/${tid}`, { body }));
export const deleteRowTemplate = (dbId: string, tid: string) =>
  api('DELETE', `/databases/${dbId}/row-templates/${tid}`);

// ── CSV (DB-08) ─────────────────────────────────────────

/** 토큰을 붙여 직접 fetch (본문이 JSON이 아닌 요청). 401이면 한 번 갱신 */
async function rawFetch(path: string, init: RequestInit): Promise<Response> {
  const send = () =>
    fetch(apiUrl(path), {
      ...init,
      credentials: 'same-origin',
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        ...(getAccessToken() ? { authorization: `Bearer ${getAccessToken()}` } : {}),
      },
    });
  let res: Response;
  try {
    res = await send();
    if (res.status === 401 && (await refreshSession())) res = await send();
  } catch {
    throw new ApiError(0, 'NETWORK', 'network error');
  }
  if (!res.ok) {
    let code = res.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INTERNAL';
    try {
      code = ((await res.json()) as { error?: { code?: string } }).error?.code ?? code;
    } catch {
      // 본문 없음
    }
    throw new ApiError(res.status, code, res.statusText);
  }
  return res;
}

/** POST /databases/csv-uploads — 본문 = CSV 그대로 */
export async function uploadCsv(file: Blob): Promise<CsvPreviewResponse> {
  const res = await rawFetch('/databases/csv-uploads', {
    method: 'POST',
    headers: { 'content-type': 'text/csv' },
    body: file,
  });
  return CsvPreviewResponse.parse(await res.json());
}
export const importCsvNew = async (body: CsvImportBody) =>
  CsvImportResponse.parse(await api('POST', '/databases/import', { body }));
export const importCsvAppend = async (dbId: string, body: CsvAppendBody) =>
  CsvImportResponse.parse(await api('POST', `/databases/${dbId}/import`, { body }));

/** GET /databases/:id/export.csv?viewId= → 파일 저장 (토큰이 메모리에 있어 링크 대신 받아서 저장) */
export async function exportCsv(dbId: string, viewId: string, fallbackName: string) {
  const res = await rawFetch(`/databases/${dbId}/export.csv?${new URLSearchParams({ viewId })}`, {
    method: 'GET',
  });
  const blob = await res.blob();
  const cd = res.headers.get('content-disposition') ?? '';
  const m = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  const name = m ? decodeURIComponent(m[1]!) : `${fallbackName || 'export'}.csv`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ── 캐시 도우미 (낙관적 업데이트·실시간 이벤트, 멱등) ─────────────────

const rowsFilter = (dbId: string) => ({ queryKey: qk.dbRowsOf(dbId) });

export function titlePropertyId(qc: QueryClient, dbId: string): string | null {
  return (
    qc.getQueryData<DatabaseDto>(qk.database(dbId))?.properties.find((p) => p.type === 'title')
      ?.id ?? null
  );
}

/** 행 하나 찾기 (보기 캐시 어디서든) */
export function findRow(qc: QueryClient, dbId: string, rowId: string): RowDto | undefined {
  for (const [, data] of qc.getQueriesData<RowsData>(rowsFilter(dbId))) {
    for (const p of data?.pages ?? []) {
      const r = p.rows.find((x) => x.id === rowId);
      if (r) return r;
    }
  }
  return qc.getQueryData<RowDto>(qk.dbRow(dbId, rowId));
}

/** 이 DB 캐시에 나온 사람 (행 피크·행 페이지 표시용) */
export function collectUsers(qc: QueryClient, dbId: string): Record<string, UserRef> {
  const out: Record<string, UserRef> = {};
  for (const [, data] of qc.getQueriesData<RowsData>(rowsFilter(dbId)))
    for (const p of data?.pages ?? []) Object.assign(out, p.users);
  for (const [, u] of qc.getQueriesData<Record<string, UserRef>>({
    queryKey: ['db-row-users', dbId],
  }))
    Object.assign(out, u ?? {});
  return out;
}

const mapRows = (qc: QueryClient, dbId: string, fn: (r: RowDto) => RowDto) => {
  qc.setQueriesData<RowsData>(rowsFilter(dbId), (d) =>
    d
      ? {
          ...d,
          pages: d.pages.map((p) => {
            let changed = false;
            const rows = p.rows.map((r) => {
              const n = fn(r);
              if (n !== r) changed = true;
              return n;
            });
            return changed ? { ...p, rows } : p;
          }),
        }
      : d,
  );
};

/** 셀 값 바꾸기 (같은 값이면 그대로 — 두 번 받아도 같다). 제목 속성이면 행 제목도 */
export function patchRowValues(
  qc: QueryClient,
  dbId: string,
  rowIds: string[],
  changes: Record<string, CellValue>,
  meta?: { updatedAt?: string; updatedBy?: string | null },
) {
  const ids = new Set(rowIds);
  const titleId = titlePropertyId(qc, dbId);
  const apply = (r: RowDto): RowDto => {
    if (!ids.has(r.id)) return r;
    const values = { ...r.values };
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === false) delete values[k];
      else values[k] = v;
    }
    const title = titleId && titleId in changes ? String(changes[titleId] ?? '') : r.title;
    return {
      ...r,
      values,
      title,
      ...(meta?.updatedAt ? { updatedAt: meta.updatedAt } : {}),
      ...(meta?.updatedBy !== undefined ? { updatedBy: meta.updatedBy } : {}),
    };
  };
  mapRows(qc, dbId, apply);
  for (const id of rowIds) qc.setQueryData<RowDto>(qk.dbRow(dbId, id), (r) => (r ? apply(r) : r));
}

/** 행 전체 교체 (서버 응답) */
export function replaceRow(qc: QueryClient, dbId: string, row: RowDto) {
  mapRows(qc, dbId, (r) => (r.id === row.id ? { ...row, groupKey: r.groupKey ?? null } : r));
  qc.setQueryData<RowDto>(qk.dbRow(dbId, row.id), (r) => (r ? row : r));
}

/** 행 빼기 (이미 없으면 그대로) */
export function removeRows(qc: QueryClient, dbId: string, rowIds: string[]) {
  const ids = new Set(rowIds);
  qc.setQueriesData<RowsData>(rowsFilter(dbId), (d) => {
    if (!d) return d;
    let removed = 0;
    const pages = d.pages.map((p) => {
      const rows = p.rows.filter((r) => !ids.has(r.id));
      removed += p.rows.length - rows.length;
      return rows.length === p.rows.length ? p : { ...p, rows };
    });
    if (!removed) return d;
    const [first, ...rest] = pages;
    return {
      ...d,
      pages: [{ ...first!, total: Math.max(0, first!.total - removed) }, ...rest],
    };
  });
  for (const id of rowIds) qc.removeQueries({ queryKey: qk.dbRow(dbId, id) });
}

/**
 * 새 행 넣기. 정렬·필터·그룹이 없는 보기는 끝에 붙이고(이미 있으면 그대로), 아니면 그 보기를 다시 받는다.
 * position: 위·아래 삽입이면 그 행 옆에
 */
export function insertRows(
  qc: QueryClient,
  dbId: string,
  rows: RowDto[],
  position?: { afterRowId?: string; beforeRowId?: string },
) {
  for (const [key, data] of qc.getQueriesData<RowsData>(rowsFilter(dbId))) {
    if (!data) continue;
    const cfgPart = String(key[3] ?? '');
    const grouped = key.length > 4 && key[4] !== undefined;
    const cfg = parseCfg(cfgPart);
    const plain =
      !grouped &&
      !cfg?.filter?.conditions.length &&
      !cfg?.sorts?.length &&
      !cfg?.groupBy &&
      !cfgPart.startsWith('board:');
    const fresh = rows.filter((r) => !data.pages.some((p) => p.rows.some((x) => x.id === r.id)));
    if (!fresh.length) continue;
    if (!plain) {
      void qc.invalidateQueries({ queryKey: key, exact: true });
      continue;
    }
    qc.setQueryData<RowsData>(key, (d) => {
      if (!d) return d;
      const pages = d.pages.map((p) => ({ ...p, rows: [...p.rows] }));
      for (const r of fresh) {
        const anchor = position?.afterRowId ?? position?.beforeRowId;
        let placed = false;
        if (anchor)
          for (const p of pages) {
            const i = p.rows.findIndex((x) => x.id === anchor);
            if (i >= 0) {
              p.rows.splice(position?.afterRowId ? i + 1 : i, 0, r);
              placed = true;
              break;
            }
          }
        // 다 받은 보기만 끝에 붙인다 (덜 받았으면 다음 쪽에서 온다)
        if (!placed && !pages.at(-1)!.nextCursor) pages.at(-1)!.rows.push(r);
      }
      pages[0] = { ...pages[0]!, total: pages[0]!.total + fresh.length };
      return { ...d, pages };
    });
  }
}

function parseCfg(part: string): ViewConfig | null {
  const i = part.indexOf(':');
  const json = i >= 0 ? part.slice(i + 1) : part;
  if (!json) return null;
  try {
    return JSON.parse(json) as ViewConfig;
  } catch {
    return null;
  }
}

/** db.schema_changed: 바뀐 속성·보기만 합친다 (같은 것을 두 번 받아도 같다) */
export function applySchemaChange(
  qc: QueryClient,
  d: {
    dbId: string;
    properties?: DbPropertyDto[];
    views?: DbViewDto[];
    deletedPropertyIds?: string[];
    deletedViewIds?: string[];
    viewOrder?: string[];
    reload?: boolean;
  },
) {
  qc.setQueryData<DatabaseDto>(qk.database(d.dbId), (db) => {
    if (!db) return db;
    let properties = db.properties;
    let views = db.views;
    if (d.properties?.length) {
      const byId = new Map(properties.map((p) => [p.id, p]));
      for (const p of d.properties) byId.set(p.id, p);
      properties = [...byId.values()];
    }
    if (d.deletedPropertyIds?.length) {
      const del = new Set(d.deletedPropertyIds);
      properties = properties.filter((p) => !del.has(p.id));
    }
    if (d.views?.length) {
      const byId = new Map(views.map((v) => [v.id, v]));
      for (const v of d.views) byId.set(v.id, v);
      views = [...byId.values()];
    }
    if (d.deletedViewIds?.length) {
      const del = new Set(d.deletedViewIds);
      views = views.filter((v) => !del.has(v.id));
    }
    if (d.viewOrder?.length) {
      const idx = new Map(d.viewOrder.map((id, i) => [id, i]));
      views = [...views].sort((a, b) => (idx.get(a.id) ?? 1e9) - (idx.get(b.id) ?? 1e9));
    }
    const bySort = <T extends { sortKey: string }>(xs: T[]) =>
      [...xs].sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
    return {
      ...db,
      properties: bySort(properties),
      views: d.viewOrder?.length ? views : bySort(views),
    };
  });
  if (d.reload || d.deletedPropertyIds?.length)
    void qc.invalidateQueries({ queryKey: qk.dbRowsOf(d.dbId) });
  if (d.deletedPropertyIds?.length || d.properties?.length)
    void qc.invalidateQueries({ queryKey: qk.deletedProps(d.dbId) });
}

/** 보드 이동(db.row_updated order): 그 보기 캐시에서 행의 그룹 키를 바꾼다 (자리는 다시 받을 때 서버 순서) */
export function applyRowOrder(
  qc: QueryClient,
  dbId: string,
  order: { viewId: string; rowId: string; groupKey: string | null; sortKey: string },
) {
  for (const [key, data] of qc.getQueriesData<RowsData>(rowsFilter(dbId))) {
    if (!data || key[2] !== order.viewId) continue;
    const grouped = key.length > 4 && key[4] !== undefined;
    const has = data.pages.some((p) => p.rows.some((r) => r.id === order.rowId));
    if (grouped) {
      const colKey = key[4] === '__none__' ? null : (key[4] as string);
      const belongs = colKey === order.groupKey;
      if (has !== belongs || belongs) void qc.invalidateQueries({ queryKey: key, exact: true });
    } else if (has) {
      void qc.invalidateQueries({ queryKey: key, exact: true });
    }
  }
}

/** 보기 설정 바꾸기 (낙관적: 캐시의 DatabaseDto) */
export function patchViewLocal(qc: QueryClient, dbId: string, view: DbViewDto) {
  qc.setQueryData<DatabaseDto>(qk.database(dbId), (db) =>
    db ? { ...db, views: db.views.map((v) => (v.id === view.id ? view : v)) } : db,
  );
}

export function patchPropertyLocal(qc: QueryClient, dbId: string, prop: DbPropertyDto) {
  qc.setQueryData<DatabaseDto>(qk.database(dbId), (db) =>
    db
      ? {
          ...db,
          properties: db.properties.some((p) => p.id === prop.id)
            ? db.properties.map((p) => (p.id === prop.id ? prop : p))
            : [...db.properties, prop],
        }
      : db,
  );
}

const PERSON_TYPES = new Set(['person', 'created_by', 'updated_by']);

/**
 * DB-06 새 행(템플릿 `$me`·처음 값·다른 사람이 만든 행)의 사람 값 이름을 채운다. 행 만들기 응답·db.row_created에는
 * users가 없다 → 아는 사람(나 등)은 바로 넣고, 모르는 사람이 남으면 행 조회(users 포함)로 받는다.
 * 옆 패널(RowProperties)·표 모두 collectUsers로 읽으므로 qk.dbRowUsers에 넣는다. 같은 행을 두 번 받아도 같다
 */
export function ensureRowUsers(
  qc: QueryClient,
  dbId: string,
  rows: RowDto[],
  known: UserRef[] = [],
): void {
  const db = qc.getQueryData<DatabaseDto>(qk.database(dbId));
  if (!db) return;
  const personProps = db.properties.filter((p) => PERSON_TYPES.has(p.type)).map((p) => p.id);
  if (!personProps.length) return;
  const have = collectUsers(qc, dbId);
  const extra = new Map(known.map((u) => [u.id, u]));
  for (const row of rows.slice(0, 20)) {
    const ids = personProps.flatMap((pid) => {
      const v = row.values[pid];
      return Array.isArray(v)
        ? v.filter((x): x is string => typeof x === 'string')
        : typeof v === 'string' && v
          ? [v]
          : [];
    });
    const seeded: Record<string, UserRef> = {};
    let missing = false;
    for (const id of ids) {
      if (have[id]) continue;
      const u = extra.get(id);
      if (u) seeded[id] = u;
      else missing = true;
    }
    if (Object.keys(seeded).length) addRowUsers(qc, dbId, row.id, seeded);
    if (missing)
      void fetchRow(dbId, row.id)
        .then((r) => addRowUsers(qc, dbId, row.id, r.users))
        .catch(() => {});
  }
}

/** 사람 이름을 행 조회 캐시와 보기 캐시(첫 쪽 users)에 더한다 → 옆 패널·표가 다시 그린다 */
function addRowUsers(qc: QueryClient, dbId: string, rowId: string, users: Record<string, UserRef>) {
  qc.setQueryData<Record<string, UserRef>>(qk.dbRowUsers(dbId, rowId), (old) => ({
    ...old,
    ...users,
  }));
  qc.setQueriesData<RowsData>(rowsFilter(dbId), (d) =>
    d?.pages.length
      ? {
          ...d,
          pages: [
            { ...d.pages[0]!, users: { ...d.pages[0]!.users, ...users } },
            ...d.pages.slice(1),
          ],
        }
      : d,
  );
}
