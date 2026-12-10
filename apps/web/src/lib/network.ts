// COL-03·RT-05 브라우저 네트워크 상태. heartbeat(30초)를 기다리지 않고 `offline`·`online` 이벤트로 바로 안다
// (QA2: 이벤트를 쓰지 않아 끊김 표시가 38초 걸렸다). `online`은 "아마 연결됨"일 뿐이라 실제 연결 여부는
// 각 소켓이 판단하고, 여기서는 "확실히 끊김"과 "지금 다시 연결해 볼 때"만 알린다

/** 네트워크가 끊기거나(false) 돌아오면(true) 부른다. 돌려준 함수로 푼다 */
export function onNetworkChange(cb: (online: boolean) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const off = () => cb(false);
  const on = () => cb(true);
  window.addEventListener('offline', off);
  window.addEventListener('online', on);
  return () => {
    window.removeEventListener('offline', off);
    window.removeEventListener('online', on);
  };
}
