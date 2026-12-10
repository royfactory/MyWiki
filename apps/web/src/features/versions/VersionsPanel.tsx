import type { DiffBlock, PageDto, VersionDto } from '@libro/shared';
import {
  Avatar,
  Button,
  Dialog,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useToast,
  cn,
} from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { useState } from 'react';
import { qk } from '../../api/keys';
import { restoreVersion, useVersion, useVersionDiff, useVersions } from '../../api/versions';
import { errorText, t, type MessageKey } from '../../i18n';
import { avatarSrc } from '../../lib/basePath';
import { ReadOnlyDoc } from '../pages/ReadOnlyDoc';
import { versionTime } from './time';

// VER-01~03 버전 기록: 우측 패널 목록(시각·편집자) → 미리 보기(읽기 전용)·비교(추가 초록 밑줄·삭제 빨간 취소선)·복원(확인)

export { versionTime };

export function VersionsPanel({ page }: { page: PageDto }) {
  const list = useVersions(page.id);
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const [open, setOpen] = useState<VersionDto | null>(null);
  return (
    <div className="flex flex-col p-2">
      {list.isPending ? (
        <div aria-busy="true" className="flex flex-col gap-2 p-2">
          <Skeleton height={48} />
          <Skeleton height={48} />
        </div>
      ) : list.isError ? (
        <p role="alert" className="p-2 text-ui-body text-danger">
          {errorText(list.error)}
        </p>
      ) : !items.length ? (
        <p className="p-4 text-ui-body text-tertiary">{t('version.empty')}</p>
      ) : (
        <ul aria-label={t('version.title')} className="m-0 flex list-none flex-col p-0">
          {items.map((v) => (
            <li key={v.id}>
              <button
                type="button"
                aria-current={open?.id === v.id ? 'true' : undefined}
                onClick={() => setOpen(v)}
                className="flex min-h-14 w-full items-center gap-3 rounded-sm px-2 py-2 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
              >
                <History aria-hidden size={16} className="shrink-0 text-tertiary" />
                <span className="min-w-0 flex-1">
                  <span className="block text-ui-body font-semibold text-primary">
                    <time dateTime={v.createdAt}>{versionTime(v.createdAt)}</time>
                  </span>
                  <span className="block truncate text-ui-caption text-tertiary">
                    {t(`version.reason.${v.reason}`)}
                    {v.editors.length > 0 && ` · ${v.editors.map((e) => e.name).join(', ')}`}
                  </span>
                </span>
                <span aria-hidden className="flex shrink-0 -space-x-1.5">
                  {v.editors.slice(0, 3).map((e) => (
                    <Avatar
                      key={e.id}
                      userId={e.id}
                      name={e.name}
                      src={avatarSrc(e.avatarUrl)}
                      size={20}
                    />
                  ))}
                </span>
              </button>
            </li>
          ))}
          {list.hasNextPage && (
            <li className="p-2">
              <Button
                size="sm"
                variant="ghost"
                block
                loading={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
              >
                {t('tree.loadMore')}
              </Button>
            </li>
          )}
        </ul>
      )}
      {open && <VersionDialog page={page} version={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function VersionDialog({
  page,
  version,
  onClose,
}: {
  page: PageDto;
  version: VersionDto;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const detail = useVersion(version.id);
  const [tab, setTab] = useState('preview');
  const diff = useVersionDiff(tab === 'diff' ? version.id : null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const canRestore = page.allowedActions.includes('version.restore') && !page.locked;
  const restore = () => {
    setBusy(true);
    restoreVersion(version.id)
      .then(() => {
        toast.show({
          message: t('version.restoredToast', { when: versionTime(version.createdAt) }),
        });
        void qc.invalidateQueries({ queryKey: qk.versions(page.id) });
        setConfirm(false);
        onClose();
      })
      .catch((e: unknown) => toast.show({ message: errorText(e), tone: 'danger' }))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <Dialog
        open
        onOpenChange={(o) => !o && onClose()}
        title={t('version.dialogTitle', { when: versionTime(version.createdAt) })}
        description={`${t(`version.reason.${version.reason}`)}${version.editors.length ? ` · ${version.editors.map((e) => e.name).join(', ')}` : ''}`}
        closeLabel={t('common.close')}
        size="xl"
        footer={
          <>
            {page.locked && (
              <span className="mr-auto self-center text-ui-body-sm text-secondary">
                {t('version.locked')}
              </span>
            )}
            <Button onClick={onClose}>{t('common.close')}</Button>
            {canRestore && (
              <Button variant="primary" onClick={() => setConfirm(true)}>
                {t('version.restore')}
              </Button>
            )}
          </>
        }
      >
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList label={t('version.view')}>
            <TabsTrigger value="preview">{t('version.preview')}</TabsTrigger>
            <TabsTrigger value="diff">{t('version.compare')}</TabsTrigger>
          </TabsList>
          <TabsContent value="preview">
            {/* M3 검토 M9: 미리 보기는 본문 폭(720px) 가운데 */}
            <div className="mx-auto max-w-[var(--doc-width)] pt-4">
              {detail.data ? (
                <>
                  <h2 className="m-0 mb-4 text-doc-h1 font-bold text-primary">
                    {detail.data.title || t('page.untitled')}
                  </h2>
                  <ReadOnlyDoc
                    pageId={page.id}
                    content={detail.data.contentJson}
                    label={t('version.previewLabel')}
                  />
                </>
              ) : detail.isError ? (
                <p role="alert" className="text-ui-body text-danger">
                  {errorText(detail.error)}
                </p>
              ) : (
                <Skeleton height={160} />
              )}
            </div>
          </TabsContent>
          <TabsContent value="diff">
            <div className="pt-4">
              <p className="m-0 mb-3 flex flex-wrap gap-4 text-ui-caption text-secondary">
                <span>{t('version.diffHelp')}</span>
                <span>
                  <ins className="text-diff-added underline decoration-2 underline-offset-2">
                    {t('version.added')}
                  </ins>
                </span>
                <span>
                  <del className="text-diff-removed line-through">{t('version.removed')}</del>
                </span>
              </p>
              {diff.data ? (
                <DiffView blocks={diff.data.blocks} />
              ) : diff.isError ? (
                <p role="alert" className="text-ui-body text-danger">
                  {errorText(diff.error)}
                </p>
              ) : (
                <Skeleton height={160} />
              )}
            </div>
          </TabsContent>
        </Tabs>
      </Dialog>
      {confirm && (
        <Dialog
          open
          onOpenChange={(o) => !o && setConfirm(false)}
          title={t('version.confirmTitle')}
          description={t('version.confirmDesc', { when: versionTime(version.createdAt) })}
          closeLabel={t('common.close')}
          size="sm"
          footer={
            <>
              <Button onClick={() => setConfirm(false)}>{t('common.cancel')}</Button>
              <Button variant="primary" loading={busy} onClick={restore}>
                {t('version.restore')}
              </Button>
            </>
          }
        >
          {null}
        </Dialog>
      )}
    </>
  );
}

/** M3 검토 M10: 블록 종류는 노드 이름("image") 대신 i18n 이름 */
export function blockTypeName(type: string): string {
  const key = `blocks.type.${type}` as MessageKey;
  const s = t(key);
  return s === key ? t('blocks.type.other') : s;
}

/** VER-03 비교: 블록마다 글자 단위. 추가 = <ins> 초록 밑줄, 삭제 = <del> 빨간 취소선 (색만으로 구분하지 않게 선 모양도 다르다) */
export function DiffView({ blocks }: { blocks: DiffBlock[] }) {
  const changed = blocks.filter((b) => b.status !== 'same').length;
  return (
    <div>
      <p className="sr-only" aria-live="polite">
        {t('version.changedBlocks', { count: changed })}
      </p>
      {!changed && <p className="text-ui-body text-tertiary">{t('version.noDiff')}</p>}
      <ol className="m-0 flex list-none flex-col gap-1 p-0 text-ui-body leading-7 text-primary">
        {blocks.map((b, i) => (
          <li
            key={b.blockId ?? i}
            className={cn(
              'rounded-xs px-2',
              b.status === 'added' && 'bg-diff-added-bg',
              b.status === 'removed' && 'bg-diff-removed-bg',
              b.status === 'same' && 'text-secondary',
            )}
          >
            {b.status !== 'same' && (
              <span className="sr-only">{t(`version.block.${b.status}`)}: </span>
            )}
            {b.ops.map((o, j) =>
              o.op === 'insert' ? (
                <ins key={j} className="text-diff-added underline decoration-2 underline-offset-2">
                  {o.text}
                </ins>
              ) : o.op === 'delete' ? (
                <del key={j} className="text-diff-removed line-through">
                  {o.text}
                </del>
              ) : (
                <span key={j}>{o.text}</span>
              ),
            )}
            {!b.ops.length && (
              <span className="text-tertiary">
                {t('version.emptyBlock', { type: blockTypeName(b.type) })}
              </span>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
