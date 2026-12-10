import type { DatabaseDto, QueryDatabaseResponse, RowDto } from '@libro/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { qk } from '../../api/keys';
import { applyJobEvent, useJobs } from '../../lib/jobs';
import { applyEvent } from '../../realtime/handlers';
import { useSession } from '../../stores/session';
import { BOOTSTRAP, json, ME, mockFetch, renderRoutes } from '../../test-utils';
import { DatabaseView, withSearch } from './DatabaseView';
import { formatDate, formatNumber, valueText } from './format';
import {
  applyCellFocus,
  closePeek,
  expireCellFocus,
  FOCUS_TTL_MS,
  useCellFocus,
  useDbPrefs,
  usePeek,
  useViewOverrides,
} from './store';

// M4 데이터베이스 화면: DB-02~08, TPL-03

const DB = '0193b6a0-0000-7000-8000-0000000000d1';
const VIEW = '0193b6a0-0000-7000-8000-0000000000d2';
const BOARD = '0193b6a0-0000-7000-8000-0000000000d3';
const P_TITLE = '0193b6a0-0000-7000-8000-0000000000e1';
const P_STATUS = '0193b6a0-0000-7000-8000-0000000000e2';
const P_NUM = '0193b6a0-0000-7000-8000-0000000000e3';
const R1 = '0193b6a0-0000-7000-8000-0000000000f1';
const R2 = '0193b6a0-0000-7000-8000-0000000000f2';
const U2 = '0193b6a0-0000-7000-8000-0000000000bb';
const TPL = '0193b6a0-0000-7000-8000-0000000000c1';
const AT = '2026-12-10T01:00:00.000Z';

const database = (over: Partial<DatabaseDto> = {}): DatabaseDto => ({
  id: DB,
  title: '업무 목록',
  icon: null,
  isInline: false,
  hostPageId: null,
  rowCount: 2,
  canEdit: true,
  properties: [
    { id: P_TITLE, name: '이름', type: 'title', config: {}, sortKey: 'a0', converting: false },
    {
      id: P_STATUS,
      name: '상태',
      type: 'status',
      config: {
        options: [
          { id: 'todo', name: '시작 전', color: 'gray', group: 'todo' },
          { id: 'doing', name: '진행 중', color: 'blue', group: 'in_progress' },
        ],
      },
      sortKey: 'a1',
      converting: false,
    },
    {
      id: P_NUM,
      name: '금액',
      type: 'number',
      config: { format: 'krw' },
      sortKey: 'a2',
      converting: false,
    },
  ],
  views: [
    { id: VIEW, name: '표', type: 'table', config: {}, sortKey: 'a0' },
    { id: BOARD, name: '보드', type: 'board', config: { boardGroupProp: P_STATUS }, sortKey: 'a1' },
  ],
  ...over,
});
const row = (id: string, title: string, values: RowDto['values'] = {}): RowDto => ({
  id,
  title,
  icon: null,
  values,
  createdAt: AT,
  createdBy: ME.id,
  updatedAt: AT,
  updatedBy: ME.id,
});
const page = (
  rows: RowDto[],
  over: Partial<QueryDatabaseResponse> = {},
): QueryDatabaseResponse => ({
  rows,
  nextCursor: null,
  total: rows.length,
  groups: null,
  calcs: {},
  users: {},
  ...over,
});

let rows: RowDto[];
let dto: DatabaseDto;
let calls: ReturnType<typeof mockFetch>;
let failPatch = false;

