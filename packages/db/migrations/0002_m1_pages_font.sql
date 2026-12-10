-- M1 (UX-07): 페이지 글꼴. @libro/shared PAGE_FONTS와 같은 목록
ALTER TABLE pages ADD COLUMN font text NOT NULL DEFAULT 'default'
  CONSTRAINT pages_font CHECK (font IN ('default', 'serif', 'mono'));

-- PAGE-07 홈 "내가 최근 편집한 페이지"
CREATE INDEX pages_updated_by_idx ON pages (workspace_id, updated_by, updated_at DESC) WHERE deleted_at IS NULL;

-- FILE-01 감지한 실제 형식 (worker가 채운다, 선언 mime과 다르면 rejected)
ALTER TABLE files ADD COLUMN detected_mime text;
