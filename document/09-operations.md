# 운영 (배포, 헬스체크, 로그, 백업, 장애 대응, 측정)

> 이 장에서 알 수 있는 것: 운영 환경에서 세아리브로를 어떻게 띄우고 지켜보고 복구하는지, 사내 베타 전에 사람이 확인할 것(§9), 부하·장애 측정 결과(§11).
> 기준 문서: [02-mvp-scope.md](./02-mvp-scope.md) §4·§5, [03-requirements.md](./03-requirements.md) §21·§24, [04-architecture.md](./04-architecture.md) §3·§6·§11~§13, [05-erd.md](./05-erd.md), [08-human-actions.md](./08-human-actions.md)
> 작성일: 2026-12-10 (안정화) · 상태: **구현·검증 완료 (v1.0) · 운영 자원 미정**
> 운영 자원(인프라, DB, 스토리지, 로그 시스템, 지표 수집)은 아직 정해지지 않았다(08 T4·T6·T7). 이 문서는 **어떤 환경이든 지켜야 할 것**과 **가정**을 나눠 적는다. 사람이 정할 것은 🧑와 08 ID를 붙인다.

---

## 1. 배포 구성

```
      ┌──── Reverse Proxy / LB (TLS 종료, WebSocket 업그레이드, idle timeout ≥ 120초) ─────────────────┐
      │ {base}api/* → API(N)   {base}rt → Gateway(N)   {base}collab → Collab(N, 문서 ID 해시 권장)        │
      │ /readyz·/healthz·/metrics·collab 내부 명령(4213) → 외부 차단                                   │
      └───────────────────────────────────────────────────────────────────────────────────────────────┘
  API     :4200  (/api/v1/healthz, /api/v1/readyz, /metrics)
  Gateway :4201  (/rt, /healthz, /readyz, /metrics)
  Collab  :4203  (/collab, /healthz, /readyz, /metrics)   내부 명령 :4213 (127.0.0.1 전용, API·worker → collab)
  Worker  :4202  (/healthz, /readyz, /metrics)  ← 사용자 트래픽 없음. PDF용 Chromium 포함
  PostgreSQL 17 + pg_bigm (Primary + 복제본, PITR)   Redis 7 (AOF)   S3 호환 스토리지   SMTP
```

- 이미지 1개, 역할 4개: `node dist/main.js --role=api|gateway|collab|worker` (04 §3.1).
- 최소 대수(가용성 99.5%, NFR-07): API 2, Gateway 2, Collab 2(Redis 확장으로 같은 문서를 공유, RT-08 — §11.3 C7), Worker 1~2(`SKIP LOCKED`).
- Collab은 sticky가 필요 없지만 **같은 문서를 같은 인스턴스로 보내면**(문서 이름 `page:<id>` 해시) Redis 중계가 줄어든다. 두 인스턴스에 나뉘어 있을 때 p99가 1.4초로 늘었다(§11.2).
- 내부 명령 포트(4213)는 루프백 전용이다. API·worker가 다른 호스트면 사이드카·내부망으로만 연결하고 `LIBRO_INTERNAL_TOKEN`으로 인증한다.
- 배포 순서: **마이그레이션 → Worker → Collab → API → Gateway**. 마이그레이션은 이전 코드와 함께 돌아도 되게 만든다(전진 전용, 열 삭제는 다음 배포).
- 🧑 오케스트레이터·리전·도메인 — 08 T6.

---

## 2. 환경변수

전체 목록과 개발 기본값은 `.env.example`, 검증은 `apps/server/src/config.ts`(`loadConfig`) 한 곳이다. `NODE_ENV=production`이면 아래 "운영 기동 거부"(`productionIssues`)에 걸리는 값으로는 **프로세스가 시작하지 않는다**.

