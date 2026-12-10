import { Extension, type AnyExtension, type Extensions, type Node } from '@tiptap/core';
import { Collaboration, isChangeOrigin } from '@tiptap/extension-collaboration';
import { CollaborationCaret } from '@tiptap/extension-collaboration-caret';
import { Details, DetailsContent, DetailsSummary } from '@tiptap/extension-details';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Placeholder } from '@tiptap/extension-placeholder';
import { TableKit } from '@tiptap/extension-table';
import { UniqueID } from '@tiptap/extension-unique-id';
import { StarterKit } from '@tiptap/starter-kit';
import type * as Y from 'yjs';
import { newBlockId } from '../block-id.js';
import { isAllowedHref } from '../href.js';
import { dataAttr } from './attrs.js';
import {
  BLOCK_COLOR_TYPES,
  BLOCK_ID_TYPES,
  HEADING_LEVELS,
  isBlockColorValue,
  YDOC_FRAGMENT,
} from './constants.js';
import { BlockIdGuard } from './block-id-guard.js';
import { CollabSelectionFix } from './collab-selection.js';
import { NestingLimit } from './nesting-limit.js';
import { renderCaret, renderCaretSelection } from './caret.js';
import { BackgroundColor, TextColor } from './marks/color.js';
import { Bookmark } from './nodes/bookmark.js';
import { Callout } from './nodes/callout.js';
import { DatabaseView } from './nodes/database-view.js';
import { CodeBlock } from './nodes/code-block.js';
import { FileBlock } from './nodes/file.js';
import { Image } from './nodes/image.js';
import { Mention } from './nodes/mention.js';
import { PageRef } from './nodes/page-ref.js';
import { Toc } from './nodes/toc.js';

export interface CollabOptions {
  /** 공동 편집 문서 (fragment `default`, 제목 Y.Text `title`) */
  document: Y.Doc;
  /** 커서·이름표 (06 §2.4). HocuspocusProvider 등 awareness를 가진 provider */
  caret?: { provider: unknown; user: { name: string; color: string; id?: string } };
}

export interface CreateExtensionsOptions {
  /** 주면 Yjs 바인딩 + (caret이 있으면) 협업자 커서. 이때 StarterKit 실행 취소는 끄고 y-undo를 쓴다(COL-04) */
  collab?: CollabOptions;
  /** 빈 블록 자리 표시 문구(i18n, 06 §5.3). 서버에서는 주지 않는다 */
  placeholder?:
    | string
    | ((props: {
        node: { type: { name: string }; attrs: Record<string, unknown> };
        pos: number;
      }) => string);
  /**
   * 노드 뷰 (웹 전용, @libro/editor/react가 넘긴다). 코어는 React를 모르므로 이름 → addNodeView 함수만 받는다.
   * 스키마(노드 정의)는 바뀌지 않는다
   */
  nodeViews?: Record<string, () => unknown>;
  /** 단순 표 열 너비 조절 (웹 편집기만) */
  tableResizable?: boolean;
  /** 토글 버튼 접근 가능한 이름 (i18n, 웹 편집기만) · 인라인 DB 정적 자리 표시 문구 */
  labels?: { toggleOpen?: string; toggleClose?: string; database?: string };
}

/** BLK-05 블록 색: 텍스트 블록에 'red'(글자색) 또는 'red-bg'(배경색) */
const BlockColor = Extension.create({
  name: 'blockColor',
  addGlobalAttributes() {
    return [
      {
        types: [...BLOCK_COLOR_TYPES],
        attributes: { blockColor: dataAttr('block-color', null, isBlockColorValue) },
      },
    ];
  },
});

/**
 * 세아리브로 편집기 확장 묶음. 웹 편집기·서버 스키마(getSchema)·변환이 모두 이 함수 하나에서 나온다.
 * 이 파일은 React·DOM을 import하지 않는다(서버에서 import, 07 §2).
 */
export function createExtensions(options: CreateExtensionsOptions = {}): Extensions {
  const { collab, placeholder, nodeViews, tableResizable, labels } = options;
  const list: AnyExtension[] = [
    StarterKit.configure({
      heading: { levels: [...HEADING_LEVELS] },
      // COL-04: 공동 편집 중에는 Collaboration의 y-undo가 내 변경만 되돌린다
      undoRedo: collab ? false : {},
      link: {
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        defaultProtocol: 'https',
        HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: null },
        isAllowedUri: (url) => isAllowedHref(url),
      },
      // 코드 블록은 lowlight 구문 강조판으로 바꾼다(아래 CodeBlock)
      codeBlock: false,
      trailingNode: false,
    }),
    CodeBlock,
    TaskList,
    TaskItem.configure({ nested: true }),
    // BLK-06 토글 접힘은 사용자별로 기억하고 문서에 저장하지 않는다 → persist: false
    Details.configure({
      persist: false,
      renderToggleButton: ({ element, isOpen }) => {
        element.setAttribute('aria-expanded', String(isOpen));
        element.setAttribute(
          'aria-label',
          isOpen ? (labels?.toggleClose ?? 'Collapse') : (labels?.toggleOpen ?? 'Expand'),
        );
      },
    }),
    DetailsSummary,
    DetailsContent,
    TableKit.configure({ table: { resizable: tableResizable ?? false } }),
    TextColor,
    BackgroundColor,
    Callout,
    PageRef,
    Mention,
    Toc,
    Image,
    FileBlock,
    Bookmark,
    labels?.database ? DatabaseView.configure({ label: labels.database }) : DatabaseView,
    BlockColor,
    UniqueID.configure({
      attributeName: 'blockId',
      types: [...BLOCK_ID_TYPES],
      generateID: () => newBlockId(),
      // 다른 사람의 변경(원격 Yjs 업데이트)에는 ID를 다시 붙이지 않는다 — 보낸 쪽이 이미 붙였다
      filterTransaction: collab ? (tr) => !isChangeOrigin(tr) : null,
    }),
    BlockIdGuard,
    NestingLimit,
  ];
  if (placeholder)
    list.push(
      Placeholder.configure({
        placeholder: placeholder as never,
        showOnlyCurrent: true,
        includeChildren: true,
      }),
    );
  if (collab) {
    list.push(Collaboration.configure({ document: collab.document, field: YDOC_FRAGMENT }));
    list.push(CollabSelectionFix);
    if (collab.caret)
      list.push(
        CollaborationCaret.configure({
          provider: collab.caret.provider,
          user: collab.caret.user,
          render: renderCaret,
          selectionRender: renderCaretSelection,
        }),
      );
  }
  if (!nodeViews) return list;
  return list.map((ext) => {
    const view = nodeViews[ext.name];
    if (!view || ext.type !== 'node') return ext;
    return (ext as Node).extend({ addNodeView: view as never });
  });
}
