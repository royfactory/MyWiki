import type { NotificationDto } from '@libro/shared';
import type { LibroDesktopBridge } from '@libro/shared/desktop/bridge';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  desktopAppLink,
  desktopBridge,
  desktopTargetPath,
  notificationTarget,
  notifyDesktop,
  openPageInNewWindow,
  syncDesktopLanguage,
} from './desktop';

const P = '0193a1b2-0000-7000-8000-000000000001';
const T = '0193a1b2-0000-7000-8000-000000000002';

function fakeBridge(): LibroDesktopBridge & { [k: string]: unknown } {
  return {
    version: '0.1.0',
    platform: 'win32',
    getInfo: vi.fn(),
    showNotification: vi.fn().mockResolvedValue(undefined),
    setBadge: vi.fn().mockResolvedValue(undefined),
    openWindow: vi.fn().mockResolvedValue(undefined),
    setLanguage: vi.fn().mockResolvedValue(undefined),
    onNotificationClick: vi.fn(() => () => {}),
    onDeepLink: vi.fn(() => () => {}),
  };
}

const noti = (over: Partial<NotificationDto> = {}): NotificationDto =>
  ({
    id: '0193a1b2-0000-7000-8000-0000000000aa',
    type: 'mention',
    accessible: true,
    pageId: P,
    page: null,
    threadId: T,
    commentId: null,
    actors: [],
    actorCount: 1,
    data: { blockId: 'blk_1' },
    readAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...over,
  }) as unknown as NotificationDto;

afterEach(() => {
  delete window.libroDesktop;
});

describe('NOTI-04 DESK-02·03 데스크톱 연동', () => {
  it('브리지가 없으면 브라우저 (아무 것도 하지 않는다)', () => {
    expect(desktopBridge()).toBeNull();
    expect(() => notifyDesktop(noti(), { title: 'a', pageTitle: 'b' })).not.toThrow();
  });
  it('NOTI-04 새 알림 → OS 알림, 대상은 페이지·스레드·블록', () => {
    const d = fakeBridge();
    window.libroDesktop = d;
    const n = noti();
    notifyDesktop(n, { title: '김세아님이 멘션했습니다', pageTitle: '회의록' });
    expect(d.showNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        tag: `n:${n.id}:${n.updatedAt}`,
        title: '김세아님이 멘션했습니다',
        body: '회의록',
        target: { pageId: P, threadId: T, blockId: 'blk_1' },
      }),
    );
  });
  it('읽은 알림·오래된 알림(재연결 재전송)은 띄우지 않는다, 볼 수 없는 페이지는 대상 없음', () => {
    const d = fakeBridge();
    window.libroDesktop = d;
    notifyDesktop(noti({ readAt: new Date().toISOString() }), { title: 'a', pageTitle: '' });
    notifyDesktop(noti({ updatedAt: new Date(Date.now() - 3_600_000).toISOString() }), {
      title: 'a',
      pageTitle: '',
    });
    expect(d.showNotification).not.toHaveBeenCalled();
    expect(notificationTarget(noti({ accessible: false }))).toBeNull();
  });
  it('DESK-03 이동 경로·새 창·딥링크', () => {
    expect(desktopTargetPath({ pageId: P, threadId: T, blockId: 'b1' })).toBe(
      `/p/${P}?thread=${T}#b-b1`,
    );
    expect(desktopAppLink(P)).toBe(`saealibro://p/${P}`);
    const d = fakeBridge();
    window.libroDesktop = d;
    openPageInNewWindow(P);
    expect(d.openWindow).toHaveBeenCalledWith({ target: { pageId: P } });
  });
  it('DESK-03 브라우저에서는 새 탭', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    openPageInNewWindow(P);
    expect(open).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`/p/${P}$`)),
      '_blank',
      'noopener',
    );
    open.mockRestore();
  });
  it('UX-02 셸 언어: 있으면 보내고, 이전 셸(setLanguage 없음)·브라우저는 건너뛴다', () => {
    expect(() => syncDesktopLanguage('en')).not.toThrow();
    const d = fakeBridge();
    window.libroDesktop = d;
    syncDesktopLanguage('en');
    expect(d.setLanguage).toHaveBeenCalledWith({ language: 'en' });
    const old = fakeBridge();
    delete (old as { setLanguage?: unknown }).setLanguage;
    window.libroDesktop = old;
    expect(() => syncDesktopLanguage('ko')).not.toThrow();
  });
});
