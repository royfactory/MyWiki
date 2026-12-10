import { YDOC_TITLE } from '@libro/editor';
import { PAGE_TITLE_MAX } from '@libro/shared';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import { t } from '../../i18n';

/**
 * 두 문자열의 바뀐 구간 (앞뒤 공통 부분을 뺀다) → Y.Text에 최소 변경만 넣는다.
 * cursor(입력 뒤 커서 위치)를 주면 같은 글자 옆에 넣을 때("-" 옆에 "-") 실제로 친 자리를 쓴다 (QA B5)
 */
export function diffRange(
  prev: string,
  next: string,
  cursor?: number,
): { index: number; remove: number; insert: string } | null {
  if (prev === next) return null;
  const grow = next.length - prev.length;
  if (cursor !== undefined && grow > 0 && cursor - grow >= 0 && cursor <= next.length) {
    const at = cursor - grow;
    if (next.slice(0, at) === prev.slice(0, at) && next.slice(cursor) === prev.slice(at))
      return { index: at, remove: 0, insert: next.slice(at, cursor) };
  }
  let start = 0;
  while (start < prev.length && start < next.length && prev[start] === next[start]) start += 1;
  let endPrev = prev.length;
  let endNext = next.length;
  while (endPrev > start && endNext > start && prev[endPrev - 1] === next[endNext - 1]) {
    endPrev -= 1;
    endNext -= 1;
  }
  return { index: start, remove: endPrev - start, insert: next.slice(start, endNext) };
}

/**
 * PAGE-02 제목: Y.Text `title`과 양방향 연결(공동 편집). REST로는 바꾸지 않는다.
 * 06 §3.2 doc.title 40px/1.25/700. Enter는 본문으로(한글 조합 중이면 무시, BLK-10). 최대 200자
 */
