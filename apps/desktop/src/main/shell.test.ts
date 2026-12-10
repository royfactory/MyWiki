import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { packagingPlan } from '../../scripts/packaging-env.mjs';
import { normalizeBasePath, redactUrl, resolveConfig } from './config.js';
import { guardContents, type GuardedContents } from './contents-guard.js';
import {
  createTranslator,
  parseStoredLanguage,
  resolveShellLanguage,
  serializeSettings,
} from './i18n.js';
import { drawAppIcon, drawOverlayBadge } from './icons.js';
import {
  NotificationDedup,
  PushListeners,
  badgeText,
  cascadeBounds,
  deepLinkFromArgv,
  resetListenersOnDocumentChange,
  updatesEnabled,
} from './lifecycle.js';
import { buildMenuTemplate } from './menu.js';
import {
  decideFrameNavigation,
  decideNavigation,
  decideWindowOpen,
  isTrustedSender,
  pageIdFromAppUrl,
} from './navigation.js';
import { isPermissionAllowed } from './permissions.js';

const P = '0193a1b2-0000-7000-8000-000000000001';
const WEB = 'https://libro.sae-a.test';
const policy = { webOrigin: WEB, basePath: '/wiki/', authOrigins: ['https://login.sae-a.test'] };

describe('DESK-01 설정', () => {
  it('개발 실행은 환경변수, 설치된 앱은 빌드 값만', () => {
    const env = {
      LIBRO_WEB_ORIGIN: 'http://localhost:5280',
      LIBRO_DESKTOP_BASE_PATH: '/code/ports/5280',
    };
    expect(resolveConfig({ built: {}, env, packaged: false })).toMatchObject({
      webOrigin: 'http://localhost:5280',
      basePath: '/code/ports/5280/',
      appUrl: 'http://localhost:5280/code/ports/5280/',
    });
    expect(resolveConfig({ built: { LIBRO_WEB_ORIGIN: WEB }, env, packaged: true }).webOrigin).toBe(
      WEB,
    );
    expect(() => resolveConfig({ built: {}, env: {}, packaged: true })).toThrow(/LIBRO_WEB_ORIGIN/);
  });
  it('설치된 앱은 https만, 루프백 아닌 http·계정 정보·경로 붙은 origin은 거부', () => {
    expect(() =>
      resolveConfig({
        built: { LIBRO_WEB_ORIGIN: 'http://localhost:5280' },
        env: {},
        packaged: true,
      }),
    ).toThrow(/https/);
    expect(() =>
      resolveConfig({ built: {}, env: { LIBRO_WEB_ORIGIN: 'http://10.0.0.1' }, packaged: false }),
    ).toThrow();
    expect(() =>
      resolveConfig({
        built: {},
        env: { LIBRO_WEB_ORIGIN: 'https://a:b@x.test' },
        packaged: false,
      }),
    ).toThrow();
    expect(() =>
      resolveConfig({
        built: {},
        env: { LIBRO_WEB_ORIGIN: 'https://x.test/wiki' },
        packaged: false,
      }),
    ).toThrow(/BASE_PATH/);
  });
  it('base path 정규화, 이상한 경로 거부', () => {
    expect(normalizeBasePath(undefined)).toBe('/');
    expect(normalizeBasePath('code/ports/5280/')).toBe('/code/ports/5280/');
    expect(() => normalizeBasePath('/a/../b')).toThrow();
    expect(() => normalizeBasePath('/a?x=1')).toThrow();
  });
  it('로그에는 origin + 경로만', () => {
    expect(redactUrl(`${WEB}/wiki/p/${P}?token=x#y`)).toBe(`${WEB}/wiki/p/${P}`);
  });
});

