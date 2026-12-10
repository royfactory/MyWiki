import { defineConfig } from '@playwright/test';

// Electron 셸 E2E (DESK-01~03, NOTI-04). desktop.spec.ts는 테스트가 띄우는 가짜 웹(fixture-server.ts),
// real-web.spec.ts는 실제 웹(프록시 화면 5280, LIBRO_DESKTOP_REAL_WEB=1)을 로드한다.
// 화면 없는 Linux: xvfb-run -a + GTK 라이브러리(LD_LIBRARY_PATH), 출력 폴더는 --output으로 따로 (apps/desktop/CLAUDE.md)
export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  timeout: 30_000,
  workers: 1,
  reporter: [['list']],
});
