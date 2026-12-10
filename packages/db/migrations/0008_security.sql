-- M3·M4·ADM 보안 검토
-- 중간 3: 영구 삭제된 페이지 ID(page_tombstones)는 다시 쓸 수 없다 (페이지·DB 행·대량 행 INSERT 모두)
CREATE OR REPLACE FUNCTION pages_no_tombstone_reuse() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM page_tombstones t WHERE t.id = NEW.id) THEN
    RAISE EXCEPTION '영구 삭제된 페이지 ID는 다시 쓸 수 없습니다: %', NEW.id USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pages_no_tombstone_reuse BEFORE INSERT ON pages
  FOR EACH ROW EXECUTE FUNCTION pages_no_tombstone_reuse();