| 변수 | 개발 기본값 | 운영 | 운영 기동 거부 |
|---|---|---|---|
| `NODE_ENV` | `development` | `production` | – |
| `LIBRO_LOG_LEVEL` | `info` | `info` (조사 때만 `debug`) | – |
| `LIBRO_API_PORT`·`_GATEWAY_PORT`·`_WORKER_PORT`·`_COLLAB_PORT` | 4200·4201·4202·4203 | 같음 | – |
| `LIBRO_COLLAB_INTERNAL_PORT`·`_URL` | 4213 · `http://127.0.0.1:4213` | 같음(루프백) | – |
| `LIBRO_BIND_HOST` | `0.0.0.0` | 컨테이너면 그대로 | – |
| `LIBRO_BASE_PATH` | `/` | 운영 경로 | – |
| `LIBRO_WEB_ORIGIN` | `http://localhost:5273` | 웹 origin (https) | https가 아니면 |
| `LIBRO_EXTRA_WEB_ORIGINS` · `LIBRO_PROXIED_BASE_PATH` | 워크숍 프록시용 | **비움** | EXTRA에 값이 있으면 |
| `LIBRO_PUBLIC_APP_URL` | `https://d1pudha88n2har.cloudfront.net/code/ports/5280/` (사용자 화면 주소) | 사용자가 여는 앱 주소 전체(예 `https://libro.sae-a.com/`). 메일·내보내기 절대 링크(QA2 N2) | 비었거나 https가 아니면 |
| `LIBRO_TRUST_PROXY` | `false` | 프록시 홉 수 또는 IP·CIDR | 운영에서 `false`면 경고(IP 한도·감사 IP가 프록시 하나로 묶임, 08 T6) |
| `LIBRO_JWT_SECRET` · `LIBRO_INTERNAL_TOKEN` | 개발용 값 | 🧑 비밀 저장소 (32자+) | 개발값·`change-me`, 둘이 같으면 |
| `LIBRO_METRICS_TOKEN` | 비움(`/metrics` 404) | 🧑 비밀 저장소 (32자+), Prometheus에만 | `change-me`, JWT 키·내부 토큰과 같으면 |
| `LIBRO_DEV_LOGIN` | 개발 `true` | `false` | 켜면 |
| `LIBRO_COOKIE_SECURE` | 개발 `false` | `true`(기본) | `false`면 |
| `LIBRO_AUTH_OIDC_*` | Mock OIDC | 🧑 Entra (08 T1·T2) | `mock-oidc`, 개발 시크릿, Entra인데 테넌트 ID 없음 |
| `LIBRO_DATABASE_URL` · `LIBRO_REDIS_URL` | 로컬 docker | 🧑 운영 DB·Redis | DB 비밀번호가 개발값이면 |
| `LIBRO_S3_*` | SeaweedFS | 🧑 S3 호환 (08 T4) | 개발 키·버킷, 브라우저용 주소(`_PUBLIC_ENDPOINT` 없으면 `_ENDPOINT`)가 https가 아니면 |
| `LIBRO_MAIL_*` · `LIBRO_SMTP_URL` | Mailpit | 🧑 사내 SMTP (08 T5) | `memory`, Mailpit 주소, `.test` 발신·허용 도메인, 허용 도메인 비움 |
| `LIBRO_PDF_SANDBOX` | 개발 `false` | `true`(기본) | – (08 T15) |
| `LIBRO_SEARCH_DRIVER` | `postgres` | `postgres` | – |

> 부하 인스턴스만 `LIBRO_TRUST_PROXY=1`로 로그인 IP 한도를 사용자별 `X-Forwarded-For`로 나눴다(한도 값은 그대로, `tests/load/README.md`).

---

## 3. 헬스체크와 종료

### 3.1 엔드포인트

| 역할 | liveness | readiness | 확인하는 것 |
|---|---|---|---|
| API | `GET /api/v1/healthz` | `GET /api/v1/readyz` | postgres, redis, 종료 중 아님 |
| Gateway · Collab · Worker | `GET :<포트>/healthz` | `GET :<포트>/readyz` | postgres, redis, 종료 중 아님 |

- 응답은 `HealthResponse { status: 'ok'|'degraded', role, version, checks }`. 항목마다 2초 제한, 하나라도 `down`이면 503.
- **liveness는 의존성을 보지 않는다**(언제나 200). 오케스트레이터 재시작은 liveness에, LB 투입·제외는 readiness에 건다. DB가 내려갔을 때 모든 인스턴스를 재시작시키면 회복이 늦어진다.
- 스토리지는 readiness에서 보지 않는다(파일 경로가 실패하면 그 요청만 실패).

### 3.2 graceful shutdown (SIGTERM·SIGINT, `main.ts`)
1. readiness가 503(draining)이 되고 API 응답에 `Connection: close`가 붙는다.
2. 역할별 정지 — api: 처리 중 요청을 끝내고 닫는다 / gateway: 열린 연결을 **1012**로 닫는다(클라이언트는 커서로 다시 구독) / collab: 대기 중인 저장을 즉시 실행(`flushPendingStores`)하고 연결을 닫는다(클라이언트는 다시 연결해 남은 변경을 보낸다) / worker: 주기 작업을 멈추고 처리 중인 작업이 끝나기를 기다린다, Chromium 종료.
3. DB·Redis를 닫고 0으로 종료. 20초를 넘으면 강제 종료(1). `jobs`에서 처리 중이던 행은 잠금 5분(`LOCK_TIMEOUT_SEC`)이 지나면 다른 worker가 다시 가져간다(§11.3 C5).
- 🧑 오케스트레이터 유예 시간은 25초 이상으로 둔다.

