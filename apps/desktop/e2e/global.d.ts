import type { LibroDesktopBridge } from '@libro/shared/desktop/bridge';

declare global {
  interface Window {
    libroDesktop?: LibroDesktopBridge;
  }
}
