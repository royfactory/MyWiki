# ERD · 테이블 설계 (MVP) · 세아리브로

> 기준 문서: [03-requirements.md](./03-requirements.md), [04-architecture.md](./04-architecture.md)
> 작성일: 2026-12-10 · 상태: **구현 반영 (v1.0)**
> 이 장에서 알 수 있는 것: 테이블 43개의 컬럼·인덱스(§3), 트리·권한·검색·DB 보기 쿼리(§4), Redis 키(§5), 마이그레이션 0001~0010과 시드(§6). `packages/db/migrations`·`src/schema`와 대조를 마쳤다(2026-12-10 점검).
> DB: PostgreSQL 17 + `pg_bigm`, `citext`. ORM: Drizzle. 마이그레이션은 `packages/db/migrations`(07).

> 📝 **보정**(2026-12-10, M1 구현): `sessions` 다중 탭 유예 컬럼·`revoked_reason`, `jobs.dead_at`·`workspace_id`, `search_docs.block_ids`, `email_digests` 컬럼, 개인·파생 테이블의 `workspace_id`(테넌트 규칙), `pages.font`·`files.detected_mime`(0002), `text_content` 형식을 `@libro/editor` 추출 형식(`<글자>\u001F<blockId>\n`)으로 맞춤. 이유: 구현하며 정한 세부를 문서에 반영
---

## 1. 공통 규칙

| 규칙 | 내용 |
|---|---|
| ID | `uuid` (UUIDv7, 애플리케이션에서 생성). 블록 ID는 문서 안 ULID 문자열(테이블 PK 아님) |
| 테넌트 | 모든 테넌트 테이블에 `workspace_id uuid NOT NULL`. 리포지토리 함수가 필수 인자로 받는다(04 §5.4) |
| 시각 | `timestamptz`, UTC 저장. `created_at DEFAULT now()`, `updated_at`은 애플리케이션이 갱신 |
| 소프트 삭제 | 페이지 `deleted_at`, 댓글 `deleted_at`. 나머지는 실제 삭제 |
| 이름 | 테이블 복수형 snake_case, FK 컬럼 `<대상>_id` |
| 열거값 | `text` + `CHECK`(Postgres enum은 마이그레이션이 번거로워 쓰지 않는다). 값 목록은 `packages/shared`의 Zod enum과 같다 |
| 역할 순서 | `view < comment < edit < full`. 비교는 애플리케이션 상수 `ROLE_RANK`로 한다. SQL에서 최댓값이 필요하면 `role_rank(text) → int` 불변 함수 사용 |
| JSONB | 구조가 Zod로 정의된 것만 넣는다(`settings`, `config`, `content_json`, `value`) |

---

## 2. 전체 관계도

**그림 1. 조직 · 권한**
```mermaid
erDiagram
  workspaces ||--o{ workspace_members : has
  users ||--o{ workspace_members : joins
  workspaces ||--o{ teamspaces : has
  teamspaces ||--o{ teamspace_members : has
  workspaces ||--o{ groups : has
  groups ||--o{ group_members : has
  teamspaces ||--o{ pages : contains
  pages ||--o{ page_grants : "권한 부여"
  pages ||--o{ access_requests : "접근 요청"
```

**그림 2. 페이지 · 본문 · 파생**
```mermaid
erDiagram
  pages ||--o{ pages : "parent_id"
  pages ||--|| page_documents : "본문"
  pages ||--o{ page_versions : "버전"
  pages ||--o{ page_links : "백링크"
  pages ||--o{ page_mentions : "사람 멘션"
  pages ||--o{ page_attachments : "첨부"
  files ||--o{ page_attachments : ""
  pages ||--|| search_docs : "검색"
  pages ||--o| page_verifications : "검증"
```

**그림 3. 데이터베이스 · 협업 · 개인**
```mermaid
erDiagram
  pages ||--o{ db_properties : "kind=database"
  pages ||--o{ db_views : ""
  pages ||--o{ db_values : "kind=row"
  db_properties ||--o{ db_values : ""
  db_views ||--o{ db_view_row_orders : ""
  pages ||--o{ comment_threads : ""
  comment_threads ||--o{ comments : ""
  users ||--o{ notifications : ""
  users ||--o{ favorites : ""
```
- 그 밖에 `templates`, `events`, `jobs`, `audit_logs`, `import_jobs`, `export_jobs`는 `workspace_id`로만 묶인다.

### 2.1 도메인별 테이블 목록
| 도메인 | 테이블 | 대략적인 행 수 (1년, 사용자 5,000명) |
|---|---|---|
| 계정 | `users`, `auth_identities`, `sessions` | 수천~수만 |
| 조직 | `workspaces`, `workspace_members`, `teamspaces`, `teamspace_members`, `groups`, `group_members` | 수백~수만 |
| 페이지 | `pages`, `page_documents`, `page_versions`, `version_attachments`(버전이 참조하는 파일, §3.12) | 페이지 **30만**, 버전 약 300만 |
| 파생 | `page_links`, `page_mentions`, `page_attachments`, `page_headings`, `search_docs` | 수백만 |
| 권한 | `page_grants`, `access_requests` | 수만~수십만 |
| 협업 | `comment_threads`, `comments`, `page_followers` | 수백만 |
| DB | `db_properties`, `db_views`, `db_values`, `db_view_row_orders`, `db_row_templates` | 값 수천만(행 100만 × 속성 10~20) |
| 개인 | `favorites`, `page_visits`, `user_tree_state` | 수십만 |
| 알림 | `notifications`, `email_digests` | 수백만(90일 보관) |
| 기타 | `templates`, `page_verifications`, `files`, `import_jobs`, `export_jobs` | 수천~수십만 |
| 운영 | `workspace_event_counters`, `events`(48시간), `jobs`, `audit_logs`, `page_tombstones`(영구 삭제된 페이지 ID) | 이벤트 수십만 상시 |

---

## 3. 테이블 정의

### 3.1 계정 / 인증

