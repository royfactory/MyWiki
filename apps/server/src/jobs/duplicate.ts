import type { Database } from '@libro/db';
import type { WorkspaceRole } from '@libro/shared';
import { sql } from 'drizzle-orm';
import type { Actor } from '../common/auth/context.js';
import type { PagesService } from '../modules/pages/pages.service.js';
import type { Publisher } from '../realtime/publisher/publisher.js';
import type { JobHandler } from './runner.js';

/** PAGE-05 500페이지 초과 복제 (worker). 실행할 때의 권한으로 다시 확인한다 */
export function duplicateHandler(deps: {
  db: Database;
  pages: PagesService;
  publisher: Publisher;
}): JobHandler {
  return async (job) => {
    const p = job.payload as {
      actorId: string;
      sourceId: string;
      includeChildren: boolean;
      location: { parentId?: string; teamspaceId?: string; private?: true };
      afterId: string | null;
    };
    const ws = job.workspaceId!;
    const { rows } = await deps.db.execute<{ role: WorkspaceRole }>(sql`
      SELECT m.role FROM workspace_members m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ${ws} AND m.user_id = ${p.actorId} AND m.deactivated_at IS NULL AND u.deactivated_at IS NULL`);
    if (!rows[0]) return;
    const actor: Actor = {
      userId: p.actorId,
      sessionId: '',
      workspaceId: ws,
      workspaceRole: rows[0].role,
    };
    let result: { pageId: string; count: number } | { error: string };
    try {
      const target = await deps.pages.resolveTarget(deps.db, actor, p.location);
      const sources = await deps.pages.duplicateSources(actor, p.sourceId, p.includeChildren);
      if (!sources.length) throw new Error('not found');
      const r = await deps.pages.copyTree(actor, sources, target, p.afterId);
      result = { pageId: r.root.id, count: r.count };
    } catch (err) {
      result = { error: (err as Error).message };
    }
    await deps.publisher.run(async (_tx, ev) => {
      ev.emit(
        ws,
        'job.completed',
        { kind: 'users', userIds: [p.actorId] },
        { jobId: job.id, kind: 'page.duplicate', result },
      );
    });
  };
}
