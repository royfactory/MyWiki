# 시스템 아키텍처 및 API 설계 (MVP) · 세아리브로

> 기준 문서: [02-mvp-scope.md](./02-mvp-scope.md), [03-requirements.md](./03-requirements.md)
> 작성일: 2026-12-10 · 상태: **구현 반영 (v1.0)**
> 이 장에서 알 수 있는 것: 서비스 4역할(api·gateway·collab·worker)과 공동 편집·권한·검색 흐름, REST 경로(§9.2)와 이벤트(§10.3), 포트(§11.1), 결정 기록(ADR, §14). 기반~M5·관리·안정화 구현과 코드 대조를 마쳤다(2026-12-10 점검).
> 테이블 정의는 [05-erd.md](./05-erd.md)에서 다룬다. 여기에는 구조를 이해하는 데 필요한 만큼만 적는다.

> 📝 **보정**(2026-12-10, M2): 댓글 anchor 검증 규칙·본문 작은 스키마, 알림 생성·묶음·표시 권한·팔로우·이메일 규칙(§8.5·§8.6), `GET /notifications/unread-count`, comment·notification 이벤트 데이터, collab 인증 실패 사유·`connected` 메시지.
> 📝 **보정**(2026-12-10, M1 보안 검토): `page.moved`를 볼 수 있는 사람/`page.removed_from_tree`로 나눔(제목 누출), 볼 수 없는 하위가 있으면 이동 거부, 새 첨부 연결 검사, 내부 명령 루프백 포트 4213, awareness 사용자 강제, `page.trashed`는 루트만.
> 📝 **보정**(2026-12-10, M1 구현): 파일·아바타는 서명 raw 경로(HMAC 5분)로 `<img src>`에 바로 쓰게 함(§8.8), 경로 추가(`/me/sidebar`, `/pages/:id/blocks/move-to`, `/files/:id/raw`, `/users/:id/avatar`), 본문 fragment 이름 `default`, 이벤트 데이터 형태(§10.3), 앱 수준 heartbeat. 이유: 헤더를 붙일 수 없는 `<img>`와 트리 갱신에 필요한 데이터
---

## 1. 설계 원칙

1. **본문은 Yjs, 나머지는 REST**: 페이지 제목·본문만 공동 편집 문서(Yjs)로 주고받는다. 트리·권한·댓글·DB 셀·알림 같은 그 밖의 모든 변경은 REST로 쓰고 이벤트 WebSocket으로 받는다(RT-01).
2. **본문을 쓰는 곳은 협업 서버 하나**: DB의 본문 상태는 협업 서버(collab)만 쓴다. API가 본문을 바꿔야 할 때(버전 복원, 템플릿 적용, 가져오기)는 협업 서버의 내부 명령으로 요청한다. 쓰는 경로가 하나라 충돌·덮어쓰기가 없다.
3. **DB가 진실의 원천**: 이벤트는 DB 커밋 후에만 발행한다. 협업 서버 메모리의 문서는 캐시이고, 재시작하면 DB 상태 + 클라이언트 재전송으로 복구한다.
4. **권한은 서버 `can()` 한 곳, 없으면 404**: REST, 이벤트, 공동 편집 연결, 검색, 파일 URL, 내보내기가 모두 같은 권한 모듈을 거친다.
5. **외부 의존성은 Provider 뒤에**: 스토리지, 메일, SSO, 디렉터리, 검색, 문서 변환(02 §5).
6. **단순한 것부터**: 서비스 4개 역할(API, Gateway, Collab, Worker)을 한 이미지로 만든다. 별도 검색 클러스터·메시지 브로커는 필요가 확인되면 도입한다.
7. **처음부터 하위 경로(base path)**: 모든 URL은 `LIBRO_BASE_PATH` 아래에서 동작한다(UX-08).

---

## 2. 기술 스택 확정

| 영역 | 선택 | 이유 |
|---|---|---|
| 언어 | **TypeScript** 전 구간 | 웹·서버·데스크톱·편집기 스키마 공유 |
| 모노레포 | pnpm workspace + Turborepo | 세아위브와 같음 |
| 웹 | React 19 + Vite, React Router, TanStack Query, Zustand | 로그인 후 SPA |
| UI | Tailwind CSS + Radix UI, 06 시맨틱 토큰 | 세아위브와 같음 |
| 가상 스크롤 | TanStack Virtual | 사이드바 트리, DB 표(DB-03) |
| 편집기 | **Tiptap 3 (ProseMirror)** + 자체 확장(블록 핸들, 슬래시, 멘션, 블록 ID, 콜아웃, 토글, 목차) | MIT. 유료 Pro 확장은 쓰지 않는다(ADR-03) |
| 공동 편집 | **Yjs + y-prosemirror + Hocuspocus 서버** (`@hocuspocus/server`, `@hocuspocus/extension-redis`) | MIT, 커서 awareness·인증 훅·저장 훅 내장(ADR-01) |
| 클라이언트 오프라인 저장 | `y-indexeddb` | COL-03 |
| API 서버 | **NestJS (Fastify 어댑터)** | 세아위브와 같음, 가드 기반 권한 |
| 검증 / 계약 | Zod (`packages/shared`) | 요청·응답·이벤트·문서 스키마를 공유 |
| ORM | Drizzle ORM | SQL에 가까워 배열·GIN·커서 쿼리가 쉬움 |
| DB | **PostgreSQL 17** + `pg_bigm` | 한글 부분 일치(ADR-05) |
| 캐시 / Pub/Sub / Rate limit | **Redis 7** | 이벤트 팬아웃, Hocuspocus 인스턴스 동기화, 권한 캐시 |
| 작업 큐 | PostgreSQL `jobs` 아웃박스 + `SKIP LOCKED` | 이메일, 가져오기·내보내기, 휴지통·검토 기한 cron |
| 이벤트 WebSocket | `ws` | 세아위브와 같음 |
| 정렬 키 | `fractional-indexing` | 트리·보드 순서(ADR-11) |
| 문서 변환 | mammoth(docx → HTML), `@tiptap/html` + happy-dom(HTML ↔ JSON), markdown-it / prosemirror-markdown | IO-01~04 |
| PDF | Playwright Chromium(worker) | IO-05. 설계서 PDF 도구와 같은 엔진 |
| 이미지 처리 | sharp | 썸네일, EXIF 제거(FILE-02) |
| 데스크톱 | Electron | 세아위브 셸 구조 재사용(ADR-14) |
| 테스트 | Vitest, Testcontainers, Playwright, k6, Yjs 부하 클라이언트 | §13 |

---

## 3. 시스템 구성도

```
                ┌──────────────────────────────────────────────┐
                │ Clients                                       │
                │ - Web (React SPA, Tiptap + Yjs + IndexedDB)   │
                │ - Desktop (Electron 셸 → 같은 웹 앱 로드)        │
                └────┬─────────────────┬───────────────┬────────┘
              HTTPS  │ REST            │ WSS 이벤트     │ WSS 공동 편집(Yjs)
                     ▼                 ▼               ▼
   ┌────────────────────────────────────────────────────────────────┐
   │ Reverse Proxy (TLS 종료, base path)                              │
   │ {base}/api/* → API · {base}/rt → Gateway · {base}/collab → Collab │
   │ {base}/*     → 웹 정적 파일                                       │
   └──────┬───────────────────┬────────────────────┬────────────────┘
          ▼                   ▼                    ▼
 ┌────────────────┐  ┌─────────────────┐  ┌──────────────────────┐
 │ API (N대)       │  │ Gateway (N대)    │  │ Collab (N대)          │
 │ NestJS          │  │ ws               │  │ Hocuspocus            │
 │ - 인증·권한      │  │ - 이벤트 팬아웃   │  │ - Yjs 문서 동기화       │
 │ - 트리·권한·DB   │  │ - 권한 필터       │  │ - awareness(커서)     │
 │ - 댓글·알림      │  │ - heartbeat      │  │ - 인증·권한 재평가      │
 │ - 이벤트 기록    │  │ - 재연결 델타     │  │ - 저장 + 파생 색인 추출 │
 └──┬──────────┬───┘  └──────┬──────────┘  └──┬────────────────┬───┘
    │ internal │ 명령(HTTP)    │ SUBSCRIBE      │ Redis 동기화     │
    │          └───────────────┼───────────────▶│                │
    │ PUBLISH                  ▼                │                │
    │                 ┌──────────────────┐      │                │
    └────────────────▶│ Redis             │◀─────┘                │
                      │ Pub/Sub · 캐시 ·   │                       │
                      │ RateLimit          │◀──── Worker ──────────┤
                      └──────────────────┘      - 이메일 묶음 발송   │
 ┌──────────────────────────┐                   - 가져오기·내보내기 │
 │ PostgreSQL 17 (+pg_bigm)  │◀──────────────────- 썸네일·검사      │
 │ 트리·권한·문서·버전·DB·이벤트 │◀─────────────────── 휴지통·검토 cron  │
 └──────────────────────────┘                                     │
        ┌──────────────── Providers ──────────────────────────────┘
        │ Storage(S3/SeaweedFS) · Mail(SMTP/Mailpit) · Auth(OIDC/Mock)
        │ Directory(Graph/시드) · Search(PG/OpenSearch) · Convert(로컬)
        └────────────────────────────────────────────────────────
```

### 3.1 서비스 책임

| 서비스 | 책임 | 상태 보관 | 확장 |
|---|---|---|---|
| **API** | REST, 인증, 권한, 트리·권한·DB·댓글·알림 쓰기, 이벤트 기록·발행, 작업 등록, Collab 내부 명령 호출 | 없음 | 수평 |
| **Gateway** | 이벤트 WebSocket 유지, 받는 사람 권한으로 필터해 전달, heartbeat, 재연결 델타 | 연결별 구독(메모리) | 수평(연결 수) |
| **Collab** | Hocuspocus. 페이지별 Yjs 문서 동기화, awareness, 연결 인증, 권한 재평가, 본문 저장, 파생 색인 추출, 버전 스냅샷 판단 | 열린 문서(메모리 캐시) | 수평. Redis 확장으로 인스턴스 간 동기화 |
| **Worker** | `jobs` 처리: 이메일, 가져오기·내보내기·PDF, 대량 복제, 썸네일, 검색 재색인, cron(휴지통 정리, 검토 기한, 알림 묶음) | 없음 | 큐 단위 수평 |

> 같은 이미지의 다른 엔트리포인트로 띄운다(`node dist/main.js --role=api|gateway|collab|worker`). 개발 포트는 §11.1.

### 3.2 데스크톱 앱 구조
- 세아위브와 같은 구조: Electron 셸이 **호스팅된 웹 앱 URL**(`LIBRO_WEB_ORIGIN` + base path)을 로드한다. 셸은 가끔만 업데이트한다.
- 데스크톱 전용 기능(OS 알림, 뱃지, 딥링크, 새 창)은 `preload`의 `window.libroDesktop` 브리지로만 노출하고, IPC 인자는 main에서 Zod로 다시 검증한다.
- `contextIsolation`·`sandbox` 켬, `nodeIntegration` 끔, 허용 origin 밖 이동은 기본 브라우저로. 퓨즈(`runAsNode` 등) 끔.
- 새 창(DESK-03)은 같은 세션 파티션의 BrowserWindow를 만들고 `p/<pageId>` 경로를 로드한다.
- 딥링크 스킴은 `saealibro://`, 앱 ID `com.sae-a.libro`(06 §11.2).

---

## 4. 모노레포 구조 (요약, 상세는 07)

```
apps/
  web/          # React SPA
  server/       # NestJS: api · gateway · collab · worker 역할
  desktop/      # Electron 셸
packages/
  shared/       # Zod 계약: REST 요청·응답, 이벤트, 권한 역할, 에러 코드
  editor/       # Tiptap 확장, ProseMirror 스키마(웹·서버 공용), 파생 추출기, HTML/Markdown 변환
  db/           # Drizzle 스키마·마이그레이션·시드
  providers/    # Storage, Mail, Auth, Directory, Search, Convert
  ui/           # 디자인 시스템 컴포넌트·토큰
infra/          # docker compose, 프록시 설정
tools/docs-pdf/ # 설계서 PDF
```

**핵심**: `packages/editor`의 스키마 하나를 웹(편집기)과 서버(collab 저장 검증, worker 변환·PDF 렌더)가 같이 쓴다. 스키마가 두 벌이면 저장된 문서를 한쪽이 못 읽는 일이 생긴다.

---

## 5. 데이터 모델 핵심 결정

