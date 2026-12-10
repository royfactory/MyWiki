# apps/desktop — Electron 셸

호스팅된 웹 앱(`LIBRO_WEB_ORIGIN` + base path)을 로드하는 얇은 셸이다. UI 코드를 두지 않는다(04 §3.2).
- `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. 끄는 변경 금지
- 브리지 `window.libroDesktop`는 필요한 함수만(알림, 뱃지, 새 창, 딥링크 수신). 타입은 `@libro/shared/desktop`, main에서 Zod로 인자 재검증
- 허용 origin 밖 이동은 막고 기본 브라우저로. 권한 요청 기본 거부. 퓨즈(`runAsNode` 등) 끔
- 앱 ID `com.sae-a.libro`, 딥링크 `saealibro://p/<pageId>`
- 아이콘은 원본 SVG가 없어 임시 심볼(08). 배포 빌드는 원본 없으면 실패
- 화면 없는 VM: xvfb로 Playwright `_electron` 테스트

## 명령
- `pnpm --filter @libro/desktop build` · `start` · `test` · `test:electron` · `icons` · `package:dir` · `package`
- 화면 없는 VM: `LD_LIBRARY_PATH=/tmp/libro-gtk/usr/lib/aarch64-linux-gnu xvfb-run -a <명령> --no-sandbox`, Playwright `--output=/tmp/libro-desk-e2e`
- Electron 바이너리가 없으면 `node node_modules/electron/install.js`(캐시 사용)
- 환경변수: `LIBRO_WEB_ORIGIN`, `LIBRO_DESKTOP_BASE_PATH`, `LIBRO_DESKTOP_AUTH_ORIGINS`(SSO 로그인 origin), `LIBRO_DESKTOP_UPDATE_FEED`(https), `LIBRO_DESKTOP_ALLOW_PLACEHOLDER_ICON=1`(임시 아이콘 허용)

## 구조
- `src/main/`: main(창·딥링크·여러 창), config, navigation·contents-guard(origin·base path 밖 차단), permissions·devices, ipc-guard(최상위 프레임 + Zod), window-state, updater(서명 빌드만), menu, i18n, icons(임시 심볼)
- `src/preload/preload.ts`: `window.libroDesktop` 브리지(타입 `@libro/shared/desktop/bridge`)
- 웹 연결: `apps/web/src/lib/platform/desktop.ts`, `useDesktopIntegration.ts`
