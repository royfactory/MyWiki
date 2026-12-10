import type { AdminTeamspaceDto } from '@libro/shared';
import { IconButton, Input, Menu, Select, Skeleton, useToast, type MenuEntry } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Layers, Lock, MoreHorizontal, Search } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import {
  deleteAdminTeamspace,
  joinAsAdmin,
  updateAdminTeamspace,
  useAdminTeamspaces,
} from '../../api/admin';
import { qk } from '../../api/keys';
import { t } from '../../i18n';
import { useDebounced, type PickedSubject } from '../sharing/SubjectSearch';
import { adminError, Badge, ConfirmDialog, fmtDate, MoreButton, td, th, useNarrow } from './common';
import { TargetPicker } from './MembersAdmin';

// ADM-02 팀스페이스 관리: 비공개 포함 목록(이름·소유자·멤버 수만), 소유자 지정, 보관·해제, 삭제, 관리자로 참여(감사 로그)

type Pending = {
  kind: 'owner' | 'archive' | 'unarchive' | 'delete' | 'join';
  ts: AdminTeamspaceDto;
};

export function TeamspacesAdmin() {
  const narrow = useNarrow();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [archived, setArchived] = useState<'all' | 'active' | 'archived'>('all');
  const dq = useDebounced(q.trim(), 200);
  const list = useAdminTeamspaces({ q: dq, archived });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const [pending, setPending] = useState<Pending | null>(null);

  const menu = (ts: AdminTeamspaceDto): MenuEntry[] => [
    ts.isMember
      ? { key: 'open', label: t('admin.ts.open'), onSelect: () => nav(`/t/${ts.id}`) }
      : {
          key: 'join',
          label: t('admin.ts.joinAsAdmin'),
          onSelect: () => setPending({ kind: 'join', ts }),
        },
    {
      key: 'owner',
      label: t('admin.ts.assignOwner'),
      onSelect: () => setPending({ kind: 'owner', ts }),
    },
    ts.archivedAt
      ? {
          key: 'unarchive',
          label: t('admin.ts.unarchive'),
          onSelect: () => setPending({ kind: 'unarchive', ts }),
        }
      : {
          key: 'archive',
          label: t('admin.ts.archive'),
          onSelect: () => setPending({ kind: 'archive', ts }),
        },
    'separator',
    {
      key: 'delete',
      label: t('admin.ts.delete'),
      tone: 'danger',
      onSelect: () => setPending({ kind: 'delete', ts }),
    },
  ];
  const actions = (ts: AdminTeamspaceDto) => (
    <Menu
      label={t('admin.ts.actionsOf', { name: ts.name })}
      align="end"
      items={menu(ts)}
      trigger={
        <IconButton
          label={t('admin.ts.actionsOf', { name: ts.name })}
          icon={<MoreHorizontal size={16} />}
        />
      }
    />
  );
  const nameCell = (ts: AdminTeamspaceDto) => (
    <span className="flex min-w-0 items-center gap-2">
      <span aria-hidden className="inline-flex size-5 shrink-0 items-center justify-center">
        {ts.icon ?? <Layers size={16} className="text-tertiary" />}
      </span>
      <span className="truncate">{ts.name}</span>
      {ts.visibility === 'closed' && (
        <Lock
          size={13}
          className="shrink-0 text-tertiary"
          aria-label={t('admin.ts.closed')}
          role="img"
        />
      )}
    </span>
  );
  const owners = (ts: AdminTeamspaceDto) =>
    ts.owners.length ? ts.owners.map((o) => o.name).join(', ') : '—';
  const state = (ts: AdminTeamspaceDto) => (
    <span className="flex flex-wrap gap-1">
      {ts.archivedAt ? <Badge tone="muted">{t('admin.ts.archived')}</Badge> : null}
      {ts.isMember && <Badge tone="brand">{t('admin.ts.member')}</Badge>}
    </span>
  );

  return (
    <div className="flex flex-col gap-4">
      <div role="search" className="flex flex-wrap items-end gap-3">
        <Input
          label={t('admin.ts.search')}
          leading={<Search size={14} />}
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="w-full sm:w-64"
        />
        <Select
          label={t('admin.ts.state')}
          value={archived}
          onChange={(e) => setArchived(e.target.value as typeof archived)}
          options={[
            { value: 'all', label: t('admin.filter.all') },
            { value: 'active', label: t('admin.ts.activeOnly') },
            { value: 'archived', label: t('admin.ts.archived') },
          ]}
          className="w-32"
        />
      </div>
      <p className="m-0 text-ui-caption text-tertiary">{t('admin.ts.privacyHint')}</p>
      {list.isPending ? (
        <Skeleton height={160} />
      ) : list.isError ? (
        <p role="alert" className="text-ui-body text-danger">
          {adminError(list.error)}
        </p>
      ) : !items.length ? (
        <p className="text-ui-body text-tertiary">{t('admin.ts.empty')}</p>
      ) : narrow ? (
        <ul aria-label={t('admin.ts.title')} className="m-0 flex list-none flex-col gap-2 p-0">
          {items.map((ts) => (
            <li key={ts.id} className="rounded-lg border border-line p-3">
              <div className="flex items-start justify-between gap-2 text-ui-body text-primary">
                {nameCell(ts)}
                {actions(ts)}
              </div>
              <dl className="m-0 mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-ui-body-sm">
                <dt className="text-secondary">{t('admin.ts.owners')}</dt>
                <dd className="m-0 text-primary">{owners(ts)}</dd>
                <dt className="text-secondary">{t('admin.ts.members')}</dt>
                <dd className="m-0 text-primary tabular-nums">{ts.memberCount}</dd>
                <dt className="text-secondary">{t('admin.ts.state')}</dt>
                <dd className="m-0">{state(ts)}</dd>
              </dl>
            </li>
          ))}
        </ul>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <caption className="sr-only">{t('admin.ts.title')}</caption>
            <thead>
              <tr>
                <th scope="col" className={th}>
                  {t('admin.ts.name')}
                </th>
                <th scope="col" className={th}>
                  {t('admin.ts.owners')}
                </th>
                <th scope="col" className={`${th} text-right`}>
                  {t('admin.ts.members')}
                </th>
                <th scope="col" className={th}>
                  {t('admin.ts.state')}
                </th>
                <th scope="col" className={th}>
                  {t('admin.ts.created')}
                </th>
                <th scope="col" className={th}>
                  <span className="sr-only">{t('admin.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((ts) => (
                <tr key={ts.id} className={ts.archivedAt ? 'bg-subtle' : undefined}>
                  <th scope="row" className={`${td} text-left font-normal`}>
                    {nameCell(ts)}
                  </th>
                  <td className={`${td} text-ui-body-sm`}>{owners(ts)}</td>
                  <td className={`${td} text-right tabular-nums`}>{ts.memberCount}</td>
                  <td className={td}>{state(ts)}</td>
                  <td className={`${td} text-ui-body-sm whitespace-nowrap text-secondary`}>
                    {fmtDate(ts.createdAt)}
                  </td>
                  <td className={`${td} w-10`}>{actions(ts)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <MoreButton
        hasNext={!!list.hasNextPage}
        loading={list.isFetchingNextPage}
        onMore={() => void list.fetchNextPage()}
      />
      {pending && <TsDialog pending={pending} onClose={() => setPending(null)} />}
    </div>
  );
}

function TsDialog({ pending, onClose }: { pending: Pending; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<PickedSubject | null>(null);
  const [typed, setTyped] = useState('');
  const { ts, kind } = pending;
  const run = (p: Promise<unknown>, message: string) => {
    setBusy(true);
    p.then(() => {
      toast.show({ message });
      void qc.invalidateQueries({ queryKey: qk.adminTeamspacesAll });
      // 사이드바(보관·삭제·참여)도 다시
      void qc.invalidateQueries({ queryKey: qk.bootstrap });
      void qc.invalidateQueries({ queryKey: qk.teamspacesAll });
      onClose();
    }).catch((e: unknown) => {
      setBusy(false);
      toast.show({ message: adminError(e), tone: 'danger' });
    });
  };
  const name = ts.name;
  if (kind === 'owner')
    return (
      <ConfirmDialog
        open
        busy={busy}
        disabled={!target}
        focusCancel={false}
        title={t('admin.ts.assignOwnerTitle', { name })}
        description={t('admin.ts.assignOwnerDesc')}
        confirmLabel={t('admin.ts.assignOwner')}
        onClose={onClose}
        onConfirm={() =>
          target &&
          run(
            updateAdminTeamspace(ts.id, { ownerUserId: target.id }),
            t('admin.ts.ownerAssigned', { name: target.name }),
          )
        }
      >
        <TargetPicker target={target} onPick={setTarget} label={t('admin.ts.newOwner')} />
      </ConfirmDialog>
    );
  const conf = {
    archive: {
      title: t('admin.ts.archiveTitle', { name }),
      desc: t('admin.ts.archiveDesc'),
      label: t('admin.ts.archive'),
      go: () => run(updateAdminTeamspace(ts.id, { archived: true }), t('admin.ts.archivedDone')),
    },
    unarchive: {
      title: t('admin.ts.unarchiveTitle', { name }),
      desc: t('admin.ts.unarchiveDesc'),
      label: t('admin.ts.unarchive'),
      go: () => run(updateAdminTeamspace(ts.id, { archived: false }), t('admin.ts.unarchivedDone')),
    },
    delete: {
      title: t('admin.ts.deleteTitle', { name }),
      desc: t('admin.ts.deleteDesc'),
      label: t('admin.ts.delete'),
      go: () => run(deleteAdminTeamspace(ts.id), t('admin.ts.deletedDone')),
    },
    join: {
      title: t('admin.ts.joinTitle', { name }),
      desc: t('admin.ts.joinDesc'),
      label: t('admin.ts.joinAsAdmin'),
      go: () => run(joinAsAdmin(ts.id), t('admin.ts.joinedDone', { name })),
    },
  }[kind];
  // ADM·M5 검토 L10(결정): 삭제는 이름을 직접 입력해야 확정, 화면에서 되돌릴 수 없음을 알린다
  const deleting = kind === 'delete';
  return (
    <ConfirmDialog
      open
      busy={busy}
      danger={deleting}
      disabled={deleting && typed.trim() !== name}
      focusCancel={!deleting}
      title={conf.title}
      description={conf.desc}
      confirmLabel={conf.label}
      onClose={onClose}
      onConfirm={conf.go}
    >
      {deleting && (
        <Input
          label={t('admin.ts.deleteType', { name })}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
        />
      )}
    </ConfirmDialog>
  );
}