### 5.1 ID 전략
- 모든 행 ID는 **UUIDv7**(시간 순 정렬, 인덱스 지역성). 페이지 URL은 `{base}/p/<pageId>`
- 블록 ID는 **ULID 문자열**로 문서 노드 속성 `blockId`에 둔다(DB 행 아님)
- 이벤트 순번은 워크스페이스별 `seq`(bigint, `workspace_event_counters`)

### 5.2 블록 저장 모델 (ADR-02)

```
pages (트리·메타데이터: 관계형)          page_documents (본문: 페이지당 1행)
┌────────────────────────────┐           ┌────────────────────────────────────┐
│ id, parent_id, sort_key     │ 1 ─── 1   │ page_id                             │
│ title (파생, 검색·트리용)     │           │ ydoc_state  BYTEA   ← 진실의 원천     │
│ kind page|database|row      │           │ content_json JSONB  ← 파생(렌더·변환)  │
│ ancestor_ids, inherit_path  │           │ text_content TEXT   ← 파생(검색)       │
│ boundary_page_id …          │           │ doc_version, byte_size, updated_at  │
└────────────────────────────┘           └────────────────────────────────────┘
          │ 저장 시 같은 트랜잭션에서 추출
          ▼
page_links(백링크) · page_mentions(사람 멘션) · page_attachments(첨부 참조) · page_headings(목차·블록 앵커) · search_docs(검색)
```

- Y.Doc 안 공유 타입: 본문 XmlFragment `default`, 제목 Y.Text `title`(`@libro/editor` `YDOC_FRAGMENT`·`YDOC_TITLE`, `@libro/shared` `YDOC_FIELDS`). 기반 단계 시드가 쓰던 `prosemirror` fragment는 collab이 열 때 옮기고, 개발 DB는 `pnpm --filter @libro/server docs:normalize`로 한 번 변환했다.
- **진실의 원천은 `ydoc_state`**(Yjs 업데이트 바이너리, GC 적용). `content_json`(ProseMirror JSON)과 `text_content`는 저장할 때마다 다시 만드는 파생값이다.
- 블록은 문서 안의 노드다. 블록 단위 기능(블록 링크, 블록 댓글, 검색 결과 블록 이동)은 노드 속성 `blockId`로 찾는다.
- 페이지 제목은 Yjs 문서의 `title` Y.Text에 두고(공동 편집), 저장 시 `pages.title`에 복사한다. 제목 변경은 트리·검색에 즉시 필요하므로 collab이 제목 변경을 감지하면 디바운스 없이(300ms) 저장하고 `page.updated` 이벤트를 발행한다.
- 하위 페이지 블록은 문서 안에 `pageRef { pageId, kind }` 노드로, 인라인 DB 블록은 `databaseView { databaseId, viewId? }` 노드(blockId 포함, schemaVersion 2)로 둔다. `extract()`의 `databaseIds`가 문서 안 인라인 DB 목록이다(호스트 복제 시 새 사본 ID로 바꿀 대상). Markdown은 DB 페이지 링크 한 줄, 정적 렌더(PDF)는 "데이터베이스" 자리 표시. 실제 트리 관계는 `pages.parent_id`가 진실이다. 블록을 지우면 하위 페이지를 휴지통으로 보낼지 묻는다(문서 노드 삭제만으로 트리를 바꾸지 않는다).

### 5.3 트리와 정렬
- `parent_id` + `sort_key`(fractional index 문자열). 형제 사이에 넣을 때 두 키 사이 값을 만든다. 같은 위치 경합은 서버가 키를 다시 만든다.
- `ancestor_ids uuid[]`: 루트부터 부모까지의 ID 배열(GIN). 하위 판정·이동 대상 검사·이동 경로에 쓴다.
- 이동은 한 트랜잭션에서 하위 전체의 `ancestor_ids`·`inherit_path`·`teamspace_id`를 갱신한다(하위 1만 개까지 동기, 넘으면 거부하고 "작게 나눠 이동" 안내).

### 5.4 멀티테넌시
- 모든 테넌트 테이블에 `workspace_id`. 리포지토리 계층이 `workspaceId`를 필수 인자로 받는다(ESLint 규칙 + 테스트).

### 5.5 삭제 정책
- 페이지: `deleted_at`(휴지통, 하위 포함 같은 `trash_batch_id`) → 30일 후 worker가 영구 삭제
- 댓글: 소프트 삭제("삭제된 댓글", 답글이 있으면 자리 유지)
- 첨부: 참조 카운트(문서 파생 `page_attachments` + 버전 참조)가 0이 되고 7일 지나면 스토리지에서 삭제

---

## 6. 공동 편집 (ADR-01, ADR-10)

### 6.1 연결 흐름
```
Client                              Collab (Hocuspocus)                     DB / Redis
  │  WSS {base}/collab               │                                        │
  │  ─ name = page:<pageId>          │                                        │
  │  ─ token = collab ticket(60초)   │                                        │
  │ ───────────────────────────────▶ │ onAuthenticate: 티켓 검증(Redis 1회용)     │
  │                                  │   can(user, page, 'page.read')  ──────▶ │
  │                                  │   role ≥ edit ? 쓰기 : readOnly          │
  │                                  │ onLoadDocument: page_documents 읽기 ───▶ │
  │ ◀──── sync step1/2 (문서 상태) ── │                                        │
  │ ◀───▶ update / awareness ─────── │ ◀──── Redis 확장: 다른 인스턴스와 동기화 ─▶ │
  │                                  │ onStoreDocument(디바운스 2s, 최대 2s)     │
  │                                  │   → 검증 → 저장 + 파생 추출 (1 트랜잭션) ─▶ │
```
- **티켓**: 클라이언트는 `POST /api/v1/collab/tickets {pageId}`로 60초짜리 1회용 티켓을 받아 연결한다(쿠키를 WebSocket 교차 출처로 보내지 않기 위해, 세아위브 방식).
- 문서 이름은 `page:<pageId>` 하나. 탭당 최대 10개 문서 연결은 Hocuspocus의 멀티플렉싱(같은 WebSocket에 여러 문서)으로 묶는다.
- **읽기 전용**: `connection.readOnly = true`면 Hocuspocus가 클라이언트 업데이트를 적용하지 않는다. 읽기 전용 연결에서 업데이트가 오면 로그를 남기고 연결을 끊는다(COL-01).
- **쓰기 메시지 관문(QA2 C1, COL-03)**: `beforeHandleMessage`가 메시지 종류를 읽어 문서를 바꾸는 것(Sync·SyncReply의 step2·update)만 거른다. ① 연결의 마지막 판정 이후 그 워크스페이스에 권한 신호(`libro:collab:perm`)가 왔으면(인스턴스 안 신호 번호 `permSeq`로 비교 — 인증 판정 중이거나 문서 등록 전이라 재평가가 그 연결을 못 본 경우 포함) 적용 전에 다시 판정한다. 볼 수 없으면 버리고 4403, ② 읽기 전용의 update는 버리고 4409. 읽기 전용의 step2(재연결 때 오프라인 변경을 싣고 오는 정상 메시지)는 Hocuspocus 4.10이 적용하지 않고 `SyncStatus(false)`만 돌려준다(소스 `MessageReceiver.readSyncMessage` 확인, `onAuthenticate`의 `connectionConfig.readOnly`는 대기열을 비우기 전에 연결에 들어간다) — 끊지 않고 클라이언트는 `connected {readOnly:true}`로 복사 안내를 띄운다. 연결이 등록된 직후(`connected`)에도 신호가 그 사이 왔으면 다시 판정한다.
- **상한**: 사용자당 공동 편집 연결 50개(ADM-05, **모든 인스턴스 합계** — Redis ZSET `collab:conns:{user}`, 멤버 `{인스턴스}:{socketId}:{문서}`·점수=만료, 30초마다 연장·90초 TTL. Redis 오류면 인스턴스 기준). 10MB를 넘는 문서는 크기를 늘리는 업데이트를 적용 전에 재 보고 거부한다(`doc.too_large` 상태 메시지 + 연결 종료, COL-06).
- 티켓은 1회용이므로 provider `token`은 함수로 넘겨 재연결마다 새 티켓을 받는다.
- **종료 코드 전달(QA2 C2)**: Hocuspocus의 문서 단위 `close()`는 사유 문자열만 보내고 코드를 싣지 않는다(provider는 1000으로 받는다). 서버는 종료 전에 상태 메시지(볼 수 없음이면 `{type:'forbidden'}`, 크기 초과면 `doc.too_large`)를 보내고, 같은 소켓에 다른 문서가 없으면 소켓 자체를 그 코드(4401·4403·4409·4413)로 닫는다(웹은 문서마다 소켓 하나).
- COL-03: 인증 실패 사유(`COLLAB_AUTH_FAILURE`)는 `forbidden`(볼 수 없음·휴지통 → 로컬 변경을 병합하지 말고 복사 안내), `unauthorized`(티켓·세션), `too-many-connections`. 연결 직후 서버가 상태 메시지 `{type:'connected', role, readOnly}`를 보낸다 — readOnly면 오프라인 중 쌓인 로컬 변경은 병합되지 않는다.
- awareness의 `user.id`·`user.name`은 서버가 연결 사용자 값으로 덮어쓴다(다른 사람인 척 커서 위조 방지). 연결마다 awareness clientID는 처음 쓴 하나만 받고 다른 clientID의 상태·삭제는 버린다. 읽기 전용 연결(보기 권한자, COL-02)의 awareness는 `user`만 남기고 커서·선택은 버린 채 전달한다(프레즌스에 표시, 커서 없음). 세션 만료·폐기는 신호 외에 60초마다 다시 확인한다.
- 저장 시 새로 생긴 첨부(`fileId`)는 마지막 저장 이후 편집한 모든 사용자가 그 파일을 볼 수 있을 때만 `page_attachments`에 연결한다(첨부 페이지 또는 처음 올린 페이지 read). 서버가 만든 내용(내부 명령·복제·템플릿)은 원본 기준으로 허용. 연결되지 않은 파일은 URL 발급이 404

### 6.2 권한 재평가 (COL-07, RT-07)
- API가 권한에 영향을 주는 변경(부여, 상속 끊기, 이동, 팀스페이스 멤버, 그룹 멤버, 비활성화, 휴지통, 잠금)을 커밋하면 `perm.changed` 내부 이벤트를 Redis 채널 `libro:collab:perm`에 `{workspaceId, pageIds | scope}`로 발행한다.
- 각 Collab 인스턴스는 그 범위에 열린 연결의 권한을 다시 계산해(연결마다 병렬, 같은 연결의 동시 판정은 하나로 묶고 판정 중 새 신호가 오면 한 번 더) ① 그대로 ② 읽기 전용 전환(`readOnly` 변경 + 상태 메시지 `{type:'perm', role}`) ③ 볼 수 없음이면 상태 메시지 `{type:'forbidden'}` + 연결 종료(close code 4403, 소켓까지 — §6.1 종료 코드 전달)를 한다. 목표 5초 이내(통합 테스트: 비공개·공개(비멤버 접근 없음) 팀스페이스 멤버 제거, 그룹 경유, 직접 부여 삭제, 상속 끊기 후 복사된 부여 삭제, 휴지통 — 모두 5초 안에 4403).
- 범위가 넓은 변경(팀스페이스 기본 권한, 그룹 멤버)은 해당 워크스페이스의 열린 연결 전체를 재평가한다(권한 캐시로 빠르게).
- 세션 만료·로그아웃은 `session.revoked`로 같은 경로를 탄다.

> 📝 **보정**(2026-12-10, QA 2차 C1·C2): 볼 수 없게 된 연결을 문서 단위로만 닫아 코드 4403이 클라이언트에 가지 않았고(웹은 30초 heartbeat 뒤에야 끊김을 알아 33초), 재평가가 연결 등록 전·판정 중에 온 신호를 놓칠 수 있었다. 이유: Hocuspocus 문서 단위 close의 동작. → `forbidden` 상태 메시지 + 소켓 종료, 쓰기 메시지 관문(§6.1)으로 바꿨다.

