import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { composing } from '../../lib/keys';

// WAI-ARIA tree 키보드 (06 §5.2): ↑↓ 보이는 항목, → 펼치기/첫 자식, ← 접기/부모, Home/End, Enter 열기.
// 포커스는 roving tabindex(트리 안에서 tabIndex=0은 하나)

const ITEM = '[role="treeitem"]';

export function visibleItems(tree: HTMLElement): HTMLElement[] {
  return [...tree.querySelectorAll<HTMLElement>(ITEM)].filter((el) => {
    // 접힌 그룹 안의 항목은 건너뛴다
    let p = el.parentElement;
    while (p && p !== tree) {
      if (p.getAttribute('role') === 'group' && p.hidden) return false;
      p = p.parentElement;
    }
    return true;
  });
}

/** 트리마다 Tab으로 들어올 항목이 하나는 있게 한다(roving tabindex: 현재 페이지가 없으면 첫 항목) */
export function ensureTabStop(tree: HTMLElement) {
  const items = visibleItems(tree);
  if (!items.length || items.some((el) => el.tabIndex === 0)) return;
  items[0]!.tabIndex = 0;
}

export function focusItem(tree: HTMLElement, el: HTMLElement | null | undefined) {
  if (!el) return;
  for (const it of tree.querySelectorAll<HTMLElement>(ITEM)) it.tabIndex = -1;
  el.tabIndex = 0;
  el.focus();
}

export function onTreeKeyDown(
  e: ReactKeyboardEvent<HTMLElement>,
  handlers: {
    toggle: (el: HTMLElement, open: boolean) => void;
    activate: (el: HTMLElement) => void;
    /** Shift+F10·메뉴 키: 행 메뉴 */
    menu: (el: HTMLElement) => void;
  },
) {
  if (composing(e)) return;
  const tree = e.currentTarget;
  const current = (e.target as HTMLElement).closest<HTMLElement>(ITEM);
  if (!current || current !== e.target) return;
  const items = visibleItems(tree);
  const i = items.indexOf(current);
  const expanded = current.getAttribute('aria-expanded');
  switch (e.key) {
    case 'ArrowDown':
      focusItem(tree, items[i + 1]);
      break;
    case 'ArrowUp':
      focusItem(tree, items[i - 1]);
      break;
    case 'Home':
      focusItem(tree, items[0]);
      break;
    case 'End':
      focusItem(tree, items.at(-1));
      break;
    case 'ArrowRight':
      if (expanded === 'false') handlers.toggle(current, true);
      else if (expanded === 'true')
        focusItem(tree, current.querySelector<HTMLElement>(`[role="group"] ${ITEM}`));
      else return;
      break;
    case 'ArrowLeft':
      if (expanded === 'true') handlers.toggle(current, false);
      else focusItem(tree, current.parentElement?.closest<HTMLElement>(ITEM));
      break;
    case 'Enter':
      handlers.activate(current);
      break;
    case 'ContextMenu':
      handlers.menu(current);
      break;
    case 'F10':
      if (!e.shiftKey) return;
      handlers.menu(current);
      break;
    default:
      return;
  }
  e.preventDefault();
}
