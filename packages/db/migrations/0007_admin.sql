-- ADM-01~04 관리 화면
-- ADM-04 감사 로그 종류 필터 (기간·행위자 인덱스는 0001)
CREATE INDEX IF NOT EXISTS audit_logs_action_idx ON audit_logs (workspace_id, action, created_at DESC);
-- ADM-01 멤버 목록 "마지막 접속" = 사용자 세션의 last_seen_at 최댓값 (폐기된 세션 포함)
CREATE INDEX IF NOT EXISTS sessions_user_seen_idx ON sessions (user_id, last_seen_at DESC);
