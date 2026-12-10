-- M5 가져오기·내보내기 (IO-01~06, 04 §8.9)
-- 원본은 files가 아니라 전용 업로드 경로(POST /imports/uploads)로 올린다 → 스토리지 키를 작업에 둔다 (24시간 보관)
ALTER TABLE import_jobs
  ADD COLUMN source_key text,
  ADD COLUMN source_name text,
  ADD COLUMN source_size bigint,
  ADD COLUMN source_expires_at timestamptz,
  ADD COLUMN error_code text,
  ADD COLUMN attempts int NOT NULL DEFAULT 0;
ALTER TABLE export_jobs
  ADD COLUMN result_name text,
  ADD COLUMN result_size bigint,
  ADD COLUMN page_count int,
  ADD COLUMN error_code text,
  ADD COLUMN attempts int NOT NULL DEFAULT 0;
-- IO-06 사용자당 동시 작업 수 (대기 + 실행)
CREATE INDEX import_jobs_active_idx ON import_jobs (workspace_id, user_id) WHERE status IN ('queued', 'running');
CREATE INDEX export_jobs_active_idx ON export_jobs (workspace_id, user_id) WHERE status IN ('queued', 'running');
-- 24시간 지난 원본 정리
CREATE INDEX import_jobs_source_expiry_idx ON import_jobs (source_expires_at) WHERE source_key IS NOT NULL;
