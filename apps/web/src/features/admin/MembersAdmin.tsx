import type { AdminMemberDto, WorkspaceRole } from '@libro/shared';
import {
  Avatar,
  Button,
  Dialog,
  IconButton,
  Input,
  Menu,
  Select,
  Skeleton,
  useToast,
  type MenuEntry,
} from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  transferOwnership,
  transferPrivate,
  updateMember,
  useAdminMembers,
  type MemberFilter,
} from '../../api/admin';
import { qk } from '../../api/keys';
import { t } from '../../i18n';
import { avatarSrc } from '../../lib/basePath';
import { useSession } from '../../stores/session';
import { SubjectSearch, useDebounced, type PickedSubject } from '../sharing/SubjectSearch';
import {
  adminError,
  Badge,
  ConfirmDialog,
  fmtDateTime,
  MoreButton,
  td,
  th,
  useNarrow,
} from './common';

// ADM-01 멤버 관리: 목록(검색·역할·부서·상태), 역할 변경(소유자만), 비활성화·재활성화, 개인 공간 넘기기, 소유권 이전

type Pending =
  | { kind: 'active'; member: AdminMemberDto; active: boolean }
  | { kind: 'role'; member: AdminMemberDto; role: 'admin' | 'member' }
  | { kind: 'transfer'; member: AdminMemberDto }
  | { kind: 'ownership'; member: AdminMemberDto };

const ROLE_KEY = {
  owner: 'admin.role.owner',
  admin: 'admin.role.admin',
  member: 'admin.role.member',
} as const;

