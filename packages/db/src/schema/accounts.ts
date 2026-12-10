import { inet, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { citext, createdAt, id, tstz, updatedAt } from './_columns.js';

// 05 §3.1 계정 / 인증
export const users = pgTable('users', {
  id: id(),
  email: citext().notNull(),
  entraOid: text(),
  passwordHash: text(),
  name: text().notNull(),
  nameEn: text(),
  department: text(),
  title: text(),
  avatarKey: text(),
  avatarVersion: integer().notNull().default(0),
  locale: text().$type<'ko' | 'en'>(),
  timezone: text().notNull().default('Asia/Seoul'),
  preferences: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  deactivatedAt: tstz(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const authIdentities = pgTable('auth_identities', {
  id: id(),
  userId: uuid().notNull(),
  provider: text().$type<'entra' | 'mock-oidc'>().notNull(),
  subject: text().notNull(),
  email: citext(),
  createdAt: createdAt(),
});

export type SessionRevokeReason =
  'logout' | 'logout_all' | 'reuse_detected' | 'admin' | 'deactivated';
export const sessions = pgTable('sessions', {
  id: id(),
  userId: uuid().notNull(),
  refreshHash: text().notNull(),
  prevRefreshHash: text(),
  rotatedAt: tstz(),
  familyId: uuid().notNull(),
  device: text(),
  ip: inet(),
  createdAt: createdAt(),
  lastSeenAt: tstz().notNull().defaultNow(),
  expiresAt: tstz().notNull(),
  revokedAt: tstz(),
  revokedReason: text().$type<SessionRevokeReason>(),
});
