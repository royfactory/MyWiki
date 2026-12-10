import { avatarSrc } from '../../lib/basePath';
import type {
  NonmemberRole,
  PageRole,
  TeamspaceDto,
  TeamspaceMemberDto,
  TeamspaceMemberRole,
} from '@libro/shared';
import {
  Avatar,
  Button,
  Dialog,
  Input,
  Select,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useToast,
} from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { qk } from '../../api/keys';
import {
  addMembers,
  archiveTeamspace,
  createTeamspace,
  joinTeamspace,
  leaveTeamspace,
  removeMember,
  unarchiveTeamspace,
  updateMember,
  updateTeamspace,
  useMembers,
  useTeamspace,
  useTeamspaces,
} from '../../api/teamspaces';
import { errorText, t } from '../../i18n';
import { useSession } from '../../stores/session';
import { SubjectSearch } from '../sharing/SubjectSearch';
import { TeamspaceVerifications } from '../verification/TeamspaceVerifications';
import { useTreeStore } from '../../stores/tree';
import { useTeamspaceDialogs } from './dialogs-store';

const PAGE_ROLE_OPTIONS = (): { value: PageRole; label: string }[] => [
  { value: 'full', label: t('role.full') },
  { value: 'edit', label: t('role.edit') },
  { value: 'comment', label: t('role.comment') },
  { value: 'view', label: t('role.view') },
];
const NONMEMBER_OPTIONS = (): { value: NonmemberRole; label: string }[] => [
  { value: 'comment', label: t('role.comment') },
  { value: 'view', label: t('role.view') },
  { value: 'none', label: t('role.none') },
];
const EMOJI = ['🏭', '🧵', '👕', '📦', '🚚', '💼', '📊', '🧪', '🎨', '🛠️', '📚', '🌏'];

function invalidateTeamspaces(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: qk.bootstrap });
  void qc.invalidateQueries({ queryKey: qk.teamspacesAll });
}

/** 열린 팀스페이스 대화상자 하나 */
export function TeamspaceDialogs() {
  const d = useTeamspaceDialogs((s) => s.dialog);
  const close = useTeamspaceDialogs((s) => s.close);
  if (!d) return null;
  if (d.kind === 'create') return <CreateDialog onClose={close} />;
  if (d.kind === 'browse') return <BrowseDialog onClose={close} />;
  if (d.kind === 'leave') return <LeaveDialog id={d.teamspaceId} onClose={close} />;
  return <SettingsDialog id={d.teamspaceId} tab={d.tab} onClose={close} />;
}