### 6.3 저장과 파생 추출
1. `onStoreDocument`: Y.Doc → `encodeStateAsUpdate`(GC 후) → 크기 확인(5MB 경고, 10MB 초과는 COL-06에 따라 거부 — 저장은 하되 클라이언트에 `doc.too_large` 상태 메시지, 이후 크기를 늘리는 업데이트는 `beforeHandleMessage`에서 거부)
2. `y-prosemirror`의 `yXmlFragmentToProsemirrorJSON` → `packages/editor` 스키마로 **검증·정화**(알 수 없는 노드·마크·속성 제거, 링크 href 허용 목록). 정화 결과가 원본과 다르면 경고 로그(악성 클라이언트 탐지)
3. 파생 추출(`packages/editor/extract`): 텍스트(블록 구분 줄바꿈), 제목 목록, 페이지 링크·멘션, 사람 멘션, 첨부 ID, blockId 목록
4. 한 트랜잭션: `page_documents` UPSERT(`doc_version = doc_version + 1`), `pages.title/updated_at/updated_by`, 파생 테이블 교체(차이만), `search_docs` 갱신, 새 사람 멘션이면 알림 작업 등록(`jobs`), 이벤트 `page.content_saved` 기록
5. 커밋 후 이벤트 발행(Gateway → 백링크·검색 화면 갱신용, 본문 내용은 싣지 않음)

**여러 인스턴스가 같은 문서를 저장할 때**: Redis 확장이 인스턴스 간 업데이트를 맞추므로 상태는 수렴한다. 저장은 `doc_version` 낙관적 잠금으로 하고, 충돌하면 DB 상태를 Y.Doc에 적용(merge)한 뒤 다시 저장한다. CRDT라 merge는 항상 안전하다.

### 6.4 API → 본문 명령 (내부)
버전 복원·템플릿 적용·가져오기(기존 페이지에)·블록을 다른 페이지로 옮기기(BLK-06)는 API가 직접 `page_documents`를 쓰지 않는다.

```
API ── POST http://127.0.0.1:4213/internal/docs/<pageId>/commands  (서비스 토큰, 루프백 전용 포트 LIBRO_COLLAB_INTERNAL_PORT. 공개 포트 4203의 /internal은 404)
       { type: 'replace_content' | 'append_blocks' | 'remove_blocks', payload, actorId, reason }
Collab: openDirectConnection(page) → 하나의 Y 트랜잭션으로 적용(origin = actorId)
        → 즉시 저장 → 열린 클라이언트에 그대로 동기화
```
- 문서가 메모리에 없으면 DB에서 불러와 적용 후 저장하고 내린다.
- `replace_content`는 Y.Doc을 새로 만들지 않고 기존 fragment를 비운 뒤 새 내용을 넣는다(열린 클라이언트가 끊기지 않음).
- **첨부 게이트(보안 높음 1)**: 내부 명령도 `actorId` 기준으로 새 fileId를 거른다. 명령의 `payload.allowFileIds`(원본에 이미 첨부된 파일: 템플릿 = 템플릿 원본 페이지 첨부, 복원 = 그 버전의 `version_attachments`, 블록 옮기기 = 옮겨 온 페이지 첨부)는 허용하고, 그 밖에 actor가 볼 수 없는 파일 노드는 저장 때 **본문에서 지운다**(Y.Doc에 반영 → 모든 클라이언트). 가져오기(`reason: import`)는 서버가 만든 파일이라 검사하지 않는다. 클라이언트 편집도 같다(그 사이 편집한 모든 사람이 볼 수 있어야 하고, 아니면 노드 삭제).

### 6.5 버전 스냅샷 (VER-01)
- Collab이 사용자 편집을 저장할 때마다 Redis 해시 `collab:edit:{pageId}`(`first`, `last`, `editors`)와 집합 `collab:edit:pages`에 기록한다(서버 내부 명령 저장은 제외).
- worker cron `version-tick`(60초)이 유휴 10분(마지막 편집 이후) 또는 연속 30분이 된 문서를 스냅샷한다: 현재 `ydoc_state` 전체 + `content_json` + 편집자 목록을 `page_versions`에, 본문이 참조하는 첨부를 `version_attachments`에 저장. 직전 버전과 `content_hash`가 같으면 건너뛴다.
- 복원 직전에는 API가 `before_restore` 스냅샷을 만든 뒤 collab `replace_content`(제목 포함, `versionId`)를 보낸다. 열린 클라이언트는 상태 메시지 `restored {versionId, actorId, actorName, versionCreatedAt}`를 받는다(안내 문구용). 가져오기 직전은 `before_import`.
- 버전 비교(VER-03)는 `content_json` 두 개를 blockId로 맞춘 뒤 블록 안 텍스트를 diff-match-patch로 비교한다(서버 계산, 결과만 전달).

### 6.6 오프라인·재연결 (COL-03)
- 클라이언트는 `y-indexeddb`로 문서를 로컬에 보관한다. 다시 연결하면 Yjs sync가 양쪽 차이만 주고받는다.
- 로그아웃하면 IndexedDB의 세아리브로 데이터베이스를 지운다(공용 PC 대비).
- 오프라인 24시간 넘은 로컬 변경, 권한을 잃은 문서의 로컬 변경은 병합하지 않고 "복사" 안내(로컬 문서를 읽기 전용으로 띄움).

### 6.7 사용자별 실행 취소 (COL-04)
- `y-prosemirror`의 `yUndoPlugin`(Y.UndoManager, trackedOrigins = 내 연결)을 쓴다. API 명령(origin = 다른 actor)과 원격 변경은 되돌리지 않는다.

---

## 7. 권한 (ADR-04)

### 7.1 저장 구조
| 컬럼 (pages) | 뜻 |
|---|---|
| `inherit` | false면 이 페이지가 상속 경계 |
| `boundary_page_id` | 가장 가까운 상속 경계(자기 포함). 없으면 NULL = 팀스페이스/개인 공간 루트 |
| `inherit_path uuid[]` | 경계부터 자기까지의 페이지 ID(경계가 루트면 최상위 페이지부터). 이 배열 위의 부여만 적용된다 |
| `ancestor_ids uuid[]` | 루트부터 부모까지 |

`page_grants(page_id, subject_type, subject_id, role)`: subject_type = `user | group | teamspace | workspace`

### 7.2 `can(user, page, action)` 계산
```
1. 사용자 활성? 아니면 deny
2. page 로드(workspace 확인) → 휴지통이면 action이 trash.* 이고 아래 결과가 full일 때만 허용
3. 팀스페이스 소유자면 full (D-PERM01)
4. subjects(user) = {user:U} ∪ {group:G | U∈G} ∪ {teamspace:T | U∈T 멤버} ∪ {workspace:W}
5. role = max( page_grants WHERE page_id = ANY(page.inherit_path) AND (subject) ∈ subjects )
6. boundary_page_id IS NULL 이면: role = max(role, 팀스페이스 기본 권한(멤버) | 비멤버 기본(공개 팀스페이스) | 개인 공간 주인 full)
7. 보관된 팀스페이스면 role = min(role, view)
8. 페이지 잠금이면 content.edit 계열 deny
9. action에 필요한 최소 역할(03 §19)과 비교
```
- 결과가 deny면 **404**(존재 여부를 드러내지 않음). 403은 "보이지만 이 동작은 못 함"(예: 보기 권한자의 편집 시도)일 때만.
- `subjects(user)`는 Redis에 `perm:subj:{ws}:{user}:{epoch}`로 캐시한다. `epoch`는 워크스페이스 권한 에포크(`perm:epoch:{ws}`)로, 그룹·팀스페이스 멤버 변경 시 올린다.
- 페이지별 유효 역할은 요청 안 메모 + Redis `perm:role:{ws}:{epoch}:{user}:{page}`(TTL 5분). 부여·이동·상속 끊기도 에포크를 올린다(사내 규모에서 변경 빈도가 낮아 전체 무효화로 충분).

### 7.3 목록 쿼리의 권한 필터 (트리, 검색, 백링크, 최근, 알림)
한 페이지씩 `can()`을 부르지 않고 SQL 조건 하나로 거른다.
```sql
-- :grantPages = 사용자 subjects에 대한 부여가 있는 page_id 배열(캐시, 보통 수백 개 이하)
-- :memberTeamspaces = 내가 멤버인 팀스페이스, :openTeamspaces = 공개 팀스페이스(비멤버 보기)
WHERE p.workspace_id = :ws AND p.deleted_at IS NULL AND (
       p.inherit_path && :grantPages                                   -- 경로 위 부여
    OR (p.boundary_page_id IS NULL AND p.teamspace_id = ANY(:memberTeamspaces))
    OR (p.boundary_page_id IS NULL AND p.teamspace_id = ANY(:openTeamspaces))
    OR (p.teamspace_id = ANY(:ownedTeamspaces))
    OR (p.owner_user_id = :me AND p.teamspace_id IS NULL)             -- 개인 공간
)
```
- `inherit_path`에 GIN 인덱스(05). 역할(보기 이상)만 따지는 필터이고, 동작별 세부 판정은 결과 페이지에 `can()`을 다시 쓴다.
- `:grantPages`가 1만 개를 넘는 사용자(예외)는 경계 단위로 묶은 대체 쿼리를 쓴다(04 §15 리스크).

### 7.4 권한 변경 처리
| 변경 | 갱신 | 후속 |
|---|---|---|
| 부여 추가·변경·삭제 | `page_grants` | 에포크 +1, `perm.changed{pageIds:[하위 포함]}`, 이벤트 `page.access_changed`, 감사 로그 |
| 상속 끊기 | `inherit=false`, 현재 유효 부여를 직접 부여로 복사, 하위의 `boundary_page_id`·`inherit_path` 재계산 | 위와 같음 |
| 이동 | 하위의 `ancestor_ids`·`inherit_path`·`boundary_page_id`·`teamspace_id` | 위와 같음 + 사전 영향 계산 API(PAGE-04, 하위 전체 기준·사유). 옮기는 사람이 볼 수 없는 하위가 하나라도 있으면 거부(409 `PAGE_MOVE_HIDDEN_DESCENDANTS`, 개수만) — 숨은 하위를 다른 팀스페이스로 끌고 가 권한을 바꾸지 못하게 |
| 팀스페이스·그룹 멤버 | 멤버 테이블 | 에포크 +1, 범위 재평가 (그룹 멤버 추가·삭제는 즉시 반영, WS-04) |
| 접근 요청 승인 | 요청한 사람 user 부여 | 위와 같음 + `access_decided` 알림 (거절도 알림) |

- 상속 끄기(PERM-03): 현재 유효 부여(상위 부여, 팀스페이스 멤버 기본 → `teamspace` 대상, 공개 비멤버 기본 → `workspace` 대상, 개인 공간 주인)를 대상별 최댓값으로 `copied_from_inherit=true` 직접 부여로 복사하고 끈 사람의 full을 더한다. 팀스페이스 소유자는 규칙 4로 유지되므로 복사하지 않는다. 다시 켜면 직접 부여는 남고 상위 부여가 더해진다 — `GET /pages/:id/inherit-preview?inherit=`이 늘어나는·줄어드는 사람 수를 미리 준다.
- 공유(PERM-02·04)는 full만(`page.share`), 자기 역할보다 높은 역할은 줄 수 없다(`ROLE_ABOVE_OWN`). 사용자에게 처음 부여하면 `shared` 알림.
- 접근 요청(PERM-05)은 페이지가 있든 없든·이미 볼 수 있든 같은 202. 같은 사람·페이지는 24시간에 한 번(Redis). 받는 사람: 그 페이지 full 보유자, 없으면 팀스페이스 소유자.
- 감사 로그(ADM-04): `page.grant_added|grant_changed|grant_removed|inherit_changed`, `access_request.approved|denied`, `group.*`, `page.verified|unverified`, `page.purged`. 페이지 활동 기록(VRF-01)용으로 `page.locked|unlocked`, `page.moved`(같은 팀스페이스 안, 넘으면 `page.moved_across`), `page.trashed|restored`는 그 변경과 같은 트랜잭션에, `page.version_restored`는 collab 명령이 성공한 뒤 남긴다.

---

## 8. 기능별 처리 흐름

