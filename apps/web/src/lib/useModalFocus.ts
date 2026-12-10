import { useEffect, type RefObject } from 'react';

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/**
 * 이 Esc는 패널을 닫지 않는다 (M4 검토 H5): 이미 누가 처리했거나(슬래시 메뉴 닫기 등), 편집기·입력 목록 안이거나
 * (편집기 Esc = 블록 선택), 열린 메뉴·팝오버가 있으면 그것부터 닫는다
 */
export function ignoreEscape(
  e: KeyboardEvent | { defaultPrevented: boolean; target: EventTarget | null },
) {
  if (e.defaultPrevented) return true;
  const t = e.target as Element | null;
  if (t?.closest?.('.ProseMirror, [role="combobox"], [role="menu"], [role="listbox"]')) return true;
  return !!document.querySelector('[data-radix-popper-content-wrapper], [role="menu"]');
}

/**
 * 모달처럼 덮는 패널(좁은 화면 사이드바 오버레이·우측 패널 시트): 열리면 안으로 포커스, Tab은 안에서만 돌고,
 * Esc로 닫고, 닫히면 연 곳으로 포커스를 돌려준다 (UX-03)
 */
export function useModalFocus(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  onClose: () => void,
) {
  useEffect(() => {
    if (!active) return;
    const el = ref.current;
    if (!el) return;
    const opener = document.activeElement as HTMLElement | null;
    const items = () =>
      [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => !x.closest('[hidden]'));
    (items()[0] ?? el).focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        if (ignoreEscape(e)) return;
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const list = items();
      if (!list.length) return;
      const first = list[0]!;
      const last = list.at(-1)!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    el.addEventListener('keydown', onKey);
    return () => {
      el.removeEventListener('keydown', onKey);
      if (opener?.isConnected) opener.focus();
    };
  }, [ref, active, onClose]);
}