function setup(db = database()) {
  dto = db;
  calls = mockFetch(async (url, init) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (url.endsWith(`/databases/${DB}`) && (!init.method || init.method === 'GET'))
      return json(dto);
    if (url.endsWith(`/databases/${DB}/query`)) {
      const list =
        body.groupKey !== undefined
          ? rows.filter((r) => (r.values[P_STATUS] ?? null) === body.groupKey)
          : rows;
      return json(page(list, { calcs: { [P_NUM]: 3000 } }));
    }
    if (url.includes(`/rows/`) && url.endsWith('/values')) {
      if (failPatch) return json({ error: { code: 'FORBIDDEN', message: 'x' } }, 403);
      const id = url.split('/rows/')[1]!.split('/')[0]!;
      const r = rows.find((x) => x.id === id)!;
      const title = P_TITLE in body.values ? String(body.values[P_TITLE]) : r.title;
      return json({ row: { ...r, title, values: { ...r.values, ...body.values } }, seq: 5 });
    }
    if (url.endsWith(`/databases/${DB}/rows`))
      return json({ row: row(body.id, '', {}), seq: 6 }, 201);
    if (url.endsWith(`/row-templates`))
      return json({
        items: [
          {
            id: TPL,
            name: '회의',
            contentJson: { type: 'doc' },
            defaultValues: {},
            isDefault: true,
            sortKey: 'a0',
          },
        ],
      });
    if (url.includes(`/views/${VIEW}`) && init.method === 'PATCH')
      return json({ view: { ...dto.views[0], config: body.config }, seq: 7 });
    if (url.includes('/convert-preview')) return json({ total: 2, kept: 1, cleared: 1 });
    if (url.includes('/move-row')) {
      const r = rows.find((x) => x.id === body.rowId)!;
      return json({ row: { ...r, values: { ...r.values, [P_STATUS]: body.groupKey } }, seq: 8 });
    }
    return json({});
  });
  return renderRoutes([{ path: '/', element: <DatabaseView databaseId={DB} /> }], '/');
}

// jsdom은 크기가 0 → 가상 스크롤이 줄을 그리게 표 스크롤 영역 크기를 준다
const rect = HTMLElement.prototype.getBoundingClientRect;
beforeAll(() => {
  HTMLElement.prototype.getBoundingClientRect = function () {
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      width: 1200,
      height: 600,
      right: 1200,
      bottom: 600,
      toJSON: () => ({}),
    } as DOMRect;
  };
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 600,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => 1200,
  });
});
afterAll(() => {
  HTMLElement.prototype.getBoundingClientRect = rect;
});

beforeEach(() => {
  rows = [
    row(R1, '회의록', { [P_STATUS]: 'todo', [P_NUM]: 1000 }),
    row(R2, '보고서', { [P_STATUS]: 'doing' }),
  ];
  failPatch = false;
  useSession.setState({ me: ME } as never);
  useViewOverrides.setState({ byView: {} });
  useCellFocus.setState({ byDb: {} });
  closePeek();
});
afterEach(() => {
  useSession.setState({ me: null } as never);
});