### 8.1 인증 / 세션 (AUTH)
- 세아위브와 같은 구조: 쿠키 Refresh(30일, rotation, `HttpOnly; SameSite=Lax; Path={base}/api/v1/auth`) + 메모리 Access 토큰(15분, `Authorization: Bearer`).
- `AuthProvider`: `dev`(시드 이메일+비밀번호, `LIBRO_DEV_LOGIN=true`일 때만) / `oidc`(Entra ID). 세션 발급 로직은 공용.
- 이벤트·공동 편집 연결은 60초 1회용 티켓(`POST /rt/tickets`, `POST /collab/tickets`).
- **OIDC(AUTH-02)**: `GET /auth/config`(public: `devLogin`, `oidc.enabled·provider·startUrl`) → 웹이 `{base}api/v1/auth/oidc/start?returnTo=/경로`로 이동 → 서버가 state·nonce·PKCE(S256) verifier를 Redis `oidc:state:{state}`(5분, GETDEL 1회용)에 두고 같은 state를 HttpOnly 쿠키 `libro_oidc`(Path={base}api/v1/auth)로 브라우저에 묶은 뒤 IdP로 302. `redirect_uri` = (요청 Host가 허용 origin이면 그것, 아니면 `LIBRO_WEB_ORIGIN`) + base + `api/v1/auth/oidc/callback`.
  콜백: state 소비·쿠키 대조 → 코드 교환 → id_token 검증(issuer·aud·nonce, Entra면 `oid` 필수·`tid` = `LIBRO_AUTH_OIDC_TENANT_ID`) → `linkOidcUser`(식별 `entra_oid`, 같은 이메일 시드 계정 연결은 운영이 아닐 때만) → 비활성 멤버 거절 → 세션·Refresh 쿠키 → `{base}{returnTo}`로 302. `returnTo`는 `/`로 시작하는 앱 안 경로만(`//`·`/\`·스킴·제어 문자·`/login`은 `/`). 실패는 `{base}login?sso_error=failed|expired|deactivated|conflict|disabled|not_allowed`. **자동 가입 제한(D-AUTH01)**: 게스트(Entra `acct`=1·`userType`=Guest·`idp`)는 `not_allowed`, `LIBRO_AUTH_OIDC_ALLOWED_GROUPS`가 있으면 `groups` 클레임이 겹쳐야 한다(그룹 수 초과로 모르면 거부). 이메일로 시드 계정에 붙이는 것은 `LIBRO_DEV_LOGIN=true`이고 운영이 아닐 때만. 웹은 돌아온 뒤 `/auth/refresh`로 시작한다.
- **쓰기 한도(ADM-05, 보안 낮음 8)**: 경로에 `@WriteLimit(scope)`를 달면 가드가 권한 확인 **뒤** 사용자별로 센다(`WRITE_LIMITS`: 공유 60/분, 템플릿 쓰기 30·적용 60, 버전 복원 20, 휴지통 60, 검증 60, 그룹 60, DB 셀 600·스키마 120·query 600). CSV 업로드 20/시간·가져오기 20/시간·내보내기 60/시간, 관리 쓰기 120/분. 권한이 없으면 한도보다 404가 먼저
- **보안 헤더(ADM-05)**: API는 helmet CSP `default-src 'none'; frame-ancestors 'none'`, `X-Content-Type-Options`, `Referrer-Policy: no-referrer`. **HSTS는 HTTPS 요청에만**(`req.protocol` = `LIBRO_TRUST_PROXY`가 믿는 프록시의 `X-Forwarded-Proto`). `LIBRO_TRUST_PROXY`를 지정하지 않으면 `X-Forwarded-*`를 믿지 않는다(IP Rate limit·감사 로그 IP가 프록시 IP).

### 8.2 페이지 열기 (NFR-01)
```
1. GET /pages/:id → 메타데이터(제목, 아이콘, 커버, 경로, 내 역할, 검증, 잠금) + content_json(첫 화면 렌더용, 읽기 전용)
2. 편집기는 content_json으로 즉시 그린다(스켈레톤 없이).
3. 동시에 collab 티켓 → WSS 연결 → IndexedDB 로컬 상태 + 서버 sync → Yjs 바인딩으로 전환
```
- 첫 화면은 REST 한 번으로 그리고, 공동 편집 연결은 뒤에서 붙는다. 재방문은 IndexedDB가 있어 더 빠르다.
- 응답 압축(QA3): API는 1KB 이상 JSON 응답을 `Accept-Encoding`에 따라 br(품질 4)·gzip(6)으로 압축한다(`common/infra/compress.ts`, onSend, `Vary: Accept-Encoding`). 인증 경로(`/auth/`)·바이너리·스트림은 그대로. 300블록 페이지 `GET /pages/:id`: 원본 69.7KB → gzip 3.3KB·br 2.6KB(통합 테스트, 압축 포함 18~23ms). 5280 프록시(`serve-proxied.mjs`)는 헤더·바이트를 그대로 넘겨 압축이 유지된다. 운영 리버스 프록시가 다시 압축하면 이중 압축이 되지 않게 `Content-Encoding`이 있는 응답은 건너뛰게 설정한다.
- 정적 자산(QA3 후속): `pnpm proxied` 빌드 때 1KB 이상 글자 파일(js·css·html·json·svg 등, 소스맵 제외)마다 `.br`·`.gz`를 미리 만들고(`apps/web/scripts/precompress.mjs`), 5280 `serve-proxied.mjs`가 `Accept-Encoding`을 보고 골라 보낸다.
- 새로 고침 첫 화면(QA3 첫 블록 p95 2.25초 후속, `apps/web/src/lib/firstScreen.ts`): `index.html`의 `public/boot-fetch.js`가 앱 번들(약 1MB)을 받기 전에 refresh와 `/p/:id`의 `GET /pages/:id`를 먼저 시작하고, 앱은 그 결과를 한 번만 가져다 쓴다(실패하면 평소처럼 직접 요청, CSP `script-src 'self'`라 인라인 대신 파일). 그 밖에 앱을 불러오자마자 페이지 화면 청크(편집기 포함)를 받기 시작하고, `/p/:id`로 들어왔으면 refresh 직후 `GET /pages/:id`(알려진 DB면 DB·첫 쪽도)를 bootstrap과 동시에 받는다.

### 8.3 페이지 트리 (PAGE-03, 04)
- `GET /teamspaces/:id/tree?parentId=` → 자식 200개(권한 필터 §7.3), 각 항목에 `hasChildren`(볼 수 있는 자식 존재 여부).
- 이동: `POST /pages/:id/move {parentId, after|before}` → 권한 검사 → 하위 갱신 → 이벤트 `page.moved`.
- 이동 영향 미리 보기: `GET /pages/:id/move-preview?parentId=` → 볼 수 있게 되는·없게 되는 사용자 수.

### 8.4 검색 (SRCH, ADR-05)
- `search_docs(page_id, workspace_id, teamspace_id, kind, title, body_text, comment_text, db_text, updated_at, …)`에 `pg_bigm` GIN(`lower(title)`, `lower(body_text)`, `lower(comment_text)`, `lower(db_text)`).
- 쿼리: `title LIKE likequery(:q)` 가중치 3, `body_text` 1, 댓글 0.5. 후보를 권한 필터(§7.3, `search_docs`와 `pages` 조인) 안에서 뽑고 `bigm_similarity` + 최근성으로 정렬, 상위 20개.
- 일치 구절: 서버가 `body_text`에서 처음 2곳을 잘라 `<mark>`가 아닌 **오프셋 배열**로 준다(클라이언트가 강조, XSS 방지). 블록 이동용으로 구절의 `blockId`를 함께 준다(`text_content`는 글자가 있는 블록마다 `<글자>\u001F<blockId>\n` 한 줄로 만들고, 검색용 `body_text`는 구분자를 뺀 줄을 이은 것이며 `block_offsets`·`block_ids` 두 배열이 오프셋 → blockId 표다. `@libro/editor` `extract`·`splitTextContent`).
- 빠른 검색은 `title`만, `pages`의 최근 방문 조인.
- `SearchProvider` 인터페이스: `index(doc)`, `remove(pageId)`, `query(params, permFilter)`. PG 구현은 같은 트랜잭션에서 갱신. 외부 엔진 구현은 아웃박스로 비동기 + 권한 필터는 결과 페이지 ID를 PG에서 다시 거름.
- 구현(M3, 안정화 보정): 대소문자 무시는 `lower(col) LIKE likequery(lower(q))` — 색인도 `lower()` 식 pg_bigm(05 0009)이라 한글·영문 모두 색인을 탄다(📝 처음에는 영문이 섞이면 `ILIKE`라 순차 스캔이었다, 09 §11.1 P1). 빠른 검색·멘션 페이지 제안도 `pages (lower(title))` 색인. 가중치 제목 3(+`bigm_similarity`)·본문 1·DB 텍스트 0.8·댓글 0.5. 후보는 1000건까지 세고(`total`) 커서는 오프셋. 결과 페이지는 서버가 `can()`으로 한 번 더 거른다(색인이 낡아도 새지 않게). 휴지통·삭제된 팀스페이스 제외. 1글자 검색은 제목만(`titleOnlyApplied`). 필터: 팀스페이스·만든 사람·편집한 사람·수정일(today/7d/30d/범위)·종류(page|row)·제목만·검증된 문서만.
- 재구축: `pnpm --filter @libro/server search:reindex [--workspace=]` — 페이지를 묶음으로 읽어 UPSERT하므로 서비스 중단이 없다.

### 8.5 댓글 (CMT, ADR-08)
- 인라인 댓글의 위치는 **문서 밖**에 저장한다: `comment_threads.anchor = {blockId, start, end, quote}`. start·end는 본문 fragment(`default`) 기준 `Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(...))`를 base64로. 서버는 디코드·재인코드가 같고 항목을 가리키는지만 검증한다(아직 저장 전인 글자도 가리킬 수 있어 문서 존재는 보지 않는다). quote ≤ 500자. 블록 댓글 `{blockId}`, 페이지 댓글 `null`.
- 이유: 댓글 권한자는 본문을 쓸 수 없으므로 문서에 마크를 넣을 수 없다. Yjs 상대 위치는 다른 사람이 편집해도 따라 움직인다.
- 클라이언트는 열린 문서에서 상대 위치를 절대 위치로 풀어 ProseMirror decoration으로 강조한다. 풀리지 않으면(범위 삭제) "원문이 삭제됨".
- 쓰기: `POST /pages/:id/comments`(새 스레드 `{kind, anchor|blockId, body}` 또는 답글 `{threadId, body}`, comment 이상, 잠긴 페이지에도 가능) → 같은 트랜잭션에서 댓글 작성자 자동 팔로우·`search_docs.comment_text` 갱신·`comment.created` 이벤트·`notify.comment` 작업 → worker가 알림(멘션 > 답글 대상 > 팔로워, 한 사람에게 하나).
- 본문은 작은 스키마(`CommentDoc`: 문단, 굵게·기울임·코드·링크, 사람·페이지 멘션, 줄바꿈)이고 서버가 `sanitizeCommentDoc`으로 다시 정화한다(링크 허용 목록, 10,000자). 편집은 자기 댓글만(`comment.edit_own`, "(편집됨)"), 삭제는 자기 것 또는 `comment.delete_any`(full). 삭제는 자리만 남긴다(`body=null`).
- 멘션(M2 보안 검토): 서로 다른 사람 멘션은 댓글당 20명(넘으면 400). 사람 멘션 label은 서버가 실제 이름으로 다시 쓰고, 페이지 멘션 label은 저장하지 않는다(평문 `body_text`에도 없음). REST 응답의 `CommentDto.pageRefs`가 본문 페이지 멘션을 받는 사람 권한으로 푼 값(`visible|trashed|inaccessible`, `POST /pages/resolve`와 같은 규칙)이고, 이벤트에는 없다. 쓰기 계열(편집·삭제·해결·다시 열기)은 사용자당 분당 60회, 같은 스레드의 해결 알림은 10분에 한 번. 댓글을 고치면 그 댓글 알림 요약도 고치고, 지우면 요약을 지운다. 이벤트 재전송 때 댓글 본문은 지금 상태로 바꿔 보낸다(지운 댓글 본문이 다시 나가지 않게).

### 8.6 알림 · 이메일 (NOTI)
- 알림 생성은 API·collab 저장 트랜잭션 안에서 작업 등록(`notify.comment`, `notify.mention`) → worker가 받는 사람별로 활성·페이지 보기 권한 확인 → 같은 `group_key = type:pageId`의 1시간 안 안 읽은 알림이 있으면 묶는다(행위자 추가, `updated_at` 갱신) → `notification.created`(본인). 문구는 서버가 만들지 않는다(`type` + `data{snippet, blockId, event}`, 웹이 i18n).
- 문서 사람 멘션은 저장 때 새로 생긴 (사람, 블록)만, 같은 편집 세션(2시간, Redis `noti:mention:{page}:{user}:{actor}`)에 한 번. 댓글 멘션도 같은 키로 한 번(두 번째부터는 답글·팔로우 알림으로 내려간다). 행위자당 멘션 알림 10분에 50개. 볼 수 없는 사람에게는 보내지 않고, 멘션된 사람은 자동 팔로우.
- 문서 멘션의 행위자: collab이 연결마다 보낸 Yjs 업데이트의 clientID를 그 사용자로 기억하고, 멘션 노드를 만든 clientID의 사용자를 행위자로 쓴다(모르면 편집자가 한 명일 때만 그 사람, 아니면 행위자 없음). `pages.updated_by`는 이번 저장 사이 실제 편집한 사람 중 마지막, 제목 저장은 제목을 바꾼 연결의 사용자. collab은 저장·불러오기 때 페이지 멘션 label을 비우고 사람 멘션 label을 실제 이름으로 Y.Doc에 다시 쓴다.
- 팔로우(NOTI-02): 만들기·편집(collab 저장)·댓글·멘션 때 자동, `DELETE /pages/:id/follow`는 `muted=true`로 남겨 다시 자동 팔로우되지 않게.
- 보여 줄 때(`GET /notifications`) 권한을 다시 본다: 볼 수 없으면 `accessible:false`, 제목·요약·스레드 ID를 뺀다.
- 이메일: worker cron(1분)이 "10분 이상 안 읽음 + 이메일 미발송" 알림을 사용자별로 모아 30분 묶음 창이 지났으면 한 통으로 보낸다. 보내기 직전 권한을 다시 확인한다. 텍스트 메일만(받는 사람 언어 ko/en, 제목·요약 200자, 앱 링크 `{publicAppUrl}p/<id>` — `LIBRO_PUBLIC_APP_URL`(전체 URL, 운영 필수), 없으면 `LIBRO_WEB_ORIGIN` + (`LIBRO_PROXIED_BASE_PATH` ?? `LIBRO_BASE_PATH`). worker에는 요청 문맥이 없어 설정값으로 정한다(QA2 N2). 내보내기의 내보내지 않은 페이지 링크도 같은 값), 사용자 입력 문자열은 길이 제한·링크화 방지(`://`·`www.`·도메인·IP·비ASCII 문자 사이 점과 전각·이데오그래픽 점(。．｡)을 끊는다). 보내기 직전 지워진 댓글의 알림은 뺀다. 대상 종류: 멘션·답글·접근 요청·검토 기한. 설정 `GET/PUT /me/notification-settings {email: off|mentions|all}`(`users.preferences.notifications.email`, 없으면 워크스페이스 `emailDefault`). 허용 도메인 밖·끄기·권한 없음은 다시 시도하지 않게 `emailed_at`만 찍는다.

