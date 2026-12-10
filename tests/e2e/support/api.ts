import { request, type APIRequestContext, type Page } from '@playwright/test';

// 격리 스택 API 헬퍼. 모든 호출은 base path 프록시(5290/code/ports/5290/) 경유 → UX-08도 함께 확인된다.
export const BASE_URL = process.env.LIBRO_E2E_BASE_URL ?? 'http://localhost:5290/code/ports/5290/';
export const ORIGIN = new URL(BASE_URL).origin;
export const API = `${BASE_URL}api/v1`;
export const PASSWORD = process.env.LIBRO_SEED_PASSWORD ?? 'libro-dev-1234';
export const email = (handle: string) => `${handle}@sae-a.test`;

/** 테스트마다 겹치지 않는 접미사(같은 e2e DB를 여러 번 돌려도 이름 충돌이 없게) */
export const uniq = (p = '') =>
  `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export interface Session {
  ctx: APIRequestContext;
  token: string;
  user: { id: string; name: string; email: string };
  call: <T = any>(
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) => Promise<{ status: number; body: T; headers: Record<string, string> }>;
  dispose: () => Promise<void>;
}

export async function loginApi(handle: string): Promise<Session> {
  const ctx = await request.newContext({ extraHTTPHeaders: { origin: ORIGIN } });
  const r = await ctx.post(`${API}/auth/login`, {
    data: { email: email(handle), password: PASSWORD },
  });
  if (r.status() !== 200) throw new Error(`login ${handle} ${r.status()} ${await r.text()}`);
  const j = await r.json();
  const s: Session = {
    ctx,
    token: j.accessToken,
    user: j.user,
    async call(method, path, body, headers = {}) {
      const res = await ctx.fetch(`${API}${path}`, {
        method,
        headers: { authorization: `Bearer ${s.token}`, ...headers },
        ...(body !== undefined ? { data: body } : {}),
      });
      const text = await res.text();
      let parsed: any = text;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        /* text */
      }
      return { status: res.status(), body: parsed, headers: res.headers() };
    },
    dispose: () => ctx.dispose(),
  };
  return s;
}

export async function bootstrap(s: Session) {
  const r = await s.call('GET', '/bootstrap');
  if (r.status !== 200) throw new Error(`bootstrap ${r.status}`);
  return r.body;
}

export async function teamspaceByName(s: Session, name: string) {
  const r = await s.call('GET', '/teamspaces');
  const t = r.body.items.find((x: any) => x.name === name);
  if (!t) throw new Error(`teamspace ${name} not visible`);
  return t;
}

export async function createPage(s: Session, loc: Record<string, unknown>, title?: string) {
  const r = await s.call('POST', '/pages', { ...loc, ...(title !== undefined ? { title } : {}) });
  if (r.status !== 200 && r.status !== 201)
    throw new Error(`createPage ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.page as { id: string; title: string; teamspaceId: string | null };
}

export async function createTeamspace(s: Session, body: Record<string, unknown>) {
  const r = await s.call('POST', '/teamspaces', body);
  if (r.status !== 200 && r.status !== 201)
    throw new Error(`createTeamspace ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.teamspace as { id: string; name: string };
}

/** 트리를 끝까지 내려가며 제목으로 페이지를 찾는다 */
export async function findInTree(
  s: Session,
  teamspaceId: string,
  title: string,
  parentId?: string,
): Promise<any | null> {
  const q = parentId ? `?parentId=${parentId}` : '';
  const r = await s.call('GET', `/teamspaces/${teamspaceId}/tree${q}`);
  if (r.status !== 200) return null;
  for (const it of r.body.items) {
    if (it.title === title) return it;
    if (it.hasChildren) {
      const f = await findInTree(s, teamspaceId, title, it.id);
      if (f) return f;
    }
  }
  return null;
}

/** 브라우저 페이지에서 UI로 로그인 */
export async function loginUi(page: Page, handle: string, path = '') {
  await page.goto(`${BASE_URL}login`);
  await page.getByLabel('이메일').fill(email(handle));
  await page.getByLabel('비밀번호').fill(PASSWORD);
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  await page.getByRole('navigation', { name: '사이드바' }).waitFor();
  if (path) await page.goto(`${BASE_URL}${path}`);
}
