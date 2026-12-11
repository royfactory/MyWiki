# 세아리브로 (Sae-A Libro)

세아상역 **사내 전용** 문서·위키 도구. Notion 스타일(블록 편집기, 페이지 트리, 실시간 공동 편집, 기본 데이터베이스, 권한 상속)이고 웹과 데스크톱(Electron)을 지원한다. 작업 폴더 이름은 `MyWiki`다.

## 설계 문서 (진실의 원천)
코드를 쓰기 전에 관련 문서를 읽는다. 코드와 문서가 다르면 **문서가 기준**이고, 설계를 바꿔야 하면 `doc-sync` 스킬로 문서를 먼저 고친다.

| 문서 | 언제 읽나 |
|---|---|
| `document/02-mvp-scope.md` | 범위, 외부 연결 가정(§5) |
| `document/03-requirements.md` | **구현할 때 항상.** 요구사항 ID·인수 조건, 권한 매트릭스(§19), 유효 권한 규칙(§20), 실시간 규칙(§21) |
| `document/04-architecture.md` | 공동 편집(§6), 권한(§7), 처리 흐름(§8), API(§9), 이벤트(§10), 포트(§11), ADR(§14) |
| `document/05-erd.md` | 테이블, 인덱스, 쿼리(§4), Redis 키(§5), 시드(§6) |
| `document/06-design-system.md` | 토큰, 타이포그래피, 블록·DB 보기 규격, 제품 이름·식별자(§11) |
| `document/07-folder-structure.md` | 폴더, 의존성 방향, 이름 규칙 |
| `document/08-human-actions.md` | 사람이 결정·준비할 일과 잠정 기본값 |
| `document/09-operations.md` | 배포·환경변수·헬스·로그·백업·순차 재시작·장애 런북·베타 점검표·측정 결과 |

## 저장소 구조
```
apps/web        React SPA (웹·데스크톱 공용)
apps/server     NestJS --role=api|gateway|collab|worker
apps/desktop    Electron 셸
packages/shared Zod 계약, 권한 액션, 이벤트, 에러 코드, 잠정 기본값 (다른 패키지에 의존하지 않음)
packages/editor Tiptap 스키마·확장(웹·서버 공용), 파생 추출, 변환, 정적 렌더러
packages/db     Drizzle 스키마, SQL 마이그레이션, 시드
packages/providers  Storage/Mail/Auth/Directory/Search/Convert
packages/ui     디자인 시스템
packages/config tsconfig·eslint 공용
infra           docker compose (프로젝트 sae-a-libro)
tests           e2e(Playwright), load(k6·Yjs)
tools           docs-pdf, contrast
```

## 명령어
```bash
export PATH=~/.local/bin:$PATH   # pnpm (corepack)
cp .env.example .env             # 처음 한 번
pnpm install
pnpm infra:up                    # postgres 5433, redis 6380, S3 8433, mailpit 1026/8026, mock-oidc 9180
pnpm db:migrate && pnpm db:seed  # 시드 계정 admin@sae-a.test 등 / 비밀번호는 .env LIBRO_SEED_PASSWORD
pnpm dev                         # api 4200, gateway 4201, worker 4202, collab 4203, web 5273
pnpm proxied                     # 빌드 + 프록시 화면 5280 → https://<cloudfront>/code/ports/5280/
pnpm check                       # lint + format:check + typecheck + test
pnpm test:integration            # Docker 필요(Testcontainers)
pnpm docs:pdf                    # document/pdf/세아리브로-설계서.pdf
run.bat                          # Windows 로컬: 점검·자동 구성·인프라·DB·개발 서버 (scripts/windows/run.ps1, README.md)
```
- `pnpm infra:reset`, `pnpm db:seed --reset`은 로컬 데이터를 지운다 → **사용자에게 먼저 묻는다**
- 사용자가 보는 화면은 5280이다. 그 빌드 결과(`apps/web/dist-proxied/`)를 지우지 않는다

## 반드시 지킬 규칙
1. **권한은 서버 `can()` 한 곳에서, 모든 경로에서.** REST, 이벤트 WS, 공동 편집 연결, 검색, 백링크, 알림, 파일 URL, 내보내기. 권한이 없으면 **404**(03 PERM-06).
2. **모든 테넌트 쿼리에 `workspaceId`.** 리포지토리 함수의 필수 인자다. 정적 검사 `apps/server/test/static/tenant-scope.test.ts`가 `apps/server/src`의 SQL에서 조건이 빠진 테넌트 쿼리를 잡는다. 예외는 바로 위 `// tenant-scope: <사유>` 주석으로만.
3. **본문은 Yjs, 나머지는 REST.** 본문을 DB에 쓰는 곳은 collab 하나다. API가 본문을 바꿀 때는 collab 내부 명령을 쓴다(04 ADR-10).
4. **이벤트는 DB 커밋 후에 발행**하고 `events`에 기록한다.
5. **계약은 `packages/shared`에 먼저.** 타입을 손으로 중복 정의하지 않는다.
6. **편집기 스키마는 `packages/editor` 하나.** 웹과 서버가 같이 쓴다. 저장 시 서버가 스키마로 정화한다. `dangerouslySetInnerHTML` 금지.
7. **외부 의존성은 Provider로만.**
8. **UI는 시맨틱 토큰만**(hex·primitive 색 직접 사용 금지), **문자열은 i18n 키**(ko 기본, en).
9. **한글 IME**: 키 처리 전에 `event.isComposing` 확인.
10. **base path**: 모든 URL은 `LIBRO_BASE_PATH`에서 만든다. 절대 경로 `/api`를 하드코딩하지 않는다.
11. **사람 결정이 필요한 값**은 `packages/shared/src/defaults/provisional.ts` 한 곳에 잠정 기본값으로 두고 08에 기록한다.
12. Notion의 이름·로고·색·아이콘·일러스트·고유 문구를 쓰지 않는다. `/workshop/teamwork`(세아위브)는 읽기만 하고 그 포트·컨테이너(`sae-a-weave-*`)를 건드리지 않는다.
13. `pgrep -f` 대기 루프 금지. Playwright는 `--output`을 작업자마다 따로, `timezoneId: 'Asia/Seoul'`.

## 작업 방식
- 기능은 `implement-requirement` 스킬로 요구사항 ID 단위로 한다. 테스트 이름에 ID를 붙인다.
- 마일스톤: 계약 → backend·frontend 병렬 → security·design 검토 → 수정 → QA → 03 체크(QA 통과만 `[x]`) → doc-steward(점검·00·PDF)
- 커밋은 사용자가 요청할 때만. 푸시는 사용자가 VS Code 터미널에서 한다.
- 한국어로 쓰고, 보고는 짧게(숫자 결과, 남은 것, 사용자가 할 일).
