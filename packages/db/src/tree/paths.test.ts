import { describe, expect, it } from 'vitest';
import { nthSortKey, treeFieldsFor } from './paths.js';

describe('PERM-02 상속 경로 계산', () => {
  it('PERM-02 루트 페이지는 경계가 NULL, inherit_path = [자기]', () => {
    expect(treeFieldsFor(null, 'a', true)).toEqual({
      ancestorIds: [],
      inheritPath: ['a'],
      boundaryPageId: null,
      depth: 0,
    });
  });
  it('PERM-02 자식은 부모 경로를 잇고, PERM-03 상속을 끊으면 자기가 경계', () => {
    const a = { id: 'a', ...treeFieldsFor(null, 'a', true) };
    const b = { id: 'b', ...treeFieldsFor(a, 'b', false) };
    const c = treeFieldsFor(b, 'c', true);
    expect(b.inheritPath).toEqual(['b']);
    expect(b.boundaryPageId).toBe('b');
    expect(c).toEqual({
      ancestorIds: ['a', 'b'],
      inheritPath: ['b', 'c'],
      boundaryPageId: 'b',
      depth: 2,
    });
  });
  it('PAGE-04 정렬 키는 순서대로 커진다', () => {
    const keys = Array.from({ length: 62 }, (_, i) => nthSortKey(i));
    expect([...keys].sort()).toEqual(keys);
  });
});
