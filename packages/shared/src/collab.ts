import { z } from 'zod';
import { PageRole } from './permission/roles.js';

// 공동 편집(Hocuspocus) 계약 (04 §6). 연결: WSS {base}collab, 문서 이름 `page:<pageId>`, token = collab 티켓

export const COLLAB_DOC_PREFIX = 'page:';
export const collabDocumentName = (pageId: string) => `${COLLAB_DOC_PREFIX}${pageId}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `page:<uuid>` → pageId (형식이 다르면 null) */
export function parseCollabDocumentName(name: string): string | null {
  if (!name.startsWith(COLLAB_DOC_PREFIX)) return null;
  const id = name.slice(COLLAB_DOC_PREFIX.length);
  return UUID.test(id) ? id.toLowerCase() : null;
}

/** Y.Doc 안의 공유 타입 이름 (04 §5.2): 본문 XmlFragment, 제목 Y.Text. @libro/editor YDOC_FRAGMENT·YDOC_TITLE과 같다 */
export const YDOC_FIELDS = { content: 'default', title: 'title' } as const;
/** 기반 단계 시드가 쓰던 본문 fragment 이름 (scripts/normalize-documents가 변환한다) */
export const LEGACY_CONTENT_FRAGMENT = 'prosemirror';

/** 서버 → 클라이언트 상태 메시지 (Hocuspocus stateless, JSON 문자열) */
export const CollabStatusMessage = z.discriminatedUnion('type', [
  /** COL-07 권한이 바뀜. role이 edit 미만이면 읽기 전용으로 전환 */
  z.object({ type: z.literal('perm'), role: PageRole, readOnly: z.boolean() }),
  /** COL-06 문서가 상한을 넘음. 크기를 늘리는 업데이트는 거부된다 */
  z.object({ type: z.literal('doc.too_large'), bytes: z.number().int(), limit: z.number().int() }),
  /** COL-06 경고 구간(5MB) */
  z.object({ type: z.literal('doc.large'), bytes: z.number().int(), limit: z.number().int() }),
  /** VER-02 버전 복원 등 API 명령이 본문을 바꿈 */
  z.object({
    type: z.literal('restored'),
    versionId: z.uuid().nullable(),
    actorId: z.uuid(),
    /** 복원한 버전이 만들어진 시각 (버전 복원이 아니면 null) — M3 디자인 검토 */
    versionCreatedAt: z.iso.datetime({ offset: true }).nullable().optional(),
    /** 복원한 사람 이름 (안내 문구용) */
    actorName: z.string().optional(),
  }),
  /** 저장 완료 */
  z.object({ type: z.literal('saved'), docVersion: z.number().int() }),
  /**
   * COL-03 연결(재연결) 직후 서버가 보낸다. readOnly=true면 오프라인 중 쌓인 로컬 변경은 병합되지 않는다
   * → "권한이 바뀌어 변경을 저장하지 못했습니다 · 내용 복사"
   */
  z.object({ type: z.literal('connected'), role: PageRole, readOnly: z.boolean() }),
  /**
   * COL-07 재평가 결과 볼 수 없음(권한 제거·휴지통). 서버는 이 메시지를 보낸 직후 연결을 닫는다(4403) →
   * 로컬 변경을 병합하지 말고 복사 안내 + 접근 불가 화면. (QA2 C2: Hocuspocus 문서 단위 close는 코드를 싣지 않아
   * 클라이언트가 4403을 못 받는 경우가 있어 상태 메시지로도 알린다)
   */
  z.object({ type: z.literal('forbidden') }),
]);
export type CollabStatusMessage = z.infer<typeof CollabStatusMessage>;

/**
 * 인증 실패 사유 (Hocuspocus authenticationFailed reason, COL-03·07).
 * forbidden: 볼 수 없음(권한을 잃었거나 휴지통) → 로컬 변경을 병합하지 말고 복사 안내 + 접근 불가 화면
 * unauthorized: 티켓·세션 문제 → 새 티켓으로 다시 시도 (세션이 끝났으면 로그인)
 * too-many-connections: 사용자당 50개 초과
 */
export const COLLAB_AUTH_FAILURE = {
  forbidden: 'forbidden',
  unauthorized: 'unauthorized',
  tooManyConnections: 'too-many-connections',
} as const;

/** Hocuspocus 연결 종료 코드 */
export const COLLAB_CLOSE = {
  /** 티켓 없음·만료·세션 폐기 */
  unauthorized: 4401,
  /** COL-07 권한을 잃음 (보기 권한도 없음 → 페이지가 안 보임) */
  forbidden: 4403,
  /** 읽기 전용 연결에서 업데이트를 보냄 */
  readOnlyViolation: 4409,
  /** 문서 상한 초과 업데이트 */
  tooLarge: 4413,
} as const;

/** 04 §6.4 API → collab 내부 명령 (POST /internal/docs/:pageId/commands, 서비스 토큰) */
export const CollabCommand = z.discriminatedUnion('type', [
  /** 본문 전체 교체 (fragment를 비우고 새 내용을 넣는다, Y.Doc은 그대로) */
  z.object({
    type: z.literal('replace_content'),
    payload: z.object({
      contentJson: z.looseObject({ type: z.literal('doc') }),
      /** 제목도 바꾼다 (버전 복원·템플릿 적용) */
      title: z.string().max(200).optional(),
      /**
       * 원본에 이미 첨부된 파일 (복원 = 그 버전의 첨부, 템플릿 = 템플릿 원본 페이지 첨부). 그 밖의 새 fileId는
       * actorId가 볼 수 있어야 하고 아니면 노드째 지운다 (M3·M4 보안 높음 1). import는 서버가 만든 파일이라 검사하지 않는다
       */
      allowFileIds: z.array(z.uuid()).max(5000).optional(),
    }),
    actorId: z.uuid(),
    reason: z.enum(['restore', 'template', 'import']),
    versionId: z.uuid().optional(),
  }),
  /** 제목만 바꾼다 (DB-07 제목 셀 = 행 페이지 제목) */
  z.object({
    type: z.literal('set_title'),
    payload: z.object({ title: z.string().max(200) }),
    actorId: z.uuid(),
    reason: z.enum(['db_cell']),
  }),
  /** 문서 끝에 블록 추가 */
  z.object({
    type: z.literal('append_blocks'),
    payload: z.object({
      blocks: z.array(z.looseObject({ type: z.string() })).max(1000),
      /** 블록을 옮겨 온 페이지의 첨부 등 (replace_content와 같은 규칙) */
      allowFileIds: z.array(z.uuid()).max(5000).optional(),
    }),
    actorId: z.uuid(),
    reason: z.enum(['move_blocks', 'import', 'template']),
  }),
  /** blockId로 블록 제거 */
  z.object({
    type: z.literal('remove_blocks'),
    payload: z.object({ blockIds: z.array(z.string().min(1).max(64)).max(1000) }),
    actorId: z.uuid(),
    reason: z.enum(['move_blocks']),
  }),
]);
export type CollabCommand = z.infer<typeof CollabCommand>;

export const CollabCommandResult = z.object({
  docVersion: z.number().int(),
  /** append_blocks: 추가한 블록 수, remove_blocks: 지운 블록 수 */
  affected: z.number().int().nonnegative().default(0),
});
export type CollabCommandResult = z.infer<typeof CollabCommandResult>;