#### `users`
| 컬럼 | 타입 | 제약 | 설명 |
|---|---|---|---|
| id | uuid | PK | |
| email | citext | NOT NULL, UNIQUE | |
| entra_oid | text | NULL, UNIQUE | Entra 사용자 객체 ID. 세아위브와 같은 사람을 맞추는 키(02 §1) |
| password_hash | text | NULL | 더미 계정 전용(Argon2id). SSO 계정은 NULL |
| name | text | NOT NULL, 1~80자 | 디렉터리 값 |
| name_en | text | NULL | 영문 이름(검색·en 화면) |
| department | text | NULL | 부서(디렉터리) |
| title | text | NULL | 직함 |
| avatar_key / avatar_version | text / int | | 32/72/192.webp |
| locale | text | CHECK (`ko`,`en`), NULL = 브라우저 | |
| timezone | text | NOT NULL DEFAULT `'Asia/Seoul'` | |
| preferences | jsonb | NOT NULL DEFAULT `'{}'` | `ui`(UI 설정 — `@libro/shared` `UserPreferences`: 테마, 행 열기 방식(DB-06), 사이드바, 작은 글씨·전체 폭 기본) · `notifications`(이메일) |
| deactivated_at | timestamptz | NULL | 계정 수준 비활성 |
| created_at / updated_at | timestamptz | | |

#### `auth_identities` (AUTH-02)
`id` PK · `user_id` FK · `provider` (`'entra'`, `'mock-oidc'`) · `subject` · `email` · UNIQUE `(provider, subject)`

#### `sessions` (AUTH-03)
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | JWT `sid` |
| user_id | uuid FK | |
| refresh_hash | text | 현재 Refresh 토큰 해시(SHA-256) |
| family_id | uuid | rotation 계열. 재사용 감지 시 계열 전체 만료 |
| device | text | User-Agent 요약 |
| ip | inet | 마지막 IP |
| prev_refresh_hash / rotated_at | text / timestamptz | 직전 토큰 해시와 교체 시각. 교체 후 30초 안의 직전 토큰은 재사용으로 보지 않는다(여러 탭 동시 갱신) |
| created_at / last_seen_at / expires_at / revoked_at | timestamptz | |
| revoked_reason | text | CHECK (`logout`,`logout_all`,`reuse_detected`,`admin`,`deactivated`) |
- 세션 행 하나 = 계열 하나(`family_id = id`). Refresh 토큰 = `{sessionId}.{무작위}`
- INDEX `(user_id) WHERE revoked_at IS NULL`, `(family_id)`

### 3.2 조직

#### `workspaces`
`id` · `name` · `slug` UNIQUE · `logo_key` · `settings jsonb`(`teamspaceCreation: 'all'|'admins'`, `maxFileMb`, `trashDays`, `reviewMonths`, `emailDefault`, `mailAllowedDomains[]`) · `created_at`

#### `workspace_members`
| 컬럼 | 타입 | 제약 |
|---|---|---|
| workspace_id | uuid | PK(1) |
| user_id | uuid | PK(2) |
| role | text | CHECK (`owner`,`admin`,`member`) |
| deactivated_at | timestamptz | NULL. ADM-01 |
| joined_at | timestamptz | |
- INDEX `(user_id)`

#### `teamspaces`
| 컬럼 | 타입 | 제약 | 설명 |
|---|---|---|---|
| id | uuid | PK | |
| workspace_id | uuid | FK | |
| name | text | NOT NULL, 1~50자 | UNIQUE `(workspace_id, lower(name)) WHERE deleted_at IS NULL` |
| icon / description | text | NULL | |
| visibility | text | CHECK (`open`,`closed`) | WS-02 |
| member_role | text | CHECK 역할, DEFAULT `edit` | 팀스페이스 멤버 기본 권한 |
| nonmember_role | text | CHECK (`none`,`view`,`comment`), DEFAULT `view` | 공개일 때만 의미 |
| archived_at / deleted_at | timestamptz | NULL | |
| created_by / created_at | | | |

#### `teamspace_members`
| 컬럼 | 타입 | 제약 |
|---|---|---|
| teamspace_id | uuid | FK |
| subject_type | text | CHECK (`user`,`group`) |
| subject_id | uuid | 사용자 또는 그룹 |
| role | text | CHECK (`owner`,`member`) |
| added_by / added_at | | |
- PK `(teamspace_id, subject_type, subject_id)`, INDEX `(subject_type, subject_id)`
- 사용자별 사이드바 순서·숨김은 `user_tree_state`(§3.9)에 둔다
- 그룹 소유자는 허용하지 않는다(`CHECK NOT (subject_type='group' AND role='owner')`). 마지막 사용자 소유자 삭제 금지는 애플리케이션 규칙

#### `groups` · `group_members` (WS-04)
- `groups(id, workspace_id, name, external_id NULL — Entra 그룹 ID, created_at)`, UNIQUE `(workspace_id, lower(name))`
- `group_members(group_id, user_id)` PK, INDEX `(user_id)`

### 3.3 페이지 트리

#### `pages`
| 컬럼 | 타입 | 제약 | 설명 |
|---|---|---|---|
| id | uuid | PK | |
| workspace_id | uuid | NOT NULL, FK | |
| teamspace_id | uuid | NULL, FK | NULL이면 개인 공간 |
| owner_user_id | uuid | NULL | 개인 공간 주인(teamspace_id IS NULL일 때 NOT NULL, CHECK) |
| parent_id | uuid | NULL, FK → pages | NULL = 최상위 |
| sort_key | text | NOT NULL, COLLATE "C" | fractional index (ADR-11) |
| kind | text | CHECK (`page`,`database`,`row`) | |
| database_id | uuid | NULL, FK → pages | kind=row일 때 NOT NULL (CHECK) |
| is_inline_db | bool | DEFAULT false | 인라인 DB는 트리에 숨김(DB-01) |
| title | text | NOT NULL DEFAULT `''` | 본문 문서 `title`에서 복사(04 §5.2) |
| icon | jsonb | NULL | `{type:'emoji', value}` / `{type:'file', fileId}` |
| cover | jsonb | NULL | `{type:'file', fileId, offsetY}` / `{type:'preset', id}` |
| full_width / small_text | bool | DEFAULT false | UX-07 |
| font | text | NOT NULL DEFAULT `default`, CHECK (`default`,`serif`,`mono`) | UX-07 글꼴 (0002) |
| locked_at / locked_by | timestamptz / uuid | NULL | PAGE-05 |
| inherit | bool | NOT NULL DEFAULT true | false = 상속 경계(PERM-03) |
| boundary_page_id | uuid | NULL | 가장 가까운 경계(자기 포함). NULL = 루트 |
| inherit_path | uuid[] | NOT NULL | 경계부터 자기까지(04 §7.1) |
| ancestor_ids | uuid[] | NOT NULL DEFAULT `'{}'` | 루트부터 부모까지 |
| depth | smallint | NOT NULL | `cardinality(ancestor_ids)` |
| template_source_id | uuid | NULL | 어떤 템플릿에서 만들었나 |
| created_by / updated_by | uuid | | `updated_by` = 마지막 편집자 |
| created_at / updated_at | timestamptz | | `updated_at` = 메타·본문 마지막 변경 |
| deleted_at / deleted_by | timestamptz / uuid | NULL | 휴지통 |
| trash_batch_id | uuid | NULL | 같이 삭제된 하위 묶음 (부분 INDEX, 0004) |
| trash_origin | jsonb | NULL | 복원용 `{parentId, teamspaceId, sortKey}` |

