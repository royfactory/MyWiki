import type { ExportJobDto, ImportJobDto } from '@libro/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '../../api/client';
import { applyIoJobEvent } from '../../api/io';
import { qk } from '../../api/keys';
import { routes } from '../../app/routes';
import { useSession } from '../../stores/session';
import { useUi } from '../../stores/ui';
import { BOOTSTRAP, json, ME, mockFetch, renderRoutes } from '../../test-utils';
import { notificationText } from '../notifications/NotificationList';
import { useDbDialogs } from '../database/actions';
import { useIoDialogs } from './common';

// 화면 전체(셸·라우터)를 그리는 흐름 테스트라 부하가 큰 VM에서는 기본 5초가 모자란다
vi.setConfig({ testTimeout: 20_000 });
const U = (n: number) => `0193b6a0-0000-7000-8000-0000000003${String(n).padStart(2, '0')}`;
const TS = BOOTSTRAP.teamspaces[0]!;

const importJob = (over: Partial<ImportJobDto> = {}): ImportJobDto => ({
  id: U(1),
  kind: 'markdown',
  status: 'queued',
  progress: 0,
  target: { teamspaceId: TS.id },
  sourceName: '회의록.zip',
  rootPageId: null,
  createdPageIds: [],
  report: null,
  error: null,
  retryable: false,
  createdAt: '2026-12-10T01:00:00Z',
  finishedAt: null,
  ...over,
});
const exportJob = (over: Partial<ExportJobDto> = {}): ExportJobDto => ({
  id: U(2),
  kind: 'pdf',
  pageId: U(9),
  status: 'queued',
  progress: 0,
  options: {
    includeChildren: false,
    includeAttachments: false,
    paper: 'A4',
    orientation: 'portrait',
    scale: 1,
  },
  fileName: null,
  size: null,
  pageCount: null,
  expiresAt: null,
  error: null,
  retryable: false,
  createdAt: '2026-12-10T02:00:00Z',
  finishedAt: null,
  ...over,
});

let calls: { url: string; init: RequestInit }[] = [];
let respond: (url: string, init: RequestInit) => Response | undefined = () => undefined;
let puts: { url: string; headers: Record<string, string> }[] = [];
let holdUpload = false;
let aborted = 0;

/** 업로드는 XHR(진행률) — 가짜 */
class FakeXhr {
  upload: { onprogress: ((e: ProgressEvent) => void) | null } = { onprogress: null };
  status = 0;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  private url = '';
  private headers: Record<string, string> = {};
  open(_m: string, url: string) {
    this.url = url;
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v;
  }
  abort() {
    aborted++;
    this.onabort?.();
  }
  send() {
    puts.push({ url: this.url, headers: this.headers });
    this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 } as ProgressEvent);
    this.status = 200;
    if (holdUpload) return; // H3 테스트: 업로드가 끝나지 않은 채로
    setTimeout(() => this.onload?.(), 0);
  }
}

function setup() {
  setSession({ accessToken: 'A', accessTokenExpiresAt: '2026-12-10T05:00:00Z', user: ME });
  useSession.setState({ status: 'authed', me: ME });
  puts = [];
  calls = mockFetch((url, init) => {
    const r = respond(url, init);
    if (r) return r;
    if (url.endsWith('/bootstrap')) return json(BOOTSTRAP);
    if (url.endsWith('/imports/uploads'))
      return json(
        {
          uploadId: U(50),
          upload: {
            method: 'PUT',
            url: 'http://localhost:8433/bucket/x?sig=1',
            headers: { 'content-type': 'application/zip' },
            expiresAt: '2026-12-10T03:00:00Z',
          },
        },
        201,
      );
    if (url.endsWith('/imports') && init.method === 'POST') return json(importJob(), 202);
    if (url.endsWith(`/imports/${U(1)}`)) return json(importJob());
    if (url.endsWith('/exports') && init.method === 'POST') return json(exportJob(), 202);
    if (url.endsWith(`/exports/${U(2)}`)) return json(exportJob());
    if (url.endsWith('/me/sidebar')) return json({ teamspaceOrder: [], hiddenTeamspaces: [] });
    return json({
      items: [],
      nextCursor: null,
      recentVisits: [],
      recentlyEdited: [],
      mentions: [],
      reviewsDue: [],
    });
  });
  globalThis.WebSocket = class {} as unknown as typeof WebSocket;
  globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
}

