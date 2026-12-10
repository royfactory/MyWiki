import type { Database } from '@libro/db';
import type { MailProvider, StorageProvider } from '@libro/providers';
import type { PagesService } from '../modules/pages/pages.service.js';
import type { Publisher } from '../realtime/publisher/publisher.js';
import { duplicateHandler } from './duplicate.js';
import { convertPropertyHandler, importCsvHandler } from './database.js';
import type { CsvService } from '../modules/databases/csv.service.js';
import type { DatabasesService } from '../modules/databases/databases.service.js';
import { fileProcessHandler } from './files.js';
import { commentHandler, directHandler, mentionHandler } from './notify.js';
import type { Redis } from 'ioredis';
import type { PermissionService } from '../common/permission/permission.service.js';
import type { UserRefs } from '../modules/users/user-refs.js';
import { z } from 'zod';
import type { Logger } from '../common/infra/logger.js';
import type { JobHandler } from './runner.js';
import { exportHandler, importHandler, type IoJobDeps } from './io.js';

// 작업 핸들러 (04 §8.6 이후 마일스톤에서 notify.fanout, import, export, thumbnail, reindex 추가)

const MailPayload = z.object({
  to: z.string(),
  subject: z.string().max(200),
  text: z.string().max(20_000),
});

export interface JobDeps {
  mail: MailProvider;
  logger: Logger;
  db: Database;
  storage: StorageProvider;
  publisher: Publisher;
  pages: PagesService;
  redis: Redis;
  perms: PermissionService;
  users: UserRefs;
  dbs: DatabasesService;
  csv: CsvService;
  /** IO-01~06 가져오기·내보내기 (worker만, ConvertProvider 포함) */
  io?: IoJobDeps;
}

export function createJobHandlers(deps: JobDeps): Record<string, JobHandler> {
  return {
    /** FILE-01·02 형식 검사·EXIF 제거·썸네일 */
    'file.process': fileProcessHandler(deps),
    /** PAGE-05 큰 복제 */
    'page.duplicate': duplicateHandler(deps),
    /** LINK-01 문서 사람 멘션 알림 */
    'notify.mention': mentionHandler(deps),
    /** CMT-03 · NOTI-02 댓글·해결 알림 */
    'notify.comment': commentHandler(deps),
    /** PERM-04·05 · VRF-02 받는 사람이 정해진 알림 */
    'notify.direct': directHandler(deps),
    /** 텍스트 메일 한 통 (허용 도메인은 MailProvider가 검사) */
    'mail.send': async (job) => {
      await deps.mail.send(MailPayload.parse(job.payload));
    },
    /** DB-02 속성 타입 변환 */
    'db.convert_property': convertPropertyHandler(deps),
    /** DB-08 큰 CSV 가져오기 */
    'db.import_csv': importCsvHandler(deps),
    /** 연결 확인용 */
    noop: async () => {},
    /** IO-01~03 Markdown·Word·Confluence 가져오기 · IO-04·05 Markdown·PDF 내보내기 */
    ...(deps.io
      ? { 'io.import': importHandler(deps.io), 'io.export': exportHandler(deps.io) }
      : {}),
  };
}
