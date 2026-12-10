import { Button, Dialog, useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorText, t } from '../../i18n';
import { doMove, useMoveConfirm } from './actions';

/** PAGE-04 이동 미리보기 확인: 권한 범위가 바뀌면(볼 수 있게·없게 되는 사람, 다른 팀스페이스) 먼저 알린다 */
export function MoveConfirmDialog() {
  const pending = useMoveConfirm((s) => s.pending);
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!pending) return null;
  const close = () => useMoveConfirm.setState({ pending: null });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && close()}
      title={t('move.title', { title: pending.title || t('page.untitled') })}
      closeLabel={t('common.close')}
      footer={
        <>
          <Button onClick={close}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() => {
              setBusy(true);
              doMove(qc, pending)
                .catch((e: unknown) => toast.show({ message: errorText(e), tone: 'danger' }))
                .finally(() => {
                  setBusy(false);
                  close();
                });
            }}
          >
            {t('move.confirm')}
          </Button>
        </>
      }
    >
      <ul className="flex list-disc flex-col gap-1 pl-5 text-ui-body text-secondary">
        {pending.crossTeamspace && <li>{t('move.crossTeamspace')}</li>}
        {pending.gainedViewers > 0 && <li>{t('move.gained', { count: pending.gainedViewers })}</li>}
        {pending.lostViewers > 0 && <li>{t('move.lost', { count: pending.lostViewers })}</li>}
        {pending.reasons.map((r) => (
          <li key={r}>{t(`move.reason.${r}`)}</li>
        ))}
        {pending.approximate && <li>{t('move.approximate')}</li>}
        {pending.descendantCount > 0 && (
          <li>{t('move.descendants', { count: pending.descendantCount })}</li>
        )}
      </ul>
    </Dialog>
  );
}