---

## 4. 로그와 지표

### 4.1 로그
- pino JSON 한 줄(`role`, `requestId`, `userId`, 요청 로그 `req.method`·지운 URL·`res.statusCode`·`ms`). 요청 ID는 응답 헤더 `x-request-id`.
- **가리는 값**(`common/infra/logger.ts`): 키 이름 `password`·`token`·`accessToken`·`refreshToken`·`idToken`·`ticket`·`secret`·`authorization`·`cookie` 등, URL 쿼리 `ticket`·`token`·`sig`, `Bearer …`. 본문(문서·댓글)은 로그에 남기지 않는다(04 §11.4).
- 🧑 수집처와 보관 기간 — 08 T6.

### 4.2 지표 (`/metrics`, `apps/server/src/common/metrics`)
- **위치**: 역할마다 자기 포트 바로 아래 `GET /metrics`(API도 `{base}api/v1/metrics`가 아니라 `:4200/metrics`). LB는 `{base}api/*`·`{base}rt`·`{base}collab`만 넘기므로 밖에서는 닿지 않는다(§1). 수집기는 각 인스턴스 포트로 직접 긁는다.
- **인증**: `Authorization: Bearer <LIBRO_METRICS_TOKEN>`만. 토큰이 없거나 틀리거나 **설정이 비면 404**(있는지 드러내지 않는다). 비교는 해시끼리 상수 시간.
- **형식**: Prometheus 텍스트 0.0.4, 의존성 없이 counter·gauge·histogram 직접 구현. 분위수는 Prometheus에서 `histogram_quantile`로 계산한다. 수집형 게이지(큐 길이 등)는 긁을 때 계산하고, 수집이 실패한 지표만 빠진다.
- **라벨 규칙**: ID 금지. 경로는 **라우트 템플릿**(`/api/v1/pages/:id`, 맞는 경로가 없으면 `unmatched`), 상태는 묶음(`2xx`…`5xx`), 메서드는 표준 7개 외 `OTHER`, 작업은 등록된 종류 외 `other`. 값에 UUID·6자리 이상 숫자가 섞이면 `:id`로 바꾸고, 지표 하나가 500 시계열을 넘으면 새 조합은 `_other` 하나로 모은다.

| 역할 | 지표 (`libro_` 접두사 생략) | 종류 · 라벨 |
|---|---|---|
| 공통 | `build_info` | gauge · role, version |
| 공통 | `process_memory_bytes` · `process_cpu_seconds_total` · `process_start_time_seconds` | gauge(type: rss·heap_used·heap_total·external) · counter · gauge |
| 공통 | `nodejs_eventloop_delay_seconds` | gauge · stat: p50·p99·max (직전 긁기 이후) |
| 공통 | `db_pool_connections` | gauge · state: total·idle·waiting·max |
| 공통 | `redis_errors_total` · `event_publish_failures_total` | counter · client: main·subscriber·blocking / – |
| API | `http_requests_total` · `http_request_duration_seconds` | counter · histogram · method, route(템플릿), status(묶음) |
| API | `search_duration_seconds` | histogram · kind: quick·full (권한 필터 포함 SQL, NFR-04) |
| Gateway | `gateway_connections` · `gateway_connections_opened_total` · `gateway_upgrades_rejected_total` | gauge · counter · counter(status) |
| Gateway | `gateway_event_delivery_seconds` | histogram — 이벤트 시각(커밋 직전) → 전송, 실시간 경로만 |
| Gateway | `gateway_events_replayed_total` · `gateway_resyncs_total` | counter(reason: cursor·gap·catchup) · counter |
| Collab | `collab_documents_open` · `collab_connections` | gauge |
| Collab | `collab_store_duration_seconds` · `collab_store_failures_total` · `collab_store_conflicts_total` | histogram(outcome: ok·error) · counter · counter(doc_version 충돌 → merge 재시도) |
| Collab | `collab_document_size_bytes` | histogram (1KB~20MB, COL-06 경고 5MB·상한 10MB) |
| Collab | `collab_updates_rejected_total` | counter · reason: read_only·too_large·forbidden(권한 신호 뒤 재판정에서 볼 수 없게 된 연결의 쓰기, QA2 C1) |
| Worker | `jobs_queued` · `jobs_oldest_ready_seconds` | gauge · type, state: ready·delayed·running·dead / type (긁을 때 `jobs` 집계 1회, 2초 제한) |
| Worker | `job_duration_seconds` · `jobs_failed_total` · `cron_failures_total` | histogram(type, outcome) · counter(type, dead) · counter(task) |

