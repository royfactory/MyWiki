import { describe, expect, it } from 'vitest';
import { PROVISIONAL } from './provisional.js';
import { DB_LIMITS } from '../schemas/database.js';
import { IO_LIMITS } from '../schemas/io.js';
import { AUDIT_EXPORT_MAX } from '../schemas/admin.js';
import { COMMENT_USER_MENTIONS_MAX } from '../schemas/comment.js';
import { TIMINGS } from '../constants/limits.js';

// 08 §1 잠정 기본값을 PROVISIONAL 한 곳으로 모은 뒤에도 값이 그대로인지 (CLAUDE.md 규칙 11)
const MB = 1024 * 1024;

describe('08 잠정 기본값 (PROVISIONAL)', () => {
  it('D-DB02·D-IO01·D-ADM02·D-CMT01·D-OPS01 기존 상수는 PROVISIONAL 값을 가리키고 값이 바뀌지 않았다', () => {
    expect(DB_LIMITS.csvMaxBytes).toBe(50 * MB);
    expect(DB_LIMITS.csvSyncRowsMax).toBe(10_000);
    expect(PROVISIONAL.csv.uploadTtlSec).toBe(3600);
    expect(IO_LIMITS).toMatchObject({
      markdownMaxBytes: 50 * MB,
      docxMaxBytes: 50 * MB,
      confluenceMaxBytes: 200 * MB,
      zipMaxEntries: 5_000,
      zipMaxUncompressedBytes: 200 * MB,
      importPagesMax: 1_000,
      importFileMaxBytes: 25 * MB,
      concurrentJobsPerUser: 3,
      resultTtlHours: 24,
      exportPagesMax: 2_000,
      pdfPagesMax: 300,
      requestsPerHour: 60,
      // 구현 값은 그대로 IO_LIMITS에
      uploadTtlSec: 15 * 60,
      pdfConcurrency: 2,
    });
    expect(AUDIT_EXPORT_MAX).toBe(50_000);
    expect(COMMENT_USER_MENTIONS_MAX).toBe(20);
    expect(TIMINGS.collabStoreDebounceMs).toBe(2_000);
    expect(TIMINGS.collabStoreMaxDebounceMs).toBe(2_000);
  });
  it('D-SEC01·D-ADM02·D-CMT01·D-PERM05 남용 한도와 그 밖의 값', () => {
    expect(PROVISIONAL.rateLimits).toEqual({
      'rt-ticket': [60, 60],
      'collab-ticket': [120, 60],
      'session-revoke': [30, 60],
      share: [60, 60],
      'template-write': [30, 60],
      'template-apply': [60, 60],
      'version-restore': [20, 60],
      'trash-write': [60, 60],
      verify: [60, 60],
      'group-write': [60, 60],
      'db-cell': [600, 60],
      'db-schema': [120, 60],
      'db-query': [600, 60],
      preferences: [120, 60],
      'db-row': [300, 60],
      csv: [20, 3600],
      'csv-import': [20, 3600],
      'csv-export': [60, 3600],
      'admin-write': [120, 60],
      'audit-export': [10, 3600],
      logo: [10, 3600],
      comment: [30, 60],
      'comment-write': [60, 60],
      'access-request': [30, 3600],
    });
    expect(PROVISIONAL).toMatchObject({
      accessRequestRepeatHours: 24,
      notificationRetentionDays: 90,
      verifyModifiedRatio: 0.3,
      reviewNotifyHourKst: 9,
      verifyDueSoonDays: 14,
      dbDateOnlyOffset: '+09:00',
      tableMaxRows: 500,
      tableMaxCols: 50,
      mentionNotifyLimit: 50,
      mentionNotifyWindowSec: 600,
      resolveNotifySec: 600,
    });
  });
});
