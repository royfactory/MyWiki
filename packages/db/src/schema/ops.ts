import { bigint, inet, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, tstz } from './_columns.js';

// 05 §3.14 실시간 · 작업 · 감사
export const workspaceEventCounters = pgTable('workspace_event_counters', {
  workspaceId: uuid().primaryKey(),
  seq: bigint({ mode: 'number' }).notNull().default(0),
});

export const events = pgTable('events', {
  workspaceId: uuid().notNull(),
  seq: bigint({ mode: 'number' }).notNull(),
  type: text().notNull(),
  pageIds: uuid().array().notNull().default([]),
  userIds: uuid().array().notNull().default([]),
  data: jsonb().notNull().default({}),
  createdAt: createdAt(),
});

export const jobs = pgTable('jobs', {
  id: id(),
  workspaceId: uuid(),
  type: text().notNull(),
  payload: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  runAt: tstz().notNull().defaultNow(),
  attempts: integer().notNull().default(0),
  lockedAt: tstz(),
  lockedBy: text(),
  lastError: text(),
  dedupeKey: text(),
  deadAt: tstz(),
  createdAt: createdAt(),
});

export const auditLogs = pgTable('audit_logs', {
  id: id(),
  workspaceId: uuid().notNull(),
  actorId: uuid(),
  action: text().notNull(),
  targetType: text(),
  targetId: uuid(),
  data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  ip: inet(),
  createdAt: createdAt(),
});