describe('DB-03 표 보기', () => {
  it('DB-03 grid·aria-rowcount, 머리글·셀, 값 표시(상태 태그·원화)와 계산 행', async () => {
    setup(
      database({
        views: [
          {
            id: VIEW,
            name: '표',
            type: 'table',
            config: { calcs: { [P_NUM]: 'sum' } },
            sortKey: 'a0',
          },
        ],
      }),
    );
    const grid = await screen.findByRole('grid', { name: '표 표' });
    await waitFor(() => expect(grid).toHaveAttribute('aria-rowcount', '3'));
    expect(
      within(grid)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(
      expect.arrayContaining([expect.stringContaining('이름'), expect.stringContaining('상태')]),
    );
    expect(await within(grid).findByText('회의록')).toBeInTheDocument();
    expect(within(grid).getByText('시작 전')).toBeInTheDocument();
    expect(within(grid).getByText(formatNumber(1000, 'krw'))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /합계/ })).toHaveTextContent(
      formatNumber(3000, 'krw'),
    );
  });

  it('DB-03 방향키로 셀 이동, Enter 편집(라벨) → Enter 확정 = 낙관적 반영 + PATCH values', async () => {
    setup();
    const cell = await screen.findByRole('gridcell', { name: '이름: 회의록' });
    cell.focus();
    await userEvent.keyboard('{ArrowRight}');
    const statusCell = within(screen.getByRole('grid')).getAllByRole('gridcell', {
      name: '상태: 회의록',
    })[0]!;
    await waitFor(() => expect(statusCell).toHaveFocus());
    await userEvent.keyboard('{ArrowLeft}{Enter}');
    const input = await screen.findByRole('textbox', { name: '이름 편집: 회의록' });
    await userEvent.clear(input);
    await userEvent.type(input, '주간 회의록{Enter}');
    expect(await screen.findByText('주간 회의록')).toBeInTheDocument();
    await waitFor(() => expect(calls.some((c) => c.url.endsWith(`/rows/${R1}/values`))).toBe(true));
    const patch = calls.find((c) => c.url.endsWith(`/rows/${R1}/values`))!;
    expect(JSON.parse(String(patch.init.body))).toEqual({ values: { [P_TITLE]: '주간 회의록' } });
  });

  it('DB-07 쓰기 실패하면 되돌리고 토스트', async () => {
    failPatch = true;
    setup();
    const cell = await screen.findByRole('gridcell', { name: '금액: 회의록' });
    await userEvent.dblClick(cell);
    const input = await screen.findByRole('textbox', { name: '금액 편집: 회의록' });
    await userEvent.clear(input);
    await userEvent.type(input, '5000{Enter}');
    await waitFor(() => expect(screen.getByText(formatNumber(1000, 'krw'))).toBeInTheDocument());
    expect(await screen.findByRole('status')).toBeTruthy();
  });

  it('DB-03 Esc는 편집 취소(값 유지·요청 없음), 한글 조합 중 Enter는 확정하지 않는다', async () => {
    setup();
    const cell = await screen.findByRole('gridcell', { name: '이름: 보고서' });
    cell.focus();
    await userEvent.keyboard('{Enter}');
    const input = await screen.findByRole('textbox', { name: '이름 편집: 보고서' });
    await userEvent.type(input, 'x');
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }),
    );
    expect(screen.getByRole('textbox', { name: '이름 편집: 보고서' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('textbox', { name: '이름 편집: 보고서' })).toBeNull();
    expect(calls.some((c) => c.url.includes('/values'))).toBe(false);
  });

  it('DB-03 다중 선택 → 선택 개수와 일괄 동작', async () => {
    setup();
    await userEvent.click(await screen.findByRole('checkbox', { name: '행 선택: 회의록' }));
    await userEvent.click(screen.getByRole('checkbox', { name: '행 선택: 보고서' }));
    expect(screen.getByText('2개 선택됨')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '삭제' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '속성 일괄 변경' })).toBeInTheDocument();
  });
});

