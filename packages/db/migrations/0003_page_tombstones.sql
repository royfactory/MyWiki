-- 영구 삭제된 페이지 ID 기록 (M1 보안 검토: 클라이언트가 정한 page id로 옛 페이지를 되살리지 못하게).
-- pages 행이 지워질 때마다(휴지통 정리·CASCADE 포함) 트리거가 남긴다. 워크스페이스 삭제에도 남도록 FK는 두지 않는다
CREATE TABLE page_tombstones (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  purged_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION pages_tombstone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO page_tombstones (id, workspace_id) VALUES (OLD.id, OLD.workspace_id) ON CONFLICT DO NOTHING;
  RETURN OLD;
END $$;

CREATE TRIGGER pages_tombstone AFTER DELETE ON pages FOR EACH ROW EXECUTE FUNCTION pages_tombstone();
