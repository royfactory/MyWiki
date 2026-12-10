import type { MenuItemConstructorOptions } from 'electron';
import type { Translate } from './i18n.js';

// 데스크톱 표준 메뉴(파일·편집·보기·창·도움말). Electron 객체 없이 템플릿만 만든다(테스트용).
// Ctrl/Cmd+Enter는 웹이 쓰는 단축키라(검색 결과·댓글 보내기) 메뉴 단축키로 잡지 않는다 — 웹이 openWindow를 부른다

export interface MenuHandlers {
  newWindow(): void;
  /** 지금 창의 페이지를 새 창에서 (페이지가 아니면 아무 일도 하지 않는다) */
  pageInNewWindow(): void;
  back(): void;
  forward(): void;
  openInBrowser(): void;
}

export interface MenuOptions {
  platform: NodeJS.Platform;
  version: string;
  devTools: boolean;
  t: Translate;
  handlers: MenuHandlers;
}

export function buildMenuTemplate(o: MenuOptions): MenuItemConstructorOptions[] {
  const { t, handlers: h } = o;
  const mac = o.platform === 'darwin';
  const sep: MenuItemConstructorOptions = { type: 'separator' };

  const appMenu: MenuItemConstructorOptions[] = mac
    ? [
        {
          label: t('app.name'),
          submenu: [
            { role: 'about', label: t('menu.app.about') },
            sep,
            { role: 'hide', label: t('menu.app.hide') },
            { role: 'hideOthers', label: t('menu.app.hideOthers') },
            { role: 'unhide', label: t('menu.app.unhide') },
            sep,
            { role: 'quit', label: t('menu.app.quit') },
          ],
        },
      ]
    : [];

  return [
    ...appMenu,
    {
      id: 'file',
      label: t('menu.file'),
      submenu: [
        {
          id: 'new-window',
          label: t('menu.file.newWindow'),
          accelerator: 'CmdOrCtrl+Shift+N',
          click: h.newWindow,
        },
        {
          id: 'page-in-new-window',
          label: t('menu.file.pageInNewWindow'),
          accelerator: 'CmdOrCtrl+Shift+Enter',
          click: h.pageInNewWindow,
        },
        sep,
        { role: 'close', label: t('menu.file.close') },
        ...(mac ? [] : [sep, { role: 'quit', label: t('menu.file.quit') } as const]),
      ],
    },
    {
      id: 'edit',
      label: t('menu.edit'),
      submenu: [
        { role: 'undo', label: t('menu.edit.undo') },
        { role: 'redo', label: t('menu.edit.redo') },
        sep,
        { role: 'cut', label: t('menu.edit.cut') },
        { role: 'copy', label: t('menu.edit.copy') },
        { role: 'paste', label: t('menu.edit.paste') },
        { role: 'pasteAndMatchStyle', label: t('menu.edit.pasteAndMatchStyle') },
        { role: 'selectAll', label: t('menu.edit.selectAll') },
      ],
    },
    {
      id: 'view',
      label: t('menu.view'),
      submenu: [
        { id: 'back', label: t('menu.view.back'), accelerator: 'CmdOrCtrl+[', click: h.back },
        {
          id: 'forward',
          label: t('menu.view.forward'),
          accelerator: 'CmdOrCtrl+]',
          click: h.forward,
        },
        sep,
        { role: 'reload', label: t('menu.view.reload') },
        ...(o.devTools
          ? [{ role: 'toggleDevTools', label: t('menu.view.devTools') } as const]
          : []),
        sep,
        { role: 'resetZoom', label: t('menu.view.resetZoom'), accelerator: 'CmdOrCtrl+0' },
        { role: 'zoomIn', label: t('menu.view.zoomIn'), accelerator: 'CmdOrCtrl+Plus' },
        {
          role: 'zoomIn',
          label: t('menu.view.zoomIn'),
          accelerator: 'CmdOrCtrl+=',
          visible: false,
          acceleratorWorksWhenHidden: true,
        },
        { role: 'zoomOut', label: t('menu.view.zoomOut'), accelerator: 'CmdOrCtrl+-' },
        sep,
        { role: 'togglefullscreen', label: t('menu.view.fullscreen') },
      ],
    },
    {
      id: 'window',
      role: 'windowMenu',
      label: t('menu.window'),
      submenu: [
        { role: 'minimize', label: t('menu.window.minimize') },
        ...(mac
          ? ([
              { role: 'zoom', label: t('menu.window.zoom') },
              sep,
              { role: 'front', label: t('menu.window.front') },
            ] as const)
          : []),
      ],
    },
    {
      id: 'help',
      role: 'help',
      label: t('menu.help'),
      submenu: [
        { id: 'open-in-browser', label: t('menu.help.openWeb'), click: h.openInBrowser },
        sep,
        { label: t('menu.help.version', { version: o.version }), enabled: false },
      ],
    },
  ];
}
