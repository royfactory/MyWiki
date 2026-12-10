import { t } from '../../i18n';
import { setAnnouncerFormat, useAnnouncer } from '../../lib/announcer';

setAnnouncerFormat(({ comment, notification }) =>
  [
    comment ? t('live.comments', { count: comment }) : '',
    notification ? t('live.notifications', { count: notification }) : '',
  ]
    .filter(Boolean)
    .join(' · '),
);

/** 새 댓글·알림을 스크린리더에 묶어서 알린다 (M4) */
export function LiveAnnouncer() {
  const text = useAnnouncer((s) => s.text);
  return (
    <p role="status" aria-live="polite" className="sr-only">
      {text}
    </p>
  );
}
