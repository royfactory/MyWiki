/**
 * 편집기 위에 뜨는 메뉴(슬래시·멘션)를 붙일 곳. 대화상자(role=dialog) 안 편집기면 그 대화상자 안에 붙인다 —
 * 바깥(body)에 붙이면 모달 대화상자가 바깥 클릭으로 보고 닫히거나(내용 유실) 포커스 가두기에 막힌다 (M4 검토 H6)
 */
export function menuHost(editorDom: HTMLElement): HTMLElement {
  return editorDom.closest<HTMLElement>('[role="dialog"]') ?? document.body;
}