**인덱스**
| 인덱스 | 용도 |
|---|---|
| `(workspace_id, teamspace_id, parent_id, sort_key) WHERE deleted_at IS NULL AND kind <> 'row' AND NOT is_inline_db` | 트리 자식 조회(PAGE-03) |
| `(workspace_id, owner_user_id, parent_id, sort_key) WHERE teamspace_id IS NULL AND deleted_at IS NULL` | 개인 공간 트리 |
| GIN `(inherit_path)` | 권한 목록 필터(04 §7.3) |
| GIN `(ancestor_ids)` | 하위 조회(이동·삭제·복제·상속 재계산) |
| `(database_id, created_at) WHERE kind='row' AND deleted_at IS NULL` | DB 행 |
| `(workspace_id, deleted_at) WHERE deleted_at IS NOT NULL` | 휴지통, 정리 cron |
| `(boundary_page_id)` | 경계 변경 시 영향 페이지 |

**제약**: `CHECK (depth <= 50)`(트리 깊이 상한), `parent_id <> id`. 순환은 이동 API에서 `NOT (:newParent = ANY(ancestor_ids_of_target) …)`로 막는다.

#### `page_documents` (본문, ADR-02)
| 컬럼 | 타입 | 설명 |
|---|---|---|
| page_id | uuid PK, FK → pages ON DELETE CASCADE | |
| workspace_id | uuid | |
| ydoc_state | bytea | **진실의 원천.** `Y.encodeStateAsUpdate` (GC 후). 본문 XmlFragment `default`, 제목 Y.Text `title` |
| content_json | jsonb | 파생. ProseMirror JSON(정화 후). 첫 화면 렌더·변환·PDF |
| text_content | text | 파생. 글자가 있는 블록마다 `<글자>\u001F<blockId>\n` 한 줄 (`@libro/editor` extract) |
| doc_version | bigint | 저장마다 +1 (낙관적 잠금, 04 §6.3) |
| byte_size | int | COL-06 |
| content_hash | text | 버전 중복 판단·검증 후 수정 판단 |
| schema_version | int | `packages/editor` 스키마 버전(마이그레이션용) |
| updated_at / updated_by | | |
- `ALTER TABLE page_documents ALTER ydoc_state SET STORAGE EXTERNAL`(이미 압축된 바이너리라 TOAST 압축 생략)

#### `page_versions` (VER)
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| page_id | uuid FK | |
| workspace_id | uuid | |
| ydoc_state | bytea | 스냅샷 시점 전체 상태 |
| content_json | jsonb | 미리 보기·비교·복원 |
| title | text | |
| content_hash | text | 직전과 같으면 만들지 않음 |
| editors | uuid[] | 그 사이 편집자 |
| reason | text | CHECK (`idle`,`interval`,`before_restore`,`before_import`,`manual`) |
| created_at | timestamptz | |
- INDEX `(page_id, created_at DESC)`
- 저장량이 커지면 `ydoc_state`를 스토리지로 옮기는 것을 검토(Phase 2, §7)

### 3.4 파생 테이블 (저장 시 같은 트랜잭션, 04 §6.3)

| 테이블 | 컬럼 | 인덱스 | 용도 |
|---|---|---|---|
| `page_links` | `source_page_id, target_page_id, block_id, workspace_id` PK(앞 3개) | `(target_page_id)` | 백링크(LINK-04), 템플릿 링크 |
| `page_mentions` | `page_id, user_id, block_id, workspace_id, first_mentioned_at, mentioned_by` PK(`page_id, user_id, block_id`) | `(user_id, first_mentioned_at DESC)` | 홈 "나를 멘션한 페이지", 새 멘션 알림 판단 |
| `page_attachments` | `page_id, file_id` PK, `workspace_id` | `(file_id)` | 파일 권한(FILE-03), 고아 정리 |
| `page_headings` | `page_id, block_id, workspace_id, level, text, ord` | PK `(page_id, block_id)` | 목차, 검색 결과 위치 |

> 새 멘션 알림은 저장 전 `page_mentions`와 비교해 **새로 생긴 (user_id, block_id)** 만 보낸다(LINK-01 중복 방지).

### 3.5 검색

#### `search_docs` (SRCH, ADR-05)
| 컬럼 | 타입 | 설명 |
|---|---|---|
| page_id | uuid PK | |
| workspace_id / teamspace_id | uuid | 필터 |
| kind | text | `page`/`database`/`row` |
| title | text | |
| body_text | text | 구분자를 뺀 본문(최대 200KB, 넘으면 앞부분만) |
| block_offsets / block_ids | int[] / text[] | `body_text`에서 i번째 블록이 시작하는 위치와 그 blockId (같은 길이의 2개 배열) |
| comment_text | text | 열린 댓글 본문 합침 |
| db_text | text | 행의 텍스트 속성 값 |
| created_by / editor_ids uuid[] | | 작성자·편집자 필터 |
| verified | bool | "검증된 문서만" 필터 |
| updated_at | timestamptz | |
| inherit_path / boundary_page_id / owner_user_id | | `pages`에서 복사(권한 필터를 조인 없이) |
| deleted | bool | 휴지통 |

