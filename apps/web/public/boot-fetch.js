// NFR-01 첫 요청을 앱 번들(1MB)을 받고 평가하기 전에 시작한다: refresh(로그인 확인)와, /p/:id면 그 페이지.
// 앱(src/api/client.ts refreshSession, src/lib/firstScreen.ts)이 결과를 한 번만 가져다 쓴다(Refresh 토큰은 한 번만 쓴다).
// CSP script-src 'self' — 인라인 대신 파일. 실패하면 앱이 평소처럼 직접 요청한다
(function () {
  try {
    var src = (document.currentScript && document.currentScript.src) || '';
    var base = new URL('.', src || location.href).pathname; // 예: /code/ports/5280/
    var api = base + 'api/v1';
    var refresh = fetch(api + '/auth/refresh', { method: 'POST', credentials: 'same-origin' }).then(
      function (r) {
        return r.ok
          ? r.json().then(function (body) {
              return { ok: true, body: body };
            })
          : { ok: false, body: null };
      },
    );
    var rest = location.pathname.slice(base.length - 1);
    var m = /^\/p\/([0-9a-fA-F-]{36})(?:$|[/?#])/.exec(rest);
    var page = null;
    if (m) {
      var id = m[1].toLowerCase();
      page = refresh.then(function (s) {
        if (!s.ok || !s.body || !s.body.accessToken) return null;
        return fetch(api + '/pages/' + id, {
          credentials: 'same-origin',
          headers: { authorization: 'Bearer ' + s.body.accessToken },
        }).then(function (r) {
          return r.ok
            ? r.json().then(function (j) {
                return { id: id, body: j };
              })
            : null;
        });
      });
      page.catch(function () {});
    }
    refresh.catch(function () {});
    window.__libroBoot = { refresh: refresh, page: page };
  } catch {
    /* 앱이 직접 요청한다 */
  }
})();