describe('DESK-01 이동 규칙 (origin + base path)', () => {
  it('앱 안은 창 안, base path 밖·다른 origin은 기본 브라우저, 이상한 스킴은 막는다', () => {
    expect(decideNavigation(`${WEB}/wiki/p/${P}`, policy)).toBe('allow');
    expect(decideNavigation(`${WEB}/wiki`, policy)).toBe('allow');
    expect(decideNavigation('https://login.sae-a.test/authorize', policy)).toBe('allow');
    expect(decideNavigation(`${WEB}/other`, policy)).toBe('external');
    expect(decideNavigation(`${WEB}/wikix/p`, policy)).toBe('external');
    expect(decideNavigation('https://example.com/', policy)).toBe('external');
    expect(decideNavigation('mailto:a@sae-a.test', policy)).toBe('external');
    for (const u of [
      'file:///etc/passwd',
      'javascript:alert(1)',
      `blob:${WEB}/x`,
      'saealibro://p/x',
    ])
      expect(decideNavigation(u, policy)).toBe('block');
    expect(decideNavigation(`https://u:p@${WEB.slice(8)}/wiki/`, policy)).toBe('block');
  });
  it('iframe은 앱 안과 about:blank만', () => {
    expect(decideFrameNavigation('about:blank', policy)).toBe('allow');
    expect(decideFrameNavigation(`${WEB}/wiki/x`, policy)).toBe('allow');
    expect(decideFrameNavigation('https://example.com/', policy)).toBe('block');
  });
  it('DESK-03 새 창 요청: 앱 화면은 새 앱 창, API·파일은 내려받기, 밖은 브라우저', () => {
    expect(decideWindowOpen(`${WEB}/wiki/p/${P}`, policy)).toBe('new-window');
    expect(decideWindowOpen(`${WEB}/wiki/api/v1/files/x/download`, policy)).toBe('download');
    expect(decideWindowOpen(`${WEB}/wiki/s3/bucket/x`, policy)).toBe('download');
    expect(decideWindowOpen('https://example.com/', policy)).toBe('external');
    expect(decideWindowOpen('file:///x', policy)).toBe('block');
    // 앱 밖 페이지(로그인 IdP)가 여는 창은 앱 창을 만들지 않는다
    expect(decideWindowOpen(`${WEB}/wiki/p/${P}`, policy, 'https://login.sae-a.test/')).toBe(
      'block',
    );
    expect(decideWindowOpen('https://example.com/', policy, 'https://login.sae-a.test/')).toBe(
      'external',
    );
  });
  it('브리지 IPC는 앱 안 최상위 프레임만', () => {
    expect(isTrustedSender({ url: `${WEB}/wiki/`, isMainFrame: true }, policy)).toBe(true);
    expect(isTrustedSender({ url: `${WEB}/wiki/`, isMainFrame: false }, policy)).toBe(false);
    expect(isTrustedSender({ url: `${WEB}/other`, isMainFrame: true }, policy)).toBe(false);
    expect(isTrustedSender({ url: 'https://login.sae-a.test/', isMainFrame: true }, policy)).toBe(
      false,
    );
    expect(isTrustedSender(null, policy)).toBe(false);
  });
  it('지금 주소에서 페이지 ID', () => {
    expect(pageIdFromAppUrl(`${WEB}/wiki/p/${P.toUpperCase()}?thread=x#b-1`, policy)).toBe(P);
    expect(pageIdFromAppUrl(`${WEB}/wiki/inbox`, policy)).toBeNull();
    expect(pageIdFromAppUrl(`${WEB}/p/${P}`, policy)).toBeNull();
  });
});

