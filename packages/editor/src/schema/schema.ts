import { getSchema as tiptapGetSchema } from '@tiptap/core';
import type { Schema } from '@tiptap/pm/model';
import { createExtensions } from './extensions.js';

let cached: Schema | null = null;

/** 서버(collab 저장 검증·worker 변환)와 웹이 같이 쓰는 ProseMirror 스키마 */
export function getSchema(): Schema {
  cached ??= tiptapGetSchema(createExtensions());
  return cached;
}
