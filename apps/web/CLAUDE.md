# apps/web — React SPA (웹·데스크톱 공용)

## 구조
- `src/app/`: 라우터(`basename` = base path), 앱 셸(사이드바 트리, 상단 바, 우측 패널), 인증 게이트
- `src/features/<기능>/`: pages(트리·페이지 머리), editor(Tiptap 편집기·블록 핸들·슬래시·멘션), collab(Hocuspocus provider·커서·프레즌스), comments, search, database, sharing, trash, templates, versions, notifications, imports, admin, settings
- `src/api/`: fetch 클라이언트(Access 토큰 메모리, 401 시 refresh 1회), TanStack Query 훅. 응답은 `@libro/shared` Zod로 파싱
- `src/realtime/`: 이벤트 WS(티켓 → 연결 → seq 커서 → 구멍 메우기) → Query 캐시·스토어 반영
- `src/lib/basePath.ts`: **모든 URL의 출발점.** `import.meta.env.BASE_URL` 기반. API·WS·collab·자산 URL은 여기서만 만든다
- `src/i18n/ko.json`, `en.json`

## 규칙
- 서버 상태는 TanStack Query, 클라이언트 상태(사이드바 폭, 패널, 트리 펼침)는 Zustand
- 편집기 스키마·확장은 `@libro/editor`에서 가져온다. 웹 전용 노드 뷰·메뉴는 `@libro/editor/react`
- 본문은 REST로 저장하지 않는다(collab만). 첫 화면은 `GET /pages/:id`의 `contentJson`으로 그리고 Yjs 연결 후 바인딩
- 낙관적 업데이트(트리 이동, 즐겨찾기, 셀, 댓글)는 실패 시 되돌리고 토스트
- 시맨틱 토큰 클래스만, 아이콘은 lucide-react, 문자열은 i18n 키
- 키 처리 전에 `event.isComposing` 확인
- 접근성: 트리는 WAI-ARIA tree, 메뉴는 listbox, 포커스 링 유지

## 화면 확인
- 개발: `pnpm dev` → http://localhost:5273
- 사용자용: `pnpm proxied` (빌드 `dist-proxied/` + `scripts/serve-proxied.mjs`, 5280). **`dist-proxied/`를 지우지 않는다**