describe('DESK-01 webContents 규칙', () => {
  function fake(id = 1) {
    const handlers: Record<string, ((e: never) => void)[]> = {};
    let openHandler: ((d: { url: string; referrer: { url: string } }) => unknown) | null = null;
    const c: GuardedContents & { emit(ev: string, e: unknown): void; open(url: string): unknown } =
      {
        id,
        on: ((ev: string, l: (e: never) => void) => {
          (handlers[ev] ??= []).push(l);
        }) as GuardedContents['on'],
        setWindowOpenHandler: (h) => {
          openHandler = h as never;
        },
        downloadURL: vi.fn(),
        emit: (ev, e) => handlers[ev]?.forEach((l) => l(e as never)),
        open: (url) => openHandler!({ url, referrer: { url: '' } }),
      };
    return c;
  }
  it('앱 창: 밖은 막고 브라우저로, 새 창은 셸이 만든다(Chromium 새 창은 언제나 거부)', () => {
    const c = fake();
    const d = {
      policy,
      isAppWindow: () => true,
      openExternal: vi.fn(),
      openAppWindow: vi.fn(),
      log: vi.fn(),
    };
    guardContents(c, d);
    const ev = { url: 'https://example.com/', isMainFrame: true, preventDefault: vi.fn() };
    c.emit('will-navigate', ev);
    expect(ev.preventDefault).toHaveBeenCalled();
    expect(d.openExternal).toHaveBeenCalledWith('https://example.com/');
    expect(c.open(`${WEB}/wiki/p/${P}`)).toEqual({ action: 'deny' });
    expect(d.openAppWindow).toHaveBeenCalledWith(`${WEB}/wiki/p/${P}`, 1);
    c.open(`${WEB}/wiki/api/v1/files/1`);
    expect(c.downloadURL).toHaveBeenCalled();
    const wv = { preventDefault: vi.fn() };
    c.emit('will-attach-webview', wv);
    expect(wv.preventDefault).toHaveBeenCalled();
  });
  it('앱 창이 아닌 webContents: 새 창 거부, 앱 밖 이동은 브라우저로도 넘기지 않는다', () => {
    const c = fake(2);
    const d = {
      policy,
      isAppWindow: () => false,
      openExternal: vi.fn(),
      openAppWindow: vi.fn(),
      log: vi.fn(),
    };
    guardContents(c, d);
    const ev = { url: 'https://example.com/', isMainFrame: true, preventDefault: vi.fn() };
    c.emit('will-navigate', ev);
    expect(ev.preventDefault).toHaveBeenCalled();
    c.open(`${WEB}/wiki/p/${P}`);
    expect(d.openAppWindow).not.toHaveBeenCalled();
    expect(d.openExternal).not.toHaveBeenCalled();
  });
});

describe('DESK-01 권한 기본 거부', () => {
  it('클립보드 쓰기·전체 화면만, 앱 안에서만', () => {
    expect(isPermissionAllowed('clipboard-sanitized-write', `${WEB}/wiki/p/x`, policy)).toBe(true);
    expect(isPermissionAllowed('fullscreen', WEB, policy)).toBe(true);
    for (const p of ['notifications', 'media', 'geolocation', 'clipboard-read', 'openExternal'])
      expect(isPermissionAllowed(p, `${WEB}/wiki/`, policy)).toBe(false);
    expect(isPermissionAllowed('fullscreen', 'https://example.com/', policy)).toBe(false);
    expect(isPermissionAllowed('fullscreen', `${WEB}/other`, policy)).toBe(false);
    expect(isPermissionAllowed('fullscreen', undefined, policy)).toBe(false);
  });
});

