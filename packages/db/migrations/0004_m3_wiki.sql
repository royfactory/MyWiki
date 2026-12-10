-- M3 (VRF·TPL·NOTI)
-- VRF-01 "검증 후 수정됨" 판단: 검증 시점의 블록별 글자 해시 {blockId: hash}
ALTER TABLE page_verifications ADD COLUMN verified_blocks jsonb NOT NULL DEFAULT '{}';
-- TPL-01 기본 템플릿 식별 (워크스페이스·키·언어마다 하나)
ALTER TABLE templates ADD COLUMN builtin_key text;
CREATE UNIQUE INDEX templates_builtin_uq ON templates (workspace_id, builtin_key, locale) WHERE scope = 'builtin';
-- NOTI 90일 지난 읽은 알림 정리
CREATE INDEX notifications_cleanup_idx ON notifications (read_at) WHERE read_at IS NOT NULL;
-- VER-04 휴지통 정리 cron
CREATE INDEX pages_trash_batch_idx ON pages (trash_batch_id) WHERE trash_batch_id IS NOT NULL;
