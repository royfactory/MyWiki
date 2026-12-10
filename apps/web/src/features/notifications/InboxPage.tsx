import { t } from '../../i18n';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { NotificationList } from './NotificationList';

/** NOTI-01 알림함 전체 화면 */
export function InboxPage() {
  useDocumentTitle(t('shell.inbox'));
  return (
    <div className="mx-auto w-full max-w-[calc(var(--doc-width)+48px)] px-6 py-12">
      <h1 className="sr-only">{t('shell.inbox')}</h1>
      <NotificationList />
    </div>
  );
}
