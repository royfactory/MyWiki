import 'reflect-metadata';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PERM_META, type PermMeta } from '../../src/common/auth/decorators.js';
import { snapshotPage } from '../../src/modules/versions/snapshot.js';
import {
  clearRateLimits,
  client,
  login,
  ORIGIN,
  pageId,
  startHarness,
  userId,
  type Harness,
  type Session,
} from './harness.js';

/*
 * PERM-06 "모든 API 경로를 자동으로 훑어 권한 분류가 없는 경로가 있으면 실패" (04 §9.1)
 * 1) 실행 중인 Fastify 경로 목록과 Nest 컨트롤러 메타데이터가 같다
 * 2) 모든 경로가 아래 ROUTES 표에 있고, 핸들러의 @Perm/@Public 분류가 표와 같다 — 새 경로를 추가하면 여기에 적어야 한다
 * 3) public이 아닌 경로는 토큰 없이 401
 * 4) 페이지 경로는 볼 수 없는 페이지·없는 페이지에 같은 404 (존재를 드러내지 않음), 대조군(볼 수 있는 사람)은 404가 아님
 */

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT';
interface Call {
  method: Method;
  url: string;
  body?: unknown;
}
interface RouteSpec {
  access: string;
  /** 페이지 경로: 볼 수 없는 페이지·없는 페이지에 같은 404 */
  pageCall?: (pid: string) => Call;
  /** 팀스페이스 경로: 비공개 팀스페이스 비멤버·없는 팀스페이스에 같은 404 */
  tsCall?: (tsId: string) => Call;
  /** 파일 경로: 볼 수 없는 페이지의 파일·없는 파일에 같은 404 */
  fileCall?: (fileId: string) => Call;
  /** 댓글·스레드 경로: 볼 수 없는 페이지의 댓글·없는 댓글에 같은 404 */
  commentCall?: (commentId: string) => Call;
  threadCall?: (threadId: string) => Call;
  /** 버전 경로: 볼 수 없는 페이지의 버전·없는 버전에 같은 404 */
  versionCall?: (versionId: string) => Call;
  /** DB 경로: 볼 수 없는 DB·없는 DB에 같은 404 */
  dbCall?: (dbId: string) => Call;
  /** 휴지통 경로: 남의 휴지통 페이지·없는 페이지에 같은 404 */
  trashCall?: (pageId: string) => Call;
  why?: string;
}

const P =
  (method: Method, sub = '', body?: unknown) =>
  (pid: string) => ({
    method,
    url: `/pages/${pid}${sub}`,
    ...(body !== undefined ? { body } : {}),
  });
const T =
  (method: Method, sub = '', body?: unknown) =>
  (id: string) => ({
    method,
    url: `/teamspaces/${id}${sub}`,
    ...(body !== undefined ? { body } : {}),
  });
let fxBlockId = '';
let fxTarget = '';
let fxSubject = '';
let fxTemplate = '';
let fxView = '';
const D =
  (method: Method, sub = '', body?: unknown) =>
  (pid: string) => ({
    method,
    url: `/databases/${pid}${sub}`.replace('{view}', fxView),
    ...(body !== undefined
      ? { body: typeof body === 'function' ? (body as () => unknown)() : body }
      : {}),
  });

