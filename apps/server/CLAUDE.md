# apps/server — NestJS (api · gateway · collab · worker)

하나의 코드를 `--role=api|gateway|collab|worker`로 실행한다(04 §3.1).

## 구조
- `src/main.ts` → `src/roles/*.ts`. 환경변수는 `src/config.ts`에서만 읽는다(`LIBRO_*`)
- `src/common/infra`: pg 풀, ioredis, pino(토큰·본문 가림), 요청 문맥
- `src/common/permission`: 정책 표(03 §19)와 `can(actor, action, page)`, 목록 필터 SQL(04 §7.3), 권한 캐시·에포크(05 §5)
- `src/common/auth`: 세션·Refresh rotation·AuthGuard·티켓
- `src/modules/<도메인>`: controller(api 역할만)·service·repo
- `src/realtime/publisher`: `events` 기록 + 커밋 후 PUBLISH. 도메인 서비스는 이것만 통해 이벤트를 낸다
- `src/realtime/gateway`: `ws` 서버, 티켓 인증, 받는 사람 권한 필터, 재전송
- `src/collab`: Hocuspocus 서버(인증·읽기 전용·권한 재평가), 저장(정화 + 파생 추출 + 한 트랜잭션), 내부 명령 HTTP, 버전 스냅샷 판단
- `src/common/metrics`: Prometheus 텍스트 지표(의존성 없음). 각 역할 포트의 `GET /metrics`(`LIBRO_METRICS_TOKEN` Bearer, 비면 404). 라벨은 라우트 템플릿·묶은 값만(ID 금지). 알림 규칙 `infra/monitoring/alerts.yml`, 지표 이름표 09 §4.2
- `src/jobs`: `jobs` 러너(`SKIP LOCKED`), 핸들러(notify, mail, import, export, thumbnail, reindex), cron

## 규칙
- 생성자 주입은 항상 `@Inject(토큰)` 명시(Vitest는 데코레이터 메타데이터를 만들지 않는다)
- 모든 경로에 권한 분류 데코레이터(`@Perm('page.edit')`, `@Public()`) — 없으면 테스트 실패
- 권한 없음은 `NOT_FOUND`. 403은 볼 수는 있지만 동작이 안 될 때만
- 리포지토리 함수 첫 인자는 `workspaceId`
- 요청·응답은 `@libro/shared` Zod로 검증. `DomainError(code)` → `{error:{code,message}}`
- 트랜잭션: 도메인 쓰기 → 이벤트 카운터 → `events` INSERT → 커밋 → PUBLISH·작업 알림
- **본문(`page_documents`)은 collab만 쓴다.** API는 `CollabCommandClient`로 내부 명령
- 무거운 작업은 worker. 로그에 본문·토큰·티켓 금지

## 테스트
- 단위: 소스 옆 `*.test.ts`. 통합: `test/integration`(Testcontainers PG+pg_bigm, Redis). DB mock 금지
- 공동 편집: `test/collab`(Node Hocuspocus provider 다중 클라이언트)
- 권한: `policy.test.ts`(정책 표 전 조합), `all-routes.test.ts`(모든 경로 분류·비권한자 404)
