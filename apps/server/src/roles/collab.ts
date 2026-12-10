import { createCollabServer } from '../collab/server.js';
import type { RoleContext } from './context.js';

export async function startCollab(ctx: RoleContext) {
  const collab = createCollabServer(ctx);
  await collab.start();
  await new Promise<void>((r) =>
    collab.server.listen(ctx.config.LIBRO_COLLAB_PORT, ctx.config.LIBRO_BIND_HOST, r),
  );
  // 내부 명령은 루프백 전용 포트로만 (L7)
  if (ctx.config.LIBRO_COLLAB_INTERNAL_PORT > 0)
    await new Promise<void>((r) =>
      collab.internalServer.listen(ctx.config.LIBRO_COLLAB_INTERNAL_PORT, '127.0.0.1', r),
    );
  ctx.logger.info(
    { port: ctx.config.LIBRO_COLLAB_PORT, internalPort: ctx.config.LIBRO_COLLAB_INTERNAL_PORT },
    'collab listening',
  );
  return () => collab.close();
}
