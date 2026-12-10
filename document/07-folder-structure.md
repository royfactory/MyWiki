# 폴더 구조 · 작업 도구 · 세아리브로

> 기준 문서: [04-architecture.md](./04-architecture.md) §4, [06-design-system.md](./06-design-system.md) §7, §11.2
> 작성일: 2026-12-10 · 상태: **확정 (v1.1)**
> 이 장에서 알 수 있는 것: 저장소 폴더와 패키지 의존성 방향, 이름 규칙, 개발 포트, CLAUDE.md·에이전트·스킬 배치. 2026-12-10 점검에서 실제 디렉터리와 대조했다.

---

## 1. 저장소 구조

```
/workshop/MyWiki
├── CLAUDE.md                 # 루트 규칙 (모든 작업자가 먼저 읽음)
├── package.json              # pnpm workspace 루트, 스크립트
├── pnpm-workspace.yaml       # apps/* packages/* tests/e2e tools/*
├── turbo.json · tsconfig.base.json · eslint.config.js · .prettierrc
├── .env.example              # 포트·개발용 값 (LIBRO_*)
├── apps/
│   ├── web/                  # React SPA (웹·데스크톱 공용 UI)
│   │   ├── src/app/          #   라우터, 셸(사이드바·상단 바·우측 패널)
│   │   ├── src/features/     #   pages, tree, teamspaces, comments, presence, notifications, search, sharing, database, templates, versions, trash, verification, files, io, home, admin, settings, auth, errors, placeholder (편집기 화면·공동 편집 연결은 pages, 블록 UI는 `packages/editor/react`; m3는 M3 화면 묶음 테스트)
│   │   ├── src/api/          #   REST 클라이언트 + TanStack Query 훅
│   │   ├── src/realtime/     #   이벤트 WebSocket 클라이언트
│   │   ├── src/lib/          #   basePath, i18n, platform(데스크톱 브리지)
│   │   ├── src/stores/       #   클라이언트 상태
│   │   ├── src/i18n/         #   ko.json, en.json
│   │   └── scripts/serve-proxied.mjs   # 빌드 결과 + API/WS·S3 프록시, 보안 헤더, 사전 압축 (포트 5280, base path)
│   ├── server/               # NestJS: --role=api|gateway|collab|worker
│   │   ├── src/roles/        #   역할별 시작 코드
│   │   ├── src/common/       #   infra(DB·Redis·로그), metrics(/metrics), permission(can), errors, rate-limit, auth
│   │   ├── src/modules/      #   도메인별 controller·service·repo
│   │   ├── src/realtime/     #   publisher, gateway
│   │   ├── src/collab/       #   Hocuspocus 서버, 저장·파생 추출, 내부 명령
│   │   ├── src/jobs/         #   jobs 러너, 핸들러, cron
│   │   ├── src/cli/          #   운영 명령(색인 재구축 등)
│   │   └── test/             #   integration, realtime, collab
│   └── desktop/              # Electron 셸
├── packages/
│   ├── shared/               # @libro/shared — Zod 계약, 역할·권한 액션, 이벤트, 에러 코드, 잠정 기본값
│   ├── editor/               # @libro/editor — Tiptap 확장, 스키마(웹·서버 공용), 추출기, 변환(HTML·Markdown), 정적 렌더러, doc.css
│   ├── db/                   # @libro/db — Drizzle 스키마, SQL 마이그레이션, 시드
│   ├── providers/            # @libro/providers — Storage, Mail, Auth, Directory, Search, Convert
│   ├── ui/                   # @libro/ui — 디자인 시스템 컴포넌트, 토큰, tailwind 프리셋
│   └── config/               # @libro/config — tsconfig·eslint 공용 설정
├── scripts/proxied-build.mjs  # pnpm proxied: base path로 웹 빌드
├── infra/                    # docker compose (프로젝트 sae-a-libro), postgres(+pg_bigm) 이미지, storage 설정, monitoring(알림 규칙 예시)
├── tests/
│   ├── e2e/                  # @libro/e2e — Playwright (timezoneId Asia/Seoul)
│   └── load/                 # k6 이벤트 WS, Yjs 부하 클라이언트, 장애 스크립트
├── tools/
│   ├── docs-pdf/             # 설계서 PDF
│   └── contrast/             # 토큰 대비 검사(CI)
├── document/                 # 설계서 00~09, pdf/
└── .claude/                  # agents, skills
```

## 2. 의존성 방향

```
apps/web ─┬─▶ @libro/ui ──▶ @libro/shared
          ├─▶ @libro/editor ─▶ @libro/shared
          └─▶ @libro/shared
apps/server ─▶ @libro/db, @libro/providers, @libro/editor, @libro/shared
apps/desktop ─▶ @libro/shared (브리지 타입만)
@libro/shared ─▶ (zod 외 의존 없음)
```
- `@libro/editor`는 React에 의존하지 않는 코어(`schema`, `extract`, `convert`, `render-static`)와 React 의존 부분(`react/` — 노드 뷰, 메뉴)을 나눈다. 서버는 코어만 import한다.
  > 📝 **보정**(2026-12-10, M5): 가져오기 변환(HTML·Markdown → 스키마 JSON)과 PDF 인쇄 HTML은 서버 worker 전용이라 `apps/server/src/modules/io/convert/`에 둔다(happy-dom·@tiptap/html·markdown-it 서버 의존). 스키마·정화·`renderStaticHtml`·`toMarkdown`은 그대로 `@libro/editor` 코어를 쓴다. 이유: 웹 담당 패키지(editor) 공개 API를 M5 서버 작업 중 바꾸지 않기 위해. 서버는 `@libro/ui`에 의존하지 않고 PDF용 `tokens.css`만 저장소 경로로 읽는다.