- 수집 설정 예: `infra/monitoring/alerts.yml` 머리말(작업 이름 `libro-api`·`libro-gateway`·`libro-collab`·`libro-worker`, `credentials_file`로 토큰). 🧑 수집기(Prometheus 등)와 보관 기간 — 08 T6.

### 4.3 알림 규칙 (`infra/monitoring/alerts.yml`)
임계값은 **잠정값**이다(같은 VM 측정 §11 기준, 08 T6·T12 이후 다시 정한다). `for`는 조건이 이어져야 하는 시간.

| 알림 | 조건 | 임계값 | 심각도 | 대응 |
|---|---|---|---|---|
| LibroTargetDown | `up == 0` (긁기 실패) | 2분 | critical | §7.1 (토큰 불일치도 여기 걸린다 — §2) |
| LibroApi5xxHigh | 5xx 비율 | > 2%, 5분 | critical | §7.3 |
| LibroApiLatencyHigh | API p95 (`unmatched` 제외) | > 1초, 5분 | warning | §7.3, 느린 질의 |
| LibroQuickSearchSlow · LibroFullSearchSlow | 검색 p95 | 빠른 > 0.3초 · 전체 > 1초, 10분 (NFR-04) | warning | §7.5 |
| LibroGatewayDeliverySlow | 이벤트 전달 p95 | > 2초, 5분 | warning | §7.6 |
| LibroEventLoopBlocked | 이벤트 루프 p99 | > 200ms, 5분 | warning | §7.6, 해당 역할 대수 |
| LibroCollabStoreFailing | 저장 실패 증가 | 5분 연속 | critical | §7.3 (문서는 메모리에 있다 — collab 재시작 금지) |
| LibroCollabStoreSlow | 저장 p95 | > 1초, 10분 | warning | §7.3 (손실 창 2초, COL-05) |
| LibroCollabConflictsHigh | 저장 충돌 | 초당 > 0.5, 10분 | info | §1 문서 ID 해시 라우팅 |
| LibroCollabTooLargeRejects | 10MB 초과 거부 | 시간당 > 10 | info | 문서 분할 안내 (COL-06) |
| LibroJobsBacklog | `jobs_queued{state=ready}` 합 | > 1,000, 10분 | warning | §7.4 |
| LibroJobsStuck | 가장 오래 기다린 실행 가능 작업 | > 10분, 5분 | critical | §7.4 (worker 멈춤) |
| LibroJobsDeadIncreased | dead 수 증가 (종류별) | 15분 안에 > 0 | warning | §7.4 (`last_error` 확인 후 되살리기) |
| LibroCronFailing | 주기 작업 실패 | 시간당 > 3 | warning | §8 |
| LibroDbPoolSaturated | 풀 대기 > 0 | 5분 | warning | §7.3, 풀 크기·느린 질의 |
| LibroRedisErrors | Redis 오류 증가 | 5분 연속 | warning | §7.2 |
| LibroEventPublishFailing | PUBLISH 실패 증가 | 5분 연속 | info | §7.2 (DB로 메워지지만 늦다) |
| LibroMemoryHigh | RSS | > 1.5GB, 15분 | warning | §6 순차 재시작 |

- readyz 실패는 오케스트레이터 LB 제외로 보고, 알림은 `up`·5xx로 받는다.

---

## 5. 백업과 복구

### 5.1 PostgreSQL (진실의 원천)
- **본문 Y.Doc 상태도 DB에 있다**(`page_documents.ydoc_state` + 버전 `page_versions`). Redis·collab 메모리는 캐시라 백업 대상이 아니다(RT-09).
- 매일 전체 + WAL 보관(PITR, 7일 이상). 🧑 RPO 15분·RTO 1시간 제안 — 08 T7.
- 복원 확인(분기마다): 복원 DB로 별도 인스턴스를 띄워 ① 페이지 열기 ② 공동 편집 연결 ③ 검색 ④ 버전 미리보기.
- 복원 시점 이후의 편집은 클라이언트가 열려 있으면 다시 연결할 때 다시 보낸다(Yjs). 닫힌 탭의 편집은 잃는다.

