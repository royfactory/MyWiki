import { Button, useToast } from '@libro/ui';
import { AlertTriangle, Eye, History, WifiOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { t } from '../../i18n';
import type { InfiniteData } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import type { VersionListResponse } from '@libro/shared';
import { qk } from '../../api/keys';
import { useSession } from '../../stores/session';
import { versionTime } from '../versions/time';
import type { CollabState, DismissKey } from './useCollab';

function Banner({
  tone,
  icon,
  children,
  actions,
}: {
  tone: 'warn' | 'danger' | 'info';
  icon: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={`flex min-h-10 items-center gap-2 border-b px-4 py-2 text-ui-body-sm ${tone === 'info' ? 'border-line bg-subtle' : 'border-line bg-highlight'} text-primary`}
    >
      <span aria-hidden className={tone === 'danger' ? 'text-danger' : 'text-secondary'}>
        {icon}
      </span>
      <span className="min-w-0 flex-1">{children}</span>
      {actions}
    </div>
  );
}

/** 복사(클립보드)로 로컬 내용을 살려 주는 버튼 */
export function CopyButton({ text }: { text: string | (() => string) }) {
  const toast = useToast();
  return (
    <Button
      size="sm"
      onClick={() =>
        void navigator.clipboard
          ?.writeText(typeof text === 'function' ? text() : text)
          .then(() => toast.show({ message: t('collab.copied') }))
      }
    >
      {t('collab.copy')}
    </Button>
  );
}

/** COL-03·06·07 공동 편집 상태 배너 */
export function CollabBanners({
  state,
  editable,
  onDismiss,
  copyDoc,
  pageId,
}: {
  pageId: string;
  state: CollabState;
  editable: boolean;
  /** 지금 문서를 Markdown으로 (읽기 전용 배너의 복사, M2 검토 M10) */
  copyDoc?: () => string;
  onDismiss: (k: DismissKey) => void;
}) {
  return (
    <>
      {editable && state.readOnly && (
        <Banner
          tone="info"
          icon={<Eye size={16} />}
          // 오프라인 글을 잃은 안내가 있으면 "내용 복사"는 그쪽(이 기기의 글) 하나만 — 서버 문서 복사와 헷갈리지 않게
          {...(copyDoc && state.unmerged === null
            ? { actions: <CopyButton text={copyDoc} /> }
            : {})}
        >
          {t('collab.nowReadOnly')}
        </Banner>
      )}
      {state.unmerged !== null && (
        <Banner
          tone="danger"
          icon={<AlertTriangle size={16} />}
          actions={
            <>
              {state.unmerged && <CopyButton text={state.unmerged} />}
              <Button size="sm" variant="ghost" onClick={() => onDismiss('unmerged')}>
                {t('common.close')}
              </Button>
            </>
          }
        >
          {t('collab.unmerged')}
        </Banner>
      )}
      {state.expiredLocal && (
        <Banner
          tone="warn"
          icon={<WifiOff size={16} />}
          actions={
            <>
              <CopyButton text={state.expiredLocal} />
              <Button size="sm" variant="ghost" onClick={() => onDismiss('expiredLocal')}>
                {t('common.close')}
              </Button>
            </>
          }
        >
          {t('collab.expiredLocal')}
        </Banner>
      )}
      {state.tooLarge ? (
        <Banner tone="danger" icon={<AlertTriangle size={16} />}>
          {t('collab.tooLarge')}
        </Banner>
      ) : (
        state.large && (
          <Banner
            tone="warn"
            icon={<AlertTriangle size={16} />}
            actions={
              <Button size="sm" variant="ghost" onClick={() => onDismiss('large')}>
                {t('common.close')}
              </Button>
            }
          >
            {t('collab.large')}
          </Banner>
        )
      )}
      {state.restored && (
        <RestoredBanner pageId={pageId} state={state} onClose={() => onDismiss('restored')} />
      )}
      {state.tooManyConnections && (
        <Banner tone="warn" icon={<AlertTriangle size={16} />}>
          {t('collab.tooMany')}
        </Banner>
      )}
    </>
  );
}

/** VER-02 누가 어느 버전으로 복원했는지 (열려 있던 사람 모두에게) */
function RestoredBanner({
  pageId,
  state,
  onClose,
}: {
  pageId: string;
  state: CollabState;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const me = useSession((s) => s.me);
  const r = state.restored!;
  // M3 검토 H1: 내가 복원했으면 "내가님이…"가 아니라 본인용 문장
  const mine = r.actorId === me?.id;
  const name =
    r.actorName ?? state.peers.find((p) => p.id === r.actorId)?.name ?? t('noti.someone');
  const at =
    r.versionCreatedAt ??
    qc
      .getQueryData<InfiniteData<VersionListResponse>>(qk.versions(pageId))
      ?.pages.flatMap((p) => p.items)
      .find((x) => x.id === r.versionId)?.createdAt ??
    null;
  return (
    <Banner
      tone="info"
      icon={<History size={16} />}
      actions={
        <Button size="sm" variant="ghost" onClick={onClose}>
          {t('common.close')}
        </Button>
      }
    >
      {mine
        ? at
          ? t('version.restoredBannerMine', { when: versionTime(at) })
          : t('version.restoredBannerMineAny')
        : at
          ? t('version.restoredBanner', { name, when: versionTime(at) })
          : t('version.restoredBannerAny', { name })}
    </Banner>
  );
}