function IconPicker({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (v: string | null) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-1 text-ui-body-sm font-semibold text-primary">
        {t('teamspace.icon')}
      </legend>
      <div className="flex flex-wrap gap-1">
        <button
          type="button"
          aria-pressed={!value}
          onClick={() => onChange(null)}
          className="inline-flex size-8 items-center justify-center rounded-sm border border-line text-secondary aria-pressed:border-action-primary aria-pressed:bg-mention focus-visible:outline-2 focus-visible:outline-focus"
        >
          <Users aria-hidden size={16} />
          <span className="sr-only">{t('teamspace.noIcon')}</span>
        </button>
        {EMOJI.map((e) => (
          <button
            key={e}
            type="button"
            aria-pressed={value === e}
            aria-label={e}
            onClick={() => onChange(e)}
            className="inline-flex size-8 items-center justify-center rounded-sm border border-line text-ui-icon-sm aria-pressed:border-action-primary aria-pressed:bg-mention focus-visible:outline-2 focus-visible:outline-focus"
          >
            {e}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/** WS-02 팀스페이스 만들기: 이름·아이콘·설명·공개/비공개·기본 권한 */
function CreateDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [icon, setIcon] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [closed, setClosed] = useState(false);
  const [memberRole, setMemberRole] = useState<PageRole>('edit');
  const [nonmemberRole, setNonmemberRole] = useState<NonmemberRole>('view');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError(t('teamspace.nameRequired'));
      return;
    }
    setBusy(true);
    try {
      const ts = await createTeamspace({
        name: name.trim(),
        ...(icon ? { icon } : {}),
        ...(description.trim() ? { description: description.trim() } : {}),
        visibility: closed ? 'closed' : 'open',
        memberRole,
        nonmemberRole: closed ? 'none' : nonmemberRole,
      });
      invalidateTeamspaces(qc);
      useTreeStore.getState().setExpanded(`ts:${ts.id}`, true);
      toast.show({ message: t('teamspace.created', { name: ts.name }) });
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('teamspace.createTitle')}
      closeLabel={t('common.close')}
      size="md"
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Input
          label={t('teamspace.name')}
          value={name}
          maxLength={50}
          autoFocus
          onChange={(e) => setName(e.target.value)}
          error={error}
        />
        <IconPicker value={icon} onChange={setIcon} />
        <Input
          label={t('teamspace.description')}
          value={description}
          maxLength={500}
          onChange={(e) => setDescription(e.target.value)}
        />
        <Switch
          checked={closed}
          onCheckedChange={setClosed}
          label={t('teamspace.private')}
          description={t('teamspace.privateHint')}
        />
        <Select
          label={t('teamspace.memberRole')}
          value={memberRole}
          options={PAGE_ROLE_OPTIONS()}
          onChange={(e) => setMemberRole(e.target.value as PageRole)}
        />
        {!closed && (
          <Select
            label={t('teamspace.nonmemberRole')}
            value={nonmemberRole}
            options={NONMEMBER_OPTIONS()}
            onChange={(e) => setNonmemberRole(e.target.value as NonmemberRole)}
          />
        )}
        <div className="flex justify-end gap-2 pt-2">
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary" loading={busy}>
            {t('teamspace.create')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** WS-02 공개 팀스페이스 둘러보기·참여 */
function BrowseDialog({ onClose }: { onClose: () => void }) {
  const q = useTeamspaces(false);
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const join = async (ts: TeamspaceDto) => {
    setBusy(ts.id);
    try {
      await joinTeamspace(ts.id);
      invalidateTeamspaces(qc);
      toast.show({ message: t('teamspace.joined', { name: ts.name }) });
    } catch (err) {
      toast.show({ message: errorText(err), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('teamspace.browse')}
      closeLabel={t('common.close')}
      size="md"
    >
      {q.isPending ? (
        <p className="text-ui-body text-tertiary">{t('app.loading')}</p>
      ) : q.isError ? (
        <p className="text-ui-body text-danger">{errorText(q.error)}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {(q.data ?? []).map((ts) => (
            <li key={ts.id} className="flex min-h-12 items-center gap-3 py-2">
              <span
                aria-hidden
                className="inline-flex size-8 items-center justify-center rounded-sm bg-subtle text-ui-icon-sm"
              >
                {ts.icon ?? <Users size={16} />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-ui-body font-semibold text-primary">{ts.name}</p>
                <p className="truncate text-ui-caption text-tertiary">
                  {ts.description || t('teamspace.memberCount', { count: ts.memberCount })}
                </p>
              </div>
              {ts.myRole ? (
                <span className="text-ui-caption text-tertiary">{t('teamspace.joinedLabel')}</span>
              ) : ts.allowedActions.includes('teamspace.join_open') ? (
                <Button
                  size="sm"
                  variant="primary"
                  loading={busy === ts.id}
                  onClick={() => void join(ts)}
                >
                  {t('teamspace.join')}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

function LeaveDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const ts = useTeamspace(id);
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('teamspace.leaveTitle', { name: ts.data?.name ?? '' })}
      description={
        ts.data?.visibility === 'closed' ? t('teamspace.leaveClosedHint') : t('teamspace.leaveHint')
      }
      closeLabel={t('common.close')}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="danger"
            loading={busy}
            onClick={() => {
              setBusy(true);
              leaveTeamspace(id)
                .then(() => {
                  invalidateTeamspaces(qc);
                  onClose();
                })
                .catch((e: unknown) => {
                  toast.show({ message: errorText(e), tone: 'danger' });
                  setBusy(false);
                });
            }}
          >
            {t('teamspace.leave')}
          </Button>
        </>
      }
    >
      <span />
    </Dialog>
  );
}

/** WS-02 설정(이름·아이콘·설명·공개·기본 권한·보관) · WS-03 멤버 */
function SettingsDialog({
  id,
  tab,
  onClose,
}: {
  id: string;
  tab: 'general' | 'members' | 'verify';
  onClose: () => void;
}) {
  const ts = useTeamspace(id);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={
        ts.data ? t('teamspace.settingsTitle', { name: ts.data.name }) : t('teamspace.settings')
      }
      closeLabel={t('common.close')}
      size="lg"
    >
      {ts.isPending ? (
        <p className="text-ui-body text-tertiary">{t('app.loading')}</p>
      ) : ts.isError || !ts.data ? (
        <p className="text-ui-body text-danger">{errorText(ts.error)}</p>
      ) : (
        <Tabs defaultValue={tab}>
          <TabsList label={t('teamspace.settings')}>
            <TabsTrigger value="general">{t('teamspace.tabGeneral')}</TabsTrigger>
            <TabsTrigger value="members">{t('teamspace.members')}</TabsTrigger>
            <TabsTrigger value="verify">{t('verify.tab')}</TabsTrigger>
          </TabsList>
          <TabsContent value="general">
            <GeneralTab ts={ts.data} onClose={onClose} />
          </TabsContent>
          <TabsContent value="members">
            <MembersTab ts={ts.data} />
          </TabsContent>
          <TabsContent value="verify">
            <TeamspaceVerifications teamspaceId={ts.data.id} onNavigate={onClose} />
          </TabsContent>
        </Tabs>
      )}
    </Dialog>
  );
}

function GeneralTab({ ts, onClose }: { ts: TeamspaceDto; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const canManage = ts.allowedActions.includes('teamspace.manage');
  const canArchive = ts.allowedActions.includes('teamspace.archive');
  const [name, setName] = useState(ts.name);
  const [icon, setIcon] = useState<string | null>(ts.icon);
  const [description, setDescription] = useState(ts.description ?? '');
  const [closed, setClosed] = useState(ts.visibility === 'closed');
  const [memberRole, setMemberRole] = useState<PageRole>(ts.memberRole);
  const [nonmemberRole, setNonmemberRole] = useState<NonmemberRole>(ts.nonmemberRole);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setName(ts.name);
    setIcon(ts.icon);
  }, [ts.name, ts.icon]);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await updateTeamspace(ts.id, {
        name: name.trim(),
        icon,
        description: description.trim() || null,
        visibility: closed ? 'closed' : 'open',
        memberRole,
        nonmemberRole: closed ? 'none' : nonmemberRole,
      });
      invalidateTeamspaces(qc);
      toast.show({ message: t('teamspace.saved') });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const archive = async () => {
    try {
      if (ts.archivedAt) await unarchiveTeamspace(ts.id);
      else await archiveTeamspace(ts.id);
      invalidateTeamspaces(qc);
      toast.show({ message: ts.archivedAt ? t('teamspace.unarchived') : t('teamspace.archived') });
      onClose();
    } catch (err) {
      toast.show({ message: errorText(err), tone: 'danger' });
    }
  };
  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      <fieldset disabled={!canManage} className="flex flex-col gap-4">
        <Input
          label={t('teamspace.name')}
          value={name}
          maxLength={50}
          onChange={(e) => setName(e.target.value)}
          error={error}
        />
        <IconPicker value={icon} onChange={setIcon} />
        <Input
          label={t('teamspace.description')}
          value={description}
          maxLength={500}
          onChange={(e) => setDescription(e.target.value)}
        />
        <Switch
          checked={closed}
          onCheckedChange={setClosed}
          label={t('teamspace.private')}
          description={t('teamspace.privateHint')}
          disabled={!canManage}
        />
        <Select
          label={t('teamspace.memberRole')}
          value={memberRole}
          options={PAGE_ROLE_OPTIONS()}
          onChange={(e) => setMemberRole(e.target.value as PageRole)}
        />
        {!closed && (
          <Select
            label={t('teamspace.nonmemberRole')}
            value={nonmemberRole}
            options={NONMEMBER_OPTIONS()}
            onChange={(e) => setNonmemberRole(e.target.value as NonmemberRole)}
          />
        )}
      </fieldset>
      <div className="flex items-center justify-between gap-2 border-t border-line pt-4">
        {canArchive ? (
          <Button variant={ts.archivedAt ? 'secondary' : 'danger'} onClick={() => void archive()}>
            {ts.archivedAt ? t('teamspace.unarchive') : t('teamspace.archive')}
          </Button>
        ) : (
          <span />
        )}
        {canManage && (
          <Button type="submit" variant="primary" loading={busy}>
            {t('common.save')}
          </Button>
        )}
      </div>
    </form>
  );
}

function MembersTab({ ts }: { ts: TeamspaceDto }) {
  const members = useMembers(ts.id);
  const qc = useQueryClient();
  const toast = useToast();
  const me = useSession((s) => s.me);
  const canManage = ts.allowedActions.includes('teamspace.manage');
  const existing = new Set((members.data ?? []).map((m) => m.subjectId));
  const setList = (items: TeamspaceMemberDto[]) => qc.setQueryData(qk.members(ts.id), items);
  const fail = (e: unknown) => toast.show({ message: errorText(e), tone: 'danger' });
  return (
    <div className="flex flex-col gap-4">
      {canManage && (
        // WS-04 사람·그룹 검색으로 멤버 추가
        <SubjectSearch
          label={t('teamspace.addMember')}
          placeholder={t('teamspace.searchPeopleGroups')}
          exclude={existing}
          onPick={(p) => {
            if (p.type === 'workspace') return;
            void addMembers(ts.id, {
              members: [{ subjectType: p.type, subjectId: p.id, role: 'member' }],
            })
              .then(setList)
              .catch(fail);
          }}
        />
      )}
      <ul aria-label={t('teamspace.members')} className="flex flex-col divide-y divide-line">
        {(members.data ?? []).map((m) => (
          <li key={m.subjectId} className="flex h-12 items-center gap-3">
            {m.subjectType === 'user' ? (
              <Avatar userId={m.subjectId} name={m.name} src={avatarSrc(m.avatarUrl)} size={32} />
            ) : (
              <span
                aria-hidden
                className="inline-flex size-8 items-center justify-center rounded-full bg-subtle text-secondary"
              >
                <Users size={16} />
              </span>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-ui-body text-primary">
                {m.name}
                {m.subjectType === 'user' && m.subjectId === me?.id && (
                  <span className="ml-1 text-ui-caption text-tertiary">({t('teamspace.you')})</span>
                )}
              </p>
              <p className="truncate text-ui-caption text-tertiary">
                {m.subjectType === 'user'
                  ? (m.department ?? m.email)
                  : t('teamspace.groupMembers', { count: m.memberCount })}
              </p>
            </div>
            {canManage && m.subjectType === 'user' ? (
              <>
                <Select
                  label={t('tree.memberRole', { name: m.name })}
                  hideLabel
                  value={m.role}
                  options={[
                    { value: 'owner', label: t('teamspace.owner') },
                    { value: 'member', label: t('teamspace.member') },
                  ]}
                  onChange={(e) =>
                    void updateMember(ts.id, m.subjectId, e.target.value as TeamspaceMemberRole)
                      .then(setList)
                      .catch(fail)
                  }
                  className="w-28"
                />
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t('tree.removeMember', { name: m.name })}
                  onClick={() => void removeMember(ts.id, m.subjectId).then(setList).catch(fail)}
                >
                  {t('teamspace.remove')}
                </Button>
              </>
            ) : (
              <span className="text-ui-caption text-tertiary">
                {m.role === 'owner' ? t('teamspace.owner') : t('teamspace.member')}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
