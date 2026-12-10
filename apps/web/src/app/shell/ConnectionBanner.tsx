import { Spinner } from '@libro/ui';
import { t } from '../../i18n';
import { useRealtime } from '../../realtime/client';

/** RT-05 끊긴 지 3초가 넘으면 상단에 "연결 중…" */
export function ConnectionBanner() {
  const banner = useRealtime((s) => s.banner);
  return (
    <div role="status" aria-live="polite">
      {banner && (
        <div className="flex h-8 items-center justify-center gap-2 border-b border-line bg-highlight px-4 text-ui-body-sm text-primary">
          <Spinner size={12} className="text-secondary" />
          <span className="font-semibold">{t('realtime.connecting')}</span>
          <span className="hidden text-secondary md:inline">{t('realtime.connectingDetail')}</span>
        </div>
      )}
    </div>
  );
}
