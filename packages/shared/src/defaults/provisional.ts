// 사람이 결정할 값의 잠정 기본값 (08 §1). 값을 바꾸면 document/08-human-actions.md도 고친다.
// 코드에서 이 값들을 직접 숫자로 쓰지 말고 여기서 가져온다.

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
};

export type Provisional = typeof PROVISIONAL;
