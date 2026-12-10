import type { DbOrTx } from '@libro/db';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { currentRequestContext } from './infra/request-context.js';

/** ADM-04 감사 로그 (도메인 쓰기와 같은 트랜잭션). 수정·삭제 경로는 없다 */
export async function audit(
  tx: DbOrTx,
  e: {
    workspaceId: string;
    actorId: string | null;
    action: string;
    targetType?: string;
    targetId?: string;
    data?: Record<string, unknown>;
  },
) {
  const ctx = currentRequestContext();
  await tx.execute(sql`
    INSERT INTO audit_logs (id, workspace_id, actor_id, action, target_type, target_id, data, ip)
    VALUES (${uuidv7()}, ${e.workspaceId}, ${e.actorId}, ${e.action}, ${e.targetType ?? null}, ${e.targetId ?? null},
            ${JSON.stringify({ ...(e.data ?? {}), ...(ctx?.requestId ? { requestId: ctx.requestId } : {}) })}::jsonb, ${ctx?.ip ?? null}::inet)`);
}