### 8.7 데이터베이스 (DB, ADR-07)
- DB = `pages(kind=database)` + `db_properties` + `db_views`. 행 = `pages(kind=row, database_id)` + `db_values`.
- `db_values(row_id, property_id, value jsonb, v_text, v_num, v_date, v_bool)`: 필터·정렬용 타입별 컬럼을 함께 채운다(인덱스 가능).
- 보기 조회: `POST /databases/:id/query {viewId, cursor, overrides?}` → 서버가 보기 설정(필터·정렬·그룹)을 SQL로 컴파일(화이트리스트 연산자만, 파라미터 바인딩) → 100행씩 커서 페이지.
- 셀 쓰기: `PATCH /databases/:id/rows/:rowId/values {propertyId: value}` → 값 검증(속성 타입별 Zod) → 저장(LWW, `updated_at` 서버 시각) → 이벤트 `db.row_updated{rowId, changes}`.
- 셀 프레즌스(DB-07): 이벤트 연결의 휘발성 메시지 `db.cell_focus`(저장하지 않음, 5초 TTL — 웹은 편집하는 동안 2초마다 다시 보내고 끝나면 `rowId: null`, 표시용 `name`을 함께 보낸다).
- 보드 순서: `db_view_row_orders(view_id, row_id, sort_key)`.
- 타입 변경은 worker 작업(행이 많을 수 있음), 진행 중에는 그 속성을 읽기 전용으로 표시.
- 구현(M4):
  - 행 = DB 페이지의 자식(`parent_id` = DB, `database_id` = DB). 인라인 DB = 블록이 있는 페이지의 자식 `pages(kind=database, is_inline_db)` → 권한은 그 페이지 상속, 트리에는 안 나온다. 행도 트리에 안 나오고 검색(`search_docs.db_text` = 행의 글자 값)·멘션 후보·백링크에는 나온다.
  - 새 DB = 제목 속성 "이름" + 표 보기(보드면 상태 속성 + 보드 보기) + 빈 행 3개. 상한 행 10만·속성 100·보기 50.
  - 값 열: 텍스트·URL·제목 → `v_text`, 숫자 → `v_num`, 선택·상태 → `v_ids[1]`(옵션 ID, `v_text` = 옵션 이름), 다중 선택·사람 → `v_ids`, 날짜 → `v_date`·`v_date_end`(날짜만이면 KST 자정), 체크박스 → `v_bool`(false는 행 없음). 제목·생성·수정은 `pages`에서.
  - 조회 컴파일러(`query-compiler.ts`): 이 DB 속성만, 타입별 허용 연산자(`FILTER_OPERATORS`)만, 값은 바인딩. 날짜 조건은 사용자 시간대 날짜. 정렬: 그룹 → 보기 정렬(빈 값 끝, 선택은 옵션 순서) → 보드·그룹은 보기별 수동 순서(`db_view_row_orders`) → 행 순서(`pages.sort_key`). 커서는 오프셋(100행). 계산 행·그룹별 개수(옵션은 0개 열도)를 같은 조건으로.
  - `overrides`는 그 조회에만 적용하고 저장하지 않는다(편집 미만의 임시 필터·정렬).
  - 셀 쓰기 LWW, 제목 셀은 `pages.title` + collab 내부 명령 `set_title`(Y.Text). collab에서 바꾼 제목은 기존 경로(`page.updated`).
  - 보드 카드 이동 `POST /databases/:id/views/:vid/move-row`: 그룹 값 + 보기 순서를 한 트랜잭션, `db.row_updated{order}`. 옮기기 전에 대상 열에 보기 순서 키가 없거나 다른 열 키가 남은 카드가 있으면 지금 보이는 순서대로 그 열 전체에 키를 먼저 채운다(같은 트랜잭션, 열마다 한 번 — QA3: 키 없는 카드가 NULLS LAST라 옮긴 카드만 키를 가져 같은 열 안 아래로 옮기기가 반영되지 않았다).
  - 행 추가 `POST /databases/:id/rows {viewId?, afterRowId|beforeRowId}`: 행 순서(`pages.sort_key`)는 항상 기준 행 옆으로 잡는다 → 표 보기(그룹 없음)는 그 자리에 보인다. 보드·그룹 보기는 보기 순서도 기준 행 옆(위와 같이 열을 먼저 채움). 보기에 정렬이 걸려 있으면 정렬이 이긴다(같은 값끼리만 기준 행 옆) — QA3 DB-03.
  - CSV: `POST /databases/csv-uploads`(본문 = CSV, 50MB, 1시간 보관, 올린 사람만) → `POST /databases/import`(새 DB) / `POST /databases/:id/import`(열 매핑, 없는 옵션 추가). 1만 행 이하는 201 `{mode:'done', databaseId, rows}`, 초과는 202 `{mode:'job', jobId}` + `db.import_csv` 작업 → 끝나면 `job.completed`와 본인 `job_done` 알림(`jobKind: 'csv_import'`, 페이지 = 만든·행을 더한 DB, 같은 트랜잭션·커밋 후 발행 — QA3). 내보내기는 보기 기준, UTF-8 BOM, 수식 주입 방지(`'` 접두).
  - 복제(PAGE-05): DB 행·인라인 DB도 함께, 속성(새 ID)·값·보기(설정 안 ID 바꿈)·보기 순서·행 템플릿 복사.
  - 성능(통합 테스트, 5,000행·속성 6개, 필터 + 정렬 2개 + 합계): 첫 100행 조회 p50 89ms, p95 93ms.

### 8.8 파일 (FILE)
- 세아위브와 같음: `POST /files/uploads {pageId, name, size, mime}` → 권한(`edit`) → 서명된 PUT URL → 클라이언트 직접 업로드 → `POST /files/:id/complete` → worker가 MIME 검사·썸네일·EXIF 제거.
- 다운로드: `GET /files/:id/url`(Bearer) → 첨부 페이지(`page_attachments`) 또는 처음 올린 페이지(`files.page_id`) 중 하나라도 `view`면 허용 → `{ url, expiresAt }`. `url`은 **서명 raw 경로** `{base}api/v1/files/:id/raw?variant=&disposition=&exp=&sig=`(HMAC-SHA256, 5분, 요청이 붙여 온 base path 포함)라 쿠키·헤더 없이 `<img src>`·링크에 바로 쓴다. raw 경로는 `@Public` + 서명 검증 후 S3 서명 GET(5분)으로 302. 이미지(JPG/PNG/GIF/WebP)·썸네일만 inline, 그 밖(SVG 포함)은 attachment + `application/octet-stream`. 문서 안 이미지 노드는 `fileId`만 가진다.
- 후처리(worker `file.process`): 앞 4KB로 실제 형식 감지(선언이 이미지인데 다르면 `rejected`) → EXIF·GPS 제거 후 원본 다시 저장 → 썸네일 400/1200 webp → `job.completed`(올린 사람).
- 스토리지 서명 URL의 주소(QA B4): `LIBRO_S3_PUBLIC_ENDPOINT`가 있으면 그 주소로 서명한 URL을 그대로 준다(운영). 없고 요청이 base path로 왔으면(5280 프록시) 업로드 PUT URL·raw 302 Location을 같은 origin의 `{base}s3/<bucket>/<key>?<서명>`으로 준다 — 서명은 내부 주소(`LIBRO_S3_ENDPOINT`) 기준 그대로이고 `serve-proxied`의 `{base}s3` 중계가 서명을 검증한 뒤 넘긴다(CSP `img-src 'self'`, CloudFront에서 8433에 못 닿는 문제). base path 없이 온 요청(직접 개발·테스트)은 내부 주소 그대로.
- 처리 전(`pending`) 파일의 `GET /files/:id/url`은 올린 사람만, 다른 사람은 409 `FILE_UPLOAD_INCOMPLETE`.
- 서버가 본문을 옮기는 경로의 파일 권한(보안 높음 1): 템플릿으로 저장할 때 저장하는 사람이 볼 수 없는 파일 노드는 빼고 저장한다. 템플릿 적용(새 페이지·빈 페이지)·DB 행 템플릿은 원본 페이지 첨부 + 적용자가 볼 수 있는 파일만 남긴다(§6.4).
- 아바타(AUTH-04): `PUT /me/avatar` 본문 = 이미지 바이트(JPG/PNG/WebP 5MB) → 정사각형 32/72/192 webp. `avatarUrl`은 서명 경로 `{base}api/v1/users/:id/avatar?size=&v=&exp=&sig=`(정시 + 1시간 만료, 버전이 바뀌면 무효) → 302.