### 5.2 스토리지
- 버킷 버전 관리 또는 복제. 파일 행(`files`)과 객체의 불일치는 고아 정리 cron이 맞춘다. 내보내기 결과·가져오기 원본(`exports/`·`imports/`)은 24시간 뒤 지워지므로 백업에서 빼도 된다.

### 5.3 Redis
- AOF. 잃어도 되는 것만 둔다: 권한 캐시·에포크(잃으면 에포크 0부터 — 캐시가 비워질 뿐), Rate limit, 티켓(60초), 업로드 대기(`io:upload:*`), 버전 스냅샷 편집 기록(다음 편집부터 다시 쌓임), Hocuspocus 인스턴스 간 중계.

### 5.4 마이그레이션
- 전진 전용(`packages/db/migrations`, 적용한 파일은 바꾸지 않는다). 되돌릴 때는 새 마이그레이션.
- ⚠️ **0009(검색 색인 lower() 재생성)**: 부하 DB(30만 페이지)에서 **14분** 걸렸고 그동안 `search_docs`·`pages` 쓰기가 막힌다(공동 편집 저장 대기). 운영 적용은 점검 시간에 한다 — 08 T16. 다음부터 큰 색인은 `CREATE INDEX CONCURRENTLY`를 `.notx.sql`로 나눠 쓴다.

---

## 6. 순차 재시작·드레인
1. 한 대씩: LB에서 빼기(readiness 503 확인) → SIGTERM → 새 버전 기동 → readiness 200 → 다음.
2. Gateway: 1012로 닫히면 클라이언트가 지터 뒤 다시 연결하고 커서 이후를 받는다. 한 번에 여러 대를 내리지 않는다(재연결 폭주).
3. Collab: 내리기 전 저장을 비운다. 클라이언트는 다른 인스턴스로 다시 연결한다(§11.3 C2·C7, 유실 0).
4. Worker: 처리 중 작업이 끝나기를 기다린다. PDF 렌더(최대 120초)가 있으면 유예를 넉넉히.

---

## 7. 장애 대응 런북

### 7.1 Collab 하나가 죽음 (RT-08·09, NFR-06)
- 증상: 그 인스턴스의 편집 연결이 끊기고 클라이언트가 "연결 중…"(3초 뒤) → 자동 재연결.
- 조치: 오케스트레이터가 다시 띄운다. 2대 이상이면 클라이언트가 다른 인스턴스로 간다. 확인: `readyz`, `onStoreDocument` 오류 로그.
- 손실: 다시 연결하는 클라이언트는 남은 변경을 다시 보낸다(유실 0, §11.3 C1·C2). 탭까지 닫혔으면 마지막 저장 이후 **최대 2초**(C1′).

### 7.2 Redis가 내려감
- 영향: 권한 캐시·Rate limit·티켓 발급 실패(로그인·새 연결이 잠시 실패), Collab 인스턴스 간 중계 끊김(같은 인스턴스 연결끼리는 계속), 이벤트 PUBLISH 실패(`events`에는 남는다 → Gateway가 seq 구멍을 메운다).
- 조치: Redis 복구 후 자동 재연결. 열린 편집·이벤트 연결은 유지됐다(§11.3 C3, 유실 0).

### 7.3 DB 재시작·장애 조치
- 영향: API 5xx, collab 저장 실패 → **문서는 메모리에 남고**("Document stays in memory") 다음 변경 때 다시 저장한다. 이벤트 발행 대기.
- 조치: 연결 풀이 자동으로 다시 연결한다. 확인: readyz 200, collab 오류 로그가 멈췄는지(§11.3 C6).

### 7.4 Worker 멈춤·작업 적체
```sql
SELECT type, count(*), min(run_at), sum((locked_at IS NOT NULL)::int) AS locked, sum((dead_at IS NOT NULL)::int) AS dead
  FROM jobs GROUP BY type ORDER BY 2 DESC;
SELECT id, type, attempts, last_error FROM jobs WHERE dead_at IS NOT NULL ORDER BY created_at DESC LIMIT 20;
```
- 강제 종료된 worker가 잡고 있던 작업은 5분 뒤 다시 처리된다(C5). `dead_at`(5회 실패)은 원인을 고친 뒤 `UPDATE jobs SET dead_at = NULL, attempts = 0, run_at = now() WHERE id = …`.
- 가져오기·내보내기는 실패를 작업에 남기고 사용자가 다시 시도한다(IO-06). 1시간 넘게 `running`이면 cron이 `IO_TIMEOUT`으로 돌린다.