**인덱스**: GIN `(lower(title) gin_bigm_ops)`, `(lower(body_text) …)`, `(lower(comment_text) …)`, `(lower(db_text) …)`(0009), GIN `(inherit_path)`, `(workspace_id, updated_at DESC)`. `pages`에도 GIN `(lower(title) gin_bigm_ops) WHERE deleted_at IS NULL`(빠른 검색·멘션 제안)
> 📝 **보정**(2026-12-10, 안정화): 0001의 `title`·`body_text`·`comment_text` 색인을 `lower()` 식으로 바꾸고 `db_text`·`pages.title`을 더했다. 이유: 영문이 섞인 검색(ILIKE)·DB 텍스트 OR·빠른 검색이 30만 행을 순차 스캔했다(09 §11.1 P1).
- 권한·위치 컬럼은 `pages` 변경 트랜잭션에서 함께 갱신한다(이동·상속 끊기·휴지통).

### 3.6 권한

#### `page_grants` (PERM)
| 컬럼 | 타입 | 제약 |
|---|---|---|
| id | uuid | PK |
| workspace_id | uuid | |
| page_id | uuid | FK → pages ON DELETE CASCADE |
| subject_type | text | CHECK (`user`,`group`,`teamspace`,`workspace`) |
| subject_id | uuid | |
| role | text | CHECK (`view`,`comment`,`edit`,`full`) |
| copied_from_inherit | bool | 상속 끊기로 복사된 부여인지(출처 표시) |
| created_by / created_at | | |
- UNIQUE `(page_id, subject_type, subject_id)`
- INDEX `(workspace_id, subject_type, subject_id)` → `grantPages` 계산(§4.4)

#### `access_requests` (PERM-05)
`id` · `workspace_id` · `page_id` · `requester_id` · `reason` · `status` CHECK(`pending`,`approved`,`denied`) · `decided_by` · `decided_role` · `created_at` · `decided_at`
- UNIQUE `(page_id, requester_id) WHERE status='pending'`, 24시간 제한은 Redis(§5)

### 3.7 댓글 · 팔로우

#### `comment_threads`
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| workspace_id / page_id | uuid | |
| kind | text | CHECK (`inline`,`block`,`page`) |
| anchor | jsonb | `{blockId, start, end, quote}` — start/end는 Yjs RelativePosition base64 (ADR-08) |
| resolved_at / resolved_by | | |
| created_by / created_at / last_comment_at | | |
- INDEX `(page_id, resolved_at NULLS FIRST, created_at)`

#### `comments`
`id` · `thread_id` FK · `workspace_id` · `page_id` · `author_id` · `body jsonb`(댓글용 작은 스키마 `CommentDoc`, 정화 후) · `body_text`(평문, 멘션은 `@이름`) · `edited_at` · `deleted_at` · `created_at`
- 삭제는 소프트: `deleted_at` + 빈 본문으로 바꾸고 자리는 남긴다. 열린 스레드의 댓글 평문을 합쳐 `search_docs.comment_text`에 넣는다
- INDEX `(thread_id, created_at)`

#### `page_followers` (NOTI-02)
`page_id, user_id` PK · `workspace_id` · `reason` CHECK(`created`,`edited`,`commented`,`mentioned`,`manual`) · `muted` bool(자동 팔로우를 해제하면 true로 남겨 다시 자동 팔로우되지 않게)

### 3.8 데이터베이스 (DB, ADR-07)

#### `db_properties`
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| database_id | uuid FK → pages | |
| workspace_id | uuid | |
| name | text | UNIQUE `(database_id, lower(name)) WHERE deleted_at IS NULL` |
| type | text | CHECK (`title`,`text`,`number`,`select`,`multi_select`,`status`,`date`,`person`,`checkbox`,`url`,`created_time`,`created_by`,`updated_time`,`updated_by`) |
| config | jsonb | 숫자 형식, 선택 옵션 `[{id,name,color}]`, 상태 그룹 등 |
| sort_key | text | |
| deleted_at | timestamptz | 30일 복원(DB-02) |
| converting | bool | 타입 변환 작업 중 → 읽기 전용 (0005) |
- `title` 타입은 DB당 1개(부분 UNIQUE `(database_id) WHERE type='title'`). 값은 `pages.title`을 쓴다(DB-07).
- `created_*`/`updated_*` 타입은 `pages` 컬럼에서 읽고 `db_values`에 저장하지 않는다.

#### `db_values`
| 컬럼 | 타입 | 설명 |
|---|---|---|
| row_id | uuid | FK → pages(kind=row) ON DELETE CASCADE |
| property_id | uuid | FK → db_properties |
| database_id / workspace_id | uuid | |
| value | jsonb | 원본 값(Zod 타입별) |
| v_text | text | 텍스트·URL·선택(옵션 이름) — 정렬·필터 |
| v_num | numeric | 숫자 |
| v_date | timestamptz | 날짜 시작 |
| v_date_end | timestamptz | 날짜 끝 |
| v_bool | bool | 체크박스 |
| v_ids | uuid[] / text[] | 다중 선택 옵션 ID·사람 ID |
| updated_at / updated_by | | LWW 기준 |
- 선택·상태는 `value` = 옵션 ID, `v_ids` = [옵션 ID], `v_text` = 옵션 이름 (0005에서 기존 값의 `v_ids`를 채웠다)
- PK `(row_id, property_id)`
- INDEX `(property_id, v_text)`, `(property_id, v_num)`, `(property_id, v_date)`, GIN `(v_ids)`, `(database_id)`
- 필터 컴파일러는 속성 타입에 맞는 컬럼만 쓴다(04 §8.7).
- 0005: `pages_db_rows_sort_idx (database_id, sort_key, id) WHERE kind='row' AND deleted_at IS NULL`(기본 행 순서), `db_values_bool_idx (property_id, v_bool)`

#### `db_views`
`id` · `database_id` · `workspace_id` · `name` · `type` CHECK(`table`,`board`) · `config jsonb`(`filter`, `sorts[]`, `groupBy`, `visibleProps[]`, `propWidths`, `boardGroupProp`, `hiddenGroups`, `cardProps`) · `sort_key` · `created_at`

