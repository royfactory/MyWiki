---
name: db-migration
description: 세아리브로 DB(packages/db) 테이블·컬럼·인덱스를 추가하거나 바꿀 때 사용한다. 05 ERD 갱신, Drizzle 스키마, SQL 마이그레이션, 시드, 테스트까지.
---

# DB 마이그레이션
1. 05에 테이블·컬럼·인덱스를 먼저 적는다(doc-sync)
2. `packages/db/src/schema/*.ts` 수정 → `pnpm db:generate --name=<설명>` 또는 `migrations/NNNN_<설명>.sql` 직접 작성(GIN·부분 인덱스·pg_bigm 연산자 클래스는 SQL로)
3. **기존 마이그레이션 수정 금지.** 큰 테이블 인덱스는 `CREATE INDEX CONCURRENTLY`(별도 파일, 트랜잭션 밖)
4. 열거값은 text + CHECK, `@libro/shared` enum과 같은 목록
5. `pnpm db:migrate`(개발 DB). 시드가 깨지면 시드를 고친다. `db:seed --reset`은 사용자에게 먼저 묻는다
6. 통합 테스트는 Testcontainers 새 DB에서 전체 마이그레이션부터 돈다
7. 본문 스키마(`packages/editor`)가 바뀌면 `schema_version` 올림 + 문서 변환 작업
