import { redactUrl } from './config.js';
import { denyDeviceSelection } from './devices.js';
import {
  decideFrameNavigation,
  decideNavigation,
  decideWindowOpen,
  isInApp,
  type NavigationPolicy,
} from './navigation.js';

// DESK-01 모든 webContents에 거는 이동·새 창 규칙 (app.on('web-contents-created')).
// - 앱 창(셸이 만든 BrowserWindow): 허용 범위는 창 안, 밖은 기본 브라우저, iframe은 웹 앱 안만
// - 그 밖의 webContents(앞으로 생길 게스트 등): 새 창은 언제나 거부, 이동은 웹 앱 안만. 기본 브라우저로도 넘기지 않는다
// 앱 창인지는 이벤트 때 판단한다(web-contents-created는 BrowserWindow 생성자 안에서 불려 그때는 아직 모른다)

interface NavEvent {
  url: string;
  isMainFrame?: boolean;
  preventDefault(): void;
}
type Handler = (e: NavEvent) => void;

export interface GuardedContents {
  id: number;
  on(event: 'will-navigate' | 'will-redirect' | 'will-frame-navigate', l: Handler): unknown;
  on(event: 'will-attach-webview', l: (e: { preventDefault(): void }) => void): unknown;
  setWindowOpenHandler(
    h: (d: { url: string; referrer: { url: string } }) => { action: 'deny' },
  ): void;
  downloadURL(url: string): void;
}

export interface GuardDeps {
  policy: NavigationPolicy;
  /** 이 webContents가 셸이 만든 앱 창의 것인지 */
  isAppWindow(id: number): boolean;
  openExternal(url: string): void;
  /** DESK-03 웹 앱 주소를 새 앱 창으로 (opener의 webContents id) */
  openAppWindow(url: string, openerId: number): void;
  log(msg: string): void;
}

export function guardContents(contents: GuardedContents, d: GuardDeps): void {
  const app = () => d.isAppWindow(contents.id);
  const onNav: Handler = (e) => {
    if (!app()) {
      if (!isInApp(e.url, d.policy)) {
        d.log(`게스트 이동 막음 ${redactUrl(e.url)}`);
        e.preventDefault();
      }
      return;
    }
    if (e.isMainFrame === false) return; // iframe은 will-frame-navigate가 맡는다
    const r = decideNavigation(e.url, d.policy);
    if (r === 'allow') return;
    e.preventDefault();
    d.log(`앱 밖 이동 막음(${r}) ${redactUrl(e.url)}`);
    if (r === 'external') d.openExternal(e.url);
  };
  contents.on('will-navigate', onNav);
  contents.on('will-redirect', onNav);
  contents.on('will-frame-navigate', (e) => {
    if (e.isMainFrame) return; // 최상위 이동은 위 onNav
    if (decideFrameNavigation(e.url, d.policy) === 'block') {
      d.log(`iframe 이동 막음 ${redactUrl(e.url)}`);
      e.preventDefault();
    }
  });
  contents.on('will-attach-webview', (e) => e.preventDefault());
  denyDeviceSelection({ webContents: contents as never });
  contents.setWindowOpenHandler(({ url, referrer }) => {
    if (!app()) {
      d.log(`게스트 새 창 막음 ${redactUrl(url)}`);
      return { action: 'deny' };
    }
    const r = decideWindowOpen(url, d.policy, referrer.url);
    if (r === 'new-window') d.openAppWindow(url, contents.id);
    else if (r === 'download') contents.downloadURL(url);
    else if (r === 'external') d.openExternal(url);
    else d.log(`새 창 막음 ${redactUrl(url)}`);
    // 셸이 직접 BrowserWindow를 만든다(같은 webPreferences·규칙). Chromium 기본 새 창은 쓰지 않는다
    return { action: 'deny' };
  });
}
