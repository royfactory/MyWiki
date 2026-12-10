import { hash } from '@node-rs/argon2';
import { eq, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { splitText, type MinimalBlock, type PageRole } from '@libro/shared';
import type { Database, Transaction } from '../client.js';
import {
  dbProperties,
  dbValues,
  dbViews,
  favorites,
  groupMembers,
  groups,
  pageDocuments,
  pageFollowers,
  pageGrants,
  pages,
  searchDocs,
  teamspaceMembers,
  teamspaces,
  templates,
  users,
  workspaceEventCounters,
  workspaceMembers,
  workspaces,
} from '../schema/index.js';
import { nthSortKey, treeFieldsFor, type TreeParent } from '../tree/paths.js';
import { buildSeedDocument } from './document.js';
import { BUILTIN_TEMPLATES } from './templates.js';
import {
  DEFAULT_SEED_PASSWORD,
  DEPARTMENTS,
  SEED_DATABASE,
  SEED_EMAIL_DOMAIN,
  SEED_PRIVATE_PAGES,
  SEED_TEAMSPACES,
  SEED_USERS,
  SEED_WORKSPACE,
  type SeedPage,
} from './data.js';

export interface SeedOptions {
  password?: string;
  log?: (m: string) => void;
}
export interface SeedResult {
  skipped: boolean;
  workspaceId: string;
  users: number;
  pages: number;
}

/**
 * 05 §6 개발 시드. 이미 워크스페이스(slug sae-a)가 있으면 아무것도 하지 않는다(여러 번 실행해도 안전).
 * 전체가 한 트랜잭션이라 중간에 실패하면 아무것도 남지 않는다.
 */
export async function seed(db: Database, opts: SeedOptions = {}): Promise<SeedResult> {
  const log = opts.log ?? (() => {});
  const [existing] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.slug, SEED_WORKSPACE.slug));
  if (existing) {
    log(`이미 시드가 있습니다 (워크스페이스 ${SEED_WORKSPACE.slug}). 건너뜁니다`);
    return { skipped: true, workspaceId: existing.id, users: 0, pages: 0 };
  }
  const passwordHash = await hash(opts.password ?? DEFAULT_SEED_PASSWORD);
  return db.transaction(async (tx) => {
    const ws = uuidv7();
    await tx
      .insert(workspaces)
      .values({ id: ws, name: SEED_WORKSPACE.name, slug: SEED_WORKSPACE.slug, settings: {} });
    await tx.insert(workspaceEventCounters).values({ workspaceId: ws, seq: 0 });

    // 사용자 12명
    const userIds = new Map<string, string>();
    for (const u of SEED_USERS) {
      const id = uuidv7();
      userIds.set(u.handle, id);
      await tx.insert(users).values({
        id,
        email: `${u.handle}@${SEED_EMAIL_DOMAIN}`,
        passwordHash,
        name: u.name,
        nameEn: u.nameEn,
        department: u.department,
        title: u.title,
        locale: 'ko',
      });
      await tx.insert(workspaceMembers).values({ workspaceId: ws, userId: id, role: u.role });
    }
    const uid = (handle: string) => {
      const id = userIds.get(handle);
      if (!id) throw new Error(`시드 사용자 없음: ${handle}`);
      return id;
    };
    log(`users ${SEED_USERS.length}`);

    // 그룹 4개(부서)
    const groupIds = new Map<string, string>();
    for (const d of DEPARTMENTS) {
      const id = uuidv7();
      groupIds.set(d, id);
      await tx.insert(groups).values({ id, workspaceId: ws, name: d });
      const members = SEED_USERS.filter((u) => u.department === d).map((u) => ({
        groupId: id,
        userId: uid(u.handle),
      }));
      if (members.length) await tx.insert(groupMembers).values(members);
    }

    let pageCount = 0;
    const ctx: PageCtx = { tx, ws, uid, groupIds, counter: () => ++pageCount };
    const tsIds = new Map<string, string>();
    const pageByTitle = new Map<string, string>();

    // 팀스페이스 4개 (공개 3, 비공개 1) + 페이지 트리
    for (const t of SEED_TEAMSPACES) {
      const tsId = uuidv7();
      tsIds.set(t.name, tsId);
      const owner = uid(t.owner);
      await tx.insert(teamspaces).values({
        id: tsId,
        workspaceId: ws,
        name: t.name,
        icon: t.icon,
        description: t.description,
        visibility: t.visibility,
        createdBy: owner,
      });
      await tx.insert(teamspaceMembers).values([
        { teamspaceId: tsId, subjectType: 'user', subjectId: owner, role: 'owner', addedBy: owner },
        {
          teamspaceId: tsId,
          subjectType: 'group',
          subjectId: groupIds.get(t.memberGroup)!,
          role: 'member',
          addedBy: owner,
        },
      ]);
      await insertTree(
        ctx,
        { teamspaceId: tsId, ownerUserId: null, createdBy: owner },
        null,
        t.pages,
        pageByTitle,
      );
    }
    // 개인 공간
    for (const pp of SEED_PRIVATE_PAGES) {
      const owner = uid(pp.owner);
      await insertTree(
        ctx,
        { teamspaceId: null, ownerUserId: owner, createdBy: owner },
        null,
        [pp],
        pageByTitle,
      );
    }

    // DB 예시: 업무 트래커 (상태·담당자·마감일)
    const dbPageId = pageByTitle.get(SEED_DATABASE.title)!;
    await tx.update(pages).set({ kind: 'database' }).where(eq(pages.id, dbPageId));
    await tx.update(searchDocs).set({ kind: 'database' }).where(eq(searchDocs.pageId, dbPageId));
    const optionIds = SEED_DATABASE.statusOptions.map(() => uuidv7());
    const props = {
      title: uuidv7(),
      status: uuidv7(),
      assignee: uuidv7(),
      due: uuidv7(),
    };
    await tx.insert(dbProperties).values([
      {
        id: props.title,
        databaseId: dbPageId,
        workspaceId: ws,
        name: '이름',
        type: 'title',
        sortKey: nthSortKey(0),
      },
      {
        id: props.status,
        databaseId: dbPageId,
        workspaceId: ws,
        name: '상태',
        type: 'status',
        sortKey: nthSortKey(1),
        config: {
          options: SEED_DATABASE.statusOptions.map((name, i) => ({
            id: optionIds[i],
            name,
            color: ['gray', 'blue', 'green'][i],
            group: (['todo', 'in_progress', 'done'] as const)[i],
          })),
        },
      },
      {
        id: props.assignee,
        databaseId: dbPageId,
        workspaceId: ws,
        name: '담당자',
        type: 'person',
        sortKey: nthSortKey(2),
      },
      {
        id: props.due,
        databaseId: dbPageId,
        workspaceId: ws,
        name: '마감일',
        type: 'date',
        sortKey: nthSortKey(3),
      },
    ]);
    await tx.insert(dbViews).values({
      id: uuidv7(),
      databaseId: dbPageId,
      workspaceId: ws,
      name: '표',
      type: 'table',
      sortKey: nthSortKey(0),
      config: {
        visibleProps: Object.values(props),
        sorts: [{ propertyId: props.due, dir: 'asc' }],
      },
    });
    const [dbPage] = await tx.select().from(pages).where(eq(pages.id, dbPageId));
    for (const [i, r] of SEED_DATABASE.rows.entries()) {
      const rowId = await insertPage(ctx, {
        teamspaceId: dbPage!.teamspaceId,
        ownerUserId: null,
        createdBy: uid('lim.junho'),
        parent: dbPage!,
        sortKey: nthSortKey(i),
        page: { title: r.title, icon: '📌', blocks: [] },
        kind: 'row',
        databaseId: dbPageId,
      });
      const optIdx = SEED_DATABASE.statusOptions.indexOf(r.status as never);
      const assignee = uid(r.assignee);
      await tx.insert(dbValues).values([
        {
          rowId,
          propertyId: props.status,
          databaseId: dbPageId,
          workspaceId: ws,
          value: optionIds[optIdx],
          vText: r.status,
          vIds: [optionIds[optIdx]!],
        },
        {
          rowId,
          propertyId: props.assignee,
          databaseId: dbPageId,
          workspaceId: ws,
          value: [assignee],
          vIds: [assignee],
        },
        {
          rowId,
          propertyId: props.due,
          databaseId: dbPageId,
          workspaceId: ws,
          value: { start: r.due },
          vDate: new Date(`${r.due}T00:00:00+09:00`),
        },
      ]);
    }

    // 기본 템플릿 5종 × ko/en (TPL-01)
    for (const t of BUILTIN_TEMPLATES)
      for (const locale of ['ko', 'en'] as const) {
        const v = t[locale];
        await tx.insert(templates).values({
          workspaceId: ws,
          scope: 'builtin',
          builtinKey: t.key,
          name: v.name,
          description: v.description,
          icon: { type: 'emoji', value: t.icon },
          locale,
          title: v.title,
          contentJson: { type: 'doc', content: v.blocks } as unknown as Record<string, unknown>,
        });
      }

    // 즐겨찾기 예시 (admin)
    const favs = ['회사 규정', '주간 회의록'].map((title) => pageByTitle.get(title)!);
    await tx.insert(favorites).values(
      favs.map((pageId, i) => ({
        userId: uid('admin'),
        pageId,
        workspaceId: ws,
        sortKey: nthSortKey(i),
      })),
    );

    log(
      `teamspaces ${SEED_TEAMSPACES.length}, pages ${pageCount}, templates ${BUILTIN_TEMPLATES.length * 2}`,
    );
    return { skipped: false, workspaceId: ws, users: SEED_USERS.length, pages: pageCount };
  });
}

