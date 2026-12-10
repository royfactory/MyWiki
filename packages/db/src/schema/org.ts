import { jsonb, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import type {
  NonmemberRole,
  PageRole,
  TeamspaceMemberRole,
  TeamspaceVisibility,
  WorkspaceRole,
} from '@libro/shared';
import { citext, createdAt, id, tstz } from './_columns.js';

// 05 §3.2 조직
export const workspaces = pgTable('workspaces', {
  id: id(),
  name: text().notNull(),
  slug: citext().notNull(),
  logoKey: text(),
  settings: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  createdAt: createdAt(),
});

export const workspaceMembers = pgTable(
  'workspace_members',
  {
    workspaceId: uuid().notNull(),
    userId: uuid().notNull(),
    role: text().$type<WorkspaceRole>().notNull(),
    deactivatedAt: tstz(),
    joinedAt: tstz().notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
);

export const teamspaces = pgTable('teamspaces', {
  id: id(),
  workspaceId: uuid().notNull(),
  name: text().notNull(),
  icon: text(),
  description: text(),
  visibility: text().$type<TeamspaceVisibility>().notNull(),
  memberRole: text().$type<PageRole>().notNull().default('edit'),
  nonmemberRole: text().$type<NonmemberRole>().notNull().default('view'),
  archivedAt: tstz(),
  deletedAt: tstz(),
  createdBy: uuid(),
  createdAt: createdAt(),
});

export const teamspaceMembers = pgTable(
  'teamspace_members',
  {
    teamspaceId: uuid().notNull(),
    subjectType: text().$type<'user' | 'group'>().notNull(),
    subjectId: uuid().notNull(),
    role: text().$type<TeamspaceMemberRole>().notNull(),
    addedBy: uuid(),
    addedAt: tstz().notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.teamspaceId, t.subjectType, t.subjectId] })],
);

export const groups = pgTable('groups', {
  id: id(),
  workspaceId: uuid().notNull(),
  name: text().notNull(),
  externalId: text(),
  createdAt: createdAt(),
});

export const groupMembers = pgTable(
  'group_members',
  { groupId: uuid().notNull(), userId: uuid().notNull() },
  (t) => [primaryKey({ columns: [t.groupId, t.userId] })],
);
