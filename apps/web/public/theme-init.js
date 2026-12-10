// UX-04 테마: 저장된 선택(light|dark|system, 기본 system)을 첫 그리기 전에 <html data-theme>에 반영한다.
// src/lib/theme.ts와 같은 키를 쓴다. 인라인 스크립트는 CSP로 막혀 있어 파일로 둔다.
(function () {
  var pref = 'system';
  try {
    pref = localStorage.getItem('libro.theme') || 'system';
  } catch {
    /* 저장소를 못 쓰면 시스템 설정 */
  }
  var dark =
    pref === 'dark' ||
    (pref !== 'light' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
})();
