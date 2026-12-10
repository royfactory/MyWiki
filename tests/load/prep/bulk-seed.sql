-- 세아리브로 부하 인스턴스 대량 시드 (DB libro_load 전용 — 개발 DB에서 실행하지 않는다)
-- 사용자 5,000 · 팀스페이스 20(공개) · 페이지 302,000(팀스페이스마다 루트 100 × 하위 10 × 손자 14, 깊이 0~2) · search_docs 같은 수
-- 기본 시드(packages/db seed) 다음에 한 번. 다시 실행하면 load 데이터를 지우고 새로 넣는다.
-- 본문(ydoc_state)은 빈 Y.Doc(\x0000)이고 content_json·search_docs에만 글이 있다 — 측정용 페이지(300블록·DB 5,000행·편집용)는 prep/fixtures.mjs가 API로 만든다.
\timing on
SET synchronous_commit = off;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE email = 'admin@sae-a.test') THEN
    RAISE EXCEPTION '기본 시드가 없습니다 (instance.sh infra 먼저)';
  END IF;
END $$;

-- 다시 실행: 이전 load 데이터 지우기
DELETE FROM pages WHERE teamspace_id IN (SELECT id FROM teamspaces WHERE name LIKE 'LT-%');
DELETE FROM teamspaces WHERE name LIKE 'LT-%';
DELETE FROM users WHERE email LIKE 'load%@sae-a.test';

CREATE TEMP TABLE ctx AS
SELECT (SELECT id FROM workspaces LIMIT 1) AS ws,
       (SELECT id FROM users WHERE email = 'admin@sae-a.test') AS admin,
       (SELECT password_hash FROM users WHERE email = 'admin@sae-a.test') AS pw;

-- ── 사용자 5,000 (비밀번호 = 기본 시드와 같은 LIBRO_SEED_PASSWORD) ─────────
INSERT INTO users (id, email, password_hash, name, department, title)
SELECT gen_random_uuid(), format('load%s@sae-a.test', lpad(i::text, 4, '0')), ctx.pw,
       format('부하 사용자 %s', i),
       (ARRAY['영업', '생산관리', '경영지원', 'IT', '디자인'])[1 + i % 5], '사원'
  FROM generate_series(1, 5000) i, ctx;
INSERT INTO workspace_members (workspace_id, user_id, role)
SELECT ctx.ws, u.id, 'member' FROM users u, ctx WHERE u.email LIKE 'load%@sae-a.test';

-- ── 팀스페이스 20 (공개, 멤버 = 사용자 250명씩) ───────────────────────────
CREATE TEMP TABLE lt AS
SELECT gen_random_uuid() AS id, i AS n FROM generate_series(1, 20) i;
INSERT INTO teamspaces (id, workspace_id, name, icon, description, visibility, member_role, nonmember_role, created_by)
SELECT lt.id, ctx.ws, format('LT-%s', lpad(lt.n::text, 2, '0')), '📦', '부하 시험', 'open', 'edit', 'view', ctx.admin
  FROM lt, ctx;
INSERT INTO teamspace_members (teamspace_id, subject_type, subject_id, role, added_by)
SELECT lt.id, 'user', ctx.admin, 'owner', ctx.admin FROM lt, ctx;
INSERT INTO teamspace_members (teamspace_id, subject_type, subject_id, role, added_by)
SELECT lt.id, 'user', u.id, 'member', ctx.admin
  FROM (SELECT id, row_number() OVER (ORDER BY email) AS rn FROM users WHERE email LIKE 'load%@sae-a.test') u
  JOIN lt ON lt.n = 1 + (u.rn - 1) % 20, ctx;

-- ── 페이지 트리 ─────────────────────────────────────────────────────────
-- 정렬 키: fractional-indexing 정수 키 ('a' + 1자리 / 'b' + 2자리, 62진)
CREATE TEMP TABLE digits AS SELECT '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'::text AS d;
CREATE FUNCTION pg_temp.sk(n int) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT CASE WHEN n < 62 THEN 'a' || substr(d, n + 1, 1)
              ELSE 'b' || substr(d, n / 62 + 1, 1) || substr(d, n % 62 + 1, 1) END FROM digits
$f$;

-- 글 재료 (업무 용어)
CREATE TEMP TABLE words AS
SELECT ARRAY['오더', '바이어', '선적', '원단', '봉제', '품질', '검사', '납기', '샘플', '단가', '견적', '계약', '송장',
             '회의록', '주간', '보고', '일정', '프로젝트', '생산', '라인', '공장', '베트남', '인도네시아', '과테말라',
             '아이티', '니카라과', '원가', '마진', '재고', '물류', '컨테이너', '통관', '세관', '인보이스', '패킹',
             '리스트', '사이즈', '컬러', '스타일', '시즌', '봄', '여름', '가을', '겨울', '니트', '우븐', '데님',
             '티셔츠', '자켓', '팬츠', '드레스', '인사', '총무', '재무', '예산', '결재', '규정', '보안', '계정',
             '서버', '네트워크', '백업', '교육', '안전', '환경', '감사', '인증', '협력사', '구매', '발주'] AS w;

