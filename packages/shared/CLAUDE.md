# packages/shared — 계약 계층 (@libro/shared)
- Zod 스키마(`src/schemas/<리소스>.ts`): REST 요청·응답, 이벤트(`src/events`), 공동 편집 상태 메시지
- 역할·권한 액션(`src/permission`): `ROLE_RANK`, 액션 → 최소 역할 표(03 §19). 서버 정책과 웹 UI 활성화가 같은 표를 쓴다
- 에러 코드(`src/errors`), 잠정 기본값(`src/defaults/provisional.ts`, 08과 짝)
- zod 외 의존 금지. 필드는 camelCase, 시각은 ISO 문자열. 바꾸면 웹·서버 영향을 보고한다