const ROUTES: Record<string, RouteSpec> = {
  'GET /healthz': { access: 'public', why: '헬스 (04 §9.2)' },
  'GET /readyz': { access: 'public', why: '헬스' },
  'GET /metrics': {
    access: 'public',
    why: '09 §4.2 전역 접두사 밖(포트 바로 아래), Bearer LIBRO_METRICS_TOKEN — 없거나 틀리면 404 (metrics.test)',
  },
  'POST /auth/login': { access: 'public', why: '로그인 (LIBRO_DEV_LOGIN)' },
  'POST /auth/refresh': { access: 'public', why: 'Refresh 쿠키로 인증' },
  'GET /files/:id/raw': { access: 'public', why: 'HMAC 서명(5분)으로만 연다 (FILE-03)' },
  'GET /users/:id/avatar': { access: 'public', why: 'HMAC 서명으로만 연다 (AUTH-04)' },
  // AUTH-02 OIDC (adm-oidc)
  'GET /auth/config': { access: 'public', why: '로그인 화면 버튼 표시 (비밀 없음)' },
  'GET /auth/oidc/start': { access: 'public', why: 'IdP로 302 (state·nonce·PKCE)' },
  'GET /auth/oidc/callback': { access: 'public', why: 'state 1회용 + 쿠키 대조 + id_token 검증' },
  'GET /workspaces/:id/logo': { access: 'public', why: 'HMAC 서명으로만 연다 (ADM-03)' },
  // ADM-01~04 관리 (adm-admin): 멤버는 403, 관리자 지정·해제는 서비스에서 소유자 확인
  'GET /admin/members': { access: 'workspace.manage' },
  'PATCH /admin/members/:id': { access: 'workspace.manage', why: 'role은 서비스에서 소유자만' },
  'POST /admin/members/:id/transfer-private': { access: 'workspace.manage' },
  'POST /admin/ownership-transfer': { access: 'workspace.manage_admins' },
  'GET /admin/teamspaces': { access: 'workspace.manage', why: '⁵ 이름·소유자·멤버 수만' },
  'PATCH /admin/teamspaces/:id': { access: 'workspace.manage' },
  'DELETE /admin/teamspaces/:id': { access: 'workspace.manage' },
  'POST /admin/teamspaces/:id/join-as-admin': { access: 'workspace.manage', why: 'D-ADM01 감사' },
  'GET /admin/workspace': { access: 'workspace.manage' },
  'PATCH /admin/workspace': { access: 'workspace.manage' },
  'PUT /admin/workspace/logo': { access: 'workspace.manage' },
  'DELETE /admin/workspace/logo': { access: 'workspace.manage' },
  'GET /admin/audit-logs': { access: 'workspace.manage', why: '수정·삭제 경로 없음 (ADM-04)' },
  'GET /admin/audit-logs/export': { access: 'workspace.manage' },
  'POST /auth/logout': { access: 'self' },
  'GET /me': { access: 'self' },
  'PATCH /me': { access: 'self' },
  'PUT /me/avatar': { access: 'self' },
  'DELETE /me/avatar': { access: 'self' },
  'GET /me/sessions': { access: 'self' },
  'DELETE /me/sessions/:id': { access: 'self', why: '남의 세션 ID는 서비스에서 404' },
  'DELETE /me/sessions': { access: 'self' },
  'GET /bootstrap': { access: 'self', why: '목록은 visibleClause로 거른다' },
  'GET /me/favorites': { access: 'self', why: 'visibleClause' },
  'PUT /me/favorites': { access: 'self', why: '볼 수 없는 ID는 조용히 뺀다' },
  'GET /me/recent': { access: 'self', why: 'visibleClause' },
  'GET /home': { access: 'self', why: 'visibleClause' },
  'GET /me/sidebar': { access: 'self' },
  'GET /me/preferences': { access: 'self' },
  'PATCH /me/preferences': { access: 'self' },
  'PUT /me/sidebar': { access: 'self', why: '볼 수 있는 팀스페이스만 남긴다' },
  'GET /private/tree': { access: 'self', why: '내 개인 공간만' },
  'GET /shared-with-me': { access: 'self', why: 'visibleClause' },
  'POST /rt/tickets': { access: 'self', why: '이벤트는 Gateway가 받는 사람 권한으로 거른다' },
  'POST /collab/tickets': {
    access: 'page.read',
    pageCall: (pid) => ({ method: 'POST', url: '/collab/tickets', body: { pageId: pid } }),
  },
  // 팀스페이스 (WS-02·03)
  'GET /users': { access: 'member', why: '같은 워크스페이스 활성 멤버만' },
  'GET /teamspaces': { access: 'member', why: '공개 + 멤버인 비공개만' },
  'POST /teamspaces': { access: 'teamspace.create' },
  'GET /teamspaces/:id': { access: 'member', why: '서비스: 비공개 비멤버 404', tsCall: T('GET') },
  'PATCH /teamspaces/:id': {
    access: 'teamspace.manage',
    tsCall: T('PATCH', '', { description: 'x' }),
  },
  'DELETE /teamspaces/:id': { access: 'teamspace.archive', tsCall: T('DELETE') },
  'POST /teamspaces/:id/archive': { access: 'teamspace.archive', tsCall: T('POST', '/archive') },
  'POST /teamspaces/:id/unarchive': {
    access: 'teamspace.archive',
    tsCall: T('POST', '/unarchive'),
  },
  'POST /teamspaces/:id/join': { access: 'teamspace.join_open', tsCall: T('POST', '/join') },
  'POST /teamspaces/:id/leave': {
    access: 'member',
    why: '서비스: 접근 확인',
    tsCall: T('POST', '/leave'),
  },
  'GET /teamspaces/:id/members': {
    access: 'member',
    why: '서비스: 비공개 비멤버 404',
    tsCall: T('GET', '/members'),
  },
  'POST /teamspaces/:id/members': {
    access: 'teamspace.manage',
    tsCall: (id) => ({
      method: 'POST',
      url: `/teamspaces/${id}/members`,
      body: { members: [{ subjectType: 'user', subjectId: fxSubject }] },
    }),
  },
  'PATCH /teamspaces/:id/members/:subjectId': {
    access: 'teamspace.manage',
    tsCall: (id) => ({
      method: 'PATCH',
      url: `/teamspaces/${id}/members/${fxSubject}`,
      body: { role: 'member' },
    }),
  },
  'DELETE /teamspaces/:id/members/:subjectId': {
    access: 'teamspace.manage',
    tsCall: (id) => ({ method: 'DELETE', url: `/teamspaces/${id}/members/${fxSubject}` }),
  },
  'GET /teamspaces/:id/tree': {
    access: 'member',
    why: '서비스: 내용을 볼 수 있어야',
    tsCall: T('GET', '/tree'),
  },
  // 페이지 (PAGE-01~07)
  'POST /pages': {
    access: 'member',
    why: '서비스: 부모 page.create_child · 팀스페이스 멤버 · 개인 공간',
    pageCall: (pid) => ({ method: 'POST', url: '/pages', body: { parentId: pid } }),
  },
  'GET /pages/:id': { access: 'page.read', pageCall: P('GET') },
  'GET /pages/:id/activity': { access: 'page.read', pageCall: P('GET', '/activity') },
  'PATCH /pages/:id': {
    access: 'page.read',
    why: '서비스: 잠금은 page.lock, 나머지는 page.edit',
    pageCall: P('PATCH', '', { fullWidth: true }),
  },
  'DELETE /pages/:id': { access: 'page.trash', pageCall: P('DELETE') },
  'POST /pages/:id/move': { access: 'page.move', pageCall: P('POST', '/move', { private: true }) },
  'GET /pages/:id/move-preview': {
    access: 'page.move',
    pageCall: P('GET', '/move-preview?private=true'),
  },
  'POST /pages/:id/duplicate': {
    access: 'page.read',
    why: '서비스: 대상 위치 생성 권한',
    pageCall: P('POST', '/duplicate', { includeChildren: false }),
  },
  'GET /pages/:id/breadcrumb': { access: 'page.read', pageCall: P('GET', '/breadcrumb') },
  'GET /pages/:id/info': { access: 'page.read', pageCall: P('GET', '/info') },
  'POST /pages/:id/visit': { access: 'page.read', pageCall: P('POST', '/visit') },
  'POST /pages/:id/blocks/move-to': {
    access: 'page.edit',
    why: '서비스: 대상 page.edit',
    pageCall: (pid) => ({
      method: 'POST',
      url: `/pages/${pid}/blocks/move-to`,
      body: { targetPageId: fxTarget, blockIds: [fxBlockId] },
    }),
  },
  // 파일 (FILE-01~03)
  'POST /files/uploads': {
    access: 'page.edit',
    pageCall: (pid) => ({
      method: 'POST',
      url: '/files/uploads',
      body: { pageId: pid, name: 'a.txt', size: 3, mime: 'text/plain' },
    }),
  },
  'POST /files/:id/complete': {
    access: 'member',
    why: '서비스: 올린 사람만',
    fileCall: (id) => ({ method: 'POST', url: `/files/${id}/complete` }),
  },
  // 댓글 (CMT-01~03)
  'GET /pages/:id/comments': { access: 'page.read', pageCall: P('GET', '/comments') },
  'POST /pages/:id/comments': {
    access: 'comment.create',
    pageCall: P('POST', '/comments', {
      kind: 'page',
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '대조' }] }],
      },
    }),
  },
  'PATCH /comments/:id': {
    access: 'member',
    why: '서비스: 페이지 read → 404, 자기 댓글 comment.edit_own',
    commentCall: (id) => ({
      method: 'PATCH',
      url: `/comments/${id}`,
      body: {
        body: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '수정' }] }],
        },
      },
    }),
  },
  'DELETE /comments/:id': {
    access: 'member',
    why: '서비스: 자기 댓글 또는 comment.delete_any',
    commentCall: (id) => ({ method: 'DELETE', url: `/comments/${id}` }),
  },
  'POST /comment-threads/:id/resolve': {
    access: 'member',
    why: '서비스: comment.resolve',
    threadCall: (id) => ({ method: 'POST', url: `/comment-threads/${id}/resolve` }),
  },
  'POST /comment-threads/:id/reopen': {
    access: 'member',
    why: '서비스: comment.resolve',
    threadCall: (id) => ({ method: 'POST', url: `/comment-threads/${id}/reopen` }),
  },
  // 링크·팔로우 (LINK·NOTI-02)
  'GET /mentions/suggest': {
    access: 'member',
    why: 'pageId를 주면 그 페이지 read (서비스)',
    pageCall: (pid) => ({ method: 'GET', url: `/mentions/suggest?pageId=${pid}` }),
  },
  'GET /pages/:id/backlinks': { access: 'page.read', pageCall: P('GET', '/backlinks') },
  'PUT /pages/:id/follow': { access: 'page.follow', pageCall: P('PUT', '/follow') },
  'DELETE /pages/:id/follow': { access: 'page.follow', pageCall: P('DELETE', '/follow') },
  // 알림 (NOTI-01·03) — 본인 데이터
  'GET /notifications': { access: 'self' },
  'GET /notifications/unread-count': { access: 'self' },
  'POST /notifications/read': { access: 'self' },
  'GET /me/notification-settings': { access: 'self' },
  'PUT /me/notification-settings': { access: 'self' },
  'POST /pages/resolve': { access: 'member', why: '볼 수 없는·없는 페이지는 같은 inaccessible' },
  // M3 그룹 (WS-04)
  'GET /groups': { access: 'member', why: '공유 대화상자에서 고른다' },
  'GET /groups/:id': { access: 'member' },
  'POST /groups': { access: 'workspace.manage' },
  'PATCH /groups/:id': { access: 'workspace.manage' },
  'DELETE /groups/:id': { access: 'workspace.manage' },
  'POST /groups/:id/members': { access: 'workspace.manage' },
  'DELETE /groups/:id/members': { access: 'workspace.manage' },
  // M3 권한·공유 (PERM-01~05)
  'GET /pages/:id/access': { access: 'page.read', pageCall: P('GET', '/access') },
  'POST /pages/:id/grants': {
    access: 'page.share',
    pageCall: P('POST', '/grants', { subjectType: 'workspace', role: 'view' }),
  },
  'PATCH /pages/:id/grants/:grantId': { access: 'page.share', why: '없는 부여 ID는 404' },
  'DELETE /pages/:id/grants/:grantId': { access: 'page.share', why: '없는 부여 ID는 404' },
  'PUT /pages/:id/inherit': { access: 'page.inherit', why: 'm3-access에서 검증 (상태를 바꾼다)' },
  'GET /pages/:id/inherit-preview': {
    access: 'page.inherit',
    pageCall: P('GET', '/inherit-preview?inherit=false'),
  },
  'POST /access-requests': { access: 'member', why: '있든 없든 같은 202 (PERM-05)' },
  'POST /access-requests/:id/approve': { access: 'member', why: '서비스: 그 페이지 page.share' },
  'POST /access-requests/:id/deny': { access: 'member', why: '서비스: 그 페이지 page.share' },
  // M3 검색 (SRCH) — 결과는 권한 필터 + can() 재확인
  'GET /search/quick': { access: 'member', why: '권한 필터 + can()' },
  'POST /search': { access: 'member', why: '권한 필터 + can()' },
  // M3 버전·휴지통 (VER)
  'GET /pages/:id/versions': { access: 'version.read', pageCall: P('GET', '/versions') },
  'GET /versions/:id': {
    access: 'member',
    why: '서비스: 그 페이지 version.read',
    versionCall: (id) => ({ method: 'GET', url: `/versions/${id}` }),
  },
  'GET /versions/:id/diff': {
    access: 'member',
    why: '서비스: 그 페이지 version.read',
    versionCall: (id) => ({ method: 'GET', url: `/versions/${id}/diff` }),
  },
  'POST /versions/:id/restore': { access: 'member', why: '서비스: version.restore (m3-versions)' },
  'GET /trash': { access: 'member', why: 'trash.read(full)인 묶음만' },
  'GET /trash/:pageId': {
    access: 'trash.read',
    trashCall: (id) => ({ method: 'GET', url: `/trash/${id}` }),
  },
  'POST /trash/:pageId/restore': { access: 'trash.restore', why: 'm3-trash에서 404 확인' },
  'DELETE /trash/:pageId': { access: 'trash.purge', why: 'm3-trash에서 404 확인' },
  // M3 템플릿 (TPL)
  'GET /templates': { access: 'member', why: '볼 수 있는 범위만' },
  'GET /templates/:id': { access: 'member', why: '범위 밖은 404' },
  'POST /templates': {
    access: 'template.save',
    pageCall: (pid) => ({
      method: 'POST',
      url: '/templates',
      body: { fromPageId: pid, scope: 'user', name: '대조 템플릿' },
    }),
  },
  'PATCH /templates/:id': { access: 'member', why: '서비스: 만든 사람·범위 관리자' },
  'DELETE /templates/:id': { access: 'member', why: '서비스: 만든 사람·범위 관리자' },
  'POST /templates/:id/apply': {
    access: 'member',
    why: '서비스: 대상 페이지 page.edit / 위치 create_child',
    pageCall: (pid) => ({
      method: 'POST',
      url: `/templates/${fxTemplate}/apply`,
      body: { pageId: pid },
    }),
  },
  // M3 검증 (VRF)
  'PUT /pages/:id/verification': {
    access: 'page.verify',
    pageCall: P('PUT', '/verification', {}),
  },
  'DELETE /pages/:id/verification': { access: 'page.verify', why: '검증 없으면 404' },
  'GET /teamspaces/:id/verifications': {
    access: 'member',
    why: '서비스: 비공개 비멤버 404',
    tsCall: T('GET', '/verifications'),
  },
  // M4 데이터베이스 (DB-01~08, TPL-03) — dbCall: 볼 수 없는 DB·없는 DB에 같은 404
  'POST /databases': {
    access: 'member',
    why: '서비스: 위치 권한 (resolveTarget / 인라인은 page.edit)',
  },
  'POST /databases/csv-uploads': { access: 'member', why: '올린 사람만 쓰는 uploadId' },
  'POST /databases/import': { access: 'member', why: '서비스: 위치 권한 + 올린 사람만' },
  'POST /databases/:id/import': {
    access: 'db.edit',
    why: 'uploadId가 올린 사람 것이어야 (m4-database)',
  },
  'GET /databases/:id/export.csv': {
    access: 'page.export',
    dbCall: D('GET', '/export.csv?viewId={view}'),
  },
  'GET /databases/:id': { access: 'page.read', dbCall: D('GET') },
  'POST /databases/:id/query': {
    access: 'page.read',
    dbCall: D('POST', '/query', () => ({ viewId: fxView })),
  },
  'POST /databases/:id/properties': {
    access: 'db.edit',
    dbCall: D('POST', '/properties', { name: '대조 속성', type: 'text' }),
  },
  'GET /databases/:id/properties/deleted': {
    access: 'db.edit',
    dbCall: D('GET', '/properties/deleted'),
  },
  'PATCH /databases/:id/properties/:pid': { access: 'db.edit', why: '없는 속성 404 (m4-database)' },
  'DELETE /databases/:id/properties/:pid': { access: 'db.edit', why: '없는 속성 404' },
  'POST /databases/:id/properties/:pid/restore': { access: 'db.edit', why: '없는 속성 404' },
  'GET /databases/:id/properties/:pid/convert-preview': { access: 'db.edit', why: '없는 속성 404' },
  'POST /databases/:id/properties/:pid/convert': { access: 'db.edit', why: '없는 속성 404' },
  'POST /databases/:id/views': {
    access: 'db.edit',
    dbCall: D('POST', '/views', { name: '대조 보기', type: 'table' }),
  },
  'PUT /databases/:id/views/order': { access: 'db.edit', why: '모든 보기를 넣어야 (m4-database)' },
  'PATCH /databases/:id/views/:vid': { access: 'db.edit', why: '없는 보기 404' },
  'DELETE /databases/:id/views/:vid': { access: 'db.edit', why: '없는 보기 404' },
  'POST /databases/:id/views/:vid/move-row': { access: 'db.edit', why: '없는 보기·행 404' },
  'POST /databases/:id/rows': { access: 'db.edit', dbCall: D('POST', '/rows', {}) },
  'GET /databases/:id/rows/:rowId': { access: 'page.read', why: '없는 행·다른 DB의 행 404' },
  'PATCH /databases/:id/rows/:rowId/values': { access: 'db.edit', why: '없는 행 404' },
  'POST /databases/:id/rows/bulk': {
    access: 'db.edit',
    dbCall: D('POST', '/rows/bulk', () => ({ action: 'delete', rowIds: [uuidv7()] })),
  },
  'GET /databases/:id/row-templates': { access: 'page.read', dbCall: D('GET', '/row-templates') },
  'POST /databases/:id/row-templates': {
    access: 'db.edit',
    dbCall: D('POST', '/row-templates', { name: '대조 템플릿' }),
  },
  'PATCH /databases/:id/row-templates/:tid': { access: 'db.edit', why: '없는 템플릿 404' },
  'DELETE /databases/:id/row-templates/:tid': { access: 'db.edit', why: '없는 템플릿 404' },
  // M5 가져오기·내보내기 (IO-01~06) — 작업은 만든 사람만 (남의 작업 404, m5-io)
  'POST /imports/uploads': { access: 'member', why: '올린 사람만 쓰는 uploadId' },
  'POST /imports': {
    access: 'member',
    why: '서비스: 대상 위치 page.edit·page.import (볼 수 없으면 404, m5-io)',
  },
  'GET /imports': { access: 'member', why: '내 작업만' },
  'GET /imports/:id': { access: 'member', why: '만든 사람만 (m5-io)' },
  'POST /imports/:id/retry': { access: 'member', why: '만든 사람만 + 위치 권한 다시 확인' },
  'POST /exports': {
    access: 'page.export',
    pageCall: (pid) => ({
      method: 'POST',
      url: '/exports',
      body: { kind: 'markdown', pageId: pid },
    }),
  },
  'GET /exports': { access: 'member', why: '내 작업만' },
  'GET /exports/:id': { access: 'member', why: '만든 사람만 (m5-io)' },
  'POST /exports/:id/retry': { access: 'member', why: '만든 사람만 + page.export 다시 확인' },
  'GET /exports/:id/download': { access: 'member', why: '만든 사람만, 결과 24시간 (m5-io)' },
  'GET /files/:id/url': {
    access: 'member',
    why: '서비스: 첨부 페이지 page.read',
    fileCall: (id) => ({ method: 'GET', url: `/files/${id}/url` }),
  },
};

