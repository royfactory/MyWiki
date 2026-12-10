// 04 §7.1 트리·상속 경로 계산. 시드와 서버(페이지 생성·이동·상속 끊기)가 같이 쓴다.

export interface TreeParent {
  id: string;
  ancestorIds: string[];
  inheritPath: string[];
  boundaryPageId: string | null;
}

export interface TreeFields {
  ancestorIds: string[];
  inheritPath: string[];
  boundaryPageId: string | null;
  depth: number;
}

/**
 * 새 페이지(또는 이동한 페이지)의 경로 컬럼.
 * - ancestor_ids: 루트부터 부모까지
 * - inherit=false면 자기가 경계: boundary = 자기, inherit_path = [자기]
 * - 아니면 부모의 경계를 물려받고 inherit_path = 부모 inherit_path + 자기 (부모가 없으면 [자기], 경계 = 루트(NULL))
 */
export function treeFieldsFor(parent: TreeParent | null, id: string, inherit: boolean): TreeFields {
  const ancestorIds = parent ? [...parent.ancestorIds, parent.id] : [];
  if (!inherit)
    return { ancestorIds, inheritPath: [id], boundaryPageId: id, depth: ancestorIds.length };
  return {
    ancestorIds,
    inheritPath: parent ? [...parent.inheritPath, id] : [id],
    boundaryPageId: parent ? parent.boundaryPageId : null,
    depth: ancestorIds.length,
  };
}

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** n번째 형제 정렬 키 (fractional-indexing 형식 'a0'..'az', 시드용). n < 62 */
export function nthSortKey(n: number): string {
  if (n < 0 || n >= DIGITS.length) throw new Error(`sort key index out of range: ${n}`);
  return `a${DIGITS[n]}`;
}