- 순환 의존 금지. `packages/*`는 `apps/*`를 import하지 않는다.

## 3. 이름 규칙
| 대상 | 규칙 | 예 |
|---|---|---|
| 패키지 | `@libro/<이름>` | `@libro/shared` |
| 환경변수 | `LIBRO_<영역>_<이름>` | `LIBRO_API_PORT`, `LIBRO_BASE_PATH` |
| 파일 | kebab-case, 컴포넌트는 PascalCase | `page-tree.service.ts`, `PageTree.tsx` |
| 테스트 | 소스 옆 `*.test.ts`, 이름은 요구사항 ID로 시작 | `it('PERM-03 상속 끊기 …')` |
| 마이그레이션 | `NNNN_<설명>.sql` | `0001_init.sql` |
| 권한 액션 | `<리소스>.<동작>` | `page.edit`, `teamspace.manage` |
| 이벤트 | `<리소스>.<과거분사>` | `page.moved` |
| 에러 코드 | `UPPER_SNAKE` | `PAGE_NOT_FOUND` |
| i18n 키 | `<기능>.<요소>` | `sidebar.newPage` |

## 4. 개발 포트 (04 §11.1과 같음)
| 이름 | 포트 | env |
|---|---|---|
| web(Vite) | 5273 | `LIBRO_WEB_PORT` |
| 프록시 화면 | **5280** | `LIBRO_PROXIED_PORT` |
| api / gateway / worker / collab | 4200 / 4201 / 4202 / 4203 | `LIBRO_API_PORT` … |
| collab 내부 명령 (127.0.0.1 전용) | 4213 | `LIBRO_COLLAB_INTERNAL_PORT` |
| postgres / redis | 5433 / 6380 | `LIBRO_PG_PORT`, `LIBRO_REDIS_PORT` |
| S3 / Filer UI | 8433 / 8889 | `LIBRO_S3_PORT` |
| Mailpit SMTP / UI | 1026 / 8026 | `LIBRO_SMTP_PORT` |
| Mock OIDC | 9180 | `LIBRO_OIDC_PORT` |
| QA 스택 (QA 에이전트) | 4300~4303 · 웹 5290 · pg 5434 · redis 6381 | QA 전용 |
| QA 스택 collab 내부 | 4313 | `tests/e2e/stack/env.sh` |
| 부하용 인스턴스 | api 4400 · gateway 4401 · worker 4402 · collab 4403(내부 4413) · collab2 4404(내부 4414) · pg 5435(`sae-a-libro-load-pg`, DB `libro_load`) · redis 6382(`sae-a-libro-load-redis`) | `tests/load/instance.sh` |

## 5. CLAUDE.md 배치
| 파일 | 내용 |
|---|---|
| `CLAUDE.md` | 제품 요약, 문서 지도, 명령어, 반드시 지킬 규칙, 작업 방식 |
| `apps/web/CLAUDE.md` | 화면 구조, 상태 관리, 편집기·공동 편집 클라이언트, base path, i18n |
| `apps/server/CLAUDE.md` | 역할, 모듈 구조, 권한·트랜잭션·이벤트 규칙, collab 규칙, 테스트 |
| `apps/desktop/CLAUDE.md` | Electron 보안, 브리지, 딥링크 |
| `packages/*/CLAUDE.md` | 패키지별 경계와 규칙 |
| `infra/CLAUDE.md` | compose, 포트, 데이터 지우는 명령 주의 |
| `tests/CLAUDE.md` | E2E·부하 규칙(출력 폴더 분리, 별도 인스턴스) |
| `document/CLAUDE.md` | 설계서 편집 규칙, PDF |

## 6. 서브에이전트 (`.claude/agents`)
| 에이전트 | 맡는 곳 | 비고 |
|---|---|---|
| backend-engineer | `apps/server`, `packages/{shared,db,providers}`, `packages/editor` 코어 | |
| frontend-engineer | `apps/web`, `packages/ui`, `packages/editor/react` | |
| desktop-engineer | `apps/desktop` | 세아위브 정의를 옮겨 고침 |
| qa-engineer | `tests/`, 각 앱의 테스트 | 제품 코드 수정 금지 |
| security-reviewer | 읽기 전용 | 권한·공유·파일·렌더링·가져오기 |
| design-reviewer | 읽기 전용 | 06 준수, 접근성 |
| doc-steward | `document/` | 점검·00·08·PDF |

## 7. 스킬 (`.claude/skills`)
| 스킬 | 언제 |
|---|---|
| `implement-requirement` | 요구사항 ID 단위 구현 |
| `add-api-endpoint` | REST 경로 추가 |
| `add-realtime-event` | 이벤트 WS 이벤트·공동 편집 내부 명령 추가 |
| `db-migration` | 테이블·인덱스 변경 |
| `ui-component` | 디자인 시스템 컴포넌트·편집기 블록 추가 |
| `dev-env` | 로컬 환경 띄우기·확인 |
| `doc-sync` · `doc-audit` · `doc-pdf` | 설계서 동기화·점검·PDF |
| `일지` | 날짜별 진척 표 |