export function MembersAdmin() {
  const me = useSession((s) => s.me);
  const isOwner = me?.role === 'owner';
  const narrow = useNarrow();
  const [q, setQ] = useState('');
  const [role, setRole] = useState<WorkspaceRole | ''>('');
  const [department, setDepartment] = useState('');
  const [status, setStatus] = useState<'all' | 'active' | 'deactivated'>('all');
  const dq = useDebounced(q.trim(), 200);
  const filter: MemberFilter = {
    q: dq,
    status,
    ...(role ? { role } : {}),
    ...(department ? { department } : {}),
  };
  const list = useAdminMembers(filter);
  const [pending, setPending] = useState<Pending | null>(null);
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const departments = list.data?.pages[0]?.departments ?? [];

  /** 이 행에서 할 수 있는 일 (서버 규칙을 미리 보여 주는 것. 최종 판단은 서버) */
  const can = (m: AdminMemberDto) => {
    const self = m.id === me?.id;
    return {
      role: isOwner && !self && m.role !== 'owner',
      active: !self && m.role !== 'owner' && (isOwner || m.role === 'member'),
      transfer: !m.active && m.privatePageCount > 0,
      ownership: isOwner && !self && m.active,
    };
  };

  const menu = (m: AdminMemberDto): MenuEntry[] => {
    const c = can(m);
    return [
      m.active
        ? {
            key: 'deactivate',
            label: t('admin.members.deactivate'),
            tone: 'danger',
            disabled: !c.active,
            onSelect: () => setPending({ kind: 'active', member: m, active: false }),
          }
        : {
            key: 'reactivate',
            label: t('admin.members.reactivate'),
            disabled: !c.active,
            onSelect: () => setPending({ kind: 'active', member: m, active: true }),
          },
      ...(m.active
        ? []
        : [
            {
              key: 'transfer',
              label: t('admin.members.transferPrivate'),
              disabled: !c.transfer,
              onSelect: () => setPending({ kind: 'transfer', member: m }),
            },
          ]),
      ...(isOwner
        ? [
            'separator' as const,
            {
              key: 'ownership',
              label: t('admin.members.transferOwnership'),
              disabled: !c.ownership,
              onSelect: () => setPending({ kind: 'ownership', member: m }),
            },
          ]
        : []),
    ];
  };

  // ADM·M5 검토 M2: 표 안 Select는 방향키 한 번에 확인창이 뜬다 → 역할 글자 + "역할 바꾸기" 버튼, Select는 대화상자 안
  const roleControl = (m: AdminMemberDto) => (
    <span className="flex items-center gap-1.5">
      <Badge tone={m.role === 'member' ? 'muted' : 'brand'}>{t(ROLE_KEY[m.role])}</Badge>
      {can(m).role && (
        <Button
          size="sm"
          variant="ghost"
          aria-label={t('admin.members.changeRoleOf', { name: m.name })}
          onClick={() =>
            setPending({
              kind: 'role',
              member: m,
              role: m.role === 'admin' ? 'member' : 'admin',
            })
          }
        >
          {t('admin.members.changeRole')}
        </Button>
      )}
    </span>
  );

  // L8: 할 수 있는 일이 하나도 없으면 메뉴를 숨긴다(자리만 유지)
  const actions = (m: AdminMemberDto) =>
    menu(m).every((x) => typeof x !== 'object' || !('key' in x) || x.disabled) ? (
      <span className="inline-block size-7" aria-hidden />
    ) : (
      <Menu
        label={t('admin.members.actionsOf', { name: m.name })}
        align="end"
        items={menu(m)}
        trigger={
          <IconButton
            label={t('admin.members.actionsOf', { name: m.name })}
            icon={<MoreHorizontal size={16} />}
          />
        }
      />
    );

  const nameCell = (m: AdminMemberDto) => (
    <div className="flex min-w-0 items-center gap-2">
      <Avatar userId={m.id} name={m.name} src={avatarSrc(m.avatarUrl)} size={24} />
      <div className="min-w-0">
        <p className="m-0 flex items-center gap-1.5 truncate text-ui-body text-primary">
          <span className="truncate">{m.name}</span>
          {m.sso && <Badge tone="muted">{t('admin.members.sso')}</Badge>}
        </p>
        <p className="m-0 truncate text-ui-caption text-tertiary">{m.email}</p>
      </div>
    </div>
  );
  const statusCell = (m: AdminMemberDto) =>
    m.active ? (
      <span className="text-ui-body-sm text-secondary">{t('admin.members.active')}</span>
    ) : (
      <Badge tone="muted">{t('admin.members.deactivated')}</Badge>
    );

  return (
    <div className="flex flex-col gap-4">
      <div role="search" className="flex flex-wrap items-end gap-3">
        <Input
          label={t('admin.members.search')}
          leading={<Search size={14} />}
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('admin.members.searchPlaceholder')}
          className="w-full sm:w-64"
        />
        <Select
          label={t('admin.members.role')}
          value={role}
          onChange={(e) => setRole(e.target.value as WorkspaceRole | '')}
          options={[
            { value: '', label: t('admin.filter.all') },
            { value: 'owner', label: t('admin.role.owner') },
            { value: 'admin', label: t('admin.role.admin') },
            { value: 'member', label: t('admin.role.member') },
          ]}
          className="w-32"
        />
        <Select
          label={t('admin.members.department')}
          value={department}
          onChange={(e) => setDepartment(e.target.value)}
          options={[
            { value: '', label: t('admin.filter.all') },
            ...departments.map((d) => ({ value: d, label: d })),
          ]}
          className="w-40"
        />
        <Select
          label={t('admin.members.status')}
          value={status}
          onChange={(e) => setStatus(e.target.value as typeof status)}
          options={[
            { value: 'all', label: t('admin.filter.all') },
            { value: 'active', label: t('admin.members.active') },
            { value: 'deactivated', label: t('admin.members.deactivated') },
          ]}
          className="w-32"
        />
      </div>

      {list.isPending ? (
        <Skeleton height={160} />
      ) : list.isError ? (
        <p role="alert" className="text-ui-body text-danger">
          {adminError(list.error)}
        </p>
      ) : !items.length ? (
        <p className="text-ui-body text-tertiary">{t('admin.members.empty')}</p>
      ) : narrow ? (
        <ul aria-label={t('admin.members.title')} className="m-0 flex list-none flex-col gap-2 p-0">
          {items.map((m) => (
            <li key={m.id} className="rounded-lg border border-line p-3">
              <div className="flex items-start justify-between gap-2">
                {nameCell(m)}
                {actions(m)}
              </div>
              <dl className="m-0 mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-ui-body-sm">
                <dt className="text-secondary">{t('admin.members.role')}</dt>
                <dd className="m-0">{roleControl(m)}</dd>
                <dt className="text-secondary">{t('admin.members.department')}</dt>
                <dd className="m-0 text-primary">{m.department ?? '—'}</dd>
                <dt className="text-secondary">{t('admin.members.status')}</dt>
                <dd className="m-0">{statusCell(m)}</dd>
                <dt className="text-secondary">{t('admin.members.lastSeen')}</dt>
                <dd className="m-0 text-primary">{fmtDateTime(m.lastSeenAt)}</dd>
                <dt className="text-secondary">{t('admin.members.privatePages')}</dt>
                <dd className="m-0 text-primary tabular-nums">{m.privatePageCount}</dd>
              </dl>
            </li>
          ))}
        </ul>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <caption className="sr-only">{t('admin.members.title')}</caption>
            <thead>
              <tr>
                <th scope="col" className={th}>
                  {t('admin.members.name')}
                </th>
                <th scope="col" className={th}>
                  {t('admin.members.role')}
                </th>
                <th scope="col" className={th}>
                  {t('admin.members.department')}
                </th>
                <th scope="col" className={th}>
                  {t('admin.members.status')}
                </th>
                <th scope="col" className={th}>
                  {t('admin.members.lastSeen')}
                </th>
                <th scope="col" className={`${th} text-right`}>
                  {t('admin.members.privatePages')}
                </th>
                <th scope="col" className={th}>
                  <span className="sr-only">{t('admin.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((m) => (
                <tr key={m.id} className={m.active ? undefined : 'bg-subtle'}>
                  <th scope="row" className={`${td} max-w-72 text-left font-normal`}>
                    {nameCell(m)}
                  </th>
                  <td className={td}>{roleControl(m)}</td>
                  <td className={`${td} text-ui-body-sm`}>{m.department ?? '—'}</td>
                  <td className={td}>{statusCell(m)}</td>
                  <td className={`${td} text-ui-body-sm whitespace-nowrap text-secondary`}>
                    {fmtDateTime(m.lastSeenAt)}
                  </td>
                  <td className={`${td} text-right tabular-nums`}>{m.privatePageCount}</td>
                  <td className={`${td} w-10`}>{actions(m)}</td>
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
      {pending && <PendingDialog pending={pending} onClose={() => setPending(null)} />}
    </div>
  );
}

function PendingDialog({ pending, onClose }: { pending: Pending; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<PickedSubject | null>(null);
  const [step, setStep] = useState<1 | 2>(1);
  const [typed, setTyped] = useState('');
  const m = pending.member;
  const done = (message: string) => {
    toast.show({ message });
    void qc.invalidateQueries({ queryKey: qk.adminMembersAll });
    onClose();
  };
  const run = (p: Promise<unknown>, message: string) => {
    setBusy(true);
    p.then(() => done(message)).catch((e: unknown) => {
      setBusy(false);
      toast.show({ message: adminError(e), tone: 'danger' });
    });
  };

  if (pending.kind === 'active')
    return (
      <ConfirmDialog
        open
        danger={!pending.active}
        busy={busy}
        title={t(
          pending.active ? 'admin.members.reactivateTitle' : 'admin.members.deactivateTitle',
          {
            name: m.name,
          },
        )}
        description={t(
          pending.active ? 'admin.members.reactivateDesc' : 'admin.members.deactivateDesc',
        )}
        confirmLabel={t(pending.active ? 'admin.members.reactivate' : 'admin.members.deactivate')}
        onClose={onClose}
        onConfirm={() =>
          run(
            updateMember(m.id, { active: pending.active }),
            t(pending.active ? 'admin.members.reactivated' : 'admin.members.deactivated_done', {
              name: m.name,
            }),
          )
        }
      />
    );

  if (pending.kind === 'role')
    return <RoleDialog member={m} initial={pending.role} onClose={onClose} onDone={done} />;

  if (pending.kind === 'transfer')
    return (
      <ConfirmDialog
        open
        busy={busy}
        disabled={!target}
        focusCancel={false}
        title={t('admin.members.transferTitle', { name: m.name })}
        description={t('admin.members.transferDesc', { count: m.privatePageCount })}
        confirmLabel={t('admin.members.transferConfirm')}
        onClose={onClose}
        onConfirm={() => {
          if (!target) return;
          setBusy(true);
          transferPrivate(m.id, target.id)
            .then((r) =>
              done(t('admin.members.transferred', { count: r.pageCount, name: target.name })),
            )
            .catch((e: unknown) => {
              setBusy(false);
              toast.show({ message: adminError(e), tone: 'danger' });
            });
        }}
      >
        <TargetPicker target={target} onPick={setTarget} exclude={m.id} />
      </ConfirmDialog>
    );

  // 소유권 이전 — 1단계 대상 확인, 2단계 대상 이메일을 직접 입력(이중 확인)
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('admin.members.ownershipTitle')}
      description={t('admin.members.ownershipDesc', { name: m.name })}
      closeLabel={t('common.close')}
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          {step === 1 ? (
            <Button variant="primary" onClick={() => setStep(2)}>
              {t('admin.members.ownershipNext')}
            </Button>
          ) : (
            <Button
              variant="danger"
              loading={busy}
              disabled={typed.trim().toLowerCase() !== m.email.toLowerCase()}
              onClick={() => {
                setBusy(true);
                transferOwnership(m.id)
                  .then(() => {
                    // 나는 관리자가 된다 → 세션·bootstrap 역할 갱신
                    const me = useSession.getState().me;
                    if (me) useSession.setState({ me: { ...me, role: 'admin' } });
                    void qc.invalidateQueries({ queryKey: qk.bootstrap });
                    done(t('admin.members.ownershipDone', { name: m.name }));
                  })
                  .catch((e: unknown) => {
                    setBusy(false);
                    toast.show({ message: adminError(e), tone: 'danger' });
                  });
              }}
            >
              {t('admin.members.transferOwnership')}
            </Button>
          )}
        </>
      }
    >
      {step === 1 ? (
        <p className="m-0 text-ui-body text-primary">{t('admin.members.ownershipStep1')}</p>
      ) : (
        <Input
          autoFocus
          label={t('admin.members.ownershipType', { email: m.email })}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
        />
      )}
    </Dialog>
  );
}

/** 사람 하나 고르기 (활성 멤버만 검색된다) */
export function TargetPicker({
  target,
  onPick,
  exclude,
  label = t('admin.members.target'),
  autoFocus = true,
}: {
  autoFocus?: boolean;
  target: PickedSubject | null;
  onPick: (s: PickedSubject | null) => void;
  exclude?: string;
  label?: string;
}) {
  // M3 검토 H5 규칙: 고르면 검색창이 사라지므로 "바꾸기"로 포커스
  const changeRef = useRef<HTMLButtonElement>(null);
  const picked = useRef(false);
  /** "바꾸기"를 누르면 다시 나온 검색창으로 포커스 */
  const reopened = useRef(false);
  useEffect(() => {
    if (target && picked.current) changeRef.current?.focus();
  }, [target]);
  if (target)
    return (
      <div className="flex flex-col gap-1">
        <span className="text-ui-body-sm font-semibold text-primary">{label}</span>
        <div className="flex items-center gap-2 rounded-sm border border-line px-2 py-1">
          <Avatar
            userId={target.id}
            name={target.name}
            src={avatarSrc(target.avatarUrl)}
            size={24}
          />
          <span className="min-w-0 flex-1 truncate text-ui-body text-primary">
            {target.name}
            {target.detail && (
              <span className="ml-2 text-ui-caption text-tertiary">{target.detail}</span>
            )}
          </span>
          <Button
            ref={changeRef}
            size="sm"
            variant="ghost"
            aria-label={t('admin.changeOf', { label, name: target.name })}
            onClick={() => {
              reopened.current = true;
              onPick(null);
            }}
          >
            {t('admin.change')}
          </Button>
        </div>
      </div>
    );
  // SubjectSearch는 라벨을 스크린리더에만 둔다 → 보이는 라벨은 장식(aria-hidden)으로 같은 글자
  return (
    <div className="flex flex-col gap-1">
      <span aria-hidden className="text-ui-body-sm font-semibold text-primary">
        {label}
      </span>
      <SubjectSearch
        label={label}
        placeholder={t('admin.members.targetPlaceholder')}
        groups={false}
        autoFocus={autoFocus || reopened.current}
        onPick={(x) => {
          picked.current = true;
          onPick(x);
        }}
        {...(exclude ? { exclude: new Set([exclude]) } : {})}
      />
    </div>
  );
}

/** 역할 바꾸기: 대화상자 안에서 고르고 "역할 바꾸기"로 확정 (ADM·M5 검토 M2) */
function RoleDialog({
  member: m,
  initial,
  onClose,
  onDone,
}: {
  member: AdminMemberDto;
  initial: 'admin' | 'member';
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const toast = useToast();
  const [role, setRole] = useState<'admin' | 'member'>(initial);
  const [busy, setBusy] = useState(false);
  return (
    <ConfirmDialog
      open
      busy={busy}
      focusCancel={false}
      disabled={role === m.role}
      title={t('admin.members.roleTitle', { name: m.name })}
      confirmLabel={t('admin.members.roleConfirm')}
      onClose={onClose}
      onConfirm={() => {
        setBusy(true);
        updateMember(m.id, { role })
          .then(() => onDone(t('admin.members.roleChanged', { name: m.name })))
          .catch((e: unknown) => {
            setBusy(false);
            toast.show({ message: adminError(e), tone: 'danger' });
          });
      }}
    >
      <div className="flex flex-col gap-2">
        <Select
          label={t('admin.members.newRole')}
          value={role}
          onChange={(e) => setRole(e.target.value as 'admin' | 'member')}
          options={[
            { value: 'member', label: t('admin.role.member') },
            { value: 'admin', label: t('admin.role.admin') },
          ]}
          className="max-w-48"
        />
        <p className="m-0 text-ui-body-sm text-secondary">
          {t(role === 'admin' ? 'admin.members.toAdminDesc' : 'admin.members.toMemberDesc')}
        </p>
      </div>
    </ConfirmDialog>
  );
}
