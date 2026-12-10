// COL-02 협업자 커서·선택 (06 §2.4). 색은 CSS 변수(--collab-1~8, 테마마다 다름)로 칠한다 —
// collaboration-caret의 기본 렌더는 #RRGGBB만 받아 var()를 버리므로 직접 그린다.
// 스크린리더에는 숨긴다(06 §9). 이 파일은 브라우저에서만 불린다(노드 생성은 함수 안에서)

/** 사용자 ID → 1~8. @libro/ui Avatar(collabColorIndex)와 같은 해시라 아바타와 커서 색이 같다 */
export function collabIndex(key: string): number {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return (h % 8) + 1;
}

const indexOf = (user: Record<string, unknown>) =>
  collabIndex(String(user.id ?? user.name ?? 'anonymous'));

export function renderCaret(user: Record<string, unknown>): HTMLElement {
  const caret = document.createElement('span');
  caret.className = `collaboration-carets__caret collab-${indexOf(user)}`;
  caret.setAttribute('aria-hidden', 'true');
  if (user.id) caret.setAttribute('data-user-id', String(user.id));
  const label = document.createElement('span');
  label.className = 'collaboration-carets__label';
  label.textContent = String(user.name ?? '');
  caret.append(label);
  return caret;
}

export function renderCaretSelection(user: Record<string, unknown>) {
  return {
    nodeName: 'span',
    class: `collaboration-carets__selection collab-${indexOf(user)}`,
    'aria-hidden': 'true',
  };
}