describe('DB-07 실시간 반영 (멱등)', () => {
  it('DB-07 db.row_updated를 두 번 받아도 같고, db.rows_deleted는 행을 뺀다', async () => {
    const { qc } = setup();
    expect(await screen.findByText('회의록')).toBeInTheDocument();
    const ev = {
      t: 'ev' as const,
      seq: 11,
      ws: BOOTSTRAP.workspace.id,
      at: AT,
      type: 'db.row_updated',
      data: {
        dbId: DB,
        rowIds: [R1],
        changes: { [P_STATUS]: 'doing', [P_TITLE]: '바뀐 제목' },
        updatedAt: AT,
        updatedBy: U2,
      },
    };
    act(() => {
      applyEvent(qc, ev);
      applyEvent(qc, ev);
    });
    expect(await screen.findByText('바뀐 제목')).toBeInTheDocument();
    expect(screen.getAllByText('진행 중')).toHaveLength(2);
    act(() =>
      applyEvent(qc, { ...ev, seq: 12, type: 'db.rows_deleted', data: { dbId: DB, rowIds: [R2] } }),
    );
    await waitFor(() => expect(screen.queryByText('보고서')).toBeNull());
    await waitFor(() => expect(screen.getByRole('grid')).toHaveAttribute('aria-rowcount', '2'));
  });

  it('DB-07 db.row_created는 정렬·필터 없는 보기 끝에 붙인다 (이미 있으면 그대로)', async () => {
    const { qc } = setup();
    expect(await screen.findByText('회의록')).toBeInTheDocument();
    const ev = {
      t: 'ev' as const,
      seq: 13,
      ws: BOOTSTRAP.workspace.id,
      at: AT,
      type: 'db.row_created',
      data: { dbId: DB, rows: [row('0193b6a0-0000-7000-8000-0000000000f9', '새 일')] },
    };
    act(() => {
      applyEvent(qc, ev);
      applyEvent(qc, ev);
    });
    expect(await screen.findAllByText('새 일')).toHaveLength(1);
    expect(screen.getByRole('grid')).toHaveAttribute('aria-rowcount', '4');
  });

  it('DB-07 다른 사람이 편집 중인 셀: 그 사람 이름표, 오래되면 지운다', async () => {
    setup();
    await screen.findByText('회의록');
    act(() =>
      applyCellFocus(
        { dbId: DB, userId: U2, rowId: R1, propertyId: P_STATUS, name: '박민수' },
        Date.now(),
      ),
    );
    expect(await screen.findByText('박민수님이 편집 중')).toBeInTheDocument();
    act(() => expireCellFocus(Date.now() + FOCUS_TTL_MS + 1));
    await waitFor(() => expect(screen.queryByText('박민수님이 편집 중')).toBeNull());
  });
});

describe('DB-05 필터·정렬·보기', () => {
  it('DB-05 편집 미만 권한자는 정렬을 임시(overrides)로만 바꾸고 "초기화"가 보인다', async () => {
    setup(database({ canEdit: false }));
    await userEvent.click(await screen.findByRole('button', { name: '금액' }));
    await userEvent.click(await screen.findByRole('button', { name: '내림차순 정렬' }));
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.url.endsWith('/query') &&
            JSON.parse(String(c.init.body)).overrides?.sorts?.[0]?.dir === 'desc',
        ),
      ).toBe(true),
    );
    expect(calls.some((c) => c.init.method === 'PATCH')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: '초기화' }));
    expect(useViewOverrides.getState().byView[VIEW]).toBeUndefined();
  });

  it('DB-05 편집 권한자는 보기 설정을 저장한다 (PATCH views)', async () => {
    setup();
    await userEvent.click(await screen.findByRole('button', { name: '금액' }));
    await userEvent.click(await screen.findByRole('button', { name: '오름차순 정렬' }));
    await waitFor(() =>
      expect(calls.some((c) => c.init.method === 'PATCH' && c.url.includes(`/views/${VIEW}`))).toBe(
        true,
      ),
    );
  });

  it('DB-05 검색은 제목 포함 조건을 1단계 그룹 안에서 더한다', () => {
    const c = { propertyId: P_NUM, operator: 'gt' as const, value: 1 };
    expect(withSearch(null, P_TITLE, '회의')).toEqual({
      op: 'and',
      conditions: [{ propertyId: P_TITLE, operator: 'contains', value: '회의' }],
    });
    expect(withSearch({ op: 'or', conditions: [c] }, P_TITLE, 'x')).toEqual({
      op: 'and',
      conditions: [
        { op: 'or', conditions: [c] },
        { propertyId: P_TITLE, operator: 'contains', value: 'x' },
      ],
    });
    const nested = { op: 'or' as const, conditions: [{ op: 'and' as const, conditions: [c] }] };
    expect(withSearch(nested, P_TITLE, 'x')).toBe(nested);
  });

  it('DB-05 보기 탭: tablist, 방향키로 다음 보기', async () => {
    setup();
    const tab = await screen.findByRole('tab', { name: '표' });
    expect(tab).toHaveAttribute('aria-selected', 'true');
    tab.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(await screen.findByRole('tab', { name: '보드', selected: true })).toBeInTheDocument();
  });
});

