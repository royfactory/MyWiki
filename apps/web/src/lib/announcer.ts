import { create } from 'zustand';

// 공용 polite 안내(스크린리더). 짧은 시간에 여러 번 오면 묶어서 한 번만 읽는다 (M2 검토 M4)

type Kind = 'comment' | 'notification';
const pending: Record<Kind, number> = { comment: 0, notification: 0 };
let timer: ReturnType<typeof setTimeout> | undefined;
let render: (counts: Record<Kind, number>) => string = () => '';

export const useAnnouncer = create<{ text: string }>(() => ({ text: '' }));

/** i18n 문구를 만드는 함수 (앱 시작 때 한 번) */
export function setAnnouncerFormat(fn: (counts: Record<Kind, number>) => string) {
  render = fn;
}

export function announce(kind: Kind) {
  pending[kind] += 1;
  clearTimeout(timer);
  timer = setTimeout(() => {
    const text = render({ ...pending });
    pending.comment = 0;
    pending.notification = 0;
    if (text) useAnnouncer.setState({ text });
  }, 1500);
}