const file = (name: string, size = 10, type = '') => {
  const f = new File(['x'.repeat(Math.min(size, 10))], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
};

beforeEach(() => {
  window.matchMedia = ((q: string) => ({
    matches: q.includes('min-width: 1024px'),
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  useUi.setState({ sidebarCollapsed: false });
  useIoDialogs.setState({ dialog: null });
  useDbDialogs.setState({ csvNew: null });
  respond = () => undefined;
  holdUpload = false;
  aborted = 0;
});
afterEach(() => {
  setSession(null);
  useSession.setState({ status: 'loading', me: null });
});

describe('IO-01·02·03 가져오기 대화상자', () => {
  it('IO-01 팀스페이스 메뉴 "가져오기" → zip 업로드 진행 → POST /imports {target} → job.progress → 결과 요약·경고 상세·권한 안내 → 열기', async () => {
    setup();
    const { qc, router } = renderRoutes(routes, '/');
    await userEvent.click(
      await screen.findByRole('button', { name: `팀스페이스 메뉴: ${TS.name}` }),
    );
    await userEvent.click(await screen.findByRole('menuitem', { name: '가져오기' }));
    const dlg = await screen.findByRole('dialog', { name: '가져오기' });
    expect(within(dlg).getByRole('radio', { name: 'Markdown' })).toBeChecked();
    await userEvent.upload(within(dlg).getByLabelText('파일 고르기'), file('회의록.zip', 2048));
    expect(within(dlg).getByText(/회의록\.zip/)).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole('button', { name: '가져오기' }));
    await waitFor(() => {
      const p = calls.find((c) => c.url.endsWith('/imports') && c.init.method === 'POST')!;
      expect(JSON.parse(String(p.init.body))).toEqual({
        kind: 'markdown',
        uploadId: U(50),
        target: { teamspaceId: TS.id },
      });
    });
    // 서명 URL의 내부 주소는 base 경로 중계로, 받은 헤더 그대로
    expect(puts[0]!.url).toContain('s3/bucket/x?sig=1');
    expect(puts[0]!.headers['content-type']).toBe('application/zip');
    const up = JSON.parse(String(calls.find((c) => c.url.endsWith('/imports/uploads'))!.init.body));
    expect(up).toEqual({ kind: 'markdown', name: '회의록.zip', size: 2048 });

    act(() =>
      applyIoJobEvent(qc, 'job.progress', {
        jobId: U(1),
        kind: 'io.import',
        progress: 40,
        status: 'running',
      }),
    );
    expect(
      await within(dlg).findByRole('progressbar', { name: '가져오기 진행률' }),
    ).toHaveAttribute('aria-valuenow', '40');

    act(() =>
      applyIoJobEvent(qc, 'job.completed', {
        jobId: U(1),
        kind: 'io.import',
        job: importJob({
          status: 'done',
          progress: 100,
          rootPageId: U(30),
          report: {
            pageCount: 3,
            fileCount: 2,
            warnings: [{ code: 'missing_target', count: 1, details: ['없는/파일.md'] }],
          },
        }),
      }),
    );
    expect(
      await within(dlg).findByText('페이지 3개, 파일 2개를 가져왔습니다.'),
    ).toBeInTheDocument();
    expect(dlg).toHaveTextContent('권한은 가져오지 않았습니다');
    const warn = within(dlg).getByRole('button', { name: /링크 1개는 글자로/ });
    expect(warn).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(warn);
    expect(within(dlg).getByText('없는/파일.md')).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole('button', { name: '열기' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${U(30)}`));
  });

  it('IO-02 확장자·크기 사전 검사 (Word .docx만, 50MB)', async () => {
    setup();
    renderRoutes(routes, '/');
    await screen.findByRole('navigation', { name: '사이드바' });
    act(() => useIoDialogs.getState().openImport({ kind: 'private' }));
    const dlg = await screen.findByRole('dialog', { name: '가져오기' });
    await userEvent.click(within(dlg).getByRole('radio', { name: 'Word' }));
    const input = within(dlg).getByLabelText('파일 고르기');
    await userEvent.upload(input, file('a.pdf'), { applyAccept: false });
    expect(within(dlg).getByRole('alert')).toHaveTextContent('.docx 파일만');
    await userEvent.upload(input, file('큰.docx', 51 * 1024 * 1024));
    expect(within(dlg).getByRole('alert')).toHaveTextContent('최대 50MB');
    expect(within(dlg).getByRole('button', { name: '가져오기' })).toBeDisabled();
    expect(calls.some((c) => c.url.includes('/imports'))).toBe(false);
  });

  it('IO-01 페이지에서 가져오기: 덧붙이기·바꾸기는 .md·.docx만, zip이면 하위로', async () => {
    setup();
    renderRoutes(routes, '/');
    await screen.findByRole('navigation', { name: '사이드바' });
    act(() =>
      useIoDialogs
        .getState()
        .openImport({ kind: 'page', pageId: U(9), title: '회의', mode: 'append' }),
    );
    const dlg = await screen.findByRole('dialog', { name: '가져오기' });
    expect(within(dlg).getByRole('radio', { name: '이 페이지 끝에 덧붙이기' })).toBeChecked();
    await userEvent.upload(within(dlg).getByLabelText('파일 고르기'), file('묶음.zip'));
    expect(within(dlg).getByRole('radio', { name: '이 페이지 아래 하위 페이지로' })).toBeChecked();
    expect(within(dlg).getByRole('radio', { name: '이 페이지 본문 바꾸기' })).toBeDisabled();
    await userEvent.upload(within(dlg).getByLabelText('파일 고르기'), file('메모.md'));
    await userEvent.click(within(dlg).getByRole('radio', { name: '이 페이지 본문 바꾸기' }));
    await userEvent.click(within(dlg).getByRole('button', { name: '가져오기' }));
    await waitFor(() => {
      const p = calls.find((c) => c.url.endsWith('/imports') && c.init.method === 'POST')!;
      expect(JSON.parse(String(p.init.body)).target).toEqual({ pageId: U(9), mode: 'replace' });
    });
  });

  it('IO-06 동시 작업 초과 429 JOB_LIMIT 안내, CSV는 데이터베이스 가져오기로 안내', async () => {
    setup();
    respond = (url, init) =>
      url.endsWith('/imports') && init.method === 'POST'
        ? json({ error: { code: 'JOB_LIMIT', message: 'x', details: { max: 3 } } }, 429)
        : undefined;
    renderRoutes(routes, '/');
    await screen.findByRole('navigation', { name: '사이드바' });
    act(() => useIoDialogs.getState().openImport({ kind: 'private' }));
    const dlg = await screen.findByRole('dialog', { name: '가져오기' });
    await userEvent.upload(within(dlg).getByLabelText('파일 고르기'), file('a.md'));
    await userEvent.click(within(dlg).getByRole('button', { name: '가져오기' }));
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('진행 중인 작업이 3개');
    await userEvent.click(within(dlg).getByRole('radio', { name: 'CSV' }));
    expect(within(dlg).getByRole('note')).toHaveTextContent('데이터베이스');
    await userEvent.click(
      within(dlg).getByRole('button', { name: 'CSV로 새 데이터베이스 만들기' }),
    );
    expect(useDbDialogs.getState().csvNew).toEqual({ private: true });
  });

  it('IO-06 실패하면 원인 문구(io.error.<code>)와 다시 시도', async () => {
    setup();
    respond = (url, init) =>
      url.endsWith(`/imports/${U(1)}/retry`) && init.method === 'POST'
        ? json(importJob({ status: 'queued' }))
        : undefined;
    const { qc } = renderRoutes(routes, '/');
    await screen.findByRole('navigation', { name: '사이드바' });
    act(() => useIoDialogs.getState().openImport({ kind: 'private' }));
    const dlg = await screen.findByRole('dialog', { name: '가져오기' });
    await userEvent.upload(within(dlg).getByLabelText('파일 고르기'), file('a.md'));
    await userEvent.click(within(dlg).getByRole('button', { name: '가져오기' }));
    await within(dlg).findByRole('progressbar');
    act(() =>
      applyIoJobEvent(qc, 'job.completed', {
        jobId: U(1),
        kind: 'io.import',
        job: importJob({
          status: 'failed',
          retryable: true,
          error: { code: 'IO_INVALID_FILE', message: 'x' },
        }),
      }),
    );
    expect(await within(dlg).findByText(/깨진 파일/)).toBeInTheDocument();
    expect(within(dlg).getByRole('status')).toHaveTextContent('가져오지 못했습니다.');
    await userEvent.click(within(dlg).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/retry'))).toBe(true));
  });
});

describe('관리·M5 디자인 검토 (IO)', () => {
  it('H3 업로드 중에는 "업로드 취소"(닫기·Esc도 확인 후 취소), 작업이 생긴 뒤에만 "닫고 계속 진행"', async () => {
    setup();
    holdUpload = true;
    renderRoutes(routes, '/');
    await screen.findByRole('navigation', { name: '사이드바' });
    act(() => useIoDialogs.getState().openImport({ kind: 'private' }));
    const dlg = await screen.findByRole('dialog', { name: '가져오기' });
    await userEvent.upload(within(dlg).getByLabelText('파일 고르기'), file('a.md'));
    await userEvent.click(within(dlg).getByRole('button', { name: '가져오기' }));
    // M3: 단계가 바뀌면 상시 상태 영역으로 포커스
    const status = await within(dlg).findByRole('status');
    await waitFor(() => expect(status).toHaveTextContent('a.md 올리는 중'));
    expect(within(dlg).queryByRole('button', { name: '닫고 계속 진행' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    const confirm = await screen.findByRole('dialog', { name: '업로드를 취소할까요?' });
    await userEvent.click(within(confirm).getByRole('button', { name: '계속 올리기' }));
    expect(screen.getByRole('dialog', { name: '가져오기' })).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole('button', { name: '업로드 취소' }));
    await userEvent.click(
      within(await screen.findByRole('dialog', { name: '업로드를 취소할까요?' })).getByRole(
        'button',
        { name: '업로드 취소' },
      ),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(aborted).toBe(1);
    expect(calls.some((c) => c.url.endsWith('/imports') && c.init.method === 'POST')).toBe(false);
  });

  it('M3 가져오기가 끝나면 기본 동작("열기")으로 포커스', async () => {
    setup();
    const { qc } = renderRoutes(routes, '/');
    await screen.findByRole('navigation', { name: '사이드바' });
    act(() => useIoDialogs.getState().openImport({ kind: 'private' }));
    const dlg = await screen.findByRole('dialog', { name: '가져오기' });
    await userEvent.upload(within(dlg).getByLabelText('파일 고르기'), file('a.md'));
    await userEvent.click(within(dlg).getByRole('button', { name: '가져오기' }));
    await within(dlg).findByRole('button', { name: '닫고 계속 진행' });
    act(() =>
      applyIoJobEvent(qc, 'job.completed', {
        jobId: U(1),
        kind: 'io.import',
        job: importJob({
          status: 'done',
          progress: 100,
          rootPageId: U(30),
          report: { pageCount: 1, fileCount: 0, warnings: [] },
        }),
      }),
    );
    const open = await within(dlg).findByRole('button', { name: '열기' });
    await waitFor(() => expect(open).toHaveFocus());
    expect(within(dlg).getByRole('status')).toHaveTextContent('가져오기를 마쳤습니다.');
  });
});

describe('IO-04·05 내보내기', () => {
  it('IO-05 PDF 옵션(하위 포함·용지·방향·배율) → 진행 → 다운로드 URL·24시간 안내', async () => {
    setup();
    respond = (url) =>
      url.endsWith(`/exports/${U(2)}/download`)
        ? json({ url: '/api/v1/files/x?sig=1', expiresAt: '2026-12-11T02:00:00Z' })
        : undefined;
    const { qc } = renderRoutes(routes, '/');
    await screen.findByRole('navigation', { name: '사이드바' });
    act(() => useIoDialogs.getState().openExport(U(9), '분기 보고서'));
    const dlg = await screen.findByRole('dialog', { name: '내보내기' });
    expect(within(dlg).getByRole('radio', { name: 'PDF' })).toBeChecked();
    await userEvent.click(within(dlg).getByRole('checkbox', { name: '하위 페이지 포함' }));
    await userEvent.selectOptions(within(dlg).getByRole('combobox', { name: '용지' }), 'Letter');
    await userEvent.selectOptions(within(dlg).getByRole('combobox', { name: '방향' }), 'landscape');
    await userEvent.selectOptions(within(dlg).getByRole('combobox', { name: '배율' }), '0.75');
    await userEvent.click(within(dlg).getByRole('button', { name: '내보내기' }));
    await waitFor(() => {
      const p = calls.find((c) => c.url.endsWith('/exports') && c.init.method === 'POST')!;
      expect(JSON.parse(String(p.init.body))).toEqual({
        kind: 'pdf',
        pageId: U(9),
        options: {
          includeChildren: true,
          includeAttachments: false,
          paper: 'Letter',
          orientation: 'landscape',
          scale: 0.75,
        },
      });
    });
    act(() =>
      applyIoJobEvent(qc, 'job.completed', {
        jobId: U(2),
        kind: 'io.export',
        job: exportJob({
          status: 'done',
          progress: 100,
          fileName: '분기 보고서.pdf',
          size: 2048,
          pageCount: 2,
          expiresAt: '2026-12-11T02:00:00Z',
        }),
      }),
    );
    expect(await within(dlg).findByText(/분기 보고서\.pdf/)).toBeInTheDocument();
    expect(dlg).toHaveTextContent('까지 받을 수 있습니다');
    await userEvent.click(within(dlg).getByRole('button', { name: '다운로드' }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/download'))).toBe(true));
  });

  it('IO-04 Markdown이면 첨부 포함 선택이 보이고 PDF 옵션은 숨김', async () => {
    setup();
    renderRoutes(routes, '/');
    await screen.findByRole('navigation', { name: '사이드바' });
    act(() => useIoDialogs.getState().openExport(U(9), '문서'));
    const dlg = await screen.findByRole('dialog', { name: '내보내기' });
    await userEvent.click(within(dlg).getByRole('radio', { name: 'Markdown' }));
    expect(within(dlg).queryByRole('combobox', { name: '용지' })).toBeNull();
    await userEvent.click(within(dlg).getByRole('checkbox', { name: '첨부 파일 포함' }));
    await userEvent.click(within(dlg).getByRole('button', { name: '내보내기' }));
    await waitFor(() => {
      const p = calls.find((c) => c.url.endsWith('/exports') && c.init.method === 'POST')!;
      expect(JSON.parse(String(p.init.body))).toMatchObject({
        kind: 'markdown',
        options: { includeAttachments: true, includeChildren: false },
      });
    });
  });
});

describe('IO-06 작업 상태', () => {
  it('IO-06 이벤트 반영은 멱등: 완료 뒤 늦은 progress는 되돌리지 않고, 같은 이벤트 두 번도 같다', () => {
    const qc = new QueryClient();
    qc.setQueryData(qk.importJob(U(1)), importJob({ status: 'running', progress: 30 }));
    const done = {
      jobId: U(1),
      kind: 'io.import',
      job: importJob({ status: 'done', progress: 100 }),
    };
    applyIoJobEvent(qc, 'job.completed', done);
    applyIoJobEvent(qc, 'job.completed', done);
    applyIoJobEvent(qc, 'job.progress', {
      jobId: U(1),
      kind: 'io.import',
      progress: 50,
      status: 'running',
    });
    expect(qc.getQueryData<ImportJobDto>(qk.importJob(U(1)))).toMatchObject({
      status: 'done',
      progress: 100,
    });
    // DB 작업 등 다른 종류는 건드리지 않는다
    expect(applyIoJobEvent(qc, 'job.progress', { jobId: U(3), kind: 'db.csv_import' })).toBe(false);
  });

  it('IO-06 내 작업: 상태·재시도·다운로드·만료, ?job=으로 그 행에 포커스', async () => {
    setup();
    respond = (url) => {
      if (url.includes('/imports?'))
        return json({
          items: [
            importJob({
              status: 'failed',
              retryable: true,
              error: { code: 'IO_SOURCE_EXPIRED', message: 'x' },
            }),
          ],
        });
      if (url.includes('/exports?'))
        return json({
          items: [
            exportJob({
              status: 'done',
              fileName: '보고서.pdf',
              size: 1000,
              expiresAt: '2999-01-01T00:00:00Z',
            }),
            exportJob({
              id: U(3),
              kind: 'markdown',
              status: 'done',
              fileName: '옛.md',
              expiresAt: '2000-01-01T00:00:00Z',
            }),
          ],
        });
      return undefined;
    };
    renderRoutes(routes, `/jobs?job=${U(2)}`);
    const list = await screen.findByRole('list', { name: '내 작업' });
    const failed = within(list).getByRole('listitem', { name: /Markdown 가져오기, 회의록\.zip/ });
    expect(failed).toHaveTextContent('원본 보관 기간(24시간)이 지났습니다');
    expect(within(failed).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    const pdf = within(list).getByRole('listitem', { name: /PDF 내보내기, 보고서\.pdf/ });
    await waitFor(() => expect(pdf).toHaveFocus());
    expect(within(pdf).getByRole('button', { name: '다운로드' })).toBeInTheDocument();
    const old = within(list).getByRole('listitem', { name: /옛\.md/ });
    expect(old).toHaveTextContent('만료됨');
    expect(within(old).queryByRole('button', { name: '다운로드' })).toBeNull();
  });

  it('IO-06 job_done 알림 문구 (종류·결과별)', () => {
    const base = {
      id: U(60),
      type: 'job_done' as const,
      accessible: true,
      actors: [],
      actorCount: 0,
    };
    const n = (jobKind: 'import' | 'export', jobStatus: 'done' | 'failed') =>
      ({ ...base, data: { jobId: U(1), jobKind, jobStatus } }) as unknown as Parameters<
        typeof notificationText
      >[0];
    expect(notificationText(n('import', 'done'))).toBe('가져오기를 마쳤습니다');
    expect(notificationText(n('export', 'done'))).toBe('내보낸 파일이 준비되었습니다');
    expect(notificationText(n('export', 'failed'))).toBe('내보내기에 실패했습니다');
  });
});
