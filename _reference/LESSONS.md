# Teamwork(세아위브)에서 배운 것 — MyWiki에 그대로 가져올 것

세아위브(Slack 스타일 사내 메신저, `/workshop/teamwork`)를 2026-12-08~09에 설계부터 안정화까지 진행하며 굳어진 작업 방식이다. MyWiki에서도 별도 지시가 없으면 이대로 한다.

## 1. 사용자 선호 (확인된 것)

- 모든 대화와 문서는 **한국어**. 코드 식별자·경로·값은 백틱
- **설계서는 PDF 한 권으로 읽는다.** md를 직접 읽지 않는다 → `document/pdf/<제품>-설계서.pdf`를 단계마다 갱신(doc-steward)
- **사람이 개입해야 하는 일은 따로 모아 뒤로 미룬다** → `document/08-human-actions.md`. 결정을 기다리지 않고 **잠정 기본값**으로 진행하고, 기본값은 코드 한 곳(예: `common/defaults/provisional.ts`)에 모은다
- 진행 방식은 "너가 원하는 대로 진행해줘"가 기본. 큰 범위 변경·되돌리기 어려운 일만 묻는다
- 진행 보고는 짧게: 무엇을 했고, 숫자 결과(테스트 수·측정값), 남은 것, 사용자가 할 일
- `/일지` 스킬로 날짜별 진척 표를 자주 요청한다(이 폴더 `.claude/skills/일지`에 복사해 둠)

## 2. 커밋·푸시

- **커밋은 사용자가 요청할 때만.** 단계가 끝나 `pnpm check`가 통과한 상태로 단계 단위 커밋(`feat(<영역>): <요구사항 ID> …`)
- **푸시는 Claude 셸에서 안 된다**: git 자격 증명이 VS Code 소켓(`/tmp/vscode-git-*.sock`)이라 Claude 셸에서는 인증 실패. 커밋까지 하고, 사용자에게 **VS Code 터미널/소스 제어에서 `git push`** 를 부탁한다
- "변경 10000건"처럼 보이면 대개 VS Code 소스 제어가 같은 작업 공간의 다른 저장소나 빌드 산출물을 센 것. `git status`로 확인

## 3. 단계 순서 (Teamwork에서 쓴 순서)