### 7.5 검색이 느림 (NFR-04)
- 확인: `EXPLAIN (ANALYZE)`로 `*_lower_bigm` 색인을 타는지. 0009 전 코드·색인이 섞이면 순차 스캔이다.
- 재색인: `search_docs`가 본문과 어긋나면 `pnpm --filter @libro/server search:reindex`(작업 시간 동안 검색 결과가 점점 채워진다).
- 흔한 단어 2개 이상 검색이 몰리면 bigm 재확인(행 수만 건)이 CPU를 쓴다(§11.2). 지속되면 08 D-SRCH01(외부 검색 엔진).

### 7.6 이벤트가 늦게 옴
- Gateway는 받는 사람마다 권한을 판정한다. 연결 1,000개에서 이벤트 하나 = 판정 1,000번. 지연이 늘면 Gateway 대수를 늘린다(§11.2 NFR-03, 안정화에서 고친 병목 P2).

---

## 8. 보관 정책 (cron, 04 §8.11)

| 대상 | 기간 | 작업 |
|---|---|---|
| `events` | 48시간 | `events-retention` 매시 |
| 세션(폐기·만료) | 7일 | `sessions-cleanup` 매시 |
| 휴지통 | 30일(워크스페이스 설정, D-TRASH01) | `trash-purge` 매시 |
| 읽은 알림 | 90일(D-NOTI02) | `notifications-cleanup` 매시 |
| 내보내기 결과·가져오기 원본·쓰지 않은 업로드 | 24시간(D-IO01) | `io-cleanup` 매시 |
| 버전 기록·감사 로그 | 무제한(D-RET01) | Phase 2 |

---

## 9. 보안 점검표 · 사내 베타 전 체크리스트

| # | 확인 | 근거 |
|---|---|---|
| B1 | `NODE_ENV=production`에서 기동 거부 항목 0개, 경고 로그 확인(§2) | config.ts |
| B2 | 리버스 프록시: TLS, WebSocket(`/rt`·`/collab`) 업그레이드, idle ≥ 120초, `X-Forwarded-For` 덮어쓰기, `LIBRO_TRUST_PROXY` 홉 수 | 08 T6 |
| B3 | 헬스 경로·collab 내부 명령(4213) 외부 차단 | §1 |
| B4 | Entra 앱 등록·리디렉션 URI·게스트 거부 | 08 T1, D-AUTH01 |
| B5 | 운영 비밀값(JWT·내부 토큰·S3·SMTP·OIDC) 비밀 저장소, 개발값 아님 | §2 |
| B6 | 이메일 허용 도메인 `sae-a.com` | D-MAIL01 |
| B7 | PDF Chromium 샌드박스 | 08 T15 |
| B8 | 백업·PITR 설정과 복원 시험 1회 | §5 |
| B9 | 0009 적용 점검 시간 | §5.4, 08 T16 |
| B10 | 지표 수집기 연결·`LIBRO_METRICS_TOKEN`·알림 규칙(§4.2·§4.3) 적용, 알림 받을 곳 | 08 T6 |
| B11 | 분리된 부하 발생기로 NFR-02~04 재측정 | 08 T12 |
| B12 | 권한 전 조합 테스트(`policy.test.ts`)·모든 경로 분류(`all-routes.test.ts`) 통과 (NFR-08) | CI |
| B13 | 파일럿 팀·일정 | 08 T10 |

---

## 10. 남은 일
- 지표 수집기·알림 받을 곳 연결(§4.2·§4.3, 08 T6), 임계값을 운영 측정으로 다시 정하기. 구조화 로그 수집처 연결.
- 검색: 흔한 단어 조합의 동시 검색(§11.2) — 실제 문서로 다시 재고 외부 엔진 판단(D-SRCH01).
- Gateway 이벤트 전달 p95 1초(연결 1,000, 같은 VM) — 대수 늘리기 또는 받는 사람 일괄 판정.
- 웹 첫 화면(NFR-01·05 브라우저 측정)은 QA 단계에서 production 빌드로 쟀다(§11.4). 30만 페이지 데이터에서 브라우저까지 잰 것은 아니다 — 분리된 환경에서 다시(08 T12).
- QA3 NFR-01 서버 몫 확인: 300블록 `GET /pages/:id` 응답 본문 69.7KB(contentJson이 대부분)를 API가 br·gzip으로 압축(2.6KB·3.3KB, 04 §8.2). 이전에는 압축이 없었다. 정적 자산은 그 뒤 빌드 때 `.br`·`.gz`를 미리 만들어 5280이 골라 보낸다(04 §8.2). 새로 고침 첫 화면은 페이지 청크·`GET /pages/:id`를 미리 받게 고쳤고, 브라우저 측정은 QA 4차에서 다시 한다.