const NEST_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'ALL', 'OPTIONS', 'HEAD'];

let h: Harness;
let routes: string[] = [];
let outsider: Session; // 영업 멤버 (IT 보안 비멤버)
let insider: Session; // IT 보안 멤버
let hidden: string; // IT 보안 페이지
let closedTs: string; // 비공개 팀스페이스
let hiddenFile: string;
let hiddenComment: string;
let hiddenThread: string;
let hiddenVersion: string;
let hiddenTrash: string;
let hiddenDb: string;

function parsePrintRoutes(tree: string): string[] {
  const out: string[] = [];
  const stack: string[] = [];
  for (const line of tree.split('\n')) {
    const m = /^([│ ]*)[├└]── (\S+)(?: \(([^)]*)\))?/.exec(line);
    if (!m) continue;
    const depth = m[1]!.length / 4;
    stack.length = depth;
    stack.push(m[2]!);
    if (!m[3]) continue;
    for (const method of m[3].split(',').map((s) => s.trim()))
      if (method !== 'HEAD' && method !== 'OPTIONS') out.push(`${method} ${stack.join('')}`);
  }
  return out;
}

function nestRoutes(): Map<string, PermMeta | undefined> {
  const container = h.app.get(ModulesContainer, { strict: false });
  const out = new Map<string, PermMeta | undefined>();
  const join = (...parts: string[]) =>
    `/${parts
      .flatMap((p) => p.split('/'))
      .filter(Boolean)
      .join('/')}`;
  for (const mod of container.values())
    for (const wrapper of mod.controllers.values()) {
      const cls = wrapper.metatype as (new (...a: unknown[]) => unknown) | undefined;
      if (!cls) continue;
      const bases = [Reflect.getMetadata(PATH_METADATA, cls) ?? ''].flat() as string[];
      for (const name of Object.getOwnPropertyNames(cls.prototype)) {
        const fn = (cls.prototype as Record<string, unknown>)[name] as object;
        const paths = Reflect.getMetadata(PATH_METADATA, fn);
        const method = Reflect.getMetadata(METHOD_METADATA, fn);
        if (paths === undefined || method === undefined) continue;
        const meta = (Reflect.getMetadata(PERM_META, fn) ?? Reflect.getMetadata(PERM_META, cls)) as
          PermMeta | undefined;
        for (const b of bases)
          for (const p of [paths].flat() as string[])
            out.set(`${NEST_METHODS[method]} ${join(b, p)}`, meta);
      }
    }
  return out;
}

