---
name: add-api-endpoint
description: 세아리브로 서버(apps/server)에 REST 엔드포인트를 추가하거나 바꿀 때 사용한다. Zod 계약, 권한 분류·can(), 컨트롤러·서비스·리포지토리, 이벤트, 테스트를 프로젝트 규칙에 맞게 만든다.
---

# REST 엔드포인트 추가

## 0. 확인
- 04 §9.2 표에 경로가 있는지 본다. 없으면 §9.1 규약에 맞게 설계하고 표에 추가한다(doc-sync)
- 03의 요구사항 ID, 권한 매트릭스(§19)·유효 권한 규칙(§20)

## 1. 계약 `packages/shared/src/schemas/<리소스>.ts`
- 요청 body·query·응답 Zod. camelCase, ISO 시각, 목록은 `cursor/limit/nextCursor`
- 새 권한 액션은 `src/permission/actions.ts`(최소 역할), 새 에러 코드는 `src/errors`

## 2. 서버 `apps/server/src/modules/<도메인>/`
- 컨트롤러: `@Perm('<액션>')`(또는 `@Public()`), Zod 파이프. 페이지 대상이면 가드가 `can()`을 부르고 없으면 404
- 서비스: `publisher.run(async (tx, events) => …)` 안에서 쓰기 → `events.emit()` → 커밋 후 PUBLISH. 권한에 영향이 있으면 `permEpoch.bump()` + `collabPerm.notify()`
- 리포지토리: 첫 인자 `workspaceId`. 목록은 `visibleClause()`(04 §7.3)로 거른다
- 본문 변경이 필요하면 `CollabCommandClient`(직접 `page_documents` 쓰기 금지)
- 남용 경로는 `@RateLimit()`. 생성은 `Idempotency-Key` 검토

## 3. 웹 `apps/web/src/api/` — TanStack Query 훅, 낙관적 업데이트는 `onMutate`/`onError`

## 4. 테스트
- 통합: 성공, 400, 비권한 404, (해당 시) 403·429, 이벤트 `events` 행과 커밋 후 발행
- `all-routes.test.ts`가 새 경로의 분류를 확인한다

## 체크리스트
- [ ] 계약이 shared에 있고 양쪽이 import
- [ ] `@Perm` 분류, 정책 표 항목
- [ ] 모든 쿼리 `workspaceId`
- [ ] 04 §9.2 최신