---

## 11. 측정 결과 (안정화, 2026-12-10)

> **같은 4코어 VM**에서 부하 발생기·서버·DB·Redis(·다른 에이전트의 작업)가 함께 돌았다. **참고용**이며 운영 판단은 분리된 환경에서 다시 잰다(08 T12). 방법·스크립트는 `tests/load/README.md`, 원본 JSON은 실행 때 `/tmp/libro-load/results/`.
> 데이터: 사용자 5,012, 팀스페이스 24, 페이지 302,024(깊이 0~2)·`search_docs` 같은 수, 블록 300개 페이지(80KB), 행 5,000 DB. 대량 시드 본문은 업무 용어 70개 조합이라 **검색에는 최악 조건**(모든 2글자 조합이 흔함).

### 11.1 고친 병목

| # | 병목 | 근거 | 고친 것 | 전 → 후 |
|---|---|---|---|---|
| P1 | 빠른 검색이 `pages.title ILIKE`로 30만 행 순차 스캔, 전체 검색은 `db_text` 색인이 없어 OR 조건 전체가 순차 스캔, 영문이 섞이면 ILIKE라 색인 못 탐 | `EXPLAIN`: Parallel Seq Scan 430ms(빠른 검색 SQL만) | 0009: `lower(col)` pg_bigm 색인(제목·본문·댓글·DB 텍스트, `pages.title`), 질의를 `lower(col) LIKE likequery(lower(q))`로 통일(검색 Provider·빠른 검색·멘션 페이지 제안). 결과 요약(페이지·권한·경로)을 결과끼리 함께 | 빠른 검색 동시 8: p95 4,542 → 886ms. 초당 5건: 빠른 p95 253ms, 전체 192ms(전: 2단어 전체 12초로 포화) |
| P2 | Gateway가 이벤트 하나를 연결마다 판정하면서 페이지·팀스페이스·부여·사용자 활성을 사람마다 DB에서 다시 읽음(연결 1,000 × 질의 4개) | k6 `page.created` 전달 p50 14.9초·p95 43초 | `pageRole` 경로만: 사용자와 무관한 페이지 사실을 같은 에포크 안에서 2초, 사용자 활성 30초 프로세스 캐시(권한 변경·비활성·휴지통·잠금은 에포크를 올린다 → 키가 바뀜). 판정 규칙(`decide`)은 그대로 | p50 14.9초 → 0.31초, p95 43초 → 1.06초, `ready` 100% |
| P3 | 계속 편집하면 2초 디바운스가 밀려 10초마다만 저장 → 재전송 없는 collab 강제 종료에서 **4.2초** 분량 손실(02 §4 목표 2초) | 장애 C1′ | 최대 디바운스 10초 → 2초(`TIMINGS.collabStoreMaxDebounceMs`, 03 COL-05 보정) | 손실 4.2초 → 1.8~1.9초(3회), 30명 편집 지연 영향 없음 |

### 11.2 NFR 측정

| ID | 항목 | 목표 | 결과 | 판정 |
|---|---|---|---|---|
| NFR-01 | 블록 300개 페이지 열기 (서버 몫: `GET /pages/:id` + 공동 편집 동기화를 함께, 동시 4) | 첫 화면 p95 800ms | p95 **408ms** (REST 단독 동시 8 p95 246ms, 동기화 단독 p95 494ms) | ✅ 서버 몫. 브라우저 그리기 미측정 |
| NFR-02 | 30명 한 페이지 동시 편집 (초당 59건, 60초, 반영 10만 건) | p95 300ms, 유실 0, 수렴 | p50 10ms · **p95 68ms** · p99 124ms, 수렴 0.6초, 글·상태 벡터 동일, DB에서 다시 열어 유실 0 | ✅ |
| NFR-02 (RT-08) | 같은 30명을 collab 2대에 나눔 (Redis 확장) | 위와 같음 | p95 **257ms** · p99 1,356ms, 유실 0, 수렴 | ✅ (p99는 인스턴스 사이 중계) |
| NFR-03 | 이벤트 WS 1,000 (k6) + 공동 편집 2,000 (Node, 페이지 200) 동시 유지 4분 | 1,000 + 2,000 연결 | 이벤트 1,000/1,000 `ready`(p95 0.30초), 공동 편집 2,000/2,000(31초에 연결, 동기화 p95 745ms, 끝까지 2,000), 그 상태의 편집 반영 p95 42ms, `page.created` 전달(받는 사람 1,000) p50 0.31초 · p95 **1.06초** | ✅ 연결. 이벤트 지연은 참고(§10) |
| NFR-04 | 빠른 검색 (30만 페이지, 1·2단어) | p95 300ms | 초당 5건: 1단어 p95 **253ms**, 2단어 132ms. 동시 8(닫힌 부하): 886ms·650ms. 단독: 282ms | ⚠️ 초당 5건까지 ✅, 동시 8 ❌ |
| NFR-04 | 전체 검색 | p95 1초 | 초당 5건: 1단어 **192ms**, 2단어 **958ms**. 동시 8: 1,294ms·6,301ms | ⚠️ 초당 5건까지 ✅, 흔한 2단어 동시 8 ❌ |
| NFR-05 | 행 5,000 DB 첫 쪽(100행) 서버 질의, 동시 8 | 첫 화면 p95 1초 | 첫 쪽 p95 **284ms**, 정렬 341ms, 필터+정렬 259ms, 가상 스크롤 10쪽 중 한 쪽 796ms | ✅ 서버 몫 |
| NFR-06 | 장애 중 편집 (§11.3) | 확인된 편집 유실 0 | 7가지 모두 유실 0 | ✅ |

