import { describe, expect, it } from 'vitest';
import {
  DESKTOP_APP_ID,
  DESKTOP_DEEPLINK_SCHEME,
  DESKTOP_IPC,
  DesktopBadgeArgs,
  DesktopListenArgs,
  DesktopOpenWindowArgs,
  DesktopSetLanguageArgs,
  DesktopShowNotificationArgs,
  desktopDeepLinkUrl,
  desktopPagePath,
  parseDesktopDeepLink,
} from './bridge.js';

const P = '0193a1b2-0000-7000-8000-000000000001';
const T = '0193a1b2-0000-7000-8000-000000000002';

describe('DESK-03 딥링크', () => {
  it('06 §11.2 식별자', () => {
    expect(DESKTOP_APP_ID).toBe('com.sae-a.libro');
    expect(DESKTOP_DEEPLINK_SCHEME).toBe('saealibro');
  });
  it('saealibro://p/<pageId>', () => {
    expect(parseDesktopDeepLink(`saealibro://p/${P}`)).toEqual({ pageId: P });
  });
  it('스킴 대소문자·끝 슬래시(Windows)·대문자 UUID를 받는다', () => {
    expect(parseDesktopDeepLink(`SAEALIBRO://p/${P.toUpperCase()}/`)).toEqual({ pageId: P });
  });
  it('만든 URL을 다시 파싱하면 같다', () => {
    expect(parseDesktopDeepLink(desktopDeepLinkUrl(P))).toEqual({ pageId: P });
  });
  it.each([
    ['다른 스킴', `https://p/${P}`],
    ['다른 경로', `saealibro://page/${P}`],
    ['UUID가 아님', 'saealibro://p/123'],
    ['인코딩된 경로 조작', `saealibro://p/${P}%2F..%2F`],
    ['남는 경로', `saealibro://p/${P}/x`],
    ['쿼리', `saealibro://p/${P}?next=https://evil.test`],
    ['조각', `saealibro://p/${P}#x`],
    ['너무 김', `saealibro://p/${P}/${'a'.repeat(300)}`],
    ['문자열 아님', 42],
  ])('%s → null', (_n, raw) => {
    expect(parseDesktopDeepLink(raw)).toBeNull();
  });
});

describe('DESK 브리지 인자 검증', () => {
  it('desktopPagePath: 페이지·스레드·블록', () => {
    expect(desktopPagePath({ pageId: P })).toBe(`p/${P}`);
    expect(desktopPagePath({ pageId: P, threadId: T, blockId: 'abc_1' })).toBe(
      `p/${P}?thread=${T}#b-abc_1`,
    );
  });
  it('DESK-02 알림 인자', () => {
    const ok = { tag: 'n:1', title: '김세아', body: '멘션했습니다', target: { pageId: P } };
    expect(DesktopShowNotificationArgs.parse(ok)).toEqual({
      ...ok,
      silent: false,
      target: { pageId: P, blockId: null, threadId: null },
    });
    expect(DesktopShowNotificationArgs.safeParse({ ...ok, title: '' }).success).toBe(false);
    expect(DesktopShowNotificationArgs.safeParse({ ...ok, body: 'x'.repeat(301) }).success).toBe(
      false,
    );
    expect(
      DesktopShowNotificationArgs.safeParse({ ...ok, target: { pageId: P, blockId: '"><x' } })
        .success,
    ).toBe(false);
    expect(DesktopShowNotificationArgs.safeParse({ ...ok, url: 'https://evil.test' }).success).toBe(
      false,
    );
  });
  it('DESK-02 뱃지는 0 이상의 정수', () => {
    expect(DesktopBadgeArgs.safeParse({ unreadCount: 3 }).success).toBe(true);
    expect(DesktopBadgeArgs.safeParse({ unreadCount: -1 }).success).toBe(false);
    expect(DesktopBadgeArgs.safeParse({ unreadCount: 1.5 }).success).toBe(false);
  });
  it('DESK-03 새 창은 페이지 대상만 (임의 URL 거부)', () => {
    expect(DesktopOpenWindowArgs.safeParse({ target: { pageId: P } }).success).toBe(true);
    expect(DesktopOpenWindowArgs.safeParse({ target: null }).success).toBe(true);
    expect(DesktopOpenWindowArgs.safeParse({ url: 'https://evil.test' }).success).toBe(false);
    expect(DesktopOpenWindowArgs.safeParse({ target: { pageId: '../x' } }).success).toBe(false);
  });
  it('listen 이벤트 이름과 IPC 채널이 겹치지 않는다', () => {
    expect(DesktopListenArgs.safeParse({ event: 'deep-link', active: true }).success).toBe(true);
    expect(DesktopListenArgs.safeParse({ event: 'x', active: true }).success).toBe(false);
    const names = Object.values(DESKTOP_IPC);
    expect(new Set(names).size).toBe(names.length);
  });
  it('UX-02 setLanguage는 ko·en만, 다른 값·키는 거부', () => {
    expect(DesktopSetLanguageArgs.safeParse({ language: 'ko' }).success).toBe(true);
    expect(DesktopSetLanguageArgs.safeParse({ language: 'en' }).success).toBe(true);
    for (const bad of [
      { language: 'ja' },
      { language: 'EN' },
      { language: null },
      {},
      { language: 'ko', x: 1 },
    ])
      expect(DesktopSetLanguageArgs.safeParse(bad).success).toBe(false);
  });
});