#### `db_view_row_orders` (보드·수동 순서)
`view_id, row_id` PK · `group_key text` · `sort_key text` · INDEX `(view_id, group_key, sort_key)`

#### `db_row_templates` (TPL-03)
`id` · `database_id` · `name` · `content_json` · `ydoc_state` · `default_values jsonb` · `is_default bool` · `sort_key`
- 부분 UNIQUE `(database_id) WHERE is_default`

### 3.9 개인 데이터
| 테이블 | 컬럼 | 비고 |
|---|---|---|
| `favorites` | `user_id, page_id` PK, `workspace_id`, `sort_key`, `created_at` | INDEX `(user_id, sort_key)` |
| `page_visits` | `user_id, page_id` PK, `workspace_id`, `visited_at`, `visit_count` | 사용자당 최근 200개 유지(방문 기록 시 넘는 것을 지운다). INDEX `(user_id, visited_at DESC)` |
| `user_tree_state` | `user_id, workspace_id` PK, `expanded jsonb`(pageId 배열), `teamspace_order text[]`, `hidden_teamspaces uuid[]`, `toggle_state jsonb` | PAGE-03, BLK-06 토글 접힘. 기기별 펼침은 localStorage, 서버 값은 기본값 |

### 3.10 알림
#### `notifications` (NOTI-01)
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| workspace_id / user_id | uuid | 받는 사람 |
| type | text | CHECK (`mention`,`comment_reply`,`comment_on_followed`,`shared`,`access_request`,`access_decided`,`review_due`,`review_expired`,`job_done`) |
| page_id | uuid NULL | |
| thread_id / comment_id | uuid NULL | |
| actor_ids | uuid[] | 묶인 행위자(최대 10명 표시) |
| group_key | text | `type:page_id` — 1시간 묶음 |
| data | jsonb | 요약(최대 200자) 등 |
| read_at / emailed_at | timestamptz NULL | |
| created_at / updated_at | | 묶일 때 `updated_at` 갱신 |
- INDEX `(user_id, read_at NULLS FIRST, updated_at DESC)`
- INDEX `(user_id, group_key, updated_at DESC)` (묶기 조회)
- 이메일 cron용 부분 INDEX `(updated_at) WHERE read_at IS NULL AND emailed_at IS NULL`
- 90일 지나고 읽은 알림은 cron 삭제 (부분 INDEX `(read_at) WHERE read_at IS NOT NULL`, 0004)
- `group_key = '<type>:<page_id>'`: 1시간 안 안 읽은 같은 키 알림에 행위자를 앞에 더한다(최대 100명, 화면은 10명). 묶이면 `emailed_at`을 비워 다시 이메일 대상이 된다
- 사용자 이메일 설정은 `users.preferences.notifications.email`(`off`|`mentions`|`all`)

#### `email_digests` (NOTI-03)
`id` · `workspace_id` · `user_id` · `notification_ids uuid[]`(한 통에 묶은 알림) · `sent_at` — INDEX `(user_id, sent_at DESC)`

### 3.11 템플릿 · 검증
#### `templates` (TPL-01, 02)
`id` · `workspace_id` · `scope` CHECK(`builtin`,`workspace`,`teamspace`,`user`) · `teamspace_id` NULL · `owner_user_id` NULL · `name` · `description` · `icon` · `locale` NULL(기본 템플릿의 ko/en) · `title` · `content_json` · `ydoc_state` · `source_page_id` NULL · `builtin_key` NULL(기본 템플릿 키, 0004) · `created_by` · `created_at` · `updated_at`
- INDEX `(workspace_id, scope, teamspace_id)`
- UNIQUE `(workspace_id, builtin_key, locale) WHERE scope='builtin'` — API 시작 때 코드 정의(`@libro/db` `BUILTIN_TEMPLATES`)와 맞춘다(0004)

#### `page_verifications` (VRF)
`page_id` PK · `workspace_id` · `verifier_id` · `verified_at` · `expires_at` · `content_hash_at_verify` · `verified_blocks` jsonb(blockId → 블록 해시, 검증 후 수정 30% 판단, 0004) · `modified_after` bool · `notified_14d_at` · `notified_due_at`
- INDEX `(workspace_id, expires_at)`

### 3.12 파일
#### `files` (FILE)
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| workspace_id | uuid | |
| page_id | uuid | 처음 올린 페이지(권한 기준은 `page_attachments`) |
| uploader_id | uuid | |
| storage_key | text | `ws/{ws}/files/{id}/{원본 이름 해시}` |
| name / mime / size | | `mime` = 올린 사람이 선언한 형식 |
| detected_mime | text NULL | worker가 내용으로 감지한 형식(0002). 선언이 이미지인데 다르면 `rejected` |
| width / height | int NULL | 이미지 |
| thumb_keys | jsonb | `{"400": key, "1200": key}` |
| status | text | CHECK (`pending`,`ready`,`rejected`) |
| orphaned_at | timestamptz NULL | 참조 0이 된 시각(7일 뒤 삭제) |
| created_at | | |
- 파일 권한: `page_attachments`(현재 문서) ∪ 버전 참조(`page_versions.content_json`에서 추출한 `version_attachments(version_id, file_id)` 보조 테이블) 중 **볼 수 있는 페이지가 하나라도** 있으면 허용

### 3.13 가져오기 · 내보내기
- `import_jobs(id, workspace_id, user_id, kind, file_id, target jsonb, status, progress, report jsonb, created_page_ids uuid[], error, created_at, finished_at)`
- `export_jobs(id, workspace_id, user_id, kind, page_id, options jsonb, status, progress, result_key, expires_at, error, created_at, finished_at)`
- `status` CHECK (`queued`,`running`,`done`,`failed`,`canceled`)
- 0006(M5): `import_jobs`에 `source_key`·`source_name`·`source_size`·`source_expires_at`(올린 원본, 24시간)·`error_code`·`attempts`, `export_jobs`에 `result_name`·`result_size`·`page_count`·`error_code`·`attempts`. `error`는 사용자에게 보일 메시지, `error_code`는 `IoErrorCode`(shared)
- INDEX `(workspace_id, user_id) WHERE status IN ('queued','running')` 두 테이블 모두(IO-06 동시 3개), `import_jobs (source_expires_at) WHERE source_key IS NOT NULL`(원본 정리)
- Redis `io:upload:<uploadId>`(올린 사람·키, 24시간), ZSET `io:uploads`(작업에 쓰이지 않은 원본 → cron이 지움)