describe('DESK-02·03 셸 로직', () => {
  it('실행 인자에서 마지막 딥링크', () => {
    expect(deepLinkFromArgv(['app', '--x', `saealibro://p/${P}`])).toEqual({ pageId: P });
    expect(deepLinkFromArgv(['app', 'saealibro://p/bad'])).toBeNull();
    expect(deepLinkFromArgv(['app'])).toBeNull();
  });
  it('push 구독 상태는 창마다, 새로 읽으면 지운다', () => {
    const l = new PushListeners();
    l.set(1, 'deep-link', true);
    expect(l.has(1, 'deep-link')).toBe(true);
    expect(l.has(1, 'notification-click')).toBe(false);
    expect(l.has(2, 'deep-link')).toBe(false);
    l.reset(1);
    expect(l.has(1, 'deep-link')).toBe(false);
  });
  it('DESK-02 구독은 문서가 실제로 바뀔 때(did-navigate)만 지운다 — 막힌 이동(did-start-navigation)은 아님', () => {
    const l = new PushListeners();
    const handlers: Record<string, (() => void)[]> = {};
    const contents = {
      id: 7,
      on: (ev: string, fn: () => void) => {
        (handlers[ev] ??= []).push(fn);
      },
    };
    resetListenersOnDocumentChange(contents, l);
    l.set(7, 'notification-click', true);
    expect(handlers['did-start-navigation']).toBeUndefined();
    handlers['did-navigate']!.forEach((f) => f());
    expect(l.has(7, 'notification-click')).toBe(false);
  });
  it('DESK-02 같은 알림은 창이 여럿이어도 한 번만', () => {
    const d = new NotificationDedup(1000);
    expect(d.admit('n:1', 0)).toBe(true);
    expect(d.admit('n:1', 500)).toBe(false);
    expect(d.admit('n:2', 500)).toBe(true);
    expect(d.admit('n:1', 1500)).toBe(true);
  });
  it('DESK-02 뱃지 글자', () => {
    expect(badgeText(0)).toBe('');
    expect(badgeText(7)).toBe('7');
    expect(badgeText(120)).toBe('99+');
  });
  it('DESK-03 새 창은 비켜 연다, 화면 밖이면 크기만', () => {
    const area = { x: 0, y: 0, width: 1920, height: 1080 };
    expect(cascadeBounds({ x: 10, y: 10, width: 1000, height: 700 }, area)).toEqual({
      x: 38,
      y: 38,
      width: 1000,
      height: 700,
    });
    expect(cascadeBounds({ x: 1800, y: 1060, width: 1000, height: 700 }, area)).toEqual({
      width: 1000,
      height: 700,
    });
    expect(cascadeBounds(null, area)).toEqual({});
  });
  it('DESK-04 자동 업데이트는 설치된 Windows·macOS + https 피드만', () => {
    const feed = 'https://updates.sae-a.test/libro/';
    expect(updatesEnabled({ packaged: true, platform: 'win32', feedUrl: feed })).toBe(true);
    expect(updatesEnabled({ packaged: true, platform: 'darwin', feedUrl: feed })).toBe(true);
    expect(updatesEnabled({ packaged: true, platform: 'linux', feedUrl: feed })).toBe(false);
    expect(updatesEnabled({ packaged: false, platform: 'win32', feedUrl: feed })).toBe(false);
    expect(updatesEnabled({ packaged: true, platform: 'win32', feedUrl: 'http://x.test/' })).toBe(
      false,
    );
    expect(updatesEnabled({ packaged: true, platform: 'win32', feedUrl: null })).toBe(false);
  });
});

describe('DESK-03 메뉴', () => {
  const t = createTranslator('ko');
  const handlers = {
    newWindow: vi.fn(),
    pageInNewWindow: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    openInBrowser: vi.fn(),
  };
  it('새 창 메뉴가 있고, Ctrl/Cmd+Enter는 웹에 남긴다', () => {
    const m = buildMenuTemplate({
      platform: 'win32',
      version: '0.1.0',
      devTools: false,
      t,
      handlers,
    });
    const all = JSON.stringify(m.map((x) => x.submenu));
    expect(m.map((x) => x.label)).toEqual(['파일', '편집', '보기', '창', '도움말']);
    expect(all).toContain('새 창');
    expect(all).not.toMatch(/"accelerator":"CmdOrCtrl\+Enter"/);
    expect(all).not.toContain('toggleDevTools');
  });
  it('macOS는 앱 메뉴가 맨 앞', () => {
    const m = buildMenuTemplate({
      platform: 'darwin',
      version: '0.1.0',
      devTools: true,
      t,
      handlers,
    });
    expect(m[0]!.label).toBe('세아리브로');
  });
});

describe('UX-02 셸 언어', () => {
  it('웹이 알려 준 저장값 → OS 언어 순서', () => {
    expect(resolveShellLanguage(null, 'ko-KR')).toBe('ko');
    expect(resolveShellLanguage(null, 'en-US')).toBe('en');
    expect(resolveShellLanguage(null, '')).toBe('ko');
    expect(resolveShellLanguage('en', 'ko-KR')).toBe('en');
    expect(resolveShellLanguage('ko', 'en-US')).toBe('ko');
  });
  it('settings.json: ko·en만 읽고, 깨진 값은 null', () => {
    expect(parseStoredLanguage(serializeSettings('en'))).toBe('en');
    for (const bad of [undefined, null, 'en', { language: 'ja' }, { language: 1 }, []])
      expect(parseStoredLanguage(bad)).toBeNull();
    expect(serializeSettings(null)).toEqual({ language: null });
  });
  it('영어 메뉴', () => {
    const m = buildMenuTemplate({
      platform: 'win32',
      version: '0.1.0',
      devTools: false,
      t: createTranslator('en'),
      handlers: {
        newWindow: vi.fn(),
        pageInNewWindow: vi.fn(),
        back: vi.fn(),
        forward: vi.fn(),
        openInBrowser: vi.fn(),
      },
    });
    expect(m.map((x) => x.label)).toEqual(['File', 'Edit', 'View', 'Window', 'Help']);
    expect(createTranslator('en')('unload.leave')).toBe('Leave Anyway');
  });
});