### 8.9 가져오기 · 내보내기 (IO)
| 작업 | 흐름 |
|---|---|
| Markdown | 업로드 → worker: zip 풀기(경로 정규화·zip slip 방지·개수·크기 제한) → markdown-it → HTML → 스키마 JSON → Y.Doc → 페이지 생성(트리 순서 유지), 상대 링크는 2단계에서 페이지 ID로 치환 |
| Word | mammoth(docx → HTML, 이미지 추출) → 정화 → 스키마 JSON |
| Confluence | HTML zip → 페이지 계층(`index.html` 목차) → 매크로 변환표 → 스키마 JSON |
| CSV | 스트리밍 파서 → 타입 추정 → 사용자 확인 → 행 일괄 생성(1,000행 배치) |
| Markdown 내보내기 | 권한 필터된 하위 트리 → prosemirror-markdown 직렬화 → zip(첨부 선택) |
| PDF | `@libro/editor` 정적 HTML 렌더(`renderStaticHtml`) → 서버 인쇄 HTML(토글 펼침·이미지 data URL·볼 수 있는 제목만) + 토큰·`doc.css` 인쇄 규칙 + Pretendard 내장 → Playwright Chromium `page.pdf`(JS 끔·네트워크 차단, worker당 동시 2·120초). 머리글·바닥글은 CSS `@page` 여백 상자(본문과 같은 한글 글꼴, `counter(page)/counter(pages)`) |
- 모든 작업은 `jobs`(`io.import`·`io.export`) + `export_jobs`/`import_jobs` 진행률(`job.progress`), 끝나면 `job.completed`(data.job = 최신 DTO) + 알림 `job_done`(본인). 결과 파일·올린 원본은 스토리지에 24시간(cron `io-cleanup` 매시).
- 원본 업로드는 `files`와 따로 `POST /imports/uploads`(서명 PUT, uploadId는 올린 사람만) — 대상이 팀스페이스 루트·개인 공간일 수 있어 pageId가 없다. 이미 있는 첨부는 `fileId`(볼 수 있는 것)로도 받는다.
- 대상 위치 권한은 요청할 때와 worker가 실행할 때 두 번 본다(`edit` 이상). 사용자당 대기+실행 3개(`JOB_LIMIT` 429, 사용자별 advisory lock), 시간당 60회. 실패는 작업에 `error{code,message}`를 남기고 러너 자동 재시도 대신 `POST …/:id/retry`.
- 링크 치환 2단계: 모든 `.md`·폴더·Confluence 페이지에 페이지 ID를 먼저 정하고, 본문을 만들 때 상대 링크를 `/p/<id>`로 바꾼다. 상대 이미지·첨부는 올리고(같은 파일 한 번), 바깥 이미지는 링크로 남긴다.
- 기존 페이지에 넣기(`target.pageId` + `mode: append|replace`)는 `before_import` 버전 → collab `append_blocks`/`replace_content`(reason import).
- 내보내기는 시작할 때의 권한으로 페이지 목록을 정하고, 각 페이지를 읽기 직전에 다시 확인한다.
- **M5 보안 검토**:
  - H-1: 원본 HTML의 `data-*`는 `data-macro-name`·`data-syntaxhighlighter-params`(Confluence 매크로 판단)만 남기고 지운다(스키마 마커는 변환 단계만 붙인다). 결과의 image·file 노드는 이번 가져오기에서 올린 파일만 남기고, `insertPage`에도 세션 업로드 집합으로 fileFilter를 준다. collab `reason: import`도 trusted가 아니다(`allowFileIds` = 세션 업로드).
  - M-1: 정규식 대신 한 번 훑기(첫 줄 제목, docx 태그 속성 4KB). 변환(markdown-it·DOM 파싱·mammoth·스키마 변환)은 `worker_threads`(프로세스당 한 스레드, 작업을 하나씩)에서 돌린다. 파일 하나 60초, 작업 전체 30분(`IO_LIMITS.convertTimeoutMs`·`importTimeoutMs`)을 넘기면 스레드를 끝내고 `IO_TIMEOUT`. 훅은 참조별 결과 표로 넘긴다.
  - L-3: docx 점검은 필요한 XML 항목만 풀고(나머지는 선언 크기로 상한만 확인), 원본 버퍼는 mammoth에 한 번만 넘긴다.
  - M-2: PDF Chromium 샌드박스 `LIBRO_PDF_SANDBOX`(비우면 운영 true·개발 false — 개발 VM은 user namespace가 없어 끈다, 08 T15).
  - L-1~L-4: 첨부 원본으로 가져오기는 실행·재시도 때 파일 보기 권한을 다시 확인한다. 다운로드는 매번 루트 페이지 `page.export`를 다시 보고 5분짜리로 서명한다. zip 풀린 크기 상한은 200MB이고, PDF 이미지 상한은 더하기 전에 확인한다. 다시 시도도 감사 로그(`data.retry`)를 남긴다.
  - 확인: 대상 루트(팀스페이스 최상위 = 멤버, 개인 공간 = 나)는 `resolveTarget`이 막는다. 가져온 SVG·HTML 첨부는 `detected_mime`이 래스터가 아니면 raw가 attachment + `application/octet-stream`이다.

### 8.10 문서 검증 (VRF)
- `page_verifications(page_id, verifier_id, verified_at, expires_at, content_hash_at_verify, verified_blocks, modified_after, notified_14d_at, notified_due_at)`. 검증하면 최상위 블록별 내용 해시(`verified_blocks`, blockId → 해시)를 남기고 알림 기록을 지운다. 만료 기본 = 워크스페이스 `reviewMonths`.
- "검증 후 수정됨"(VRF-01): collab 저장 트랜잭션에서 (바뀌거나 지워진 검증 블록 + 새 블록) / max(검증 때, 지금) ≥ 30%면 `modified_after=true` + `verification.changed`. 제목만 바뀐 것은 세지 않는다.
- worker cron `review-reminders`(10분마다, 09:00 KST 이후에만 보냄, `notified_*`로 한 번만): 만료 14일 전 `review_due`, 만료일(KST) `review_expired`. 받는 사람: 검증자(활성 + 페이지를 볼 수 있음), 아니면 full 보유자, 없으면 팀스페이스 소유자. 만료된 검증은 `search_docs.verified=false`.

### 8.11 예약 작업 (worker cron)
| 작업 | 주기 |
|---|---|
| 휴지통 영구 삭제(워크스페이스 `trashDays`, 기본 30일 경과) | 매시 |
| 읽은 알림 정리(90일 경과) | 매시 |
| 고아 첨부 정리(7일) | 매일 03:00 |
| 검토 기한 알림 | 매일 09:00 KST |
| 이메일 알림 묶음 | 1분 |
| 내보내기 결과 만료 | 매시 |
| 이벤트 테이블 보관(48시간 초과 삭제) | 매시 |
| 버전 스냅샷 유휴·연속 판단 (`version-tick`, collab이 Redis에 남긴 편집 기록) | 60초 |

---

## 9. REST API

### 9.1 공통 규약
- 기본 경로 `{base}/api/v1`. JSON, 날짜는 ISO 8601 UTC
- 요청·응답 스키마는 `packages/shared`의 Zod. 서버는 요청을 파싱하고 응답도 개발 모드에서 검증한다.
- 오류: `{ error: { code: 'PAGE_NOT_FOUND', message, details? } }`. 권한 없음은 `NOT_FOUND`와 같은 응답
- 목록은 커서 페이지(`?cursor=&limit=`), 최대 200
- 멱등: 생성 요청은 `Idempotency-Key` 헤더(클라이언트 UUID) 지원 — 낙관적 생성 재시도용
- 이벤트를 만드는 쓰기 응답에는 `seq`를 넣어 클라이언트가 자기 이벤트를 중복 반영하지 않게 한다
- 모든 경로는 권한 분류(`@Perm('page.edit')` 등)를 가져야 하고, 분류 없는 경로가 있으면 테스트가 실패한다(PERM-06)

### 9.2 엔드포인트 목록
| 영역 | 메서드 · 경로 | 요구사항 |
|---|---|---|
| 인증 | `POST /auth/login` · `POST /auth/refresh` · `POST /auth/logout` · `GET /auth/oidc/start` · `GET /auth/oidc/callback` | AUTH-01~03 |
| 세션 | `GET /me/sessions` · `DELETE /me/sessions/:id` · `DELETE /me/sessions` | AUTH-03 |
| 나 | `GET /me` · `PATCH /me` · `PUT /me/avatar` · `GET/PATCH /me/preferences` (UI 설정 `users.preferences.ui`: rowOpenMode·theme·sidebarWidth·sidebarCollapsed·smallTextDefault·fullWidthDefault) | AUTH-04, UX-04 |
| 부트스트랩 | `GET /bootstrap` (나, 워크스페이스, 내 팀스페이스, 즐겨찾기, 안 읽은 알림 수, 이벤트 커서) | — |
| 사용자 | `GET /users?q=` (멘션·공유 자동완성) | LINK-01, PERM-04 |
| 팀스페이스 | `GET/POST /teamspaces` · `GET/PATCH/DELETE /teamspaces/:id` · `POST /teamspaces/:id/archive` · `…/unarchive` · `POST /teamspaces/:id/join` · `POST /teamspaces/:id/leave` | WS-02, 03 |
| 팀스페이스 멤버 | `GET/POST /teamspaces/:id/members` · `PATCH/DELETE /teamspaces/:id/members/:subjectId` | WS-03 |
| 그룹 | `GET/POST /groups` · `GET/PATCH/DELETE /groups/:id` · `POST/DELETE /groups/:id/members {userIds}` (조회는 멤버, 관리는 관리자) | WS-04 |
| 트리 | `GET /teamspaces/:id/tree?parentId=` · `GET /private/tree?parentId=` · `GET /shared-with-me` | PAGE-03 |
| 페이지 | `POST /pages` · `GET /pages/:id` · `PATCH /pages/:id` (아이콘·커버·잠금·전체 폭) · `DELETE /pages/:id` (휴지통) | PAGE-01~06 |
| 페이지 동작 | `POST /pages/:id/move` · `GET /pages/:id/move-preview` · `POST /pages/:id/duplicate` · `GET /pages/:id/breadcrumb` · `GET /pages/:id/info` | PAGE-04~06 |
| 즐겨찾기·최근 | `GET/PUT /me/favorites` · `GET /me/recent` · `POST /pages/:id/visit` · `GET /home` (`reviewsDue[].status: due_soon|expired`) | PAGE-07, VRF-03 |
| 사이드바 | `GET/PUT /me/sidebar` (팀스페이스 순서·숨김, 사용자별) | WS-03 |
| 블록 옮기기 | `POST /pages/:id/blocks/move-to {targetPageId, blockIds}` (원본·대상 `page.edit`, collab `append_blocks` → `remove_blocks`) | BLK-06 |
| 공동 편집 | `POST /collab/tickets` | COL-01 |
| 백링크 | `GET /pages/:id/backlinks` | LINK-04 |
| 멘션 대상 | `GET /mentions/suggest?q=&pageId=` (사람·페이지·날짜, 받는 사람 권한 경고 포함) | LINK-01, 02 |
| 공유 | `GET /pages/:id/access` (유효 부여와 출처) · `POST /pages/:id/grants` · `PATCH/DELETE /pages/:id/grants/:grantId` · `PUT /pages/:id/inherit {inherit}` · `GET /pages/:id/inherit-preview` | PERM-02~04 |
| 접근 요청 | `POST /access-requests {pageId, reason}` · `POST /access-requests/:id/approve {role}` · `…/deny` | PERM-05 |
| 댓글 | `GET/POST /pages/:id/comments` · `PATCH/DELETE /comments/:id` · `POST /comment-threads/:id/resolve` · `…/reopen` | CMT-01~03 |
| 팔로우 | `PUT/DELETE /pages/:id/follow` | NOTI-02 |
| 알림 | `GET /notifications?cursor=&limit=&unread=` · `GET /notifications/unread-count` · `POST /notifications/read {ids|all}` · `GET/PUT /me/notification-settings` | NOTI-01, 03 |
| 검색 | `GET /search/quick?q=` · `POST /search {q, filters, cursor}` (항목 `verification: VerificationDto|null`, 권한 재확인으로 빠진 결과가 있으면 `totalApprox: true`) | SRCH-01~03 |
| 버전 | `GET /pages/:id/versions` · `GET /versions/:id` · `GET /versions/:id/diff?against=` · `POST /versions/:id/restore` | VER-01~03 |
| 휴지통 | `GET /trash?q=&cursor=` · `GET /trash/:pageId` (배너 + 읽기 전용 본문) · `POST /trash/:pageId/restore` · `DELETE /trash/:pageId` | VER-04 |
| 링크 해석 | `POST /pages/resolve {ids}` → `visible`·`trashed`·`inaccessible` | LINK-01, VER-04 |
| 템플릿 | `GET /templates?scope=&teamspaceId=&locale=` · `GET /templates/:id` · `POST /templates {fromPageId, scope, teamspaceId?, name}` · `PATCH/DELETE /templates/:id` · `POST /templates/:id/apply {pageId | parentId | teamspaceId | private}` | TPL-01, 02 |
| DB | `POST /databases` (위치 또는 `inlineIn`) · `GET /databases/:id` · `POST /databases/:id/query {viewId, cursor, overrides?, groupKey?}` | DB-01, 05 |
| DB 속성 | `POST /databases/:id/properties` · `PATCH/DELETE /databases/:id/properties/:pid` · `GET …/properties/deleted` · `POST …/:pid/restore` · `GET …/:pid/convert-preview?type=` · `POST …/:pid/convert` (202 작업) | DB-02 |
| DB 보기 | `POST /databases/:id/views` (`duplicateOf`) · `PATCH/DELETE /databases/:id/views/:vid` · `PUT /databases/:id/views/order` · `POST …/views/:vid/move-row` (보드) | DB-03~05 |
| DB 행 | `GET /databases/:id/rows/:rowId` (행 하나 + 값 + 사람) · `POST /databases/:id/rows` · `PATCH /databases/:id/rows/:rowId/values` · `POST /databases/:id/rows/bulk` (삭제·일괄 변경) | DB-03, 06, 07 |
| DB 행 템플릿 | `GET/POST /databases/:id/row-templates` · `PATCH/DELETE …/:tid` | TPL-03 |
| DB CSV | `POST /databases/csv-uploads` (text/csv) · `POST /databases/import` · `POST /databases/:id/import` · `GET /databases/:id/export.csv?viewId=` | DB-08 |
| 파일 | `POST /files/uploads` · `POST /files/:id/complete` · `GET /files/:id/url` · `GET /files/:id/raw` (public, 서명) | FILE-01~03 |
| 아바타 | `PUT/DELETE /me/avatar` · `GET /users/:id/avatar` (public, 서명) | AUTH-04 |
| 가져오기 | `POST /imports/uploads {kind, name, size}` · `POST /imports {kind: markdown|docx|confluence, uploadId | fileId, target}` (202) · `GET /imports` · `GET /imports/:id` · `POST /imports/:id/retry` (CSV는 DB CSV 경로) | IO-01~03, IO-06 |
| 내보내기 | `POST /exports {kind: markdown|pdf, pageId, options{includeChildren, includeAttachments, paper, orientation, scale}}` (202, page.export) · `GET /exports` · `GET /exports/:id` · `POST /exports/:id/retry` · `GET /exports/:id/download` (만든 사람만, 결과 만료까지 서명 URL) (CSV는 `GET /databases/:id/export.csv`) | IO-04~06 |
| 검증 | `PUT /pages/:id/verification {expiresInMonths?, verifierId?}` · `DELETE /pages/:id/verification` · `GET /teamspaces/:id/verifications?status=&sort=` | VRF-01~03 |
| 페이지 활동 | `GET /pages/:id/activity?cursor=&limit=` (page.read) → `PageActivityResponse {items: [{id, action, actor, createdAt, data}], nextCursor}`. 원천 `audit_logs`(target = 그 페이지, 최신순). action = `PAGE_ACTIVITY_ACTIONS`(검증·해제, 잠금·해제, 이동(팀스페이스를 넘으면 `acrossTeamspaces`), 상속 변경, 공유 부여 추가·변경·삭제, 버전 복원, 휴지통·복원, 가져오기·내보내기, CSV 가져오기). `data`는 종류별로 정한 필드만(`PageActivityData`) — 감사 내부 값(검증자·부여·스냅샷 ID, requestId)은 빼고, 이동 전후 상위는 보는 사람이 볼 수 있을 때만 제목(아니면 `hidden`) | VRF-01 |
| 실시간 | `POST /rt/tickets` (재전송은 WS 연결의 `cursor`로 — §10.1·§10.4) | RT-03 |
| 관리 · 멤버 | `GET /admin/members?q=&role=&department=&status=&cursor=` (부서 목록 포함) · `PATCH /admin/members/:id {role?: admin|member, active?}` (역할은 소유자만, 자기 변경 409 `ADMIN_SELF_CHANGE`, 소유자 409 `WORKSPACE_LAST_OWNER`, 비활성화 = 모든 세션 폐기) · `POST /admin/members/:id/transfer-private {toUserId}` (비활성만, 409 `MEMBER_NOT_DEACTIVATED`) · `POST /admin/ownership-transfer {toUserId}` (소유자만) | ADM-01 |
| 관리 · 팀스페이스 | `GET /admin/teamspaces?q=&archived=&cursor=` (비공개 포함 이름·소유자·멤버 수) · `PATCH /admin/teamspaces/:id {archived?, ownerUserId?}` · `DELETE /admin/teamspaces/:id` · `POST /admin/teamspaces/:id/join-as-admin` (D-ADM01 감사) | ADM-02 |
| 관리 · 설정 | `GET/PATCH /admin/workspace {name?, settings?}` · `PUT/DELETE /admin/workspace/logo` (이미지 바이트 5MB → 256px webp) · `GET /workspaces/:id/logo` (public, 서명) | ADM-03 |
| 관리 · 감사 | `GET /admin/audit-logs?from=&to=&actorId=&action=&cursor=` (`action`이 `.`로 끝나면 접두사) · `GET /admin/audit-logs/export` (CSV, UTF-8 BOM, 수식 주입 방지, 최대 5만 행). 수정·삭제 경로 없음 | ADM-04 |
| 인증 설정 | `GET /auth/config` (public: `devLogin`, `oidc`, `workspace {name, logoUrl}` — 로그인 화면용) | AUTH-01·02 |
| 헬스 | `GET /healthz` · `GET /readyz` (권한 분류: public) | — |
| 지표 | `GET /metrics` (전역 접두사 `api/v1` 밖, 역할마다 자기 포트 바로 아래, `Bearer LIBRO_METRICS_TOKEN` — 09 §4.2) | — |

