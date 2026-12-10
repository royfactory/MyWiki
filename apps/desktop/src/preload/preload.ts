import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { DESKTOP_BRIDGE_NAME, DESKTOP_IPC, type DesktopPushEvent } from '@libro/shared/desktop/ipc';
import type {
  DesktopDeepLink,
  DesktopPageTarget,
  DesktopPlatform,
  LibroDesktopBridge,
} from '@libro/shared/desktop/bridge';

// window.libroDesktop (04 §3.2). 필요한 함수만 노출한다 — ipcRenderer나 범용 invoke(channel)은 내보내지 않는다.
// 인자 검증은 main이 한다(여기서 검증해도 렌더러가 우회할 수 있다).
// 웹 앱(origin + base path)이 아닌 페이지(로그인 IdP 등)에는 브리지를 노출하지 않는다.
// sandbox preload는 zod를 묶지 않는다(타입과 상수만 가져온다)

function arg(name: string): string {
  const prefix = `--libro-${name}=`;
  return process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length) ?? '';
}

const webOrigin = arg('web-origin');
const basePath = arg('base-path') || '/';
const version = arg('version');
const platform = arg('platform') as DesktopPlatform;

/** push 이벤트: 처음 듣기 시작하면 main에 알리고, 모두 그만두면 다시 알린다 */
function subscribe<T>(event: DesktopPushEvent, channel: string, cb: (v: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, v: T) => cb(v);
  const before = ipcRenderer.listenerCount(channel);
  ipcRenderer.on(channel, listener);
  if (before === 0) void ipcRenderer.invoke(DESKTOP_IPC.listen, { event, active: true });
  let done = false;
  return () => {
    if (done) return;
    done = true;
    ipcRenderer.removeListener(channel, listener);
    if (ipcRenderer.listenerCount(channel) === 0)
      void ipcRenderer.invoke(DESKTOP_IPC.listen, { event, active: false });
  };
}

const bridge: LibroDesktopBridge = {
  version,
  platform,
  getInfo: () => ipcRenderer.invoke(DESKTOP_IPC.getInfo),
  showNotification: (a) => ipcRenderer.invoke(DESKTOP_IPC.showNotification, a),
  setBadge: (a) => ipcRenderer.invoke(DESKTOP_IPC.setBadge, a),
  openWindow: (a) => ipcRenderer.invoke(DESKTOP_IPC.openWindow, a),
  setLanguage: (a) => ipcRenderer.invoke(DESKTOP_IPC.setLanguage, a),
  onNotificationClick: (cb) =>
    subscribe<DesktopPageTarget>('notification-click', DESKTOP_IPC.onNotificationClick, cb),
  onDeepLink: (cb) => subscribe<DesktopDeepLink>('deep-link', DESKTOP_IPC.onDeepLink, cb),
};

const inApp =
  webOrigin !== '' &&
  location.origin === webOrigin &&
  (location.pathname.startsWith(basePath) || `${location.pathname}/` === basePath);
if (inApp) contextBridge.exposeInMainWorld(DESKTOP_BRIDGE_NAME, Object.freeze(bridge));
