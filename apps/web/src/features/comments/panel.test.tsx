import type { PageDto, ThreadDto } from '@libro/shared';
import { QueryClient } from '@tanstack/react-query';
import { act, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { qk } from '../../api/keys';
import { ME, renderRoutes } from '../../test-utils';

// CMT-01 (QA4 P1) 우측 패널 스레드 카드: 원문이 다른 사람 편집으로 사라지면 바로 "원문이 삭제됨"
let anchorAlive = true;
vi.mock('@libro/editor/react', async (orig) => ({
  ...(await orig<object>()),
  resolveAnchor: () => (anchorAlive ? { from: 1, to: 5 } : null),
}));
const { CommentsPanel } = await import('./CommentsViews');

const PG = '0193b6a0-0000-7000-8000-000000000201';
const TH = '0193b6a0-0000-7000-8000-000000000a01';
const user = { id: ME.id, name: ME.name, avatarUrl: null };
const page = { id: PG, allowedActions: ['page.read'] } as unknown as PageDto;
const thread = {
  id: TH,
  pageId: PG,
  kind: 'inline',
  anchor: { start: {}, end: {}, quote: '옛 인용' },
  resolvedAt: null,
  resolvedBy: null,
  createdBy: user,
  createdAt: '2026-12-10T00:00:00Z',
  lastCommentAt: '2026-12-10T00:00:00Z',
  comments: [],
} as unknown as ThreadDto;

function fakeEditor() {
  const handlers = new Set<() => void>();
  return {
    isDestroyed: false,
    state: { doc: { textBetween: () => '지금 글자' } },
    on: (_e: string, f: () => void) => handlers.add(f),
    off: (_e: string, f: () => void) => handlers.delete(f),
    emit: () => handlers.forEach((f) => f()),
  };
}

describe('CMT-01 우측 패널 인용', () => {
  it('CMT-01 원문 글자를 다른 사용자가 모두 지우면(편집기 update) 패널 카드가 "원문이 삭제됨"으로 바뀐다', async () => {
    anchorAlive = true;
    const qc = new QueryClient();
    qc.setQueryData(qk.comments(PG), [thread]);
    const ed = fakeEditor();
    renderRoutes(
      [
        {
          path: '/',
          element: <CommentsPanel page={page} editor={ed as never} showDraft={false} />,
        },
      ],
      '/',
      qc,
    );
    expect(screen.getByText(/지금 글자/)).toBeInTheDocument();
    expect(screen.queryByText('원문이 삭제됨')).not.toBeInTheDocument();
    anchorAlive = false;
    act(() => ed.emit());
    expect(await screen.findByText('원문이 삭제됨')).toBeInTheDocument();
    expect(screen.queryByText(/지금 글자/)).not.toBeInTheDocument();
  });
});