### 9.3 Bootstrap 응답 (요약)
```json
{
  "me": { "id": "…", "name": "김세아", "locale": "ko", "timezone": "Asia/Seoul", "role": "member" },
  "workspace": { "id": "…", "name": "세아상역", "settings": { "maxFileMb": 100, "trashDays": 30 } },
  "teamspaces": [{ "id": "…", "name": "생산관리", "icon": "🏭", "visibility": "open", "myRole": "member", "sortKey": "a0", "archived": false, "hidden": false }],
  "favorites": [{ "pageId": "…", "title": "주간 회의록", "icon": "📝" }],
  "unreadNotifications": 3,
  "eventCursor": 18233
}
```

---

## 10. 실시간 이벤트 프로토콜 (Gateway)

### 10.1 연결 흐름
1. `POST /rt/tickets` → 60초 1회용 티켓
2. `WSS {base}/rt?ticket=…&cursor=<seq>` → 티켓 검증 → 커서 이후 이벤트 재전송(1만 건·48시간 초과면 `resync_required`) → 실시간 수신
3. 30초 heartbeat: 서버가 앱 프레임 `{t:'ping'}`을 보내고 클라이언트는 `{t:'pong'}`(아무 프레임이나 응답으로 본다), 2회 놓치면 4002로 끊음. 세션 폐기는 4001

### 10.2 프레임
```json
// 서버 → 클라이언트 (영속 이벤트)
{ "t": "ev", "seq": 18234, "type": "page.moved", "ws": "…", "at": "2026-12-10T05:01:02Z", "data": { … } }
// 서버 → 클라이언트 (휘발성)
{ "t": "eph", "type": "db.cell_focus", "data": { "dbId": "…", "rowId": "…", "propertyId": "…", "userId": "…" } }
// 클라이언트 → 서버
{ "t": "sub", "pages": ["…"] }          // 열린 페이지(댓글·DB 이벤트 세부 수신용)
{ "t": "eph", "type": "db.cell_focus", "data": { … } }
{ "t": "ack", "seq": 18234 }
```

### 10.3 이벤트 카탈로그
| 이벤트 | 받는 사람 | data |
|---|---|---|
| `page.created` | 부모를 볼 수 있는 사람 | `{page: TreeItemEvent}` (TreeItem에서 받는 사람마다 다른 `hasChildren`을 뺀 것) |
| `page.updated` | 페이지를 볼 수 있는 사람 | `{pageId, changes: {title?, icon?, cover?, locked?, fullWidth?, smallText?, font?}}` |
| `page.moved` | 옮겨진 페이지를 (이동 후) 볼 수 있는 사람 | `{pageId, from, to, sortKey, page: TreeItemEvent, descendantCount}` (from·to = `{parentId, teamspaceId, ownerUserId}`) |
| `page.removed_from_tree` | 이동 후 못 보게 된 사람 중 이전 위치에서는 보이던 사람 (Gateway가 이전 위치 역할로 판단) | `{pageId, fromParentId, teamspaceId}` (제목·아이콘·새 위치 없음. 서버 전용 `_from`은 보내기 전에 지운다) |
| `page.trashed` · `page.restored` · `page.purged` | 볼 수 있던 사람 (trashed는 Gateway가 휴지통과 무관한 역할로 판단, purged는 지우기 전 full 보유자 — 서버 전용 `_userIds`) | trashed `{rootId, parentId, teamspaceId}` (하위 ID는 싣지 않는다) · restored `{pageIds, page}` · purged `{pageIds}` |
| `page.access_changed` | 영향받는 사람(본인 기준 다시 조회 유도) | `{pageIds}` |
| `page.content_saved` | 페이지 구독자 | `{pageId, docVersion, updatedBy}` (본문 없음) |
| `comment.created` · `comment.updated` · `comment.deleted` · `thread.resolved` · `thread.reopened` | 페이지 구독자 | comment.* `{pageId, threadId, comment: CommentDto, thread?}`(created는 새 스레드면 thread 포함) · thread.* `{pageId, thread: ThreadDto}` |
| `notification.created` · `notification.read` | 본인 (활성 사용자만) | `{notification: NotificationDto}`(묶이면 같은 id로 다시) / `{ids, all?, unreadCount?}` |
| `teamspace.created` · `teamspace.updated` · `teamspace.member_changed` | 볼 수 있는 사람 + 영향받은 사람(빠진 사람 포함) | `{teamspaceId, teamspace: TeamspaceSummary, userIds?, deleted?}` |
| `db.schema_changed` | DB 구독자 (DB 페이지를 `sub`) | `{dbId, properties?, views?, deletedPropertyIds?, deletedViewIds?, viewOrder?, reload?}` |
| `db.row_created` · `db.row_updated` · `db.rows_deleted` | DB 구독자 | created `{dbId, rows}` · updated `{dbId, rowIds, changes, updatedAt, updatedBy, order?}` · deleted `{dbId, rowIds}` |
| `job.progress` · `job.completed` | 본인 | `{jobId, kind, progress, result?}` |
| `verification.changed` | 페이지를 볼 수 있는 사람 | `{pageId, verification: VerificationDto | null}` (검증·해제·검증 후 수정됨) |
| `session.revoked` | 본인 | `{sessionId?}` → 그 세션이면 클라이언트 로그아웃 |

- 휘발성 `db.cell_focus`: 클라이언트 값은 `dbId`·`rowId`·`propertyId`만 받고, `userId`·`name`은 Gateway가 연결 사용자 값으로 덮어쓴다.
- 큰 CSV 가져오기(worker `db.import_csv`)도 `job.progress`(5% 단위)·`job.completed`(`progress: 100`)를 낸다.
- 복제(PAGE-05)는 사본 ID를 미리 정해 호스트 본문의 인라인 DB 블록 `databaseView {databaseId, viewId}`를 사본 DB·보기로 바꾼다(Y.Doc → content_json).
- **권한 필터**: Gateway는 이벤트의 `pageId`(들)로 연결마다 `can(view)`를 확인한다(권한 캐시 사용). 페이지 구독자 이벤트는 `sub`한 연결에만 보낸다. 본인 전용·팀스페이스 이벤트도 비활성 사용자에게는 보내지 않는다. 휘발성 `db.cell_focus`는 보내는 사람도 그 DB를 볼 수 있어야 중계한다.

- 재전송(QA B12): 한 번의 재전송 동안 페이지별·사용자별 판정을 캐시한다(같은 시점의 현재 권한이라 결과가 같다). 1만 건 0.7초(통합 테스트, 페이지 20개 반복).
- 재전송 배치 판정(QA2 B12): DB에서 읽은 묶음(`replayPage`건)의 페이지 ID를 모아 `PermissionService.pageRoles`로 한 번에 판정한다 — `perm:role` 에포크 캐시를 MGET, 없는 것만 페이지·DB 페이지·팀스페이스·경로 부여를 묶음 쿼리 4번으로 읽어 같은 정책(`decide`)으로 판정하고 캐시에 쓴다(실시간 경로의 2초 페이지 사실 캐시에도 넣는다). 서로 다른 페이지 1,000건: 3.8~4.2초 → 0.15~0.26초(통합 테스트, Redis 역할 캐시 없는 상태).
- 재전송하는 댓글 이벤트 본문은 지금 상태로 바꿔 보낸다(M2 보안).

### 10.4 발행 파이프라인
세아위브와 같다: API 트랜잭션 안에서 `events` 행 INSERT(워크스페이스 `seq` 증가) → 커밋 → Redis `PUBLISH libro:ev:{ws}` → Gateway가 받아 필터·전달. Redis로 받지 못한 이벤트는 **Gateway가** `events` 테이블에서 메워 보낸다(5초 주기 확인). 받는 사람 권한으로 거르므로 클라이언트가 받는 `seq`는 건너뛰는 것이 정상이고, 클라이언트는 공백을 구멍으로 보지 않는다. 클라이언트가 전체를 다시 불러오는 것은 `resync_required`를 받을 때뿐이다.

> 📝 **보정 (2026-12-10, QA 2차 N1)**: 처음에는 "클라이언트가 `seq` 공백을 보고 `GET /events?after=`로 메운다"고 적었다. 그런데 권한 필터 때문에 공백이 정상적으로 생겨 클라이언트가 알림 이벤트를 버리는 버그가 났다. 구멍 메우기는 Gateway가 하고, 클라이언트용 `GET /events?after=` 경로는 두지 않는다(2026-12-10 점검: 구현에 없음 — 재전송은 WS `cursor` 하나로 충분).

---

## 11. 배포 / 운영

