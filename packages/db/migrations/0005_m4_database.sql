-- M4 데이터베이스 (DB-01~08)
-- DB-02 타입 변환 작업 중인 속성 (읽기 전용 표시)
ALTER TABLE db_properties ADD COLUMN converting boolean NOT NULL DEFAULT false;
-- 선택·상태 값의 옵션 ID를 v_ids에도 둔다 (필터는 옵션 ID, 정렬은 옵션 순서)
UPDATE db_values v SET v_ids = ARRAY[v.value #>> '{}']
  FROM db_properties p
 WHERE p.id = v.property_id AND p.type IN ('select', 'status') AND jsonb_typeof(v.value) = 'string' AND v.v_ids IS NULL;
-- DB-03 기본 행 순서 (보기에 정렬이 없을 때)
CREATE INDEX pages_db_rows_sort_idx ON pages (database_id, sort_key, id) WHERE kind = 'row' AND deleted_at IS NULL;
-- DB-08 boolean 필터·계산
CREATE INDEX db_values_bool_idx ON db_values (property_id, v_bool);
