-- 세아리브로 첫 마이그레이션 (05-erd.md). 기존 마이그레이션은 수정하지 않고 새 파일만 추가한다.
-- 열거값은 text + CHECK (값 목록은 @libro/shared enum과 같다)

CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_bigm;

-- 05 §1 역할 순서 view < comment < edit < full (@libro/shared ROLE_RANK와 같다)
CREATE OR REPLACE FUNCTION role_rank(role text) RETURNS int
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT AS $$
  SELECT CASE role WHEN 'view' THEN 1 WHEN 'comment' THEN 2 WHEN 'edit' THEN 3 WHEN 'full' THEN 4 ELSE 0 END
$$;

-- ── 3.1 계정 / 인증 ─────────────────────────────────────────
CREATE TABLE users (
  id uuid PRIMARY KEY,
  email citext NOT NULL UNIQUE,
  entra_oid text UNIQUE,
  password_hash text,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  name_en text,
  department text,
  title text,
  avatar_key text,
  avatar_version int NOT NULL DEFAULT 0,
  locale text CHECK (locale IN ('ko', 'en')),
  timezone text NOT NULL DEFAULT 'Asia/Seoul',
  preferences jsonb NOT NULL DEFAULT '{}',
  deactivated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE auth_identities (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('entra', 'mock-oidc')),
  subject text NOT NULL,
  email citext,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, subject)
);
CREATE INDEX auth_identities_user_idx ON auth_identities (user_id);

-- AUTH-03 Refresh rotation. 토큰 = "{sessionId}.{무작위}", 현재 토큰 해시만 저장.
-- prev_refresh_hash/rotated_at: 여러 탭 동시 갱신 유예(30초), revoked_reason: 폐기 사유
CREATE TABLE sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_hash text NOT NULL,
  prev_refresh_hash text,
  rotated_at timestamptz,
  family_id uuid NOT NULL,
  device text,
  ip inet,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_reason text CHECK (revoked_reason IN ('logout', 'logout_all', 'reuse_detected', 'admin', 'deactivated'))
);
CREATE INDEX sessions_user_active_idx ON sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX sessions_family_idx ON sessions (family_id);

