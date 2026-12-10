import { z } from 'zod';
import { IsoDateTime } from './common.js';

/** POST /rt/tickets 응답 (04 §10.1). 연결: WSS {base}rt?ticket=…&cursor=<seq> */
export const RealtimeTicketResponse = z.object({ ticket: z.string(), expiresAt: IsoDateTime });
export type RealtimeTicketResponse = z.infer<typeof RealtimeTicketResponse>;

/** POST /collab/tickets (04 §6.1, COL-01) */
export const CollabTicketBody = z.object({ pageId: z.uuid() });
export type CollabTicketBody = z.infer<typeof CollabTicketBody>;

/**
 * 응답. 연결: WSS {base}collab, Hocuspocus provider `name = documentName`, `token = ticket`.
 * readOnly는 참고용(서버가 다시 판단한다)
 */
export const CollabTicketResponse = z.object({
  ticket: z.string(),
  expiresAt: IsoDateTime,
  documentName: z.string(),
  readOnly: z.boolean(),
});
export type CollabTicketResponse = z.infer<typeof CollabTicketResponse>;