interface PageCtx {
  tx: Transaction;
  ws: string;
  uid: (handle: string) => string;
  groupIds: Map<string, string>;
  counter: () => number;
}
interface Scope {
  teamspaceId: string | null;
  ownerUserId: string | null;
  createdBy: string;
}

async function insertTree(
  ctx: PageCtx,
  scope: Scope,
  parent: (TreeParent & { teamspaceId: string | null }) | null,
  list: SeedPage[],
  byTitle: Map<string, string>,
) {
  for (const [i, page] of list.entries()) {
    const id = await insertPage(ctx, {
      ...scope,
      parent,
      sortKey: nthSortKey(i),
      page,
      kind: 'page',
      databaseId: null,
    });
    byTitle.set(page.title, id);
    if (page.children?.length) {
      const [row] = await ctx.tx.select().from(pages).where(eq(pages.id, id));
      await insertTree(ctx, scope, row!, page.children, byTitle);
    }
  }
}

/** pages + page_documents + search_docs + 작성자 팔로우 + 직접 부여 (05 §4.1과 같은 순서) */
async function insertPage(
  ctx: PageCtx,
  o: Scope & {
    parent: TreeParent | null;
    sortKey: string;
    page: SeedPage;
    kind: 'page' | 'row';
    databaseId: string | null;
  },
): Promise<string> {
  const { tx, ws } = ctx;
  const id = uuidv7();
  const inherit = o.page.inherit !== false;
  const tree = treeFieldsFor(o.parent, id, inherit);
  const blocks: MinimalBlock[] = o.page.blocks;
  const built = buildSeedDocument({ type: 'doc', content: blocks }, o.page.title);
  await tx.insert(pages).values({
    id,
    workspaceId: ws,
    teamspaceId: o.teamspaceId,
    ownerUserId: o.ownerUserId,
    parentId: o.parent?.id ?? null,
    sortKey: o.sortKey,
    kind: o.kind,
    databaseId: o.databaseId,
    title: o.page.title,
    icon: { type: 'emoji', value: o.page.icon },
    inherit,
    ...tree,
    createdBy: o.createdBy,
    updatedBy: o.createdBy,
  });
  await tx.insert(pageDocuments).values({
    pageId: id,
    workspaceId: ws,
    ydocState: built.ydocState,
    contentJson: built.contentJson as unknown as Record<string, unknown>,
    textContent: built.textContent,
    docVersion: 1,
    byteSize: built.byteSize,
    contentHash: built.contentHash,
    updatedBy: o.createdBy,
  });
  await tx.insert(searchDocs).values({
    pageId: id,
    workspaceId: ws,
    teamspaceId: o.teamspaceId,
    kind: o.kind,
    title: o.page.title,
    ...(() => {
      const t = splitText(built.textContent);
      return { bodyText: t.bodyText, blockOffsets: t.offsets, blockIds: t.blockIds };
    })(),
    createdBy: o.createdBy,
    editorIds: [o.createdBy],
    inheritPath: tree.inheritPath,
    boundaryPageId: tree.boundaryPageId,
    ownerUserId: o.ownerUserId,
  });
  await tx
    .insert(pageFollowers)
    .values({ pageId: id, userId: o.createdBy, workspaceId: ws, reason: 'created' });
  for (const g of o.page.grants ?? []) {
    const [kind, ref] = g.subject.split(':') as [string, string | undefined];
    const subject =
      kind === 'user'
        ? { subjectType: 'user' as const, subjectId: ctx.uid(ref!) }
        : kind === 'group'
          ? { subjectType: 'group' as const, subjectId: ctx.groupIds.get(ref!)! }
          : kind === 'teamspace'
            ? { subjectType: 'teamspace' as const, subjectId: o.teamspaceId! }
            : { subjectType: 'workspace' as const, subjectId: ws };
    await tx.insert(pageGrants).values({
      workspaceId: ws,
      pageId: id,
      ...subject,
      role: g.role as PageRole,
      copiedFromInherit: g.copied ?? false,
      createdBy: o.createdBy,
    });
  }
  ctx.counter();
  return id;
}

/** 모든 데이터를 지운다 (`db:seed --reset`). 사람에게 먼저 묻는다 — 로컬 데이터가 사라진다 */
export async function resetData(db: Database): Promise<void> {
  const { rows } = await db.execute<{ tablename: string }>(
    sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'libro_migrations'`,
  );
  if (rows.length === 0) return;
  const list = rows.map((r) => `"${r.tablename}"`).join(', ');
  await db.execute(sql.raw(`TRUNCATE ${list} CASCADE`));
}
