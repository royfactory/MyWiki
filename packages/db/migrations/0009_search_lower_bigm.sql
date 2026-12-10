-- 안정화(NFR-04): 검색 색인을 lower() 식 pg_bigm으로 바꾼다
-- - 영문이 섞인 검색어는 ILIKE라 색인을 못 타고 30만 행을 훑었다 → lower(col) LIKE likequery(lower(q))로 한글·영문 모두 색인
-- - 전체 검색 조건이 제목·본문·댓글·DB 텍스트 OR인데 db_text 색인이 없어 언제나 순차 스캔이었다 → db_text 색인 추가
-- - 빠른 검색(SRCH-01)·멘션 페이지 제안은 pages.title을 ILIKE로 훑었다 → pages lower(title) 색인
DROP INDEX IF EXISTS search_docs_title_bigm;
DROP INDEX IF EXISTS search_docs_body_bigm;
DROP INDEX IF EXISTS search_docs_comment_bigm;
CREATE INDEX search_docs_title_lower_bigm ON search_docs USING gin (lower(title) gin_bigm_ops);
CREATE INDEX search_docs_body_lower_bigm ON search_docs USING gin (lower(body_text) gin_bigm_ops);
CREATE INDEX search_docs_comment_lower_bigm ON search_docs USING gin (lower(comment_text) gin_bigm_ops);
CREATE INDEX search_docs_db_lower_bigm ON search_docs USING gin (lower(db_text) gin_bigm_ops);
CREATE INDEX pages_title_lower_bigm ON pages USING gin (lower(title) gin_bigm_ops) WHERE deleted_at IS NULL;
