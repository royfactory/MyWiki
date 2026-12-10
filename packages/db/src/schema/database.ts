import { boolean, jsonb, numeric, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { bytea, createdAt, id, tstz } from './_columns.js';

// 05 §3.8 데이터베이스
export const DB_PROPERTY_TYPES = [
  'title',
  'text',
  'number',
  'select',
  'multi_select',
  'status',
  'date',
  'person',
  'checkbox',
  'url',
  'created_time',
  'created_by',
  'updated_time',
  'updated_by',
] as const;
export type DbPropertyType = (typeof DB_PROPERTY_TYPES)[number];

export const dbProperties = pgTable('db_properties', {
  id: id(),
  databaseId: uuid().notNull(),
  workspaceId: uuid().notNull(),
  name: text().notNull(),
  type: text().$type<DbPropertyType>().notNull(),
  config: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  sortKey: text().notNull(),
  deletedAt: tstz(),
  converting: boolean().notNull().default(false),
  createdAt: createdAt(),
});

export const dbValues = pgTable('db_values', {
  rowId: uuid().notNull(),
  propertyId: uuid().notNull(),
  databaseId: uuid().notNull(),
  workspaceId: uuid().notNull(),
  value: jsonb().notNull(),
  vText: text(),
  vNum: numeric(),
  vDate: tstz(),
  vDateEnd: tstz(),
  vBool: boolean(),
  vIds: text().array(),
  updatedAt: tstz().notNull().defaultNow(),
  updatedBy: uuid(),
});

export const dbViews = pgTable('db_views', {
  id: id(),
  databaseId: uuid().notNull(),
  workspaceId: uuid().notNull(),
  name: text().notNull(),
  type: text().$type<'table' | 'board'>().notNull(),
  config: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  sortKey: text().notNull(),
  createdAt: createdAt(),
});

export const dbViewRowOrders = pgTable('db_view_row_orders', {
  viewId: uuid().notNull(),
  rowId: uuid().notNull(),
  groupKey: text().notNull().default(''),
  sortKey: text().notNull(),
});

export const dbRowTemplates = pgTable('db_row_templates', {
  id: id(),
  databaseId: uuid().notNull(),
  workspaceId: uuid().notNull(),
  name: text().notNull(),
  contentJson: jsonb().$type<Record<string, unknown>>().notNull(),
  ydocState: bytea(),
  defaultValues: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  isDefault: boolean().notNull().default(false),
  sortKey: text().notNull(),
  createdAt: createdAt(),
});
