import { Button } from '@libro/ui';
import { t } from '../../i18n';

/** UX-09 서버 오류 · 오프라인: 다시 시도 */
export function BootstrapError({ onRetry }: { onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="mx-auto flex max-w-[480px] flex-col items-center gap-4 px-6 py-24 text-center"
    >
      <p className="text-ui-body text-secondary">{t('common.error')}</p>
      <Button onClick={onRetry}>{t('common.retry')}</Button>
    </div>
  );
}
