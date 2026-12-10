# packages/db — Drizzle 스키마·마이그레이션·시드 (@libro/db)
- 스키마 `src/schema/*.ts`, 마이그레이션 `migrations/NNNN_*.sql`(05가 기준). 기존 마이그레이션 수정 금지, 새 파일만 추가
- 확장: `pg_bigm`, `citext`. 함수 `role_rank`
- 시드 `src/seed.ts`(05 §6). `--reset`은 데이터를 지운다 → 사람에게 먼저 묻는다. 대량 시드는 부하용 DB(5435, `tests/load/instance.sh`)에서만
- 열거값은 text + CHECK, 값 목록은 `@libro/shared` enum과 같게