describe('DB-02 속성', () => {
  it('DB-02 타입 변경은 비워질 행 수를 먼저 보여 준다', async () => {
    setup();
    await userEvent.click(await screen.findByRole('button', { name: '금액' }));
    await userEvent.selectOptions(await screen.findByLabelText('속성 타입'), 'text');
    expect(await screen.findByText(/2개 행 가운데 1개 행의 값이 비워집니다/)).toBeInTheDocument();
  });
});

describe('DB-04 보드', () => {
  it('DB-04 열(상태 옵션 + 값 없음)·개수, 카드 메뉴 "다른 열로 이동" → move-row', async () => {
    setup(database({ views: [database().views[1]!] }));
    expect(await screen.findByRole('region', { name: '시작 전 열, 카드 1개' })).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: '진행 중 열, 카드 1개' })).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: '값 없음 열, 카드 0개' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '카드 메뉴: 회의록' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: '진행 중' }));
    await waitFor(() => {
      const c = calls.find((x) => x.url.includes(`/views/${BOARD}/move-row`));
      expect(c && JSON.parse(String(c.init.body))).toMatchObject({ rowId: R1, groupKey: 'doing' });
    });
  });
});

describe('DB-06 · TPL-03 행 열기·템플릿', () => {
  it('DB-06 열기 → 사이드 피크(기억한 방식), 이전·다음 행 목록', async () => {
    setup();
    useDbPrefs.setState({ openMode: 'side' });
    const cell = await screen.findByRole('gridcell', { name: '이름: 보고서' });
    cell.focus();
    await userEvent.keyboard('{Shift>}{Enter}{/Shift}');
    expect(usePeek.getState().peek).toMatchObject({
      dbId: DB,
      rowId: R2,
      rowIds: [R1, R2],
      mode: 'side',
    });
  });

  it('TPL-03 "새로 만들기" 옆에서 템플릿을 고르면 templateId로 새 행', async () => {
    setup();
    await screen.findByText('회의록');
    const pick = screen.getAllByRole('button', { name: '템플릿으로 새 행' })[0]!;
    await userEvent.click(pick);
    await userEvent.click(await screen.findByRole('menuitem', { name: '회의 · 기본' }));
    await waitFor(() => {
      const c = calls.find((x) => x.url.endsWith(`/databases/${DB}/rows`));
      expect(c && JSON.parse(String(c.init.body))).toMatchObject({ templateId: TPL, viewId: VIEW });
    });
  });
});

describe('DB 표시 규격 · 작업', () => {
  it('06 §5.6 날짜 YYYY. M. D.(ko), 원화, 사람 이름', () => {
    expect(formatDate('2026-12-10')).toBe('2026. 12. 10.');
    expect(formatNumber(1234, 'krw')).toContain('1,234');
    expect(valueText(database().properties[1]!, 'doing')).toBe('진행 중');
  });
  it('DB-08 job.progress·job.completed는 멱등 (끝난 작업은 되돌리지 않는다)', () => {
    const id = '0193b6a0-0000-7000-8000-00000000aaaa';
    applyJobEvent('job.progress', { jobId: id, kind: 'db.import_csv', progress: 40 });
    applyJobEvent('job.completed', {
      jobId: id,
      kind: 'db.import_csv',
      result: { databaseId: DB },
    });
    applyJobEvent('job.progress', { jobId: id, kind: 'db.import_csv', progress: 50 });
    expect(useJobs.getState().jobs[id]).toMatchObject({
      done: true,
      progress: 100,
      result: { databaseId: DB },
    });
  });
  it('DB 캐시 키는 DB별로 묶인다', () => {
    expect(qk.dbRows(DB, VIEW, 'x').slice(0, 2)).toEqual(qk.dbRowsOf(DB));
  });
});
