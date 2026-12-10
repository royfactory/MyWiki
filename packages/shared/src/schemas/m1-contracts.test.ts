import { describe, expect, it } from 'vitest';
import { EVENT_CATALOG } from '../events/catalog.js';
import { UpdateMeBody } from './me.js';
import {
  Breadcrumb,
  CreatePageBody,
  DuplicatePageBody,
  MovePageBody,
  MovePreviewQuery,
  PageCover,
  PageDto,
  UpdatePageBody,
} from './page.js';
import { PutFavoritesBody } from './personal.js';
import { AddTeamspaceMembersBody, CreateTeamspaceBody } from './teamspace.js';
import { CreateUploadBody, FileUrlQuery } from './file.js';

const U = '0193a1b2-0000-7000-8000-000000000001';
const V = '0193a1b2-0000-7000-8000-000000000002';

describe('PAGE-01 페이지 생성 계약', () => {
  it('PAGE-01 위치는 parentId | teamspaceId | private 중 정확히 하나', () => {
    expect(CreatePageBody.safeParse({ parentId: U }).success).toBe(true);
    expect(CreatePageBody.safeParse({ teamspaceId: U, title: '회의록' }).success).toBe(true);
    expect(CreatePageBody.safeParse({ private: true }).success).toBe(true);
    expect(CreatePageBody.safeParse({}).success).toBe(false);
    expect(CreatePageBody.safeParse({ parentId: U, teamspaceId: V }).success).toBe(false);
    expect(CreatePageBody.safeParse({ parentId: U, afterId: U, beforeId: V }).success).toBe(false);
  });
  it('PAGE-02 제목은 200자까지', () => {
    expect(CreatePageBody.safeParse({ private: true, title: 'a'.repeat(200) }).success).toBe(true);
    expect(CreatePageBody.safeParse({ private: true, title: 'a'.repeat(201) }).success).toBe(false);
  });
});

describe('PAGE-02·05 페이지 수정 계약', () => {
  it('PAGE-02 아이콘·커버 JSON 형태(05 §3.3), 글꼴 enum, 빈 PATCH는 거부', () => {
    expect(UpdatePageBody.safeParse({ icon: { type: 'emoji', value: '📝' } }).success).toBe(true);
    expect(
      UpdatePageBody.safeParse({ icon: null, cover: { type: 'preset', id: 'gradient-1' } }).success,
    ).toBe(true);
    expect(UpdatePageBody.safeParse({ font: 'serif', locked: true }).success).toBe(true);
    expect(UpdatePageBody.safeParse({ font: 'comic' }).success).toBe(false);
    expect(UpdatePageBody.safeParse({}).success).toBe(false);
    expect(UpdatePageBody.safeParse({ title: 'x' }).success).toBe(false);
    expect(PageCover.safeParse({ type: 'file', fileId: U, offsetY: 120 }).success).toBe(false);
  });
});

describe('PAGE-04·05·06 이동·복제·이동 경로', () => {
  it('PAGE-04 이동 대상과 미리 보기 쿼리', () => {
    expect(MovePageBody.safeParse({ parentId: U, afterId: V }).success).toBe(true);
    expect(MovePageBody.safeParse({ afterId: V }).success).toBe(false);
    expect(MovePreviewQuery.parse({ private: 'true' })).toEqual({ private: true });
    expect(MovePreviewQuery.safeParse({ parentId: U, teamspaceId: V }).success).toBe(false);
  });
  it('PAGE-05 복제는 위치가 없으면 원본 옆, 하위 포함 기본 true', () => {
    expect(DuplicatePageBody.parse({})).toEqual({ includeChildren: true });
    expect(DuplicatePageBody.safeParse({ parentId: U, private: true }).success).toBe(false);
  });
  it('PAGE-06 볼 수 없는 상위는 제목 없이 hidden', () => {
    const b = Breadcrumb.parse({
      root: { type: 'teamspace', id: U, name: '경영지원', icon: '🏢' },
      items: [{ hidden: true }, { hidden: false, id: V, title: '현재', icon: null, kind: 'page' }],
    });
    expect(b.items[0]).toEqual({ hidden: true });
    expect(
      Breadcrumb.safeParse({ root: { type: 'shared' }, items: [{ hidden: true, title: 'x' }] }).data
        ?.items[0],
    ).toEqual({
      hidden: true,
    });
  });
  it('PERM-06 allowedActions는 액션 표의 이름만', () => {
    const shape = PageDto.shape.allowedActions;
    expect(shape.safeParse(['page.read', 'page.edit']).success).toBe(true);
    expect(shape.safeParse(['page.hack']).success).toBe(false);
  });
});

