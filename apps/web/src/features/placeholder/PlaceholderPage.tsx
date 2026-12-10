import { t, type MessageKey } from '../../i18n';
import { useDocumentTitle } from '../../lib/useDocumentTitle';

/** 기반 단계 자리 화면 (알림함·개인 공간·템플릿·휴지통·팀스페이스·페이지는 M1~에서) */
export function PlaceholderPage({ titleKey }: { titleKey: MessageKey }) {
  useDocumentTitle(t(titleKey));
  return (
    <div className="mx-auto w-full max-w-[calc(var(--doc-width)+48px)] px-6 py-12">
      <h1 className="text-doc-h1 font-bold text-primary">{t(titleKey)}</h1>
      <p className="mt-4 text-ui-body text-tertiary">{t('common.comingSoon')}</p>
    </div>
  );
}
