import { integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, tstz } from './_columns.js';

// 05 §3.9 개인 데이터
export const favorites = pgTable('favorites', {
  userId: uuid().notNull(),
  pageId: uuid().notNull(),
  workspaceId: uuid().notNull(),
  sortKey: text().notNull(),
  createdAt: createdAt(),
});

export const pageVisits = pgTable('page_visits', {
  userId: uuid().notNull(),
  pageId: uuid().notNull(),
  workspaceId: uuid().notNull(),
  visitedAt: tstz().notNull().defaultNow(),
  visitCount: integer().notNull().default(1),
});

export const userTreeState = pgTable('user_tree_state', {
  userId: uuid().notNull(),
  workspaceId: uuid().notNull(),
  expanded: jsonb().$type<string[]>().notNull().default([]),
  teamspaceOrder: text().array().notNull().default([]),
  hiddenTeamspaces: uuid().array().notNull().default([]),
  toggleState: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: tstz().notNull().defaultNow(),
});