beforeAll(async () => {
  h = await startHarness({ storage: true });
  routes = parsePrintRoutes(
    h.app.getHttpAdapter().getInstance().printRoutes({ commonPrefix: false }),
  )
    .map((r) => r.replace(' /api/v1', ' '))
    .map((r) => r.replace(/ \/$/, ' /'))
    .sort();
  outsider = await login(h, 'kang.dongwook');
  insider = await login(h, 'han.yuna');
  hidden = await pageId(h, '보안 정책');
  closedTs = (await h.conn.pool.query(`SELECT id FROM teamspaces WHERE name = 'IT 보안'`)).rows[0]
    .id;
  fxTarget = await pageId(h, '사고 대응 절차');
  fxSubject = await userId(h, 'kwon.nari');
  const doc = (
    await h.conn.pool.query('SELECT content_json FROM page_documents WHERE page_id = $1', [hidden])
  ).rows[0];
  fxBlockId = doc.content_json.content.at(-1).attrs.blockId;
  // IT 보안 페이지에 붙은 파일 (insider가 올림)
  const up = await insider.api('POST', '/files/uploads', {
    pageId: hidden,
    name: 'secret-plan.txt',
    size: 3,
    mime: 'text/plain',
  });
  if (up.status !== 201) throw new Error(`upload ${up.status} ${JSON.stringify(up.body)}`);
  const put = await fetch(up.body.upload.url, {
    method: 'PUT',
    headers: up.body.upload.headers,
    body: 'abc',
  });
  if (!put.ok) throw new Error(`put ${put.status}`);
  hiddenFile = up.body.file.id;
  const c = await insider.api('POST', `/pages/${hidden}/comments`, {
    kind: 'page',
    body: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '숨은 댓글' }] }],
    },
  });
  if (c.status !== 201) throw new Error(`comment ${c.status} ${JSON.stringify(c.body)}`);
  hiddenComment = c.body.comment.id;
  hiddenThread = c.body.thread.id;
  const ws = (await h.conn.pool.query('SELECT workspace_id FROM pages WHERE id = $1', [hidden]))
    .rows[0].workspace_id;
  hiddenVersion = (await snapshotPage(h.conn.db, ws, hidden, 'manual', [insider.userId]))!;
  fxTemplate = (
    await h.conn.pool.query(
      `SELECT id FROM templates WHERE scope = 'builtin' AND locale = 'ko' LIMIT 1`,
    )
  ).rows[0].id;
  hiddenDb = await pageId(h, '업무 트래커');
  fxView = (
    await h.conn.pool.query('SELECT id FROM db_views WHERE database_id = $1 LIMIT 1', [hiddenDb])
  ).rows[0].id;
  // insider 개인 공간 페이지를 휴지통으로 (outsider는 볼 수 없다)
  const tp = await insider.api('POST', '/pages', { private: true, title: '숨은 휴지통' });
  if (tp.status !== 201) throw new Error(`page ${tp.status}`);
  hiddenTrash = tp.body.page.id;
  const del = await insider.api('DELETE', `/pages/${hiddenTrash}`);
  if (del.status !== 200) throw new Error(`trash ${del.status} ${JSON.stringify(del.body)}`);
}, 240_000);
afterAll(async () => h?.close());
beforeEach(() => clearRateLimits(h));

