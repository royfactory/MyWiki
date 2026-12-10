// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { Editor, JSONContent } from '@tiptap/core';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  extract,
  getSchema,
  renderStaticHtml,
  sanitize,
  toMarkdown,
  BLOCK_ID_TYPES,
} from '../index.js';
import { BLOCKS, filterBlocks } from './blocks.js';
import { LibroEditor } from './LibroEditor.js';
import { createTranslate } from './messages.js';
import { slashItems } from './menus/SlashMenu.js';
import { menuHost } from './menu-host.js';
import { testServices } from './test-services.test-util.js';

const DB = '0193b6a0-0000-7000-8000-0000000000d1';
const VIEW = '0193b6a0-0000-7000-8000-0000000000d2';
const BID = '01JF0000000000000000000009';
const doc = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content });
const dbNode = (attrs: Record<string, unknown>): JSONContent => ({
  type: 'databaseView',
  attrs: { blockId: BID, ...attrs },
});

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(() => cleanup());

describe('DB-01 인라인 DB 블록 노드 databaseView {databaseId, viewId}', () => {
  it('DB-01 스키마에 블록 노드로 있고 blockId를 가진다', () => {
    const s = getSchema();
    expect(s.nodes.databaseView).toBeDefined();
    expect(s.nodes.databaseView!.spec.atom).toBe(true);
    expect(BLOCK_ID_TYPES).toContain('databaseView');
    expect(s.nodes.databaseView!.spec.attrs).toHaveProperty('blockId');
  });

  it('DB-01 정화: 올바른 ID는 소문자로 남기고, databaseId가 틀리면 블록을 버리고, viewId가 틀리면 viewId만 버린다', () => {
    const ok = sanitize(doc(dbNode({ databaseId: DB.toUpperCase(), viewId: VIEW })));
    expect(ok.doc.content?.[0]).toMatchObject({
      type: 'databaseView',
      attrs: { databaseId: DB, viewId: VIEW },
    });
    const bad = sanitize(doc(dbNode({ databaseId: 'nope' })));
    expect(JSON.stringify(bad.doc)).not.toContain('databaseView');
    const badView = sanitize(doc(dbNode({ databaseId: DB, viewId: 'x' })));
    expect(badView.doc.content?.[0]).toMatchObject({ attrs: { databaseId: DB, viewId: null } });
    expect(badView.removed).toContain('attr:databaseView.viewId');
  });

  it('DB-01 추출: databaseIds(호스트 복제 시 참조 갱신용)와 blockId', () => {
    const x = extract(doc(dbNode({ databaseId: DB }), dbNode({ databaseId: DB })));
    expect(x.databaseIds).toEqual([DB]);
    expect(x.blockIds).toContain(BID);
    expect(x.pageLinks).toEqual([]);
  });

  it('DB-01 Markdown은 DB 페이지 링크 한 줄', () => {
    expect(
      toMarkdown(doc(dbNode({ databaseId: DB })), { pageHref: (id) => `/p/${id}` }).trim(),
    ).toBe(`[🗃 ${DB}](/p/${DB})`);
  });

  it('DB-01 정적 렌더(PDF)는 자리 표시 "데이터베이스"', () => {
    const html = renderStaticHtml(doc(dbNode({ databaseId: DB, viewId: VIEW })));
    expect(html).toContain('data-type="database-view"');
    expect(html).toContain(`data-database-id="${DB}"`);
    expect(html).toContain('데이터베이스');
  });

  it('M4 검토 L 정적 렌더 자리 표시는 받는 사람 언어로', () => {
    expect(renderStaticHtml(doc(dbNode({ databaseId: DB })), { lang: 'en' })).toContain('Database');
  });

  it('M4 검토 H6 대화상자 안 편집기의 메뉴는 그 대화상자 안에 붙는다', () => {
    const dlg = document.createElement('div');
    dlg.setAttribute('role', 'dialog');
    const ed = document.createElement('div');
    dlg.appendChild(ed);
    document.body.appendChild(dlg);
    expect(menuHost(ed)).toBe(dlg);
    expect(menuHost(document.createElement('div'))).toBe(document.body);
    dlg.remove();
  });

  it('DB-01 슬래시 /table·/board는 인라인 DB가 먼저, /database는 전체 페이지 DB', () => {
    const t = createTranslate('ko');
    const label = (b: (typeof BLOCKS)[number]) => t(b.label);
    expect(filterBlocks(BLOCKS, 'table', label)[0]!.id).toBe('dbTable');
    expect(filterBlocks(BLOCKS, 'table', label).map((b) => b.id)).toContain('table');
    expect(filterBlocks(BLOCKS, 'board', label)[0]!.id).toBe('dbBoard');
    expect(filterBlocks(BLOCKS, 'database', label).map((b) => b.id)).toContain('database');
    // 서비스가 없으면 보이지 않는다 (LibroEditor의 available과 같은 규칙)
    expect(
      slashItems('board', { t, available: (b) => b.needs !== 'database' }).map((b) => b.id),
    ).not.toContain('dbBoard');
  });

  it('DB-01 노드 뷰는 웹의 renderDatabase로 보기를 그리고, 없으면 자리 표시', async () => {
    let ed: Editor | null = null;
    const seen: unknown[] = [];
    render(
      <LibroEditor
        services={testServices({
          renderDatabase: (p) => {
            seen.push(p);
            return <div role="grid" aria-label="인라인 표" />;
          },
        })}
        ariaLabel="본문"
        content={doc(dbNode({ databaseId: DB, viewId: VIEW }), { type: 'paragraph' })}
        onReady={(e) => (ed = e)}
      />,
    );
    expect(await screen.findByRole('grid', { name: '인라인 표' })).toBeInTheDocument();
    expect(seen[0]).toMatchObject({ databaseId: DB, viewId: VIEW, editable: true });
    await waitFor(() => expect(ed).not.toBeNull());
    cleanup();
    render(
      <LibroEditor
        services={testServices()}
        ariaLabel="본문"
        content={doc(dbNode({ databaseId: DB }))}
      />,
    );
    expect(await screen.findByText('데이터베이스')).toBeInTheDocument();
  });
});
