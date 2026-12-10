// 휘발성 이벤트(eph) 수신자 목록 (DB-07 db.cell_focus 등). 저장하지 않고 화면 스토어만 바꾼다
type Listener = (f: { type: string; data: unknown }) => void;
const listeners = new Set<Listener>();

export function onEphemeral(fn: Listener) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
export function dispatchEphemeral(f: { type: string; data: unknown }) {
  for (const l of listeners) l(f);
}