CREATE TEMP TABLE np (
  id uuid, ts uuid, parent uuid, root uuid, lvl int, n int, title text
);
-- 루트 100 / 팀스페이스
INSERT INTO np SELECT gen_random_uuid(), lt.id, NULL, NULL, 0, r, format('%s 문서 %s', lt.n, r)
  FROM lt, generate_series(0, 99) r;
UPDATE np SET root = id WHERE lvl = 0;
-- 하위 10 / 루트
INSERT INTO np SELECT gen_random_uuid(), p.ts, p.id, p.id, 1, c, format('%s-%s', p.title, c)
  FROM np p, generate_series(0, 9) c WHERE p.lvl = 0;
-- 손자 14 / 하위
INSERT INTO np SELECT gen_random_uuid(), p.ts, p.id, p.root, 2, g, format('%s-%s', p.title, g)
  FROM np p, generate_series(0, 13) g WHERE p.lvl = 1;

-- 제목·본문: 업무 용어 조합 (행마다 다르게)
ALTER TABLE np ADD COLUMN body text;
UPDATE np SET
  title = (SELECT string_agg(w[1 + floor(random() * array_length(w, 1))::int], ' ') FROM words, generate_series(1, 3 + (np.n % 2)) WHERE np.id IS NOT NULL) || ' ' || np.title,
  body = (SELECT string_agg(w[1 + floor(random() * array_length(w, 1))::int], ' ') FROM words, generate_series(1, 40 + (np.n % 40)) WHERE np.id IS NOT NULL);

ALTER TABLE pages DISABLE TRIGGER USER;
INSERT INTO pages (id, workspace_id, teamspace_id, parent_id, sort_key, kind, title, inherit, boundary_page_id,
                   inherit_path, ancestor_ids, depth, created_by, updated_by)
SELECT np.id, ctx.ws, np.ts, np.parent, pg_temp.sk(np.n), 'page', np.title, true, NULL,
       CASE np.lvl WHEN 0 THEN ARRAY[np.id] WHEN 1 THEN ARRAY[np.root, np.id] ELSE ARRAY[np.root, np.parent, np.id] END,
       CASE np.lvl WHEN 0 THEN '{}'::uuid[] WHEN 1 THEN ARRAY[np.root] ELSE ARRAY[np.root, np.parent] END,
       np.lvl, ctx.admin, ctx.admin
  FROM np, ctx ORDER BY np.lvl;
ALTER TABLE pages ENABLE TRIGGER USER;

INSERT INTO page_documents (page_id, workspace_id, ydoc_state, content_json, text_content, doc_version, byte_size, schema_version, updated_by)
SELECT np.id, ctx.ws, '\x0000'::bytea,
       jsonb_build_object('type', 'doc', 'content', jsonb_build_array(
         jsonb_build_object('type', 'paragraph', 'content', jsonb_build_array(jsonb_build_object('type', 'text', 'text', np.body))))),
       np.body || E'\n', 1, 2, 1, ctx.admin
  FROM np, ctx;

-- search_docs: bigm 색인은 다 넣은 뒤 다시 만든다 (한 번에 만드는 것이 훨씬 빠르다)
DROP INDEX IF EXISTS search_docs_title_lower_bigm;
DROP INDEX IF EXISTS search_docs_body_lower_bigm;
DROP INDEX IF EXISTS pages_title_lower_bigm;
INSERT INTO search_docs (page_id, workspace_id, teamspace_id, kind, title, body_text, block_offsets, block_ids,
                         created_by, editor_ids, inherit_path, boundary_page_id, owner_user_id)
SELECT p.id, p.workspace_id, p.teamspace_id, 'page', p.title, np.body, '{0}', '{}', ctx.admin, ARRAY[ctx.admin],
       p.inherit_path, NULL, NULL
  FROM np JOIN pages p ON p.id = np.id, ctx;
-- 0009와 같은 정의
CREATE INDEX search_docs_title_lower_bigm ON search_docs USING gin (lower(title) gin_bigm_ops);
CREATE INDEX search_docs_body_lower_bigm ON search_docs USING gin (lower(body_text) gin_bigm_ops);
CREATE INDEX pages_title_lower_bigm ON pages USING gin (lower(title) gin_bigm_ops) WHERE deleted_at IS NULL;

ANALYZE pages;
ANALYZE page_documents;
ANALYZE search_docs;
ANALYZE users;
ANALYZE teamspace_members;

SELECT (SELECT count(*) FROM pages) AS pages, (SELECT count(*) FROM search_docs) AS search_docs,
       (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM teamspaces) AS teamspaces;