### 11.1 개발 환경 포트 (Teamwork와 겹치지 않게)
| 구성 요소 | 포트 | 비고 |
|---|---|---|
| web (Vite 개발 서버) | **5273** | 로컬 개발용 |
| 프록시 화면 (빌드된 웹 + API·WS 프록시, base path) | **5280** | 사용자가 `https://<cloudfront>/code/ports/5280/`로 본다 |
| api | **4200** | |
| gateway (이벤트 WS) | **4201** | |
| worker (헬스) | **4202** | |
| collab (Yjs WS) | **4203** | |
| collab 내부 명령 | **4213** | 127.0.0.1 전용 (`LIBRO_COLLAB_INTERNAL_PORT`) |
| postgres | **5433** | |
| redis | **6380** | |
| SeaweedFS S3 / Filer 화면 | **8433** / 8889 | |
| Mailpit SMTP / 화면 | **1026** / **8026** | |
| Mock OIDC | **9180** | |
| QA 스택 | 4300~4303(collab 내부 4313), 웹 5290, postgres 5434, redis 6381 | QA 전용 (`tests/e2e/stack/env.sh`) |
| 부하·장애 테스트용 별도 인스턴스 | api 4400 · gateway 4401 · worker 4402 · collab 4403/4404(내부 4413/4414), postgres 5435(`sae-a-libro-load-pg`), redis 6382(`sae-a-libro-load-redis`) | 사용자 화면·QA와 분리 (`tests/load/instance.sh`) |

docker compose 프로젝트 이름 `sae-a-libro`, 컨테이너 `sae-a-libro-*`. 포트는 `.env.example`에 적는다.

### 11.2 base path
- `LIBRO_BASE_PATH`(예: `/code/ports/5280/`, 기본 `/`). Vite `base`, React Router `basename`, API 클라이언트·WS URL·서비스 워커·자산 경로가 모두 이 값에서 나온다.
- 프록시 화면 서버는 base path 접두사를 붙인 요청과 뗀 요청을 모두 받는다(앞단 프록시가 접두사를 떼는지 여부와 무관하게 동작). 기반 단계에서 확인했고 E2E `basepath.spec.ts`가 지킨다.
- **요청의 base는 한 곳(`resolveBasePrefix`, api `onRequest`)에서 정한다**(QA B4): 경로에 붙어 온 접두사 → 없으면 `X-Forwarded-Prefix`(`LIBRO_TRUST_PROXY`가 설정됐거나 원격 주소가 루프백일 때만, 값은 `LIBRO_BASE_PATH`·`LIBRO_PROXIED_BASE_PATH` 목록에 있는 것만) → 둘 다 없으면 `LIBRO_BASE_PATH`. 서명 URL(파일 raw·아바타·로고), 스토리지 PUT·302(`{base}s3/…`), Refresh 쿠키 Path, OIDC redirect가 모두 이 값을 쓴다.

### 11.3 운영 환경 (가정)
- 사내 클라우드/온프레미스, 컨테이너 4역할 × 2대 이상, Postgres 관리형(읽기 복제 1), Redis 관리형, S3 호환 스토리지
- Collab은 Redis 확장으로 인스턴스 간 동기화하므로 sticky 세션이 필요 없다(같은 문서를 같은 인스턴스로 보내면 Redis 트래픽이 줄어 문서 ID 해시 라우팅을 권장).

### 11.4 관측성
- 구조화 로그(JSON, 요청 ID, 사용자 ID, 페이지 ID — 본문·토큰·티켓은 남기지 않음)
- 지표: API 지연, Gateway 연결 수·전달 지연·재전송, Collab 열린 문서 수·문서 크기·저장 지연·저장 충돌·거부된 업데이트, 작업 큐 길이·실패·dead, 검색 지연, DB 풀, Redis 오류, 프로세스(메모리·이벤트 루프) — 역할마다 포트 바로 아래 `/metrics`(Prometheus 텍스트, `Bearer LIBRO_METRICS_TOKEN`, 비면 404), 라벨은 라우트 템플릿·묶은 값만(ID 금지). 이름·알림 규칙은 09 §4.2·§4.3, `infra/monitoring/alerts.yml`
- 헬스: `/healthz`(살아 있음), `/readyz`(DB·Redis 연결)

---

## 12. 성능 목표 대응 (02 §4)

| 목표 | 대응 |
|---|---|
| 페이지 열기 p95 800ms | REST 한 번에 `content_json` 포함, 편집기 코드 분할, 재방문은 IndexedDB |
| 공동 편집 p95 300ms | Hocuspocus 직접 중계, 같은 문서 같은 인스턴스 라우팅, Redis는 인스턴스 간에만 |
| 30명 동시 편집 | Yjs 업데이트 배치(Hocuspocus 기본 디바운스), awareness 100ms 스로틀 |
| 검색 p95 1초 | `pg_bigm` GIN, 권한 필터 배열 연산, 결과 20개 제한 |
| DB 5,000행 | 타입별 값 컬럼 인덱스, 100행 커서, 가상 스크롤 |
| 트리 | 자식 지연 로딩, `hasChildren` 계산은 `EXISTS` + 권한 필터 |
| 이벤트 fan-out (연결 1,000) | 받는 사람마다 `pageRole`(Redis 5분 캐시). 캐시가 비었을 때 사용자와 무관한 페이지 사실(페이지·팀스페이스·경로 부여)은 같은 에포크 안에서 2초, 사용자 활성은 30초 프로세스 안에서 공유 — 판정 규칙(`decide`)은 그대로 (09 §11.1 P2) |
| 공동 편집 저장 | 2초 디바운스, 계속 편집해도 최대 2초 (COL-05 손실 2초, 09 §11.1 P3) |

---

## 13. 테스트 전략

| 종류 | 도구 | 대상 |
|---|---|---|
| 단위 | Vitest | `can()` 규칙, 파생 추출, 스키마 정화, DB 쿼리 컴파일러, fractional index, 변환기 |
| 통합 | Vitest + Testcontainers(Postgres·Redis) | REST 경로, 권한 매트릭스 전 조합(03 §19), 이동·상속 갱신, 이벤트 발행·재전송 |
| 공동 편집 | Vitest + Hocuspocus provider(Node) 다중 클라이언트 | 수렴, 읽기 전용 거부, 권한 재평가(5초), 저장·재시작 복구, 문서 크기 제한 |
| E2E | Playwright(`timezoneId: 'Asia/Seoul'`, 에이전트마다 `--output` 분리) | 주요 흐름, 2개 브라우저 컨텍스트 동시 편집·커서, 한글 IME 시뮬레이션 |
| 권한 경로 | 자동 경로 수집 테스트 | 분류 없는 경로 실패, 권한 없는 사용자의 404 |
| 테넌트 정적 검사 | Vitest(`apps/server/test/static/tenant-scope.test.ts`) | 테넌트 테이블 쿼리에 `workspaceId` 조건이 없으면 실패(루트 `CLAUDE.md` 규칙 2, 03 WS-01) |
| 부하 | k6(이벤트 WS), Yjs 부하 클라이언트(Node) | NFR-02~04, 별도 인스턴스에서만 |
| 장애 | 스크립트 | collab 강제 종료, Redis 정지, DB 재시작 중 편집 유실 0 |

---

## 14. 아키텍처 결정 기록 (ADR 요약)

| ADR | 결정 | 버린 대안 · 이유 |
|---|---|---|
| ADR-01 | 공동 편집은 **Yjs CRDT + Hocuspocus** | OT(ShareDB): 블록 트리 변환 함수 직접 구현 비용·중앙 직렬화. Notion식 레코드 작업 로그: 같은 문단 동시 입력에서 덮어씀 |
| ADR-02 | 블록 저장은 **페이지당 Yjs 문서 1개 + 파생 테이블**, 블록은 `blockId`를 가진 노드 | 블록마다 DB 행: 페이지 로딩 행 수·순서 경합·CRDT와 이중 모델 |
| ADR-03 | 편집기는 **Tiptap(ProseMirror)** + 자체 블록 UI, MIT 패키지만 | BlockNote: 일부 패키지 GPL·상용. Lexical: Yjs 바인딩·생태계가 덜 성숙. 자체 편집기: 기간 초과 |
| ADR-04 | 권한은 **상속 경계 + `inherit_path` 배열 + `can()` 한 곳 + 404**, 상속 끊기는 현재 부여 복사 | 조회 시 재귀 CTE: 목록·검색 필터에서 비쌈. 유효 권한 전부 물질화: 변경 시 대량 쓰기 |
| ADR-05 | 검색은 **`search_docs` + `pg_bigm`**, `SearchProvider` 뒤 | 처음부터 OpenSearch: 운영 구성 요소 추가, 권한 필터 동기화 문제 |
| ADR-06 | **본문만 Yjs, 나머지는 REST 쓰기 + 이벤트 WS 받기** | 모든 것을 Yjs로: 서버 검증·권한·쿼리가 어려움 |
| ADR-07 | DB 셀은 **REST + 값 단위 LWW**, 타입별 값 컬럼 | 셀까지 CRDT: 필터·정렬 쿼리, 검증이 어려움. EAV 순수 JSON: 인덱스 불가 |
| ADR-08 | 인라인 댓글 위치는 **문서 밖 Yjs 상대 위치** | 문서 안 마크: 댓글 권한자가 문서를 쓸 수 없음, 해결 시 문서 변경 발생 |
| ADR-09 | 버전은 **편집 세션 단위 전체 스냅샷**, 복원은 현재 문서에 새 트랜잭션으로 반영 | 모든 업데이트 보관: 저장량 예측 불가. Y.Doc 교체: 열린 클라이언트 끊김 |
| ADR-10 | **본문 쓰기는 Collab 한 곳**, API는 내부 명령 | API가 DB 본문 직접 쓰기: 메모리 문서와 충돌·덮어쓰기 |
| ADR-11 | 순서는 **fractional index 문자열** | 정수 위치: 끼워 넣을 때 형제 전체 갱신 |
| ADR-12 | ID는 **UUIDv7**, 블록은 ULID | 순차 bigint: URL 추측 가능 |
| ADR-13 | **base path를 처음부터** 지원 | 세아위브에서 나중에 `build:proxied`를 따로 만든 비용 |
| ADR-14 | 데스크톱은 **Electron 셸이 호스팅 웹 로드** | 웹 번들 내장: 배포 두 번. Tauri: 세아위브 경험 재사용 불가 |
| ADR-15 | 공동 편집·이벤트 연결 인증은 **60초 1회용 티켓** | WS에 쿠키: 교차 출처·CSRF 고려 증가 |

---

## 15. 남은 결정 / 리스크

| 항목 | 내용 | 대응 |
|---|---|---|
| Yjs 문서 비대화 | 오래 편집된 문서의 삭제 기록 | GC, 10MB 상한, 버전 스냅샷과 분리 |
| 악성 클라이언트의 Yjs 업데이트 | CRDT는 서버가 업데이트를 거르기 어렵다 | 편집 권한자만 쓰기, 저장 시 스키마 정화, 정화 차이 로그·경보, 크기 제한 |
| `grantPages`가 큰 사용자 | 개인별 부여가 매우 많으면 배열 필터가 느림 | 1만 개 초과 시 경계 단위 대체 쿼리, 모니터링 |
| 이동 시 대량 하위 갱신 | 하위 1만 개 초과 | 거부 + 안내, 필요하면 worker 비동기 이동(Phase 2) |
| Hocuspocus Redis 확장 운영 | 인스턴스 장애 시 문서 상태 | DB가 진실, 클라이언트 재전송, 장애 테스트 |
| 한글 IME + Yjs | 원격 변경이 조합 중 위치에 들어올 때 | ProseMirror composition 처리 확인, E2E 시나리오 |
| docx·Confluence 변환 품질 | 서식 손실 | 변환 보고서로 손실 요소 안내, 샘플 문서로 회귀 테스트(08에 샘플 요청) |
| PDF 렌더 자원 | Chromium 메모리 | worker 동시 2개 제한, 큰 문서 타임아웃 |

---

## 16. 현재 상태 (2026-12-10)
- MVP 구현·검증 완료: 기반 → M1~M5 → 관리 → 데스크톱 → 안정화 구현, QA 1~7차, 03 인수 조건 269/276(남은 7줄은 이 환경에서 확인 불가). 요약은 00 §5.
- 코드 대조(2026-12-10 최종 점검): REST 경로 164개가 §9.2와 일치(마지막 추가 `GET /pages/:id/activity`), 이벤트 27종이 `packages/shared/src/events/catalog.ts`와 일치.
- 남은 결정·위험은 §15, 운영에서 정할 것은 08·09 §9.
