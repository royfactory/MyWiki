// 사람이 결정할 값의 잠정 기본값 (08 §1, 주석의 D-* ID). 값을 바꾸면 document/08-human-actions.md도 고친다.
// 코드에서 이 값들을 직접 숫자로 쓰지 말고 여기서 가져온다 (DB_LIMITS·IO_LIMITS·TIMINGS·WRITE_LIMITS 등은 이 값을 가리킨다).

export const PROVISIONAL = {
  /** D-PERM01 팀스페이스 소유자가 상속을 끊은 페이지도 볼 수 있는가 (03 §20 규칙 4) */
  teamspaceOwnerSeesAll: true,
  /** D-PERM02 공개 팀스페이스 비멤버 기본 권한 */
  openTeamspaceNonmemberRole: 'view',
  /** D-PERM04 보기 권한자도 복제할 수 있다 (사본은 새 위치 상속, 직접 부여는 복사하지 않음) */
  viewerCanDuplicate: true,
  /** D-PERM03 팀스페이스 생성 권한 ('all' = 모든 멤버, 'admins' = 관리자만) */
  teamspaceCreation: 'all',
  /** D-NOTI01 이메일 알림: 이만큼 안 읽으면 발송(분) */
  emailDelayMinutes: 10,
  /** D-NOTI01 이메일 알림 묶음 창(분) */
  emailBatchMinutes: 30,
  /** D-VRF01 검토 주기 기본값(개월) */
  reviewMonths: 6,
  /** D-VER01 버전 스냅샷: 마지막 편집 후 유휴(분) */
  versionIdleMinutes: 10,
  /** D-VER01 버전 스냅샷: 연속 편집 최대 간격(분) */
  versionIntervalMinutes: 30,
  /** D-TRASH01 휴지통 보관 기간(일) */
  trashDays: 30,
  /** D-FILE01 파일 크기 상한(MB) */
  maxFileMb: 100,
  /** D-MAIL01 이메일 허용 도메인 (운영 기본. 개발은 LIBRO_MAIL_ALLOWED_DOMAINS) */
  mailAllowedDomains: ['sae-a.com'],
  /** D-RET01 버전 기록 보관(일). null = 무제한 */
  versionRetentionDays: null,
  /** D-RET01 감사 로그 보관(일). null = 무제한 */
  auditRetentionDays: null,
  /** D-ADM01 관리자가 비공개 팀스페이스 내용을 보려면 자기를 멤버로 추가해야 한다(감사 로그) */
  adminMustJoinClosedTeamspace: true,
  /** D-AUTH01 SSO 첫 로그인 자동 가입: 게스트(B2B) 계정 거부. LIBRO_AUTH_OIDC_BLOCK_GUESTS 기본값 */
  oidcBlockGuests: true,
  /** D-AUTH01 SSO 허용 그룹(Entra 그룹 객체 ID). 비면 제한 없음(Entra 앱 "사용자 할당 필요"로 막는다). LIBRO_AUTH_OIDC_ALLOWED_GROUPS 기본값 */
  oidcAllowedGroups: [],
  /** D-DESK01 데스크톱 앱 배포 대상 */
  desktopTargets: ['windows', 'macos'],

  // ── 남용 제한 [한도, 구간(초)] — 사용자별(oidc는 IP별). 키는 Redis 카운터 이름(`rl:<키>:…`)이라 바꾸지 않는다 ──
  rateLimits: {
    // ADM-05 티켓·세션
    'rt-ticket': [60, 60],
    'collab-ticket': [120, 60],
    'session-revoke': [30, 60],
    /** D-SEC01 쓰기 경로 공통 (@WriteLimit) */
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
    /** D-SEC01 DB 행 추가 */
    'db-row': [300, 60],
    /** D-SEC01 CSV 올리기·가져오기 20/시간, 내보내기 60/시간 */
    csv: [20, 3600],
    'csv-import': [20, 3600],
    'csv-export': [60, 3600],
    /** D-ADM02 관리 쓰기 120/분, 감사 CSV 10/시간, 로고 10/시간 */
    'admin-write': [120, 60],
    'audit-export': [10, 3600],
    logo: [10, 3600],
    /** D-CMT01 댓글 작성 30/분, 수정·삭제·해결·다시 열기 60/분 */
    comment: [30, 60],
    'comment-write': [60, 60],
    /** D-PERM05 접근 요청 사람당 30/시간 */
    'access-request': [30, 3600],
  },
  /** D-PERM05 같은 사람·페이지 접근 요청은 이 시간에 한 번 (시간) */
  accessRequestRepeatHours: 24,
  /** D-ADM02 감사 로그 CSV 최대 행 수 */
  auditExportMax: 50_000,
  /** D-NOTI02 읽은 알림 보관(일). 안 읽은 알림은 유지 */
  notificationRetentionDays: 90,
  /** D-VRF02 "검증 후 수정됨" 기준: 최상위 블록(제목 제외) 변경 비율 */
  verifyModifiedRatio: 0.3,
  /** D-VRF03 검토 알림을 보내는 시각(KST 시, 이 시각 이후) */
  reviewNotifyHourKst: 9,
  /** D-VRF03 만료 며칠 전에 "곧 만료" 알림·표시 */
  verifyDueSoonDays: 14,
  /** D-DB01 날짜만 있는 DB 날짜 값을 이 오프셋의 자정으로 저장 (KST) */
  dbDateOnlyOffset: '+09:00',
  /** D-DB02 CSV 가져오기: 파일 상한·업로드 보관·이보다 많으면 worker 작업 */
  csv: {
    maxBytes: 50 * 1024 * 1024,
    uploadTtlSec: 3600,
    syncRowsMax: 10_000,
  },
  /** D-IO01 가져오기·내보내기 상한 (IO_LIMITS가 이 값을 쓴다) */
  io: {
    markdownMaxBytes: 50 * 1024 * 1024,
    docxMaxBytes: 50 * 1024 * 1024,
    confluenceMaxBytes: 200 * 1024 * 1024,
    zipMaxEntries: 5_000,
    zipMaxUncompressedBytes: 200 * 1024 * 1024,
    importPagesMax: 1_000,
    importFileMaxBytes: 25 * 1024 * 1024,
    concurrentJobsPerUser: 3,
    resultTtlHours: 24,
    exportPagesMax: 2_000,
    pdfPagesMax: 300,
    requestsPerHour: 60,
  },
  /** D-BLK01 표 블록 상한 (넘치면 저장 때 잘라냄) */
  tableMaxRows: 500,
  tableMaxCols: 50,
  /** D-CMT01 댓글 하나의 사람 멘션 수 */
  commentUserMentionsMax: 20,
  /** D-CMT01 한 사람이 만들 수 있는 멘션 알림 수 / 구간(초) */
  mentionNotifyLimit: 50,
  mentionNotifyWindowSec: 600,
  /** D-CMT01 같은 스레드의 해결 알림은 이 구간(초)에 한 번 */
  resolveNotifySec: 600,
  /** D-OPS01 공동 편집 저장 디바운스·최대 디바운스(ms) — 02 §4 "2초 이내 손실" */
  collabStoreDebounceMs: 2_000,
  collabStoreMaxDebounceMs: 2_000,
} as const satisfies {
  teamspaceOwnerSeesAll: boolean;
  openTeamspaceNonmemberRole: 'none' | 'view' | 'comment';
  viewerCanDuplicate: boolean;
  teamspaceCreation: 'all' | 'admins';
  emailDelayMinutes: number;
  emailBatchMinutes: number;
  reviewMonths: number;
  versionIdleMinutes: number;
  versionIntervalMinutes: number;
  trashDays: number;
  maxFileMb: number;
  mailAllowedDomains: readonly string[];
  versionRetentionDays: number | null;
  auditRetentionDays: number | null;
  adminMustJoinClosedTeamspace: boolean;
  desktopTargets: readonly ('windows' | 'macos')[];
  oidcBlockGuests: boolean;
  oidcAllowedGroups: readonly string[];
  rateLimits: Record<string, readonly [number, number]>;
  accessRequestRepeatHours: number;
  auditExportMax: number;
  notificationRetentionDays: number;
  verifyModifiedRatio: number;
  reviewNotifyHourKst: number;
  verifyDueSoonDays: number;
  dbDateOnlyOffset: string;
  csv: { maxBytes: number; uploadTtlSec: number; syncRowsMax: number };
  io: Record<string, number>;
  tableMaxRows: number;
  tableMaxCols: number;
  commentUserMentionsMax: number;
  mentionNotifyLimit: number;
  mentionNotifyWindowSec: number;
  resolveNotifySec: number;
  collabStoreDebounceMs: number;
  collabStoreMaxDebounceMs: number;
};

export type Provisional = typeof PROVISIONAL;