describe('06 §6 아이콘 · 패키징', () => {
  it('앱 아이콘: 가운데는 CI 블루, 오른쪽 아래는 흰 접힘, 바깥은 투명', () => {
    const r = drawAppIcon(256);
    const px = (x: number, y: number) => [
      ...r.data.subarray((y * 256 + x) * 4, (y * 256 + x) * 4 + 4),
    ];
    expect(px(60, 128)).toEqual([0, 119, 200, 255]);
    expect(px(196, 196)).toEqual([255, 255, 255, 255]);
    expect(px(2, 2)[3]).toBe(0);
    expect(px(225, 225)[3]).toBe(0); // 접혀서 잘린 귀퉁이
  });
  it('작업 표시줄 뱃지는 빨간 원', () => {
    const r = drawOverlayBadge('3', 16);
    expect(r.data[(8 * 16 + 1) * 4 + 0]).toBe(217);
  });
  it('배포 빌드는 origin·피드(https)·회사 심볼 원본이 없으면 실패, --dir는 통과', () => {
    const env = { LIBRO_WEB_ORIGIN: WEB, LIBRO_DESKTOP_UPDATE_FEED: 'https://u.sae-a.test/' };
    expect(packagingPlan(env, ['--win']).errors.join()).toMatch(/심볼 원본/);
    expect(packagingPlan(env, ['--win'], { brandSvgs: ['symbol.svg'] }).errors).toEqual([]);
    expect(packagingPlan({ LIBRO_WEB_ORIGIN: WEB }, ['--dir']).errors).toEqual([]);
    expect(packagingPlan({}, ['--dir']).errors.join()).toMatch(/LIBRO_WEB_ORIGIN/);
    expect(
      packagingPlan({ ...env, LIBRO_WEB_ORIGIN: 'http://localhost:5280' }, ['--dir']).errors.join(),
    ).toMatch(/https/);
    expect(packagingPlan(env, ['--linux'], { brandSvgs: ['s.svg'] }).errors.join()).toMatch(
      /Linux/,
    );
  });
  it('electron-builder: 앱 ID·스킴·퓨즈', () => {
    const y = readFileSync(new URL('../../electron-builder.yml', import.meta.url), 'utf8');
    expect(y).toContain('appId: com.sae-a.libro');
    expect(y).toContain('schemes: [saealibro]');
    expect(y).toMatch(/runAsNode: false/);
    expect(y).toMatch(/onlyLoadAppFromAsar: true/);
    expect(y).toMatch(/verifyUpdateCodeSignature: true/);
  });
});

describe('DESK-01 보안 설정이 코드에 그대로 있다', () => {
  const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8');
  const preload = readFileSync(new URL('../preload/preload.ts', import.meta.url), 'utf8');
  it('contextIsolation·sandbox 켬, nodeIntegration 끔', () => {
    expect(main).toMatch(/contextIsolation: true/);
    expect(main).toMatch(/nodeIntegration: false/);
    expect(main).toMatch(/sandbox: true/);
    expect(main).not.toMatch(/contextIsolation: false|sandbox: false|nodeIntegration: true/);
  });
  it('preload는 ipcRenderer·범용 invoke를 노출하지 않는다', () => {
    expect(preload).not.toMatch(/exposeInMainWorld\([^)]*ipcRenderer/);
    expect(preload).not.toMatch(/invoke:\s*\(/);
  });
});
