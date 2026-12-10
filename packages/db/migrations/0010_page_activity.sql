-- VRF-01 페이지 활동 기록 (GET /pages/:id/activity): 한 페이지를 대상으로 한 감사 기록을 최신순으로
-- 조건 workspace_id = ? AND target_type = 'page' AND target_id = ? ORDER BY created_at DESC, id DESC
CREATE INDEX audit_logs_page_target_idx ON audit_logs (workspace_id, target_id, created_at DESC, id DESC)
  WHERE target_type = 'page';