### 3.14 실시간 · 작업 · 감사
| 테이블 | 컬럼 | 비고 |
|---|---|---|
| `workspace_event_counters` | `workspace_id` PK, `seq bigint` | `UPDATE … SET seq = seq + 1 RETURNING seq`. 세아위브에서 쓰기 경합 병목이었음 → 이벤트 수가 메신저보다 훨씬 적어 MVP는 그대로, 필요하면 `seq` 블록 할당(§7) |
| `events` | `workspace_id, seq` PK, `type`, `page_ids uuid[]`, `user_ids uuid[]`(본인 전용 이벤트), `data jsonb`, `created_at` | 48시간 보관. GIN `(page_ids)` 불필요(재전송은 seq 범위 조회 후 필터) |
| `jobs` | `id`, `workspace_id` NULL, `type`, `payload jsonb`, `run_at`, `attempts`, `locked_at`, `locked_by`, `last_error`, `dedupe_key` UNIQUE NULL, `dead_at` NULL(5회 실패해 포기), `created_at` | `SELECT … FOR UPDATE SKIP LOCKED`(잠근 지 5분 지나면 다시 가져간다), INDEX `(run_at) WHERE locked_at IS NULL AND dead_at IS NULL`. 성공하면 행을 지운다 |
| `page_tombstones` | `id` PK, `workspace_id`, `purged_at` | 영구 삭제된 페이지 ID(0003, 트리거). FK 없음 — 워크스페이스 삭제에도 남는다 |
| `audit_logs` | `id`, `workspace_id`, `actor_id`, `action`, `target_type`, `target_id`, `data jsonb`, `ip`, `created_at` | ADM-04. 수정·삭제 경로 없음. INDEX `(workspace_id, created_at DESC)`, `(workspace_id, actor_id, created_at DESC)`, `(workspace_id, action, created_at DESC)`(0007), `(workspace_id, target_id, created_at DESC, id DESC) WHERE target_type = 'page'`(0010, VRF-01 페이지 활동 기록). `action` 값 목록은 `@libro/shared` `AUDIT_ACTIONS` |

---

## 4. 주요 쿼리 패턴

### 4.1 페이지 생성 (PAGE-01)
```sql
BEGIN;
-- 1) 부모 잠금 + 권한은 애플리케이션 can()으로 사전 확인
SELECT id, teamspace_id, owner_user_id, ancestor_ids, inherit_path, boundary_page_id
  FROM pages WHERE id = :parentId AND workspace_id = :ws AND deleted_at IS NULL FOR SHARE;
-- 2) 마지막 형제 키
SELECT sort_key FROM pages
 WHERE workspace_id = :ws AND parent_id = :parentId AND deleted_at IS NULL
 ORDER BY sort_key DESC LIMIT 1;
-- 3) INSERT: ancestor_ids = parent.ancestor_ids || parent.id
--            inherit_path = parent.inherit_path || :newId, boundary_page_id = parent.boundary_page_id
INSERT INTO pages (...) VALUES (...);
INSERT INTO page_documents (page_id, workspace_id, ydoc_state, content_json, text_content, doc_version, …)
     VALUES (:newId, :ws, :emptyState, '{"type":"doc","content":[]}', '', 0, …);
INSERT INTO search_docs (...);
INSERT INTO page_followers (page_id, user_id, reason) VALUES (:newId, :me, 'created');
UPDATE workspace_event_counters SET seq = seq + 1 WHERE workspace_id = :ws RETURNING seq;
INSERT INTO events (workspace_id, seq, type, page_ids, data) VALUES (:ws, :seq, 'page.created', ARRAY[:newId], …);
COMMIT;  -- 이후 Redis PUBLISH
```

### 4.2 트리 자식 + 권한 필터 (PAGE-03, 04 §7.3)
```sql
SELECT p.id, p.title, p.icon, p.kind, p.sort_key, p.inherit,
       EXISTS (SELECT 1 FROM pages c
                WHERE c.parent_id = p.id AND c.deleted_at IS NULL AND c.kind <> 'row' AND NOT c.is_inline_db
                  AND <visible(c)>) AS has_children
  FROM pages p
 WHERE p.workspace_id = :ws AND p.teamspace_id = :ts AND p.parent_id IS NOT DISTINCT FROM :parentId
   AND p.deleted_at IS NULL AND p.kind <> 'row' AND NOT p.is_inline_db
   AND <visible(p)>
 ORDER BY p.sort_key
 LIMIT 201;
-- <visible(x)> = x.inherit_path && :grantPages
--             OR (x.boundary_page_id IS NULL AND x.teamspace_id = ANY(:memberTs || :openTs))
--             OR x.teamspace_id = ANY(:ownedTs)
```

### 4.3 `can()` 단일 페이지 역할 계산 (04 §7.2)
```sql
SELECT max(role_rank(g.role))
  FROM page_grants g
 WHERE g.page_id = ANY(:inheritPath)
   AND (g.subject_type, g.subject_id) IN ( ('user', :me), ('workspace', :ws), <groups>, <teamspaces> );
-- 경계가 루트면 teamspaces.member_role / nonmember_role 과 비교해 최댓값
```

### 4.4 `grantPages` 계산 (사용자별 캐시)
```sql
SELECT DISTINCT g.page_id
  FROM page_grants g
 WHERE g.workspace_id = :ws
   AND ( (g.subject_type='user' AND g.subject_id=:me)
      OR (g.subject_type='workspace' AND g.subject_id=:ws)
      OR (g.subject_type='group' AND g.subject_id = ANY(:myGroups))
      OR (g.subject_type='teamspace' AND g.subject_id = ANY(:myTeamspaces)) );
-- Redis perm:grants:{ws}:{epoch}:{user} (TTL 10분)
```
> `workspace` 대상 부여(전사 공개 페이지)는 모든 사용자 배열에 들어가므로 수가 많아질 수 있다. 워크스페이스 부여 페이지 목록은 별도 키 `perm:wsgrants:{ws}:{epoch}`로 공유 캐시한다.

