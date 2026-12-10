import type { CDPSession, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { BASE_URL, createPage, loginUi, type Session } from './api';

// 편집기 E2E 도우미
export const body = (page: Page) => page.getByRole('textbox', { name: /본문$/ });
export const saveStatus = (page: Page) => page.getByRole('banner', { name: '상단 바' });

/** 새 페이지를 만들고 본문에 커서를 둔다(첫 화면의 "빈 페이지 시작 방법"은 첫 입력으로 사라진다) */
export async function openFresh(
  page: Page,
  s: Session,
  handle: string,
  loc: Record<string, unknown>,
  title: string,
) {
  const p = await createPage(s, loc, title);
  await loginUi(page, handle, `p/${p.id}`);
  await expect(body(page)).toHaveAttribute('contenteditable', 'true');
  // 저장됨(공동 편집 연결 완료)을 기다린 뒤 입력한다
  await expect(saveStatus(page).getByText('저장됨')).toBeVisible();
  await body(page).click();
  return p;
}

/** 서버에 저장된 본문(JSON) */
export async function stored(s: Session, pageId: string) {
  const r = await s.call('GET', `/pages/${pageId}`);
  return r.body.contentJson as { type: 'doc'; content?: any[] };
}
export const types = (doc: { content?: any[] }) => (doc.content ?? []).map((n) => n.type);
export function walk(node: any, f: (n: any, depth: number) => void, depth = 0) {
  f(node, depth);
  for (const c of node.content ?? []) walk(c, f, depth + 1);
}
export function textOf(node: any): string {
  let s = '';
  walk(node, (n) => {
    if (n.type === 'text') s += n.text;
  });
  return s;
}

/** 한글 IME 조합 시뮬레이션(Chromium CDP: 실제 조합 이벤트 compositionstart/update/end를 만든다) */
export async function ime(page: Page): Promise<CDPSession> {
  return page.context().newCDPSession(page);
}
export async function compose(cdp: CDPSession, steps: string[]) {
  for (const t of steps)
    await cdp.send('Input.imeSetComposition', {
      text: t,
      selectionStart: t.length,
      selectionEnd: t.length,
    });
}
export async function commit(cdp: CDPSession, text: string) {
  await cdp.send('Input.insertText', { text });
}
/** 조합 중에 키를 누른다(실제 IME처럼 keyCode 229) */
export async function keyDuringComposition(cdp: CDPSession, key: 'Enter' | 'Tab' | 'Escape') {
  const code = { Enter: 13, Tab: 9, Escape: 27 }[key];
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Process',
    code: key,
    windowsVirtualKeyCode: 229,
    nativeVirtualKeyCode: code,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Process',
    code: key,
    windowsVirtualKeyCode: 229,
    nativeVirtualKeyCode: code,
  });
}

/** 본문에 클립보드 붙여넣기 이벤트를 보낸다 */
export async function paste(page: Page, data: Record<string, string>) {
  await body(page).evaluate((el, d) => {
    const dt = new DataTransfer();
    for (const [k, v] of Object.entries(d)) dt.setData(k, v);
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    (el as HTMLElement).dispatchEvent(ev);
  }, data);
}
export const pageUrl = (id: string) => `${BASE_URL}p/${id}`;