describe('PERM-06 모든 경로 권한 분류', () => {
  it('PERM-06 Fastify 경로 = Nest 컨트롤러 경로 = ROUTES 표', () => {
    const nest = [...nestRoutes().keys()].sort();
    expect(routes).toEqual(nest);
    expect(routes).toEqual(Object.keys(ROUTES).sort());
  });

  it('PERM-06 모든 핸들러에 @Perm/@Public이 있고 표와 같다', () => {
    for (const [route, meta] of nestRoutes()) {
      expect(meta, `${route} 분류 없음`).toBeDefined();
      expect(meta!.access, route).toBe(ROUTES[route]!.access);
      if (
        /^(page|trash|db)\./.test(meta!.access) ||
        ['version.read', 'template.save'].includes(meta!.access)
      )
        expect(meta!.page, `${route} 페이지 위치`).toBeDefined();
    }
  });

  it('PERM-06 public 경로는 헬스·로그인·갱신·서명 경로뿐이다', () => {
    expect(
      Object.entries(ROUTES)
        .filter(([, r]) => r.access === 'public')
        .map(([k]) => k)
        .sort(),
    ).toEqual(
      [
        'GET /healthz',
        'GET /readyz',
        'GET /metrics',
        'POST /auth/login',
        'POST /auth/refresh',
        'GET /files/:id/raw',
        'GET /users/:id/avatar',
        'GET /auth/config',
        'GET /auth/oidc/start',
        'GET /auth/oidc/callback',
        'GET /workspaces/:id/logo',
      ].sort(),
    );
  });

  it('PERM-06 public이 아닌 경로는 토큰 없이(또는 위조 토큰으로) 401', async () => {
    for (const route of Object.keys(ROUTES).filter((r) => ROUTES[r]!.access !== 'public')) {
      const [method, path] = route.split(' ') as ['GET', string];
      const url = path.replace(/:\w+/g, () => uuidv7());
      expect((await client(h)(method, url, method === 'GET' ? undefined : {})).status, route).toBe(
        401,
      );
      expect(
        (await client(h, 'forged.token.value')(method, url, method === 'GET' ? undefined : {}))
          .status,
        route,
      ).toBe(401);
    }
  });

  it('PERM-06 페이지·팀스페이스·파일 경로는 볼 수 없는 대상과 없는 대상에 같은 404, 대조군은 404가 아님', async () => {
    const run = (sess: Session, c: Call) => sess.api(c.method, c.url, c.body);
    let checked = 0;
    for (const [route, spec] of Object.entries(ROUTES)) {
      const pairs: Array<[(id: string) => Call, string]> = [];
      if (spec.pageCall) pairs.push([spec.pageCall, hidden]);
      if (spec.tsCall) pairs.push([spec.tsCall, closedTs]);
      if (spec.fileCall) pairs.push([spec.fileCall, hiddenFile]);
      if (spec.commentCall) pairs.push([spec.commentCall, hiddenComment]);
      if (spec.threadCall) pairs.push([spec.threadCall, hiddenThread]);
      if (spec.versionCall) pairs.push([spec.versionCall, hiddenVersion]);
      if (spec.trashCall) pairs.push([spec.trashCall, hiddenTrash]);
      if (spec.dbCall) pairs.push([spec.dbCall, hiddenDb]);
      for (const [mk, target] of pairs) {
        const denied = await run(outsider, mk(target));
        const missing = await run(outsider, mk(uuidv7()));
        expect(denied.status, route).toBe(404);
        expect(missing.status, `${route} 없는 대상`).toBe(404);
        expect(denied.body, route).toEqual(missing.body);
        expect(JSON.stringify(denied.body), route).not.toMatch(
          /보안 정책|IT 보안|secret-plan|숨은 댓글|숨은 휴지통|업무 트래커|방화벽/,
        );
        const ok = await run(insider, mk(target));
        expect(ok.status, `${route} 대조군 ${JSON.stringify(ok.body)}`).not.toBe(404);
        checked++;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(25);
  });

  it('FILE-03 AUTH-04 서명 경로는 서명이 없거나 틀리면 404', async () => {
    const anon = client(h);
    const exp = Math.floor(Date.now() / 1000) + 60;
    expect(
      (await anon('GET', `/files/${hiddenFile}/raw?exp=${exp}&sig=${'a'.repeat(43)}`)).status,
    ).toBe(404);
    expect((await anon('GET', `/files/${hiddenFile}/raw`)).status).toBe(400);
    expect(
      (await anon('GET', `/users/${insider.userId}/avatar?v=1&exp=${exp}&sig=${'a'.repeat(43)}`))
        .status,
    ).toBe(404);
  });

  it('UX-08 base path 접두사가 붙은 경로도 같은 분류로 동작한다', async () => {
    const r = await client(h, outsider.token)('POST', '/code/ports/5280/api/v1/collab/tickets', {
      pageId: hidden,
    });
    expect(r.status).toBe(404);
    const ok = await client(h, undefined, { origin: ORIGIN })(
      'GET',
      '/code/ports/5280/api/v1/healthz',
    );
    expect(ok.status).toBe(200);
  });
});
