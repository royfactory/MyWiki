import type { JSONContent } from '@tiptap/core';
import type { Schema } from '@tiptap/pm/model';
import {
  prosemirrorJSONToYDoc,
  prosemirrorJSONToYXmlFragment,
  yXmlFragmentToProsemirrorJSON,
} from 'y-prosemirror';
import * as Y from 'yjs';
import { YDOC_FRAGMENT, YDOC_TITLE } from './schema/constants.js';
import { getSchema } from './schema/schema.js';

// ProseMirror JSON ↔ Y.Doc (04 §5.2, §6.3~6.4). 본문은 XmlFragment `default`, 제목은 Y.Text `title`.
// 서버(collab 저장·내부 명령, worker 가져오기)와 테스트가 쓴다.

const EMPTY_DOC: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] };

/** 새 Y.Doc 만들기 (가져오기·템플릿·시드) */
export function jsonToYDoc(
  json: JSONContent = EMPTY_DOC,
  title = '',
  schema: Schema = getSchema(),
): Y.Doc {
  const doc = prosemirrorJSONToYDoc(schema, json, YDOC_FRAGMENT);
  if (title) doc.getText(YDOC_TITLE).insert(0, title);
  return doc;
}

/** Y.Doc → ProseMirror JSON (content_json) */
export function yDocToJson(doc: Y.Doc): JSONContent {
  return yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(YDOC_FRAGMENT)) as JSONContent;
}

export const readTitle = (doc: Y.Doc): string => doc.getText(YDOC_TITLE).toString();

/** 제목 전체 바꾸기 (한 트랜잭션) */
export function setTitle(doc: Y.Doc, title: string, origin?: unknown): void {
  doc.transact(() => {
    const t = doc.getText(YDOC_TITLE);
    t.delete(0, t.length);
    if (title) t.insert(0, title);
  }, origin);
}

/**
 * 04 §6.4 replace_content: Y.Doc을 새로 만들지 않고 기존 fragment를 새 내용으로 맞춘다
 * (차이만 바뀌므로 열린 클라이언트가 끊기지 않는다). origin = actorId
 */
export function replaceContent(
  doc: Y.Doc,
  json: JSONContent,
  origin?: unknown,
  schema: Schema = getSchema(),
): void {
  doc.transact(() => {
    prosemirrorJSONToYXmlFragment(schema, json, doc.getXmlFragment(YDOC_FRAGMENT));
  }, origin);
}

/** 업데이트 바이너리(ydoc_state) ↔ Y.Doc */
export const encodeYDoc = (doc: Y.Doc): Uint8Array => Y.encodeStateAsUpdate(doc);
export function decodeYDoc(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc;
}
