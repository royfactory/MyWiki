import { Button, Dialog, useToast } from '@libro/ui';
import { FileQuestion } from 'lucide-react';
import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { requestAccess } from '../../api/access';
import { errorText, t } from '../../i18n';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { CopyButton } from '../pages/CollabBanners';

/** UX-09 · 06 §5.8 404와 권한 없음은 같은 화면(PERM-06). 접근 요청(PERM-05)은 페이지 화면에서 연결한다 */
export function NotFoundPage({
  canRequestAccess = false,
  pageId,
  localCopy,
}: {
  canRequestAccess?: boolean;
  /** PERM-05 접근 요청 대상 */
  pageId?: string;
  /** COL-07 권한을 잃기 전 이 기기에만 있던 내용 (복사 안내) */
  localCopy?: string | null;
}) {
  const nav = useNavigate();
  const [asking, setAsking] = useState(false);
  const [sent, setSent] = useState(false);
  const sentRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (sent) requestAnimationFrame(() => sentRef.current?.focus());
  }, [sent]);
  useDocumentTitle(t('notFound.title'));
  return (
    <div className="mx-auto flex max-w-[480px] flex-col items-center px-6 py-24 text-center">
      <FileQuestion aria-hidden size={40} strokeWidth={1.5} className="text-tertiary" />
      <h1 className="mt-4 text-ui-title-lg font-semibold text-primary">{t('notFound.title')}</h1>
      <p className="mt-2 text-ui-body text-secondary">{t('notFound.body')}</p>
      {/* COL-03 볼 권한까지 잃었는데 이 기기에 저장 못 한 변경이 있으면: 병합하지 않았다고 알리고 복사 */}
      {localCopy != null && (
        <div role="status" className="mt-4 rounded-lg bg-subtle p-3 text-ui-body-sm text-secondary">
          <p className="m-0">{t('collab.unmerged')}</p>
          {localCopy && (
            <div className="mt-2">
              <CopyButton text={localCopy} />
            </div>
          )}
        </div>
      )}
      {/* M3 검토 M6·H5: 상태 영역은 미리 두고(읽히게), 요청을 보내면 버튼이 사라지므로 이 문장으로 포커스 */}
      <p
        ref={sentRef}
        role="status"
        tabIndex={-1}
        className={sent ? 'mt-4 text-ui-body-sm text-secondary outline-none' : 'sr-only'}
      >
        {sent ? t('access.sent') : ''}
      </p>
      <div className="mt-6 flex gap-2">
        {canRequestAccess && pageId && !sent && (
          <Button onClick={() => setAsking(true)}>{t('notFound.requestAccess')}</Button>
        )}
        <Button variant="primary" onClick={() => nav('/')}>
          {t('notFound.home')}
        </Button>
      </div>
      {asking && pageId && (
        <AccessRequestDialog
          pageId={pageId}
          onClose={(ok) => {
            setAsking(false);
            if (ok) setSent(true);
          }}
        />
      )}
    </div>
  );
}

const REASON_MAX = 200;

/** PERM-05 접근 요청: 사유(선택, 200자). 페이지가 있든 없든 같은 안내 (존재를 드러내지 않는다) */
function AccessRequestDialog({
  pageId,
  onClose,
}: {
  pageId: string;
  onClose: (sent: boolean) => void;
}) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose(false)}
      title={t('access.title')}
      description={t('access.desc')}
      closeLabel={t('common.close')}
      size="sm"
      footer={
        <>
          <Button onClick={() => onClose(false)}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() => {
              setBusy(true);
              void requestAccess(pageId, reason)
                .then(() => onClose(true))
                .catch((e: unknown) => toast.show({ message: errorText(e), tone: 'danger' }))
                .finally(() => setBusy(false));
            }}
          >
            {t('access.send')}
          </Button>
        </>
      }
    >
      <label htmlFor="access-reason" className="text-ui-body-sm font-semibold text-primary">
        {t('access.reason')}
      </label>
      <textarea
        id="access-reason"
        value={reason}
        maxLength={REASON_MAX}
        rows={3}
        onChange={(e) => setReason(e.target.value)}
        aria-describedby="access-reason-count"
        className="mt-1 block w-full resize-none rounded-sm border border-line-strong bg-canvas px-2.5 py-1.5 text-ui-body text-primary focus-visible:outline-2 focus-visible:outline-focus"
      />
      <p id="access-reason-count" className="mt-1 text-right text-ui-caption text-tertiary">
        {reason.length} / {REASON_MAX}
      </p>
    </Dialog>
  );
}