### 4.5 이동 (PAGE-04)
```sql
BEGIN;
-- 대상과 하위 잠금
SELECT id FROM pages WHERE id = :pageId OR :pageId = ANY(ancestor_ids) FOR UPDATE;
-- 순환 검사: :newParent 가 :pageId 자신이거나 하위이면 거부
-- 자신 갱신
UPDATE pages SET parent_id = :newParent, sort_key = :key, teamspace_id = :ts, owner_user_id = :owner,
       ancestor_ids = :newAnc, depth = cardinality(:newAnc) WHERE id = :pageId;
-- 하위 갱신: 앞부분 치환
UPDATE pages SET ancestor_ids = :newAnc || ARRAY[:pageId] || ancestor_ids[(array_position(ancestor_ids, :pageId) + 1):],
       teamspace_id = :ts, owner_user_id = :owner, depth = …
 WHERE :pageId = ANY(ancestor_ids);
-- 상속 재계산: 자신과 하위의 boundary_page_id·inherit_path (애플리케이션에서 트리 순회로 계산 후 배치 UPDATE)
-- search_docs 동기화, 에포크 +1, events 'page.moved', audit_logs(팀스페이스가 바뀐 경우)
COMMIT;
```

### 4.6 검색 (SRCH-02)
```sql
-- 0009부터 대소문자 무시는 lower() 식 색인 (한글·영문 모두 색인을 탄다)
SELECT s.page_id, s.title, s.updated_at,
       bigm_similarity(lower(s.title), lower(:q)) * 3
     + CASE WHEN lower(s.body_text) LIKE likequery(lower(:q)) THEN 1 ELSE 0 END
     + CASE WHEN lower(s.db_text) LIKE likequery(lower(:q)) THEN 0.8 ELSE 0 END
     + CASE WHEN lower(s.comment_text) LIKE likequery(lower(:q)) THEN 0.5 ELSE 0 END AS score
  FROM search_docs s
 WHERE s.workspace_id = :ws AND NOT s.deleted
   AND (lower(s.title) LIKE likequery(lower(:q)) OR lower(s.body_text) LIKE likequery(lower(:q))
        OR lower(s.comment_text) LIKE likequery(lower(:q)) OR lower(s.db_text) LIKE likequery(lower(:q)))
   AND <visible(s)>
   AND (:teamspace IS NULL OR s.teamspace_id = :teamspace)
   AND (:verifiedOnly = false OR s.verified)
 ORDER BY score DESC, s.updated_at DESC
 LIMIT 21 OFFSET :offset;   -- 일치 구절은 애플리케이션에서 body_text로 계산
```
- 1글자 검색은 `title`만(bigm은 2글자부터 효율적).

### 4.7 DB 보기 조회 (DB-05)
```sql
-- 보기: 상태 = '진행 중' AND 담당자 ∋ 나, 정렬: 마감일 ASC
SELECT r.id, r.title, r.created_at, r.updated_at
  FROM pages r
  JOIN db_values f1 ON f1.row_id = r.id AND f1.property_id = :statusProp
  JOIN db_values f2 ON f2.row_id = r.id AND f2.property_id = :assigneeProp
  LEFT JOIN db_values s1 ON s1.row_id = r.id AND s1.property_id = :dueProp
 WHERE r.database_id = :db AND r.kind = 'row' AND r.deleted_at IS NULL
   AND f1.v_text = :status AND f2.v_ids @> ARRAY[:me]::uuid[]
   AND (s1.v_date, r.id) > (:cursorDate, :cursorId)   -- 커서
 ORDER BY s1.v_date ASC NULLS LAST, r.id
 LIMIT 101;
-- 이어서 화면에 보일 속성 값: SELECT * FROM db_values WHERE row_id = ANY(:rowIds) AND property_id = ANY(:visibleProps)
```

### 4.8 휴지통 이동 · 정리 (VER-04)
```sql
UPDATE pages SET deleted_at = now(), deleted_by = :me, trash_batch_id = :batch,
       trash_origin = CASE WHEN id = :pageId THEN jsonb_build_object('parentId', parent_id, …) END
 WHERE (id = :pageId OR :pageId = ANY(ancestor_ids)) AND deleted_at IS NULL;
UPDATE search_docs SET deleted = true WHERE page_id IN (…);
-- cron: 경과한 배치의 루트부터 하위를 DELETE (CASCADE로 page_documents, grants, versions, 파생 삭제), files.orphaned_at 갱신
```

### 4.9 이벤트 재전송 (RT-03)
```sql
SELECT seq, type, page_ids, user_ids, data FROM events
 WHERE workspace_id = :ws AND seq > :cursor ORDER BY seq LIMIT 1000;
-- Gateway가 연결 사용자 기준으로 page_ids 가시성·user_ids 포함 여부를 걸러 보낸다
```

---

## 5. Redis 키 구조

| 키 | 타입 | TTL | 용도 |
|---|---|---|---|
| `libro:ev:{ws}` | Pub/Sub 채널 | – | 이벤트 팬아웃(04 §10.4) |
| `libro:collab:perm` | Pub/Sub 채널 | – | 공동 편집 권한 재평가(04 §6.2) |
| `hocuspocus:*` | Pub/Sub | – | Hocuspocus Redis 확장(인스턴스 간 문서 동기화) |
| `perm:epoch:{ws}` | string(int) | – | 권한 에포크 |
| `perm:subj:{ws}:{epoch}:{user}` | string(JSON) | 10분 | 그룹·팀스페이스 소속 |
| `perm:grants:{ws}:{epoch}:{user}` | string(JSON 배열) | 10분 | `grantPages` |
| `perm:wsgrants:{ws}:{epoch}` | string | 10분 | 워크스페이스 대상 부여 페이지 |
| `perm:role:{ws}:{epoch}:{user}:{page}` | string | 5분 | 페이지 유효 역할 |
| `ticket:rt:{id}` · `ticket:collab:{id}` | string(JSON) | 60초 | 1회용 연결 티켓(GETDEL) |
| `collab:edit:{page}` | hash | 2시간 | `firstEditAt`, `lastEditAt`, `editors` (버전 스냅샷 판단) |
| `rl:login-email:{sha256}` · `rl:login-ip:{ip}` | string | 15분 | AUTH-01 |
| `rl:{route}:{user}` | string | 창 크기 | ADM-05 Rate limit |
| `rl:access-req:{user}:{page}` | string | 24시간 | PERM-05 |
| `csv:upload:{id}` · `csv:upload-job:{id}` | string(JSON) | 1시간 | DB-08 CSV 업로드. 1회용 — 쓰기 직전 DEL, 백그라운드로 넘기면 `-job` 키로 RENAME(worker가 끝난 뒤 지움) |
| `oidc:state:{state}` | string(JSON: nonce, PKCE verifier, redirectUri, returnTo) | 5분 | AUTH-02 OIDC 시작~콜백(GETDEL 1회용) |
| `collab:conns:{user}` | zset(멤버 `{인스턴스}:{socketId}:{문서}`, 점수 = 만료 ms) | 90초(30초마다 연장) | ADM-05 사용자당 공동 편집 연결 50 (인스턴스 합계) |
| `eph:dbcell:{db}` | hash | 5초 | DB 셀 프레즌스(선택, Gateway 메모리로 충분하면 생략) |

