import type { JSONContent } from '@tiptap/core';

export const ID = {
  p1: '01JF0000000000000000000001',
  h1: '01JF0000000000000000000002',
  ul: '01JF0000000000000000000003',
  li: '01JF0000000000000000000004',
  p2: '01JF0000000000000000000005',
  co: '01JF0000000000000000000006',
  p3: '01JF0000000000000000000007',
  img: '01JF0000000000000000000008',
  ref: '01JF0000000000000000000009',
  tl: '01JF000000000000000000000A',
  ti: '01JF000000000000000000000B',
  p4: '01JF000000000000000000000C',
  det: '01JF000000000000000000000D',
  p5: '01JF000000000000000000000E',
  tbl: '01JF000000000000000000000F',
  p6: '01JF000000000000000000000G',
  code: '01JF000000000000000000000H',
  hr: '01JF000000000000000000000J',
  file: '01JF000000000000000000000K',
  toc: '01JF000000000000000000000M',
  q: '01JF000000000000000000000N',
  p7: '01JF000000000000000000000P',
  bm: '01JF000000000000000000000Q',
};
export const PAGE = '0193b6a0-0000-7000-8000-000000000001';
export const PAGE2 = '0193b6a0-0000-7000-8000-000000000002';
export const USER = '0193b6a0-0000-7000-8000-0000000000aa';
export const FILE1 = '0193b6a0-0000-7000-8000-0000000000f1';
export const FILE2 = '0193b6a0-0000-7000-8000-0000000000f2';

/** 06 §5.3 블록을 모두 담은 문서 */
export const FULL_DOC: JSONContent = {
  type: 'doc',
  content: [
    {
      type: 'heading',
      attrs: { level: 1, blockId: ID.h1 },
      content: [{ type: 'text', text: '주간 회의' }],
    },
    {
      type: 'paragraph',
      attrs: { blockId: ID.p1, blockColor: 'blue-bg' },
      content: [
        { type: 'text', text: '굵게', marks: [{ type: 'bold' }] },
        { type: 'text', text: ' 와 ' },
        { type: 'text', text: '빨강', marks: [{ type: 'textStyle', attrs: { color: 'red' } }] },
        { type: 'text', text: ' ' },
        { type: 'text', text: '형광', marks: [{ type: 'highlight', attrs: { color: 'yellow' } }] },
        { type: 'text', text: ' ' },
        {
          type: 'text',
          text: '링크',
          marks: [{ type: 'link', attrs: { href: `/p/${PAGE2}` } }],
        },
        { type: 'text', text: ' ' },
        { type: 'mention', attrs: { kind: 'user', id: USER, label: '김세아' } },
        { type: 'text', text: ' ' },
        { type: 'mention', attrs: { kind: 'page', id: PAGE, label: '제품 매뉴얼' } },
        { type: 'text', text: ' ' },
        { type: 'mention', attrs: { kind: 'date', date: '2026-12-10', label: null } },
      ],
    },
    {
      type: 'bulletList',
      attrs: { blockId: ID.ul },
      content: [
        {
          type: 'listItem',
          attrs: { blockId: ID.li },
          content: [
            {
              type: 'paragraph',
              attrs: { blockId: ID.p2 },
              content: [{ type: 'text', text: '항목' }],
            },
          ],
        },
      ],
    },
    {
      type: 'taskList',
      attrs: { blockId: ID.tl },
      content: [
        {
          type: 'taskItem',
          attrs: { blockId: ID.ti, checked: true },
          content: [
            {
              type: 'paragraph',
              attrs: { blockId: ID.p4 },
              content: [{ type: 'text', text: '할 일' }],
            },
          ],
        },
      ],
    },
    {
      type: 'details',
      attrs: { blockId: ID.det },
      content: [
        { type: 'detailsSummary', content: [{ type: 'text', text: '토글 제목' }] },
        {
          type: 'detailsContent',
          content: [
            {
              type: 'paragraph',
              attrs: { blockId: ID.p5 },
              content: [{ type: 'text', text: '숨은 내용' }],
            },
          ],
        },
      ],
    },
    {
      type: 'callout',
      attrs: { blockId: ID.co, icon: '💡', color: 'yellow-bg' },
      content: [
        {
          type: 'paragraph',
          attrs: { blockId: ID.p3 },
          content: [{ type: 'text', text: '콜아웃' }],
        },
      ],
    },
    {
      type: 'blockquote',
      attrs: { blockId: ID.q },
      content: [
        { type: 'paragraph', attrs: { blockId: ID.p7 }, content: [{ type: 'text', text: '인용' }] },
      ],
    },
    {
      type: 'codeBlock',
      attrs: { blockId: ID.code, language: 'ts' },
      content: [{ type: 'text', text: 'const a = 1;\nconst b = 2;' }],
    },
    { type: 'horizontalRule', attrs: { blockId: ID.hr } },
    {
      type: 'image',
      attrs: { blockId: ID.img, fileId: FILE1, alt: '도면', caption: '1층 도면', width: 480 },
    },
    {
      type: 'file',
      attrs: {
        blockId: ID.file,
        fileId: FILE2,
        name: '견적서.xlsx',
        size: 1024,
        mime: 'application/vnd.ms-excel',
      },
    },
    {
      type: 'table',
      attrs: { blockId: ID.tbl },
      content: [
        {
          type: 'tableRow',
          content: [
            {
              type: 'tableHeader',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: '이름' }] }],
            },
            {
              type: 'tableHeader',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: '부서' }] }],
            },
          ],
        },
        {
          type: 'tableRow',
          content: [
            {
              type: 'tableCell',
              content: [
                {
                  type: 'paragraph',
                  attrs: { blockId: ID.p6 },
                  content: [{ type: 'text', text: '김세아' }],
                },
              ],
            },
            { type: 'tableCell', content: [{ type: 'paragraph' }] },
          ],
        },
      ],
    },
    { type: 'pageRef', attrs: { blockId: ID.ref, pageId: PAGE, kind: 'subpage' } },
    { type: 'toc', attrs: { blockId: ID.toc } },
    { type: 'bookmark', attrs: { blockId: ID.bm, url: 'https://www.sae-a.com/ko/about?a=1' } },
  ],
};