### 11.3 장애 (NFR-06, RT-08·09) — `tests/load/chaos/run-case.sh <case>`

편집 클라이언트 5개(C7은 6개)가 0.2초마다 표식 문단을 넣는 40초 동안, 10초 뒤 장애를 낸다. 끝나면 재연결·수렴을 기다리고, 모두 닫은 뒤 새 연결(DB)에서 보낸 표식을 센다.

| # | 장애 | 결과 |
|---|---|---|
| C1 | collab SIGKILL → 3초 뒤 기동 | 끊김 20회 → 자동 재연결, 수렴, 편집 995건 유실 0 |
| C1′ | collab SIGKILL, 클라이언트는 다시 보내지 않음(탭 닫힘) | 손실 1.8~1.9초 분량 (P3 수정 전 4.2초) — 목표 2초 ✅ |
| C2 | collab SIGTERM → 기동 | 저장 비우고 1012 → 재연결, 유실 0 |
| C3 | Redis 컨테이너 10초 정지 | 편집 연결 유지(끊김 0), 유실 0, 복구 후 readyz 200 |
| C4 | API SIGKILL 8초 (그동안 `Idempotency-Key`로 페이지 생성 재시도) | 50건 모두 생성, DB 50행 = 서로 다른 50개(중복 0), 재시도 22회 |
| C5 | worker SIGKILL 10초 (작업 3,000개 처리 중) | 2,999개 바로 처리, 처리 중이던 1개는 잠금 5분 뒤 다시 처리(설계대로), `dead` 0 |
| C6 | Postgres 컨테이너 재시작 | collab 저장 실패 → 문서를 메모리에 둔 채 다음 저장에서 성공, 유실 0 |
| C7 | collab 2대(4403·4404)에 나눠 편집 중 4403 SIGKILL | 끊긴 클라이언트가 4404로 다시 연결(로드 밸런서 흉내), 유실 0 |

### 11.4 최종 확인 (QA 7차까지, production 빌드)

> QA가 사용자 화면과 같은 production 빌드(5280 방식: 사전 압축 정적 자산, `boot-fetch.js`, API 응답 압축)로 브라우저에서 잰 값이다. 같은 VM이라 참고용이다.

| 항목 | 목표 | 결과 (p95) | 판정 |
|---|---|---|---|
| 페이지 새로 고침 → 첫 블록 (NFR-01) | 800ms | 566~786ms | ✅ |
| 앱 안에서 페이지 이동 → 첫 블록 | 300ms(재방문) | 148ms | ✅ |
| 5,000행 표 첫 화면 (NFR-05) | 1초 | 536~842ms, 스크롤 중 긴 프레임 0 | ✅ |
| 30명 동시 편집 반영 (NFR-02) | 300ms | 68ms | ✅ |
| 장애 7종 중 편집 (NFR-06) | 유실 0 | 유실 0 | ✅ |
| 검색 30만 페이지 (NFR-04) | 1초 | §11.2 그대로(초당 5건까지 ✅, 동시 8 ❌) | ⚠️ 03 SRCH-02 ⏸, D-SRCH01 |

품질 확인: `pnpm check` 전체 통과(단위 567건), 서버 통합 307건, E2E 전체 회귀 292/300 — 실패 8건 중 제품 문제 2건은 고쳐 다시 통과, 나머지 6건은 실행 시각·DB 재사용·부하 같은 실행 환경 요인.

