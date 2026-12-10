import { ApiError } from '../../api/client';
import { Avatar, Button, Dialog, Input, Skeleton, useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  addGroupMembers,
  createGroup,
  deleteGroup,
  removeGroupMembers,
  renameGroup,
  useGroup,
  useGroups,
} from '../../api/groups';
import { qk } from '../../api/keys';
import { errorText, t } from '../../i18n';
import { avatarSrc } from '../../lib/basePath';
import { SubjectSearch } from '../sharing/SubjectSearch';

// WS-04 설정 > 그룹 (관리자): 만들기 · 이름 변경 · 삭제 · 멤버 추가·삭제

const nameError = (e: unknown) =>
  e instanceof ApiError && e.code === 'GROUP_NAME_TAKEN' ? t('group.nameTaken') : errorText(e);

export function GroupsSettings() {
  const qc = useQueryClient();
  const toast = useToast();
  const list = useGroups('');
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const refresh = () => void qc.invalidateQueries({ queryKey: qk.groupsAll });
  // M3 검토 H5: 그룹을 지우면 연 행이 사라진다 → "그룹 만들기"로 포커스
  const createRef = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <p className="m-0 text-ui-body-sm text-secondary">{t('group.desc')}</p>
        <Button ref={createRef} variant="primary" onClick={() => setCreating(true)}>
          {t('group.create')}
        </Button>
      </div>
      {list.isPending ? (
        <Skeleton height={96} />
      ) : list.isError ? (
        <p role="alert" className="text-ui-body text-danger">
          {errorText(list.error)}
        </p>
      ) : !list.data.length ? (
        <p className="text-ui-body text-tertiary">{t('group.empty')}</p>
      ) : (
        <ul
          aria-label={t('group.list')}
          className="m-0 flex list-none flex-col divide-y divide-line p-0"
        >
          {list.data.map((g) => (
            <li key={g.id}>
              <button
                type="button"
                onClick={() => setOpen(g.id)}
                className="flex h-12 w-full items-center gap-3 rounded-sm px-2 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
              >
                <span
                  aria-hidden
                  className="inline-flex size-8 items-center justify-center rounded-full bg-subtle text-secondary"
                >
                  <Users size={16} />
                </span>
                <span className="min-w-0 flex-1 truncate text-ui-body text-primary">{g.name}</span>
                <span className="text-ui-caption text-tertiary">
                  {t('teamspace.groupMembers', { count: g.memberCount })}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {creating && (
        <NameDialog
          title={t('group.create')}
          initial=""
          onClose={() => setCreating(false)}
          onSave={(name) =>
            createGroup({ name, userIds: [] }).then((g) => {
              refresh();
              setCreating(false);
              setOpen(g.id);
              toast.show({ message: t('group.created', { name }) });
            })
          }
        />
      )}
      {open && (
        <GroupDialog
          id={open}
          onClose={() => setOpen(null)}
          onChanged={refresh}
          onDeleted={() => setTimeout(() => createRef.current?.focus(), 50)}
        />
      )}
    </div>
  );
}

function NameDialog({
  title,
  initial,
  onClose,
  onSave,
}: {
  title: string;
  initial: string;
  onClose: () => void;
  onSave: (name: string) => Promise<unknown>;
}) {
  const [name, setName] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={title}
      closeLabel={t('common.close')}
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!name.trim()}
            onClick={() => {
              setBusy(true);
              setErr(null);
              onSave(name.trim())
                .catch((e: unknown) => setErr(nameError(e)))
                .finally(() => setBusy(false));
            }}
          >
            {t('group.save')}
          </Button>
        </>
      }
    >
      <Input
        label={t('group.name')}
        value={name}
        maxLength={80}
        error={err}
        onChange={(e) => setName(e.target.value)}
      />
    </Dialog>
  );
}

function GroupDialog({
  id,
  onClose,
  onChanged,
  onDeleted,
}: {
  id: string;
  onClose: () => void;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const g = useGroup(id);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const fail = (e: unknown) => toast.show({ message: errorText(e), tone: 'danger' });
  const reload = () => {
    void qc.invalidateQueries({ queryKey: qk.group(id) });
    onChanged();
  };
  const members = g.data?.members ?? [];
  // 멤버를 빼면 그 행이 사라진다 → 같은 자리 다음 행의 "빼기"(없으면 목록)로
  const listRef = useRef<HTMLUListElement>(null);
  const focusAfter = (index: number) =>
    setTimeout(() => {
      const btns = listRef.current?.querySelectorAll<HTMLElement>('button');
      (btns?.length ? btns[Math.min(index, btns.length - 1)] : listRef.current)?.focus();
    }, 50);
  return (
    <>
      <Dialog
        open
        onOpenChange={(o) => !o && onClose()}
        title={g.data ? g.data.name : t('group.title')}
        description={g.data?.externalId ? t('group.synced') : undefined}
        closeLabel={t('common.close')}
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(true)}>
              {t('group.delete')}
            </Button>
            <Button onClick={() => setRenaming(true)}>{t('group.rename')}</Button>
            <Button variant="primary" onClick={onClose}>
              {t('share.done')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <SubjectSearch
            label={t('group.addMember')}
            placeholder={t('teamspace.searchPeople')}
            groups={false}
            exclude={new Set(members.map((m) => m.id))}
            onPick={(u) => void addGroupMembers(id, [u.id]).then(reload).catch(fail)}
          />
          {g.isPending ? (
            <Skeleton height={96} />
          ) : (
            <ul
              ref={listRef}
              tabIndex={-1}
              aria-label={t('group.members')}
              className="m-0 flex list-none flex-col divide-y divide-line p-0 outline-none"
            >
              {members.map((m, i) => (
                <li key={m.id} className="flex h-12 items-center gap-3">
                  <Avatar userId={m.id} name={m.name} src={avatarSrc(m.avatarUrl)} size={32} />
                  <div className="min-w-0 flex-1">
                    <p className="m-0 truncate text-ui-body text-primary">{m.name}</p>
                    <p className="m-0 truncate text-ui-caption text-tertiary">
                      {m.department ?? m.email}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t('group.removeMember', { name: m.name })}
                    onClick={() =>
                      void removeGroupMembers(id, [m.id])
                        .then(async () => {
                          await qc.invalidateQueries({ queryKey: qk.group(id) });
                          onChanged();
                          focusAfter(i);
                        })
                        .catch(fail)
                    }
                  >
                    {t('teamspace.remove')}
                  </Button>
                </li>
              ))}
              {!members.length && (
                <li className="py-3 text-ui-body text-tertiary">{t('group.noMembers')}</li>
              )}
            </ul>
          )}
        </div>
      </Dialog>
      {renaming && g.data && (
        <NameDialog
          title={t('group.rename')}
          initial={g.data.name}
          onClose={() => setRenaming(false)}
          onSave={(name) =>
            renameGroup(id, name).then(() => {
              reload();
              setRenaming(false);
            })
          }
        />
      )}
      {deleting && g.data && (
        <Dialog
          open
          onOpenChange={(o) => !o && setDeleting(false)}
          title={t('group.deleteTitle', { name: g.data.name })}
          description={t('group.deleteDesc')}
          closeLabel={t('common.close')}
          size="sm"
          footer={
            <>
              <Button onClick={() => setDeleting(false)}>{t('common.cancel')}</Button>
              <Button
                variant="danger"
                onClick={() =>
                  void deleteGroup(id)
                    .then(() => {
                      onChanged();
                      setDeleting(false);
                      onClose();
                      onDeleted();
                      toast.show({ message: t('group.deleted') });
                    })
                    .catch(fail)
                }
              >
                {t('group.delete')}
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
