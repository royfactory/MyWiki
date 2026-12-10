import { describe, expect, it } from 'vitest';
import { viaBasePath } from '../../lib/basePath';
import { diffRange } from './CollabTitle';
import { internalPageIdFromUrl } from './editorServices';
import { saveStatus, type CollabState } from './useCollab';

const base: CollabState = {
  status: 'connected',
  offline: false,
  synced: true,
  localReady: true,
  unsynced: 0,
  readOnly: false,
  forbidden: false,
  large: false,
  tooLarge: false,
  tooManyConnections: false,
  unmerged: null,
  expiredLocal: null,
  peers: [],
  restored: null,
};

describe('페이지 화면 도우미', () => {
  it('PAGE-02 제목 diff: 바뀐 구간만 Y.Text에 넣는다', () => {
    expect(diffRange('주간 회의', '주간 회의록')).toEqual({ index: 5, remove: 0, insert: '록' });
    expect(diffRange('주간 회의록', '회의록')).toEqual({ index: 0, remove: 3, insert: '' });
    expect(diffRange('abc', 'aXc')).toEqual({ index: 1, remove: 1, insert: 'X' });
    expect(diffRange('같음', '같음')).toBeNull();
  });

  it('B5 제목 diff: 같은 글자 옆에 넣으면 커서 위치(실제로 친 자리)를 쓴다', () => {
    // "제목-" 끝의 "-" 앞(커서 2)에서 "-"를 치면 → 앞쪽 index 2에 넣는다 (공통 접두사만 보면 3)
    expect(diffRange('제목-', '제목--', 3)).toEqual({ index: 2, remove: 0, insert: '-' });
    expect(diffRange('제목-', '제목--')).toEqual({ index: 3, remove: 0, insert: '-' });
    // 커서가 맞지 않으면 일반 diff
    expect(diffRange('abc', 'abXc', 0)).toEqual({ index: 2, remove: 0, insert: 'X' });
  });

  it('BLK-09 저장 상태: 저장됨 / 동기화 중 / 오프라인 — 변경 N개 대기', () => {
    expect(saveStatus(base).key).toBe('save.saved');
    expect(saveStatus({ ...base, unsynced: 2 })).toEqual({ key: 'save.syncing', count: 2 });
    expect(saveStatus({ ...base, status: 'disconnected', unsynced: 3 })).toEqual({
      key: 'save.offlinePending',
      count: 3,
    });
    expect(saveStatus({ ...base, status: 'disconnected' }).key).toBe('save.offline');
    expect(
      saveStatus({ ...base, status: 'connecting', synced: false, localReady: false }).key,
    ).toBe('save.connecting');
    // COL-03 브라우저 offline이면 다시 시도하느라 connecting이어도 오프라인
    expect(saveStatus({ ...base, status: 'connecting', offline: true, unsynced: 2 })).toEqual({
      key: 'save.offlinePending',
      count: 2,
    });
    expect(saveStatus({ ...base, offline: true }).key).toBe('save.offline');
  });

  it('BLK-07 내부 페이지 URL → pageId (같은 origin + base만)', () => {
    const id = '0193b6a0-0000-7000-8000-000000000201';
    expect(
      internalPageIdFromUrl(`http://localhost:3000/p/${id}`, 'http://localhost:3000', '/'),
    ).toBe(id);
    expect(
      internalPageIdFromUrl(
        `https://x.net/code/ports/5280/p/${id}`,
        'https://x.net',
        '/code/ports/5280/',
      ),
    ).toBe(id);
    expect(internalPageIdFromUrl(`https://evil.com/p/${id}`, 'https://x.net', '/')).toBeNull();
    expect(internalPageIdFromUrl(`/p/${id}`, 'http://localhost:3000', '/')).toBe(id);
    expect(internalPageIdFromUrl('/p/nope', 'http://localhost:3000', '/')).toBeNull();
  });

  it('UX-08 서명 URL: 내부 주소(localhost)는 이 화면의 프록시 경로로', () => {
    expect(viaBasePath('http://localhost:8433/libro-dev/a.png?X-Amz-Signature=1')).toBe(
      '/s3/libro-dev/a.png?X-Amz-Signature=1',
    );
    expect(viaBasePath('http://localhost:4200/api/v1/files/1/raw?sig=a')).toBe(
      '/api/v1/files/1/raw?sig=a',
    );
    expect(viaBasePath('/api/v1/files/1/raw?sig=a')).toBe('/api/v1/files/1/raw?sig=a');
    expect(viaBasePath('https://cdn.sae-a.com/x.png')).toBe('https://cdn.sae-a.com/x.png');
  });
});
