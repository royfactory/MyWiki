import { Button } from '@libro/ui';
import { RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useParams } from 'react-router';
import { ApiError } from '../../api/client';
import { useTrashPage } from '../../api/trash';
import { t } from '../../i18n';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { NotFoundPage } from '../errors/NotFoundPage';
import { ReadOnlyDoc } from '../pages/ReadOnlyDoc';
import { PurgeDialog, useTrashActions, when } from './TrashPage';

/** /trash/:pageId — 휴지통 페이지: 배너(삭제자·시각·복원·영구 삭제) + 읽기 전용 본문 (VER-04) */
export function TrashPageRoute() {
  const { pageId = '' } = useParams();
  return <TrashPageView pageId={pageId} />;
}

export function TrashPageView({ pageId }: { pageId: string }) {
  const q = useTrashPage(pageId);
  const actions = useTrashActions();
  const [purging, setPurging] = useState(false);
  useDocumentTitle(q.data ? q.data.title || t('page.untitled') : t('shell.trash'));
  if (q.error instanceof ApiError) return <NotFoundPage />;
  if (!q.data) return <p className="p-10 text-ui-body text-tertiary">{t('app.loading')}</p>;
  const d = q.data;
  return (
    <div>
      <div
        role="status"
        className="flex min-h-10 flex-wrap items-center gap-2 border-b border-line bg-highlight px-4 py-2 text-ui-body-sm text-primary"
      >
        <Trash2 aria-hidden size={16} className="text-secondary" />
        <span className="min-w-0 flex-1">
          {t('trash.banner', {
            name: d.deletedBy?.name ?? t('noti.someone'),
            when: when(d.deletedAt),
          })}
        </span>
        <Button size="sm" variant="primary" onClick={() => void actions.restore(d, true)}>
          <RotateCcw aria-hidden size={14} />
          {t('trash.restore')}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setPurging(true)}>
          {t('trash.purge')}
        </Button>
      </div>
      <div className="mx-auto w-full max-w-[calc(var(--doc-width)+48px)] px-6 pt-16 pb-24">
        <h1 className="m-0 text-doc-title font-bold text-primary">
          {d.title || t('page.untitled')}
        </h1>
        <div className="mt-6">
          <ReadOnlyDoc
            pageId={pageId}
            content={d.contentJson}
            label={t('trash.bodyLabel', { title: d.title || t('page.untitled') })}
          />
        </div>
      </div>
      {purging && (
        <PurgeDialog
          item={d}
          onClose={() => setPurging(false)}
          onConfirm={() => void actions.purge(d)}
        />
      )}
    </div>
  );
}
