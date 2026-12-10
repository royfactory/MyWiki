// 이벤트 받는 사람 규칙 (04 §10.3). Gateway가 연결마다 이 규칙으로 거른다.
// events 테이블의 page_ids / user_ids 컬럼과 짝이다 (05 §3.14).

/**
 * - pages: page_ids 중 하나라도 볼 수 있는(view) 사람
 * - subscribers: page_ids를 `sub` 한 연결 중 볼 수 있는 사람 (댓글·DB·본문 저장 세부)
 * - users: user_ids에 든 사람만 (본인 전용)
 * - teamspace: data.teamspaceId 팀스페이스를 볼 수 있는 사람(공개 = 모든 멤버, 비공개 = 팀스페이스 멤버)
 */
export const AUDIENCE_KINDS = ['pages', 'subscribers', 'users', 'teamspace'] as const;
export type AudienceKind = (typeof AUDIENCE_KINDS)[number];

/** 서버가 이벤트를 낼 때 지정하는 받는 사람 */
export type Audience =
  | { kind: 'pages'; pageIds: string[] }
  | { kind: 'subscribers'; pageIds: string[] }
  | { kind: 'users'; userIds: string[] }
  | { kind: 'teamspace'; teamspaceId: string; userIds?: string[] };
