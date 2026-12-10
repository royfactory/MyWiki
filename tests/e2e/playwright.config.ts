import { defineConfig, devices } from '@playwright/test';

// 세아리브로 E2E. 격리 스택(tests/e2e/stack/up.sh: 5290 · 4300~4303 · pg 5434 · redis 6381)에서만 돈다.
// 실행: pnpm --filter @libro/e2e exec playwright test --output=/tmp/libro-qa-m1
// 사용자 화면(5280)·개발 DB(5433)는 쓰지 않는다.
const baseURL = process.env.LIBRO_E2E_BASE_URL ?? 'http://localhost:5290/code/ports/5290/';
if (/:(5280|5273|4200)\b/.test(baseURL)) throw new Error('E2E는 사용자 개발 스택을 쓰지 않습니다');

export default defineConfig({
  testDir: './specs',
  // 공유 시드 DB를 쓰므로 파일 단위 병렬은 2개까지(4코어 VM)
  workers: Number(process.env.LIBRO_E2E_WORKERS ?? 2),
  fullyParallel: false,
  retries: 0, // 불안정하면 재시도로 덮지 않고 원인을 찾는다
  timeout: 60_000,
  expect: { timeout: 8_000 },
  reporter: [['list']],
  use: {
    baseURL,
    timezoneId: 'Asia/Seoul',
    locale: 'ko-KR',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 10_000,
    permissions: ['clipboard-read', 'clipboard-write'],
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