1. `document/` 만들고 벤치마킹(01)
2. MVP 범위 확정(02) — 목적·사용자·플랫폼·기간·핵심 기능을 AskUserQuestion으로 정함, 외부 연결은 "가정하고 진행"(Provider 추상화 + 로컬 대체재)
3. 요구사항(03): 요구사항 ID + 인수 조건 체크박스 + 권한 매트릭스 + 비기능
4. 아키텍처(04): API 경로, 실시간 프로토콜·이벤트 카탈로그, 처리 흐름, Provider, ADR
5. ERD(05): 테이블·인덱스·주요 쿼리·캐시 키
6. 디자인 시스템(06): 브랜드(세아상역 CI, https://www.sae-a.com), 시맨틱 토큰, 컴포넌트, 로고 규정, 제품 이름
7. 폴더 구조(07) + 루트·폴더별 `CLAUDE.md` + 스킬 + 서브에이전트
8. 기반(모노레포·인프라·DB·시드·개발 서버) → 마일스톤(M1, M2 …)
9. 각 마일스톤: **계약(shared Zod) 먼저 → backend·frontend 병렬 → security·design 검토 → 수정 → QA → 03 체크 → doc-steward(점검·00 요약·PDF)**
10. 관리(ADM) → UX(반응형·i18n·접근성) → 안정화(부하·장애·운영 준비) → 베타 준비

## 4. 서브에이전트 운영

- 영역별: `backend-engineer`, `frontend-engineer`, (필요 시 `desktop-engineer`), `qa-engineer`, `security-reviewer`(읽기 전용), `design-reviewer`(읽기 전용), `doc-steward`
- 브리핑에 항상 넣을 것: 읽을 문서 절, 범위, **건드리지 말 것**(다른 에이전트 영역, 실행 중인 dev 서버, 사용자가 보는 화면), 확인 명령, "커밋 금지", "보고는 짧게"
- 파일이 겹치지 않으면 병렬. 계약 변경이 생기면 다른 쪽 에이전트에게 SendMessage로 전달
- 리뷰 결과는 심각도별로 나눠 같은 구현 에이전트에게 돌려보낸다(문맥 유지)
- 에이전트가 권한 시스템에 막힌 작업은 다른 에이전트에게 대신 시키지 말고 사용자에게 알린다
- 03 체크박스는 **QA가 통과를 확인한 인수 조건만** `[x]`

## 5. 하지 말 것 (실제로 사고 난 것)

- **`pgrep -f "<명령>"` 대기 루프 금지** — 루프 자신이 매칭돼 1.5시간 멈춘 적 있음. 백그라운드 실행 + 완료 알림이나 고정 timeout을 쓴다
- 사용자가 브라우저로 보는 빌드 산출물(Teamwork의 `apps/web/dist-proxied/`)을 "빌드 결과물"이라고 지우지 않는다. 사용자가 보던 화면이 깨졌음
- 여러 에이전트가 동시에 Playwright를 돌리면 공용 `test-results/`를 서로 지운다 → 각자 `--output=<다른 폴더>`
- 사용자가 보는 개발 서버를 함부로 재시작·재시드하지 않는다(필요하면 별도 포트·별도 DB 인스턴스)
- `infra:reset`처럼 로컬 데이터를 지우는 명령은 먼저 묻는다
- 부하·장애 테스트는 **별도 빌드 인스턴스**(다른 포트, 별도 DB·Redis)에서만
- 전체 E2E 회귀는 30분 넘게 걸린다 → 수정 직후에는 바뀐 부분만, 전체 회귀는 단계 끝에 한 번
- 브라우저 테스트로 사용자 시간대가 UTC로 바뀐 적 있음 → Playwright는 `timezoneId: 'Asia/Seoul'`

## 6. 워크숍 VM 환경

- 4코어 / 15GB, Linux arm64, 화면 없음(Electron은 xvfb + GTK 라이브러리를 /tmp에 풀어서 실행했음)
- pnpm은 corepack, `export PATH=~/.local/bin:$PATH`
- 사용자는 브라우저 프록시 `https://<cloudfront>/code/ports/<포트>/` 로 화면을 본다. Vite 개발 모드는 하위 경로에서 안 돌아서 Teamwork는 `build:proxied` + `serve-proxied`(포트 5180)를 따로 띄웠다 → MyWiki도 처음부터 base path를 지원하게 만든다
- Teamwork가 쓰는 포트(겹치지 않게): 1025 · 4000 · 4001 · 4002 · 5173 · 5180 · 5432 · 6379 · 8025 · 8333 · 8888 · 9080 (docker 컨테이너 `sae-a-weave-*`)
- MinIO 이미지는 받을 수 없어 S3 대체재로 SeaweedFS를 썼다. k6는 `grafana/k6` Docker 이미지로 실행 가능
- GitHub 원격은 사용자가 정한다(Teamwork는 `royfactory/Teamwork`)

## 7. 기술 선택에서 잘 된 것

- TypeScript 모노레포(pnpm + Turborepo), ESM, 계약 계층 `packages/shared`(Zod)를 양쪽에서 import
- 권한은 서버 `can()` 한 곳 + 없으면 404, 모든 테넌트 쿼리에 `workspaceId` 필수
- "쓰기는 REST, 받기는 WebSocket", 이벤트는 DB 커밋 후 발행 + `events` 테이블 기록, 재연결은 커서로 재전송
- 시맨틱 토큰만 사용, i18n 키(ko 기본, en 구조), 한글 IME `isComposing` 확인
- 설계서 PDF 도구 `tools/docs-pdf`(markdown-it + Mermaid + Playwright + Pretendard) — `_reference/teamwork/tools/docs-pdf`에 복사해 둠. 제목 문자열만 바꾸면 된다
- 모든 API 경로를 자동으로 훑는 권한 테스트(새 경로를 분류하지 않으면 실패) — 처음부터 두면 좋다
