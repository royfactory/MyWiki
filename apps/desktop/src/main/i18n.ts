// 셸이 직접 그리는 문자열 (메뉴, 대화상자, 알림 대역). 언어는 OS 언어(ko로 시작하면 한국어, 아니면 영어).
// 웹 화면 문구는 웹(i18n)이 가진다

const ko = {
  'app.name': '세아리브로',
  'menu.file': '파일',
  'menu.file.newWindow': '새 창',
  'menu.file.pageInNewWindow': '이 페이지를 새 창에서 열기',
  'menu.file.close': '창 닫기',
  'menu.file.quit': '종료',
  'menu.app.about': '세아리브로 정보',
  'menu.app.hide': '세아리브로 가리기',
  'menu.app.hideOthers': '기타 가리기',
  'menu.app.unhide': '모두 보기',
  'menu.app.quit': '세아리브로 종료',
  'menu.edit': '편집',
  'menu.edit.undo': '실행 취소',
  'menu.edit.redo': '다시 실행',
  'menu.edit.cut': '잘라내기',
  'menu.edit.copy': '복사',
  'menu.edit.paste': '붙여넣기',
  'menu.edit.pasteAndMatchStyle': '서식 없이 붙여넣기',
  'menu.edit.selectAll': '모두 선택',
  'menu.view': '보기',
  'menu.view.back': '뒤로',
  'menu.view.forward': '앞으로',
  'menu.view.reload': '새로 고침',
  'menu.view.devTools': '개발자 도구',
  'menu.view.resetZoom': '실제 크기',
  'menu.view.zoomIn': '확대',
  'menu.view.zoomOut': '축소',
  'menu.view.fullscreen': '전체 화면',
  'menu.window': '창',
  'menu.window.minimize': '최소화',
  'menu.window.zoom': '확대/축소',
  'menu.window.front': '모두 앞으로 가져오기',
  'menu.help': '도움말',
  'menu.help.openWeb': '브라우저에서 열기',
  'menu.help.version': '버전 {version}',
  'badge.unread': '안 읽은 알림 {count}개',
  'dialog.configError': '앱 설정이 잘못되었습니다. IT 담당자에게 알려 주세요.',
  'update.title': '업데이트 준비됨',
  'update.message': '세아리브로 {version}을(를) 내려받았습니다.',
  'update.detail': '다시 시작하면 업데이트가 적용됩니다. 나중에 하면 앱을 종료할 때 적용됩니다.',
  'update.restart': '다시 시작',
  'update.later': '나중에',
  'unload.message': '저장되지 않은 변경이 있습니다.',
  'unload.detail':
    '지금 닫거나 이동하면 이 기기에 남은 변경이 서버에 아직 반영되지 않았을 수 있습니다.',
  'unload.leave': '그래도 닫기',
  'unload.stay': '취소',
} as const;

export type MessageKey = keyof typeof ko;

const en: Record<MessageKey, string> = {
  'app.name': 'Sae-A Libro',
  'menu.file': 'File',
  'menu.file.newWindow': 'New Window',
  'menu.file.pageInNewWindow': 'Open This Page in New Window',
  'menu.file.close': 'Close Window',
  'menu.file.quit': 'Quit',
  'menu.app.about': 'About Sae-A Libro',
  'menu.app.hide': 'Hide Sae-A Libro',
  'menu.app.hideOthers': 'Hide Others',
  'menu.app.unhide': 'Show All',
  'menu.app.quit': 'Quit Sae-A Libro',
  'menu.edit': 'Edit',
  'menu.edit.undo': 'Undo',
  'menu.edit.redo': 'Redo',
  'menu.edit.cut': 'Cut',
  'menu.edit.copy': 'Copy',
  'menu.edit.paste': 'Paste',
  'menu.edit.pasteAndMatchStyle': 'Paste and Match Style',
  'menu.edit.selectAll': 'Select All',
  'menu.view': 'View',
  'menu.view.back': 'Back',
  'menu.view.forward': 'Forward',
  'menu.view.reload': 'Reload',
  'menu.view.devTools': 'Developer Tools',
  'menu.view.resetZoom': 'Actual Size',
  'menu.view.zoomIn': 'Zoom In',
  'menu.view.zoomOut': 'Zoom Out',
  'menu.view.fullscreen': 'Full Screen',
  'menu.window': 'Window',
  'menu.window.minimize': 'Minimize',
  'menu.window.zoom': 'Zoom',
  'menu.window.front': 'Bring All to Front',
  'menu.help': 'Help',
  'menu.help.openWeb': 'Open in Browser',
  'menu.help.version': 'Version {version}',
  'badge.unread': '{count} unread notifications',
  'dialog.configError': 'The app is misconfigured. Please contact IT.',
  'update.title': 'Update ready',
  'update.message': 'Sae-A Libro {version} has been downloaded.',
  'update.detail': 'Restart to apply the update, or it will be applied when you quit.',
  'update.restart': 'Restart',
  'update.later': 'Later',
  'unload.message': 'You have unsaved changes.',
  'unload.detail':
    'If you leave now, changes kept on this device may not have reached the server yet.',
  'unload.leave': 'Leave Anyway',
  'unload.stay': 'Cancel',
};

export type ShellLanguage = 'ko' | 'en';
export type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;

/** UX-02 셸 언어: 웹이 알려 준 언어(저장값) → OS 언어(en으로 시작하면 영어, 아니면 한국어) */
export const resolveShellLanguage = (
  stored: ShellLanguage | null,
  osLocale: string,
): ShellLanguage => stored ?? (osLocale.toLowerCase().startsWith('en') ? 'en' : 'ko');

/** userData/settings.json에서 셸 언어. 없거나 깨졌으면 null (OS 언어를 따른다) */
export function parseStoredLanguage(raw: unknown): ShellLanguage | null {
  const v = raw && typeof raw === 'object' ? (raw as { language?: unknown }).language : undefined;
  return v === 'ko' || v === 'en' ? v : null;
}

/** settings.json 내용 (모르는 키는 버린다) */
export const serializeSettings = (language: ShellLanguage | null) => ({ language });

export function createTranslator(lang: ShellLanguage): Translate {
  const dict: Record<MessageKey, string> = lang === 'en' ? en : ko;
  return (key, vars) =>
    dict[key].replace(/\{(\w+)\}/g, (m, k: string) => (vars && k in vars ? String(vars[k]) : m));
}