-- ── 3.2 조직 ───────────────────────────────────────────────
CREATE TABLE workspaces (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  slug citext NOT NULL UNIQUE,
  logo_key text,
  settings jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workspace_members (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  deactivated_at timestamptz,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX workspace_members_user_idx ON workspace_members (user_id);

CREATE TABLE teamspaces (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
  icon text,
  description text,
  visibility text NOT NULL CHECK (visibility IN ('open', 'closed')),
  member_role text NOT NULL DEFAULT 'edit' CHECK (member_role IN ('view', 'comment', 'edit', 'full')),
  nonmember_role text NOT NULL DEFAULT 'view' CHECK (nonmember_role IN ('none', 'view', 'comment')),
  archived_at timestamptz,
  deleted_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX teamspaces_name_uq ON teamspaces (workspace_id, lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE teamspace_members (
  teamspace_id uuid NOT NULL REFERENCES teamspaces(id) ON DELETE CASCADE,
  subject_type text NOT NULL CHECK (subject_type IN ('user', 'group')),
  subject_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'member')),
  added_by uuid REFERENCES users(id) ON DELETE SET NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (teamspace_id, subject_type, subject_id),
  CONSTRAINT teamspace_members_no_group_owner CHECK (NOT (subject_type = 'group' AND role = 'owner'))
);
CREATE INDEX teamspace_members_subject_idx ON teamspace_members (subject_type, subject_id);

CREATE TABLE groups (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  external_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX groups_name_uq ON groups (workspace_id, lower(name));

CREATE TABLE group_members (
  group_id uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX group_members_user_idx ON group_members (user_id);

-- ── 3.3 페이지 트리 ────────────────────────────────────────
CREATE TABLE pages (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  teamspace_id uuid REFERENCES teamspaces(id) ON DELETE CASCADE,
  owner_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  parent_id uuid REFERENCES pages(id) ON DELETE CASCADE,
  sort_key text COLLATE "C" NOT NULL,
  kind text NOT NULL DEFAULT 'page' CHECK (kind IN ('page', 'database', 'row')),
  database_id uuid REFERENCES pages(id) ON DELETE CASCADE,
  is_inline_db boolean NOT NULL DEFAULT false,
  title text NOT NULL DEFAULT '',
  icon jsonb,
  cover jsonb,
  full_width boolean NOT NULL DEFAULT false,
  small_text boolean NOT NULL DEFAULT false,
  locked_at timestamptz,
  locked_by uuid REFERENCES users(id) ON DELETE SET NULL,
  inherit boolean NOT NULL DEFAULT true,
  boundary_page_id uuid,
  inherit_path uuid[] NOT NULL,
  ancestor_ids uuid[] NOT NULL DEFAULT '{}',
  depth smallint NOT NULL DEFAULT 0,
  template_source_id uuid,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  deleted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  trash_batch_id uuid,
  trash_origin jsonb,
  CONSTRAINT pages_depth_max CHECK (depth <= 50),
  CONSTRAINT pages_not_own_parent CHECK (parent_id IS NULL OR parent_id <> id),
  CONSTRAINT pages_private_owner CHECK (teamspace_id IS NOT NULL OR owner_user_id IS NOT NULL),
  CONSTRAINT pages_row_database CHECK (kind <> 'row' OR database_id IS NOT NULL)
);
CREATE INDEX pages_tree_idx ON pages (workspace_id, teamspace_id, parent_id, sort_key)
  WHERE deleted_at IS NULL AND kind <> 'row' AND NOT is_inline_db;
CREATE INDEX pages_private_tree_idx ON pages (workspace_id, owner_user_id, parent_id, sort_key)
  WHERE teamspace_id IS NULL AND deleted_at IS NULL;
CREATE INDEX pages_inherit_path_gin ON pages USING gin (inherit_path);
CREATE INDEX pages_ancestor_ids_gin ON pages USING gin (ancestor_ids);
CREATE INDEX pages_db_rows_idx ON pages (database_id, created_at) WHERE kind = 'row' AND deleted_at IS NULL;
CREATE INDEX pages_trash_idx ON pages (workspace_id, deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX pages_boundary_idx ON pages (boundary_page_id);

CREATE TABLE page_documents (
  page_id uuid PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  ydoc_state bytea NOT NULL,
  content_json jsonb NOT NULL DEFAULT '{"type":"doc","content":[]}',
  text_content text NOT NULL DEFAULT '',
  doc_version bigint NOT NULL DEFAULT 0,
  byte_size int NOT NULL DEFAULT 0,
  content_hash text,
  schema_version int NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL
);
-- 이미 압축된 바이너리라 TOAST 압축을 하지 않는다
ALTER TABLE page_documents ALTER COLUMN ydoc_state SET STORAGE EXTERNAL;

CREATE TABLE page_versions (
  id uuid PRIMARY KEY,
  page_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  ydoc_state bytea NOT NULL,
  content_json jsonb NOT NULL,
  title text NOT NULL DEFAULT '',
  content_hash text NOT NULL,
  editors uuid[] NOT NULL DEFAULT '{}',
  reason text NOT NULL CHECK (reason IN ('idle', 'interval', 'before_restore', 'before_import', 'manual')),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE page_versions ALTER COLUMN ydoc_state SET STORAGE EXTERNAL;
CREATE INDEX page_versions_page_idx ON page_versions (page_id, created_at DESC);

-- ── 3.4 파생 테이블 ────────────────────────────────────────
CREATE TABLE page_links (
  source_page_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  target_page_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  block_id text NOT NULL,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  PRIMARY KEY (source_page_id, target_page_id, block_id)
);
CREATE INDEX page_links_target_idx ON page_links (target_page_id);

CREATE TABLE page_mentions (
  page_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  block_id text NOT NULL,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  first_mentioned_at timestamptz NOT NULL DEFAULT now(),
  mentioned_by uuid REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (page_id, user_id, block_id)
);
CREATE INDEX page_mentions_user_idx ON page_mentions (user_id, first_mentioned_at DESC);

-- ── 3.12 파일 (page_attachments가 참조하므로 먼저) ──────────
CREATE TABLE files (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  page_id uuid REFERENCES pages(id) ON DELETE SET NULL,
  uploader_id uuid REFERENCES users(id) ON DELETE SET NULL,
  storage_key text NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 255),
  mime text NOT NULL,
  size bigint NOT NULL CHECK (size >= 0),
  width int,
  height int,
  thumb_keys jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'rejected')),
  orphaned_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX files_workspace_idx ON files (workspace_id, created_at DESC);
CREATE INDEX files_orphaned_idx ON files (orphaned_at) WHERE orphaned_at IS NOT NULL;

CREATE TABLE page_attachments (
  page_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  file_id uuid NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  PRIMARY KEY (page_id, file_id)
);
CREATE INDEX page_attachments_file_idx ON page_attachments (file_id);

-- 05 §3.12 버전이 참조하는 첨부 (파일 권한 판단)
CREATE TABLE version_attachments (
  version_id uuid NOT NULL REFERENCES page_versions(id) ON DELETE CASCADE,
  file_id uuid NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  PRIMARY KEY (version_id, file_id)
);
CREATE INDEX version_attachments_file_idx ON version_attachments (file_id);

CREATE TABLE page_headings (
  page_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  block_id text NOT NULL,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  level smallint NOT NULL CHECK (level BETWEEN 1 AND 3),
  text text NOT NULL DEFAULT '',
  ord int NOT NULL,
  PRIMARY KEY (page_id, block_id)
);

-- ── 3.5 검색 ───────────────────────────────────────────────
CREATE TABLE search_docs (
  page_id uuid PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  teamspace_id uuid,
  kind text NOT NULL CHECK (kind IN ('page', 'database', 'row')),
  title text NOT NULL DEFAULT '',
  body_text text NOT NULL DEFAULT '',
  block_offsets int[] NOT NULL DEFAULT '{}',
  block_ids text[] NOT NULL DEFAULT '{}',
  comment_text text NOT NULL DEFAULT '',
  db_text text NOT NULL DEFAULT '',
  created_by uuid,
  editor_ids uuid[] NOT NULL DEFAULT '{}',
  verified boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  inherit_path uuid[] NOT NULL,
  boundary_page_id uuid,
  owner_user_id uuid,
  deleted boolean NOT NULL DEFAULT false
);
CREATE INDEX search_docs_title_bigm ON search_docs USING gin (title gin_bigm_ops);
CREATE INDEX search_docs_body_bigm ON search_docs USING gin (body_text gin_bigm_ops);
CREATE INDEX search_docs_comment_bigm ON search_docs USING gin (comment_text gin_bigm_ops);
CREATE INDEX search_docs_inherit_path_gin ON search_docs USING gin (inherit_path);
CREATE INDEX search_docs_recent_idx ON search_docs (workspace_id, updated_at DESC);

-- ── 3.6 권한 ───────────────────────────────────────────────
CREATE TABLE page_grants (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  page_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  subject_type text NOT NULL CHECK (subject_type IN ('user', 'group', 'teamspace', 'workspace')),
  subject_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('view', 'comment', 'edit', 'full')),
  copied_from_inherit boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (page_id, subject_type, subject_id)
);
CREATE INDEX page_grants_subject_idx ON page_grants (workspace_id, subject_type, subject_id);

CREATE TABLE access_requests (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  page_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  requester_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason text CHECK (reason IS NULL OR char_length(reason) <= 200),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied')),
  decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_role text CHECK (decided_role IN ('view', 'comment', 'edit', 'full')),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);
CREATE UNIQUE INDEX access_requests_pending_uq ON access_requests (page_id, requester_id) WHERE status = 'pending';

-- ── 3.7 댓글 · 팔로우 ──────────────────────────────────────
CREATE TABLE comment_threads (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  page_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('inline', 'block', 'page')),
  anchor jsonb,
  resolved_at timestamptz,
  resolved_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_comment_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX comment_threads_page_idx ON comment_threads (page_id, resolved_at NULLS FIRST, created_at);

CREATE TABLE comments (
  id uuid PRIMARY KEY,
  thread_id uuid NOT NULL REFERENCES comment_threads(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  page_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  author_id uuid REFERENCES users(id) ON DELETE SET NULL,
  body jsonb NOT NULL,
  body_text text NOT NULL DEFAULT '',
  edited_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX comments_thread_idx ON comments (thread_id, created_at);

CREATE TABLE page_followers (
  page_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (reason IN ('created', 'edited', 'commented', 'mentioned', 'manual')),
  muted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (page_id, user_id)
);
CREATE INDEX page_followers_user_idx ON page_followers (user_id);

-- ── 3.8 데이터베이스 ───────────────────────────────────────
CREATE TABLE db_properties (
  id uuid PRIMARY KEY,
  database_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  type text NOT NULL CHECK (type IN ('title', 'text', 'number', 'select', 'multi_select', 'status', 'date',
    'person', 'checkbox', 'url', 'created_time', 'created_by', 'updated_time', 'updated_by')),
  config jsonb NOT NULL DEFAULT '{}',
  sort_key text COLLATE "C" NOT NULL,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX db_properties_name_uq ON db_properties (database_id, lower(name)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX db_properties_title_uq ON db_properties (database_id) WHERE type = 'title';

CREATE TABLE db_values (
  row_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  property_id uuid NOT NULL REFERENCES db_properties(id) ON DELETE CASCADE,
  database_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  value jsonb NOT NULL,
  v_text text,
  v_num numeric,
  v_date timestamptz,
  v_date_end timestamptz,
  v_bool boolean,
  v_ids text[],
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (row_id, property_id)
);
CREATE INDEX db_values_text_idx ON db_values (property_id, v_text);
CREATE INDEX db_values_num_idx ON db_values (property_id, v_num);
CREATE INDEX db_values_date_idx ON db_values (property_id, v_date);
CREATE INDEX db_values_ids_gin ON db_values USING gin (v_ids);
CREATE INDEX db_values_database_idx ON db_values (database_id);

CREATE TABLE db_views (
  id uuid PRIMARY KEY,
  database_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  type text NOT NULL CHECK (type IN ('table', 'board')),
  config jsonb NOT NULL DEFAULT '{}',
  sort_key text COLLATE "C" NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX db_views_database_idx ON db_views (database_id, sort_key);

CREATE TABLE db_view_row_orders (
  view_id uuid NOT NULL REFERENCES db_views(id) ON DELETE CASCADE,
  row_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  group_key text NOT NULL DEFAULT '',
  sort_key text COLLATE "C" NOT NULL,
  PRIMARY KEY (view_id, row_id)
);
CREATE INDEX db_view_row_orders_idx ON db_view_row_orders (view_id, group_key, sort_key);

CREATE TABLE db_row_templates (
  id uuid PRIMARY KEY,
  database_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  content_json jsonb NOT NULL DEFAULT '{"type":"doc","content":[]}',
  ydoc_state bytea,
  default_values jsonb NOT NULL DEFAULT '{}',
  is_default boolean NOT NULL DEFAULT false,
  sort_key text COLLATE "C" NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX db_row_templates_default_uq ON db_row_templates (database_id) WHERE is_default;

-- ── 3.9 개인 데이터 ────────────────────────────────────────
CREATE TABLE favorites (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  page_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  sort_key text COLLATE "C" NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, page_id)
);
CREATE INDEX favorites_user_idx ON favorites (user_id, sort_key);

CREATE TABLE page_visits (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  page_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  visited_at timestamptz NOT NULL DEFAULT now(),
  visit_count int NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, page_id)
);
CREATE INDEX page_visits_recent_idx ON page_visits (user_id, visited_at DESC);

CREATE TABLE user_tree_state (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  expanded jsonb NOT NULL DEFAULT '[]',
  teamspace_order text[] NOT NULL DEFAULT '{}',
  hidden_teamspaces uuid[] NOT NULL DEFAULT '{}',
  toggle_state jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, workspace_id)
);

-- ── 3.10 알림 ──────────────────────────────────────────────
CREATE TABLE notifications (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('mention', 'comment_reply', 'comment_on_followed', 'shared',
    'access_request', 'access_decided', 'review_due', 'review_expired', 'job_done')),
  page_id uuid REFERENCES pages(id) ON DELETE CASCADE,
  thread_id uuid REFERENCES comment_threads(id) ON DELETE CASCADE,
  comment_id uuid REFERENCES comments(id) ON DELETE CASCADE,
  actor_ids uuid[] NOT NULL DEFAULT '{}',
  group_key text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}',
  read_at timestamptz,
  emailed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_inbox_idx ON notifications (user_id, read_at NULLS FIRST, updated_at DESC);
CREATE INDEX notifications_group_idx ON notifications (user_id, group_key, updated_at DESC);
CREATE INDEX notifications_email_idx ON notifications (updated_at) WHERE read_at IS NULL AND emailed_at IS NULL;

-- NOTI-03 이메일 묶음 발송 기록 (05 §2.1)
CREATE TABLE email_digests (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notification_ids uuid[] NOT NULL DEFAULT '{}',
  sent_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_digests_user_idx ON email_digests (user_id, sent_at DESC);

-- ── 3.11 템플릿 · 검증 ─────────────────────────────────────
CREATE TABLE templates (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  scope text NOT NULL CHECK (scope IN ('builtin', 'workspace', 'teamspace', 'user')),
  teamspace_id uuid REFERENCES teamspaces(id) ON DELETE CASCADE,
  owner_user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  description text,
  icon jsonb,
  locale text CHECK (locale IN ('ko', 'en')),
  title text NOT NULL DEFAULT '',
  content_json jsonb NOT NULL DEFAULT '{"type":"doc","content":[]}',
  ydoc_state bytea,
  source_page_id uuid REFERENCES pages(id) ON DELETE SET NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX templates_scope_idx ON templates (workspace_id, scope, teamspace_id);

CREATE TABLE page_verifications (
  page_id uuid PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  verifier_id uuid REFERENCES users(id) ON DELETE SET NULL,
  verified_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  content_hash_at_verify text,
  modified_after boolean NOT NULL DEFAULT false,
  notified_14d_at timestamptz,
  notified_due_at timestamptz
);
CREATE INDEX page_verifications_expiry_idx ON page_verifications (workspace_id, expires_at);

-- ── 3.13 가져오기 · 내보내기 ───────────────────────────────
CREATE TABLE import_jobs (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('markdown', 'docx', 'confluence', 'csv')),
  file_id uuid REFERENCES files(id) ON DELETE SET NULL,
  target jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'canceled')),
  progress int NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  report jsonb,
  created_page_ids uuid[] NOT NULL DEFAULT '{}',
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX import_jobs_user_idx ON import_jobs (workspace_id, user_id, created_at DESC);

CREATE TABLE export_jobs (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('markdown', 'pdf', 'csv')),
  page_id uuid REFERENCES pages(id) ON DELETE SET NULL,
  options jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'canceled')),
  progress int NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  result_key text,
  expires_at timestamptz,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX export_jobs_user_idx ON export_jobs (workspace_id, user_id, created_at DESC);
CREATE INDEX export_jobs_expiry_idx ON export_jobs (expires_at) WHERE result_key IS NOT NULL;

-- ── 3.14 실시간 · 작업 · 감사 ──────────────────────────────
CREATE TABLE workspace_event_counters (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  seq bigint NOT NULL DEFAULT 0
);

CREATE TABLE events (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  type text NOT NULL,
  page_ids uuid[] NOT NULL DEFAULT '{}',
  user_ids uuid[] NOT NULL DEFAULT '{}',
  data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, seq)
);
CREATE INDEX events_created_idx ON events (created_at);

-- dead_at: 최대 시도를 넘겨 포기한 작업 (다시 집어 가지 않는다)
CREATE TABLE jobs (
  id uuid PRIMARY KEY,
  workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  run_at timestamptz NOT NULL DEFAULT now(),
  attempts int NOT NULL DEFAULT 0,
  locked_at timestamptz,
  locked_by text,
  last_error text,
  dedupe_key text UNIQUE,
  dead_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_ready_idx ON jobs (run_at) WHERE locked_at IS NULL AND dead_at IS NULL;

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  target_type text,
  target_id uuid,
  data jsonb NOT NULL DEFAULT '{}',
  ip inet,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_ws_idx ON audit_logs (workspace_id, created_at DESC);
CREATE INDEX audit_logs_actor_idx ON audit_logs (workspace_id, actor_id, created_at DESC);

-- ADM-04 감사 로그는 수정·삭제 경로가 없다 (워크스페이스 삭제 CASCADE만 허용)
CREATE OR REPLACE FUNCTION audit_logs_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs는 수정할 수 없습니다';
END $$;
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable();