describe('WS-02·03 팀스페이스', () => {
  it('WS-02 이름 1~50자, 기본값(공개, 멤버 edit, 비멤버 view)', () => {
    expect(CreateTeamspaceBody.parse({ name: ' 품질팀 ' })).toEqual({
      name: '품질팀',
      visibility: 'open',
      memberRole: 'edit',
      nonmemberRole: 'view',
    });
    expect(CreateTeamspaceBody.safeParse({ name: '' }).success).toBe(false);
    expect(CreateTeamspaceBody.safeParse({ name: 'a'.repeat(51) }).success).toBe(false);
  });
  it('WS-03 그룹은 소유자가 될 수 없다', () => {
    expect(
      AddTeamspaceMembersBody.safeParse({
        members: [{ subjectType: 'group', subjectId: U, role: 'owner' }],
      }).success,
    ).toBe(false);
    expect(
      AddTeamspaceMembersBody.parse({ members: [{ subjectType: 'user', subjectId: U }] })
        .members[0]!.role,
    ).toBe('member');
  });
});

describe('PAGE-07 · FILE · AUTH-04', () => {
  it('PAGE-07 즐겨찾기는 전체 목록 교체', () => {
    expect(PutFavoritesBody.safeParse({ pageIds: [U, V] }).success).toBe(true);
  });
  it('FILE-01 업로드 요청 검증, FILE-03 URL 쿼리 기본값', () => {
    expect(
      CreateUploadBody.safeParse({ pageId: U, name: 'a.png', size: 10, mime: 'IMAGE/PNG' }).data
        ?.mime,
    ).toBe('image/png');
    expect(
      CreateUploadBody.safeParse({ pageId: U, name: '../x', size: 10, mime: 'image/png' }).success,
    ).toBe(false);
    expect(
      CreateUploadBody.safeParse({ pageId: U, name: 'a', size: 0, mime: 'image/png' }).success,
    ).toBe(false);
    expect(FileUrlQuery.parse({})).toEqual({ variant: 'original' });
  });
  it('AUTH-04 프로필은 언어·시간대만 바꾼다', () => {
    expect(UpdateMeBody.safeParse({ locale: 'en', timezone: 'Asia/Seoul' }).success).toBe(true);
    expect(UpdateMeBody.safeParse({ locale: null }).success).toBe(true);
    expect(UpdateMeBody.safeParse({ name: '홍길동' }).success).toBe(false);
    expect(UpdateMeBody.safeParse({ timezone: 'not a zone!' }).success).toBe(false);
  });
});

describe('RT-01 트리 갱신 이벤트', () => {
  const item = {
    id: U,
    parentId: null,
    teamspaceId: V,
    title: '새 페이지',
    icon: null,
    kind: 'page',
    sortKey: 'a0',
    inherit: true,
    locked: false,
  };
  it('PAGE-01 page.created는 트리 항목(hasChildren 제외)을 싣는다', () => {
    expect(EVENT_CATALOG['page.created'].data.safeParse({ page: item }).success).toBe(true);
    expect(EVENT_CATALOG['page.created'].data.safeParse({ page: { id: U } }).success).toBe(false);
  });
  it('PAGE-04 page.moved는 이전·새 위치와 새 트리 항목', () => {
    const r = EVENT_CATALOG['page.moved'].data.safeParse({
      pageId: U,
      from: { parentId: null, teamspaceId: V, ownerUserId: null },
      to: { parentId: V, teamspaceId: V, ownerUserId: null },
      sortKey: 'a1',
      page: { ...item, parentId: V },
      descendantCount: 3,
    });
    expect(r.success).toBe(true);
  });
  it('VER-04 page.trashed는 루트·부모만 (하위 ID는 버린다)', () => {
    const t = EVENT_CATALOG['page.trashed'].data.parse({
      rootId: U,
      parentId: null,
      teamspaceId: V,
      pageIds: [U],
    } as never);
    expect(t).toEqual({ rootId: U, parentId: null, teamspaceId: V });
  });
  it('PAGE-04 page.removed_from_tree는 제목·아이콘을 싣지 않는다', () => {
    const d = EVENT_CATALOG['page.removed_from_tree'].data.parse({
      pageId: U,
      fromParentId: V,
      teamspaceId: null,
      title: '비밀',
    } as never);
    expect(d).toEqual({ pageId: U, fromParentId: V, teamspaceId: null });
  });
  it('PAGE-02 page.updated changes는 알려진 필드만', () => {
    const d = EVENT_CATALOG['page.updated'].data;
    expect(
      d.safeParse({ pageId: U, changes: { icon: { type: 'emoji', value: '🎉' }, font: 'mono' } })
        .success,
    ).toBe(true);
    expect(d.parse({ pageId: U, changes: { secret: 'x' } as never }).changes).toEqual({});
  });
});
