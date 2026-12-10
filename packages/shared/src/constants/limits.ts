// 설계로 정해진 시간·크기 값 (04·05). 사람 결정이 필요한 값은 defaults/provisional.ts
import { PROVISIONAL } from '../defaults/provisional.js';

export const TIMINGS = {
  /** AUTH-03 Access 토큰 15분 */
  accessTokenTtlMs: 15 * 60_000,
  /** AUTH-03 Refresh 토큰 30일 */
  refreshTokenTtlMs: 30 * 24 * 60 * 60_000,
  /** 여러 탭이 동시에 갱신할 때 직전 Refresh 토큰을 받아 주는 시간 */
  refreshReuseGraceMs: 30_000,
  /** 04 §8.1 이벤트·공동 편집 연결 티켓 60초 1회용 */
  ticketTtlMs: 60_000,
  /** RT-06 heartbeat 30초, 2회 놓치면 끊음 */
  heartbeatIntervalMs: 30_000,
  heartbeatMissLimit: 2,
  /** RT-03 events 보관 48시간 */
  eventRetentionMs: 48 * 60 * 60_000,
  /** 04 §6.3 저장 디바운스 2초, 최대 2초 (COL-05 강제 종료 손실 2초 이내 — 계속 편집해도 2초마다 저장, 안정화 측정 09 §11) */
  /** D-OPS01 */
  collabStoreDebounceMs: PROVISIONAL.collabStoreDebounceMs,
  collabStoreMaxDebounceMs: PROVISIONAL.collabStoreMaxDebounceMs,
  /** 04 §5.2 제목 변경 저장 300ms */
  collabTitleDebounceMs: 300,
  /** COL-07 권한 재평가 목표 5초 */
  collabPermRecheckMs: 5_000,
  /** 05 §5 권한 캐시 */
  permSubjectsTtlSec: 600,
  permGrantsTtlSec: 600,
  permRoleTtlSec: 300,
} as const;

export const LIMITS = {
  /** AUTH-01 같은 이메일 5회 실패 → 15분 잠금 */
  loginMaxFailures: 5,
  loginLockSec: 15 * 60,
  /** AUTH-01 IP 단위 로그인 Rate limit (분당) */
  loginPerIpPerMinute: 30,
  /** RT-03 재전송 상한 1만 건 */
  replayMax: 10_000,
  replayPage: 500,
  /** 04 §9.1 목록 최대 200 */
  pageSizeMax: 200,
  pageSizeDefault: 50,
  /** COL-06 문서 크기: 5MB 경고, 10MB 초과 거부 */
  docWarnBytes: 5 * 1024 * 1024,
  docMaxBytes: 10 * 1024 * 1024,
  /** RT-02 탭당 공동 편집 문서 10개, ADM-05 사용자당 연결 50 */
  collabDocsPerTab: 10,
  collabConnectionsPerUser: 50,
  /** 05 §3.3 트리 깊이 50 */
  treeDepthMax: 50,
  /** 05 §3.5 검색 본문 200KB */
  searchBodyMaxChars: 200_000,
} as const;
