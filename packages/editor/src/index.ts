// @libro/editor 코어 — React·DOM 없이 동작한다(서버 collab·worker가 import). React 부분은 '@libro/editor/react'
export {
  BLOCK_COLORS,
  BLOCK_COLOR_TYPES,
  BLOCK_ID_TYPES,
  DEFAULT_CALLOUT_ICON,
  HEADING_LEVELS,
  isBlockColor,
  isBlockColorValue,
  MENTION_KINDS,
  PAGE_REF_KINDS,
  SCHEMA_VERSION,
  YDOC_FRAGMENT,
  YDOC_TITLE,
  type BlockColor,
  type BlockColorValue,
  type MentionKind,
  type PageRefKind,
} from './schema/constants.js';
export {
  createExtensions,
  type CollabOptions,
  type CreateExtensionsOptions,
} from './schema/extensions.js';
export { getSchema } from './schema/schema.js';
export { mentionText } from './schema/nodes/mention.js';
export { isBlockId, newBlockId } from './block-id.js';
export { isAllowedHref, isExternalUrl, pageIdFromHref } from './href.js';
export {
  BLOCK_SEPARATOR,
  extract,
  splitTextContent,
  type Extracted,
  type ExtractedHeading,
  type ExtractedPageLink,
  type ExtractedUserMention,
  type ExtractOptions,
} from './extract.js';
export { sanitize, type SanitizeResult } from './sanitize.js';
export { toMarkdown, type MarkdownOptions } from './convert/markdown.js';
export { renderStaticHtml } from './render-static.js';
export { bookmarkDomain } from './schema/nodes/bookmark.js';
export { CODE_LANGUAGES, lowlight } from './schema/nodes/code-block.js';
export {
  decodeYDoc,
  encodeYDoc,
  jsonToYDoc,
  readTitle,
  replaceContent,
  setTitle,
  yDocToJson,
} from './ydoc.js';
export type { JSONContent } from '@tiptap/core';
