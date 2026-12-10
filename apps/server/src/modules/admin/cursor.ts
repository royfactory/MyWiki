import { DomainError } from '../../common/errors/domain-error.js';

// 관리 목록 커서 (04 §9.1): 정렬 키 배열을 base64url JSON으로. 형식이 틀리면 400

export const encodeCursor = (parts: Array<string | number>): string =>
  Buffer.from(JSON.stringify(parts)).toString('base64url');

export function decodeCursor(c: string | undefined, n: number): string[] | null {
  if (!c) return null;
  try {
    const v = JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) as unknown;
    if (Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'string')) return v;
  } catch {
    /* 아래에서 거부 */
  }
  throw new DomainError('VALIDATION_FAILED', '커서가 올바르지 않습니다');
}

/** LIKE 특수 문자 이스케이프 */
export const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