---

## 6. 마이그레이션 / 시드

- `0001_init`: 확장(`pg_bigm`, `citext`), 함수 `role_rank`, 전체 테이블, 인덱스, 감사 로그 UPDATE 금지 트리거
- `0002_m1_pages_font`: `pages.font`, `files.detected_mime`, 인덱스 `pages (workspace_id, updated_by, updated_at DESC)`(홈 "내가 최근 편집")
- `0003_page_tombstones`: `page_tombstones(id PK, workspace_id, purged_at)` + `pages` AFTER DELETE 트리거(영구 삭제·CASCADE 모두 기록). 클라이언트가 정한 페이지 ID는 `pages`(휴지통 포함)·`page_tombstones`에 있으면 409
- `0004_m3_wiki`: `page_verifications.verified_blocks`(VRF-01 검증 후 수정 판단), `templates.builtin_key` + UNIQUE `(workspace_id, builtin_key, locale) WHERE scope='builtin'`(기본 템플릿), 인덱스 `notifications (read_at) WHERE read_at IS NOT NULL`(90일 정리)·`pages (trash_batch_id)`(휴지통 정리)
- `0005_m4_database`: `db_properties.converting`(타입 변환 중 읽기 전용), 선택·상태 값의 옵션 ID를 `v_ids`에도 채움, 인덱스 `pages (database_id, sort_key, id) WHERE kind='row' AND deleted_at IS NULL`(기본 행 순서)·`db_values (property_id, v_bool)`
- `0006_m5_io`: `import_jobs`·`export_jobs` 컬럼과 인덱스(§3.13)
- `0007_admin`: 인덱스 `audit_logs (workspace_id, action, created_at DESC)`(감사 로그 종류 필터), `sessions (user_id, last_seen_at DESC)`(멤버 목록 마지막 접속). 비활성화는 `workspace_members.deactivated_at`(워크스페이스 단위)을 쓴다
- `0008_security`: `pages` BEFORE INSERT 트리거 `pages_no_tombstone_reuse` — `page_tombstones`에 있는 ID(영구 삭제된 페이지·행)는 다시 쓸 수 없다(23505). API(`insertPage`)도 pages∪page_tombstones를 먼저 확인해 409
- `0009_search_lower_bigm`: 검색 색인을 `lower(col) gin_bigm_ops`로(제목·본문·댓글·DB 텍스트) + `pages (lower(title)) WHERE deleted_at IS NULL`. 30만 페이지에서 14분, 그동안 쓰기 대기 → 운영은 점검 시간(08 T16, 09 §5.4)
- `0010_page_activity`: 인덱스 `audit_logs (workspace_id, target_id, created_at DESC, id DESC) WHERE target_type = 'page'`(페이지 활동 기록 `GET /pages/:id/activity`)
- 마이그레이션 러너: `libro_migrations` 표(이름·checksum), advisory lock, 이미 적용한 파일이 바뀌면 거부
- `packages/editor` 스키마 버전(`schema_version`)이 올라가면 문서 마이그레이션 스크립트(worker 작업)로 `ydoc_state`를 변환한다. 변환 전 버전 스냅샷을 남긴다.
- **시드(개발 전용)**
  - 워크스페이스 `세아상역`(slug `sae-a`)
  - 사용자 12명: `admin@sae-a.test`(소유자), `manager@sae-a.test`(관리자), 멤버 10명(부서: 경영지원·생산관리·영업·IT), 비밀번호는 `.env.example`의 `LIBRO_SEED_PASSWORD`
  - 그룹 4개(부서), 팀스페이스 4개(공개 3, 비공개 1 — "IT 보안")
  - 페이지 트리 예시(회의록·매뉴얼·온보딩), 상속 끊은 페이지 1개, DB 예시(업무 트래커: 상태·담당자·마감일) 1개, 기본 템플릿 5종
  - 대량 시드(성능 측정용, 별도 명령): 페이지 30만, DB 행 5,000 — **별도 DB 인스턴스(5435 `libro_load`, `tests/load/prep/bulk-seed.sql`)에서만**

---

## 7. 확인 필요 / 리스크

| 항목 | 내용 | 대응 |
|---|---|---|
| `page_versions` 용량 | 30만 페이지 × 평균 10버전 × 수십 KB ≈ 수십~100GB | 1년 측정 후 오래된 `ydoc_state`를 스토리지로 이전(Phase 2), `content_json`만 DB에 |
| `inherit_path` 갱신 비용 | 큰 하위 트리의 이동·상속 끊기 | 1만 개 상한(04 §5.3), 배치 UPDATE |
| `workspace_event_counters` 경합 | 세아위브에서 병목 확인됨 | 위키는 쓰기 빈도가 낮음(본문 편집은 이벤트를 매번 만들지 않음). 측정 후 필요하면 seq 블록 할당 |
| `db_values` 조인 수 | 필터·정렬 속성마다 조인 | 필터 5개·정렬 5개 상한, 행 10만 상한, 측정 |
| `search_docs` 본문 200KB 자르기 | 매우 긴 문서 뒷부분 검색 안 됨 | 문서 10MB 상한과 함께 안내, 필요하면 청크 테이블 |
