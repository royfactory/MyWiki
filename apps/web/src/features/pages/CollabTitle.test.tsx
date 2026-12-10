import { YDOC_TITLE } from '@libro/editor';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CollabTitle } from './CollabTitle';

// QA B5 (PAGE-02 제목 공동 편집): 원격 글자가 화면에 그려지기 전에 쳐도 상대 글자를 지우지 않는다

describe('PAGE-02 제목 공동 편집 (B5)', () => {
  it('B5 화면이 원격 변경을 아직 못 그린 상태의 입력도 상대 글자를 지우지 않고 합친다', () => {
    const doc = new Y.Doc();
    const text = doc.getText(YDOC_TITLE);
    text.insert(0, '제목');
    render(<CollabTitle doc={doc} fallback="" editable onEnter={() => {}} />);
    const box = screen.getByRole('textbox', { name: '페이지 제목' }) as HTMLTextAreaElement;
    act(() => box.focus());
    // 상대가 끝에 "-A"를 넣었지만 React가 아직 다시 그리지 않았다
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    other.getText(YDOC_TITLE).insert(2, '-A');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
    // 화면(옛 글자 "제목") 기준으로 "-B" 입력
    expect(box.value).toBe('제목');
    fireEvent.change(box, { target: { value: '제목-B' } });
    const t = text.toString();
    expect(t).toContain('-A');
    expect(t).toContain('-B');
    expect(t.length).toBe('제목-A-B'.length);
  });
});
