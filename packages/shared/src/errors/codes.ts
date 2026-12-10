// API 에러 코드 (04 §9.1). 응답 형식: { error: { code, message, details? } }
// 도메인 코드는 기능을 구현할 때 추가한다. 값 = HTTP 상태.

export const ERROR_CODES = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  /** AUTH-01 로그인 실패. 이메일·비밀번호 중 무엇이 틀렸는지 구분하지 않는다 */
  INVALID_CREDENTIALS: 401,
  /** AUTH-01 같은 이메일 5회 연속 실패 → 15분 잠금 (Retry-After) */
  ACCOUNT_LOCKED: 423,
  /** 볼 수는 있지만 이 동작은 못 함 (04 §7.2). 볼 수 없으면 NOT_FOUND */
  FORBIDDEN: 403,
  /** 권한이 없을 때도 같은 응답 (PERM-06) */
  NOT_FOUND: 404,
  PAGE_NOT_FOUND: 404,
  CONFLICT: 409,
  /** PAGE-05 잠긴 페이지 편집 */
  PAGE_LOCKED: 409,
  /** 보관된 팀스페이스 쓰기 (03 §20 규칙 6) */
  TEAMSPACE_ARCHIVED: 409,
  /** COL-06 문서 크기 상한 */
  DOC_TOO_LARGE: 413,
  /** WS-02 같은 워크스페이스에 같은 이름(대소문자 무시)의 팀스페이스가 있음 */
  TEAMSPACE_NAME_TAKEN: 409,
  /** WS-03 마지막 소유자는 제거·강등·나가기할 수 없다 */
  TEAMSPACE_LAST_OWNER: 409,
  /** WS-03 비공개 팀스페이스는 직접 참여할 수 없다(존재가 보이는 멤버·관리자에게만) */
  TEAMSPACE_NOT_JOINABLE: 403,
  /** PAGE-04 자기 자신이나 하위로 이동 */
  PAGE_MOVE_CYCLE: 409,
  /** PAGE-04 옮기는 사람이 볼 수 없는 하위가 있음 (details.count만) */
  PAGE_MOVE_HIDDEN_DESCENDANTS: 409,
  /** PAGE-04 하위가 1만 개를 넘는 이동 (작게 나눠 이동) */
  PAGE_TREE_TOO_LARGE: 409,
  /** 05 §3.3 트리 깊이 50 초과 */
  PAGE_DEPTH_LIMIT: 409,
  /** FILE-01 워크스페이스 크기 상한 초과. details.maxBytes */
  FILE_TOO_LARGE: 413,
  /** FILE-01 / AUTH-04 받지 않는 형식 */
  FILE_TYPE_NOT_ALLOWED: 415,
  /** FILE-01 complete했는데 스토리지에 없거나 크기가 다름 */
  FILE_UPLOAD_INCOMPLETE: 409,
  /** WS-04 같은 이름의 그룹 */
  GROUP_NAME_TAKEN: 409,
  /** PERM-04 자기 역할보다 높은 역할은 줄 수 없다 */
  ROLE_ABOVE_OWN: 403,
  /** PERM-05 이미 처리된 접근 요청 */
  ACCESS_REQUEST_DECIDED: 409,
  /** Idempotency-Key가 같은데 요청 본문이 다름 */
  IDEMPOTENCY_CONFLICT: 409,
  /** ADM-01 소유자는 비활성화·강등할 수 없다 (먼저 소유권 이전) */
  WORKSPACE_LAST_OWNER: 409,
  /** ADM-01 자기 자신의 역할 변경·비활성화 */
  ADMIN_SELF_CHANGE: 409,
  /** ADM-01 개인 공간 넘기기는 비활성 사용자만 */
  MEMBER_NOT_DEACTIVATED: 409,
  /** IO-06 사용자당 동시 가져오기·내보내기 3개 초과 */
  JOB_LIMIT: 429,
  /** IO-06 실패한 작업만, 원본이 남아 있을 때만 다시 시도 */
  JOB_NOT_RETRYABLE: 409,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  SERVICE_UNAVAILABLE: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

/** 서버 기본 메시지 (클라이언트는 code로 i18n 문구를 고른다) */
export const ERROR_MESSAGES: Partial<Record<ErrorCode, string>> = {
  VALIDATION_FAILED: '요청 값이 올바르지 않습니다',
  UNAUTHENTICATED: '로그인이 필요합니다',
  INVALID_CREDENTIALS: '이메일 또는 비밀번호가 올바르지 않습니다',
  ACCOUNT_LOCKED: '로그인 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요',
  FORBIDDEN: '이 동작을 할 권한이 없습니다',
  NOT_FOUND: '페이지가 없거나 접근 권한이 없습니다',
  PAGE_NOT_FOUND: '페이지가 없거나 접근 권한이 없습니다',
  PAGE_LOCKED: '잠긴 페이지입니다',
  TEAMSPACE_ARCHIVED: '보관된 팀스페이스입니다',
  DOC_TOO_LARGE: '문서가 너무 큽니다',
  TEAMSPACE_NAME_TAKEN: '이미 있는 팀스페이스 이름입니다',
  TEAMSPACE_LAST_OWNER: '마지막 소유자는 제거하거나 강등할 수 없습니다',
  TEAMSPACE_NOT_JOINABLE: '비공개 팀스페이스는 초대를 받아야 참여할 수 있습니다',
  PAGE_MOVE_CYCLE: '자기 자신이나 하위 페이지로는 옮길 수 없습니다',
  PAGE_MOVE_HIDDEN_DESCENDANTS: '볼 수 없는 하위 페이지가 있어 옮길 수 없습니다',
  PAGE_TREE_TOO_LARGE: '하위 페이지가 너무 많습니다. 작게 나눠 옮겨 주세요',
  PAGE_DEPTH_LIMIT: '페이지 깊이 한도를 넘었습니다',
  FILE_TOO_LARGE: '파일이 너무 큽니다',
  FILE_TYPE_NOT_ALLOWED: '받지 않는 파일 형식입니다',
  FILE_UPLOAD_INCOMPLETE: '업로드가 끝나지 않았습니다',
  GROUP_NAME_TAKEN: '이미 있는 그룹 이름입니다',
  ROLE_ABOVE_OWN: '내 역할보다 높은 역할은 줄 수 없습니다',
  ACCESS_REQUEST_DECIDED: '이미 처리된 요청입니다',
  IDEMPOTENCY_CONFLICT: '같은 요청 키로 다른 요청을 보냈습니다',
  WORKSPACE_LAST_OWNER: '소유자는 비활성화하거나 강등할 수 없습니다. 먼저 소유권을 이전해 주세요',
  ADMIN_SELF_CHANGE: '자기 자신의 역할이나 상태는 바꿀 수 없습니다',
  MEMBER_NOT_DEACTIVATED: '비활성 사용자만 개인 공간을 넘길 수 있습니다',
  JOB_LIMIT: '진행 중인 작업이 너무 많습니다. 끝난 뒤 다시 시도해 주세요',
  JOB_NOT_RETRYABLE: '다시 시도할 수 없는 작업입니다',
  RATE_LIMITED: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요',
  INTERNAL: '서버 오류가 발생했습니다',
  SERVICE_UNAVAILABLE: '잠시 후 다시 시도해 주세요',
};