export function CollabTitle({
  doc,
  fallback,
  editable,
  onEnter,
  autoFocus,
  id = 'page-title',
}: {
  doc: Y.Doc | null;
  fallback: string;
  editable: boolean;
  onEnter: () => void;
  /** 방금 만든 페이지: 편집할 수 있게 되면 제목에 포커스 (QA B1) */
  autoFocus?: boolean;
  /** 한 화면에 제목이 둘일 때 (DB-06 행 사이드 피크) */
  id?: string;
}) {
  const ytext = doc?.getText(YDOC_TITLE) ?? null;
  const [value, setValue] = useState(() => ytext?.toString() || fallback);
  const composing = useRef(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  // 원격 변경 뒤 내 커서를 그 글자 기준(Y 상대 위치)으로 되돌린다 — 값이 바뀌면 textarea 커서가 끝으로 튀지 않게 (QA B5)
  const caret = useRef<{ start: Y.RelativePosition; end: Y.RelativePosition } | null>(null);
  const restore = useRef<{ start: number; end: number } | null>(null);
  /**
   * 화면(textarea)이 지금 보여 주는 글자와 그때의 Y 상대 위치. 원격 변경이 아직 화면에 그려지기 전에 사용자가 치면
   * 화면 글자 기준 diff를 지금 Y.Text 위치로 옮겨서 넣는다 — 상대 글자를 지우지 않게 (QA B5 "제목--AB")
   */
  type Base = { str: string; left: Y.RelativePosition[]; right: Y.RelativePosition[] };
  const base = useRef<Base | null>(null);
  const pending = useRef<Base | null>(null);
  const makeBase = (t: Y.Text): Base => {
    const str = t.toString();
    const idx = Array.from({ length: str.length + 1 }, (_, i) => i);
    return {
      str,
      left: idx.map((i) => Y.createRelativePositionFromTypeIndex(t, i, -1)),
      right: idx.map((i) => Y.createRelativePositionFromTypeIndex(t, i, 0)),
    };
  };
  const remember = () => {
    const el = ref.current;
    if (!el || !ytext || document.activeElement !== el) return;
    caret.current = {
      start: Y.createRelativePositionFromTypeIndex(ytext, el.selectionStart, -1),
      end: Y.createRelativePositionFromTypeIndex(ytext, el.selectionEnd, -1),
    };
  };

  useEffect(() => {
    if (!ytext) {
      setValue(fallback);
      return;
    }
    const sync = (e: Y.YTextEvent) => {
      if (composing.current) return;
      const el = ref.current;
      const c = caret.current;
      if (el && c && ytext.doc && document.activeElement === el && !e.transaction.local) {
        const s = Y.createAbsolutePositionFromRelativePosition(c.start, ytext.doc);
        const en = Y.createAbsolutePositionFromRelativePosition(c.end, ytext.doc);
        if (s && en) restore.current = { start: s.index, end: en.index };
      }
      pending.current = makeBase(ytext);
      setValue(pending.current.str);
    };
    // 아직 비어 있으면(동기화 전) 서버 제목을 보여 준다
    base.current = makeBase(ytext);
    pending.current = null;
    setValue(ytext.toString() || fallback);
    ytext.observe(sync);
    return () => ytext.unobserve(sync);
  }, [ytext, fallback]);

  const focused = useRef(false);
  useEffect(() => {
    if (!autoFocus || focused.current || !editable || !ytext) return;
    const el = ref.current;
    if (!el) return;
    focused.current = true;
    // 사용자가 이미 다른 곳(본문 등)으로 옮겼으면 빼앗지 않는다
    const a = document.activeElement;
    if (a && a !== document.body && a.closest('.libro-doc')) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [autoFocus, editable, ytext]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${el.scrollHeight}px`;
    if (pending.current && pending.current.str === el.value) {
      base.current = pending.current;
      pending.current = null;
    }
    const r = restore.current;
    restore.current = null;
    if (r && document.activeElement === el && el.value === value)
      el.setSelectionRange(r.start, r.end);
  }, [value]);

  const push = (next: string) => {
    if (!ytext) return;
    const clean = next.replace(/[\r\n]+/g, ' ').slice(0, PAGE_TITLE_MAX);
    const el = ref.current;
    const cursor = el && el.value === next ? el.selectionEnd : undefined;
    const doc = ytext.doc;
    const b = base.current;
    const shown = b?.str ?? ytext.toString();
    const d = diffRange(shown, clean, cursor);
    if (!d || !doc) return;
    // 화면 기준 위치 → 지금 Y.Text 위치
    const abs = (r: Y.RelativePosition | undefined, fallbackIndex: number) =>
      (r && Y.createAbsolutePositionFromRelativePosition(r, doc)?.index) ?? fallbackIndex;
    const stale = !!b && b.str !== ytext.toString();
    const from = stale
      ? abs(d.remove || d.index === 0 ? b.right[d.index] : b.left[d.index], d.index)
      : d.index;
    const to =
      stale && d.remove ? abs(b.left[d.index + d.remove], from + d.remove) : from + d.remove;
    doc.transact(() => {
      if (to > from) ytext.delete(from, to - from);
      if (d.insert) ytext.insert(from, d.insert);
    });
    const now = ytext.toString();
    if (now !== clean) {
      // 화면에 아직 없는 원격 글자가 있었다 → 합친 결과로 다시 그리고 커서는 내가 넣은 글자 뒤로
      pending.current = makeBase(ytext);
      restore.current = { start: from + d.insert.length, end: from + d.insert.length };
      setValue(now);
    } else base.current = makeBase(ytext);
    remember();
  };

  return (
    <h1 className="m-0" aria-label={value || t('page.untitled')}>
      <label htmlFor={id} className="sr-only">
        {t('page.titleLabel')}
      </label>
      <textarea
        id={id}
        ref={ref}
        rows={1}
        value={value}
        readOnly={!editable || !ytext}
        maxLength={PAGE_TITLE_MAX}
        placeholder={t('page.untitled')}
        spellCheck={false}
        onChange={(e) => {
          setValue(e.target.value);
          if (!composing.current) push(e.target.value);
        }}
        onSelect={remember}
        onFocus={remember}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={(e) => {
          composing.current = false;
          push(e.currentTarget.value);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (
            e.key === 'Enter' ||
            (e.key === 'ArrowDown' &&
              e.currentTarget.selectionStart === e.currentTarget.value.length)
          ) {
            e.preventDefault();
            onEnter();
          }
        }}
        className="libro-title block w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-doc-title font-bold tracking-[-0.02em] text-primary outline-none placeholder:text-placeholder"
      />
    </h1>
  );
}
