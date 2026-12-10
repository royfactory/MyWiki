import { ROLE_RANK, type AccessEntry, type AccessSource, type PageRole } from '@libro/shared';
import { Button, Dialog, Select, Switch, Tooltip, useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Info, Link2, Lock, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  addGrant,
  changeGrant,
  inheritPreview,
  removeGrant,
  setInherit,
  usePageAccess,
} from '../../api/access';
import { usePage } from '../../api/pages';
import { useBootstrap } from '../../api/queries';
import { errorText, t } from '../../i18n';
import { appUrl } from '../../lib/basePath';
import { closeShare, useShare } from './store';
import { SubjectIcon, SubjectSearch, type PickedSubject } from './SubjectSearch';

// PERM-01~04 공유 대화상자 (06 §5.5): 검색 + 역할 + 초대, 부여 목록(출처), 상속 스위치, 링크 복사

const ROLES: PageRole[] = ['full', 'edit', 'comment', 'view'];

export function roleOptions(myRole: PageRole) {
  return ROLES.map((r) => ({
    value: r,
    label: t(`role.${r}`),
    // 자기 역할보다 높은 역할은 줄 수 없다 (ROLE_ABOVE_OWN)
    disabled: ROLE_RANK[r] > ROLE_RANK[myRole],
  }));
}

export function sourceText(s: AccessSource): string {
  switch (s.type) {
    case 'direct':
      return s.copiedFromInherit ? t('share.src.copied') : t('share.src.direct');
    case 'inherited':
      return s.pageTitle !== null
        ? t('share.src.inherited', { title: s.pageTitle || t('page.untitled') })
        : t('share.src.inheritedHidden');
    case 'teamspace_member':
      return t('share.src.tsMember');
    case 'teamspace_nonmember':
      return t('share.src.tsNonmember');
    case 'teamspace_owner':
      return t('share.src.tsOwner');
    case 'private_owner':
      return t('share.src.privateOwner');
  }
}

/** 앱 셸에 하나: 어디서든 openShare(pageId)로 연다 */
export function ShareDialogHost() {
  const pageId = useShare((s) => s.pageId);
  if (!pageId) return null;
  return <ShareDialog pageId={pageId} />;
}

function ShareDialog({ pageId }: { pageId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const preset = useShare((s) => s.preset);
  const access = usePageAccess(pageId);
  const page = usePage(pageId);
  const ws = useBootstrap().data?.workspace;
  const [picked, setPicked] = useState<PickedSubject | null>(null);
  // M3 검토 H5: 검색창이 사라지면 포커스를 "선택 취소"로, 부여를 지우면 다음 행(없으면 목록)으로
  const unpickRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (picked) unpickRef.current?.focus();
  }, [picked]);
  const focusAfterRemove = (index: number) =>
    requestAnimationFrame(() => {
      const rows = listRef.current?.querySelectorAll<HTMLElement>('[data-share-row]');
      const next = rows?.[Math.min(index, (rows?.length ?? 1) - 1)];
      const target = next?.querySelector<HTMLElement>('select, button') ?? listRef.current;
      target?.focus();
    });
  const [role, setRole] = useState<PageRole>('view');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<null | {
    inherit: boolean;
    gained: number;
    lost: number;
    copied: number;
    approximate: boolean;
  }>(null);
  const fail = (e: unknown) => toast.show({ message: errorText(e), tone: 'danger' });
  const a = access.data;
  const canShare = !!a?.canShare;
  const canInherit = !!page.data?.allowedActions.includes('page.inherit');

  // M2 멘션 안내 "공유하기": 그 사람을 미리 골라 둔다
  useEffect(() => {
    if (preset)
      setPicked({
        type: preset.type,
        id: preset.id,
        name: preset.name,
        avatarUrl: null,
        detail: null,
      });
  }, [preset]);
  useEffect(() => {
    if (a && ROLE_RANK[role] > ROLE_RANK[a.myRole]) setRole(a.myRole);
  }, [a, role]);

  const invite = () => {
    if (!picked) return;
    setBusy(true);
    addGrant(qc, pageId, {
      subjectType: picked.type,
      ...(picked.type === 'workspace' ? {} : { subjectId: picked.id }),
      role,
    })
      .then(() => {
        toast.show({ message: t('share.invited', { name: picked.name }) });
        setPicked(null);
      })
      .catch(fail)
      .finally(() => setBusy(false));
  };

  const askInherit = (next: boolean) =>
    void inheritPreview(pageId, next)
      .then((p) =>
        setConfirm({
          inherit: next,
          gained: p.gainedViewers,
          lost: p.lostViewers,
          copied: p.copiedGrants,
          approximate: p.approximate,
        }),
      )
      .catch(fail);

  const title = page.data?.title || t('page.untitled');
  return (
    <>
      <Dialog
        open
        onOpenChange={(o) => !o && closeShare()}
        title={t('share.title', { title })}
        closeLabel={t('common.close')}
        size="md"
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() =>
                void navigator.clipboard
                  ?.writeText(appUrl(`/p/${pageId}`))
                  .then(() => toast.show({ message: t('tree.linkCopied') }))
              }
            >
              <Link2 aria-hidden size={14} />
              {t('tree.copyLink')}
            </Button>
            <Button variant="primary" onClick={closeShare}>
              {t('share.done')}
            </Button>
          </>
        }
      >
        {access.isPending ? (
          <p className="text-ui-body text-tertiary">{t('app.loading')}</p>
        ) : access.isError || !a ? (
          <p role="alert" className="text-ui-body text-danger">
            {errorText(access.error)}
          </p>
        ) : (
          <div className="flex flex-col gap-4">
            {canShare ? (
              <div className="flex flex-col gap-2">
                {/* M3 검토 M8: 767px 이하는 검색창 한 줄, 그 아래 역할·초대 */}
                <div className="flex flex-wrap items-start gap-2 md:flex-nowrap">
                  <div className="min-w-0 basis-full md:flex-1 md:basis-auto">
                    {picked ? (
                      <div className="flex h-8 items-center gap-2 rounded-sm border border-line-strong px-2">
                        <SubjectIcon s={picked} size={24} />
                        <span className="min-w-0 flex-1 truncate text-ui-body">{picked.name}</span>
                        <button
                          ref={unpickRef}
                          type="button"
                          aria-label={t('share.unpick', { name: picked.name })}
                          onClick={() => setPicked(null)}
                          className="inline-flex size-6 items-center justify-center rounded-xs text-tertiary hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
                        >
                          <X aria-hidden size={14} />
                        </button>
                      </div>
                    ) : (
                      <SubjectSearch
                        label={t('share.search')}
                        placeholder={t('share.searchPlaceholder')}
                        onPick={setPicked}
                        workspace={ws ? { id: ws.id, name: ws.name } : null}
                        autoFocus
                      />
                    )}
                  </div>
                  <Select
                    label={t('share.role')}
                    hideLabel
                    value={role}
                    options={roleOptions(a.myRole)}
                    onChange={(e) => setRole(e.target.value as PageRole)}
                    className="w-28 flex-1 md:flex-none"
                  />
                  <Button variant="primary" disabled={!picked} loading={busy} onClick={invite}>
                    {t('share.invite')}
                  </Button>
                </div>
              </div>
            ) : (
              <p className="m-0 text-ui-body-sm text-secondary">{t('share.viewOnly')}</p>
            )}
            <ul
              ref={listRef}
              tabIndex={-1}
              aria-label={t('share.list')}
              className="m-0 flex list-none flex-col rounded-sm p-0 outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
            >
              {a.entries.map((e, i) => (
                <EntryRow
                  key={`${e.subject.type}:${e.subject.id}:${e.source.type}`}
                  pageId={pageId}
                  entry={e}
                  myRole={a.myRole}
                  canShare={canShare}
                  onRemoved={() => focusAfterRemove(i)}
                />
              ))}
            </ul>
            {/* M3 검토 L6: 개인 공간 최상위는 상속받을 곳이 없다 → 스위치를 숨긴다 */}
            {canInherit && !(page.data?.parentId === null && page.data?.teamspaceId === null) && (
              <div className="flex items-center gap-2 border-t border-line pt-3">
                {!a.inherit && <Lock aria-hidden size={14} className="text-status-locked" />}
                <div className="min-w-0 flex-1">
                  <Switch
                    checked={a.inherit}
                    onCheckedChange={(v) => askInherit(v)}
                    label={t('share.inherit')}
                  />
                  <p className="m-0 mt-0.5 text-ui-caption text-tertiary">
                    {a.inherit ? t('share.inheritOn') : t('share.inheritOff')}
                  </p>
                </div>
              </div>
            )}
          </div>
        )}
      </Dialog>
      {confirm && (
        <Dialog
          open
          onOpenChange={(o) => !o && setConfirm(null)}
          title={confirm.inherit ? t('share.inheritOnTitle') : t('share.inheritOffTitle')}
          closeLabel={t('common.close')}
          size="sm"
          footer={
            <>
              <Button onClick={() => setConfirm(null)}>{t('common.cancel')}</Button>
              <Button
                variant="primary"
                onClick={() => {
                  const next = confirm.inherit;
                  setConfirm(null);
                  void setInherit(qc, pageId, next)
                    .then(() =>
                      toast.show({
                        message: next ? t('share.inheritedNow') : t('share.restrictedNow'),
                      }),
                    )
                    .catch(fail);
                }}
              >
                {t('share.confirm')}
              </Button>
            </>
          }
        >
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-ui-body text-primary">
            {confirm.gained > 0 && <li>{t('move.gained', { count: confirm.gained })}</li>}
            {confirm.lost > 0 && <li>{t('move.lost', { count: confirm.lost })}</li>}
            {!confirm.inherit && confirm.copied > 0 && (
              <li>{t('share.copiedGrants', { count: confirm.copied })}</li>
            )}
            {!confirm.gained && !confirm.lost && <li>{t('share.noChange')}</li>}
          </ul>
          {confirm.approximate && (
            <p className="mt-2 text-ui-caption text-tertiary">{t('share.approximate')}</p>
          )}
        </Dialog>
      )}
    </>
  );
}

function EntryRow({
  pageId,
  entry: e,
  myRole,
  canShare,
  onRemoved,
}: {
  pageId: string;
  entry: AccessEntry;
  myRole: PageRole;
  canShare: boolean;
  onRemoved: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const fail = (err: unknown) => toast.show({ message: errorText(err), tone: 'danger' });
  const direct = e.source.type === 'direct' ? e.source : null;
  const editable = canShare && !!direct;
  const src = sourceText(e.source);
  const name = e.subject.name;
  return (
    <li data-share-row className="flex min-h-12 items-center gap-3 py-1">
      <SubjectIcon s={e.subject} />
      <div className="min-w-0 flex-1">
        <p className="m-0 truncate text-ui-body text-primary">
          {name}
          {e.subject.memberCount !== null && e.subject.type !== 'user' && (
            <span className="ml-1 text-ui-caption text-tertiary">
              {t('teamspace.groupMembers', { count: e.subject.memberCount })}
            </span>
          )}
        </p>
        <p className="m-0 truncate text-ui-caption text-tertiary">
          {e.source.type === 'inherited' && e.source.pageTitle !== null ? (
            <Link
              to={`/p/${e.source.pageId}`}
              onClick={closeShare}
              className="underline underline-offset-2 hover:text-secondary focus-visible:outline-2 focus-visible:outline-focus"
            >
              {src}
            </Link>
          ) : (
            src
          )}
        </p>
      </div>
      {editable ? (
        <>
          <Select
            label={t('share.roleOf', { name })}
            hideLabel
            value={e.role}
            options={roleOptions(myRole)}
            onChange={(ev) =>
              void changeGrant(qc, pageId, direct!.grantId, ev.target.value as PageRole).catch(fail)
            }
            className="w-28"
          />
          <Tooltip content={t('share.remove', { name })}>
            <button
              type="button"
              aria-label={t('share.remove', { name })}
              onClick={() =>
                void removeGrant(qc, pageId, direct!.grantId)
                  .then(() => {
                    onRemoved();
                    // M3 검토 M7: 해제 피드백 + 되돌리기(같은 대상·역할로 다시 준다)
                    toast.show({
                      message: t('share.removed', { name }),
                      action: {
                        label: t('share.undo'),
                        onClick: () =>
                          void addGrant(qc, pageId, {
                            subjectType: e.subject.type,
                            ...(e.subject.type === 'workspace' ? {} : { subjectId: e.subject.id }),
                            role: e.role,
                          }).catch(fail),
                      },
                    });
                  })
                  .catch(fail)
              }
              className="inline-flex size-7 items-center justify-center rounded-sm text-tertiary hover:bg-muted hover:text-primary focus-visible:outline-2 focus-visible:outline-focus"
            >
              <X aria-hidden size={14} />
            </button>
          </Tooltip>
        </>
      ) : (
        // M3 검토 H6: 바꿀 수 없는 부여는 비활성 Select(대비 3.3) 대신 읽기 전용 글자 + 이유 버튼
        <span className="flex items-center gap-1">
          <span className="text-ui-body-sm text-secondary">{t(`role.${e.role}`)}</span>
          {!direct && (
            <Tooltip content={t('share.inheritedTip')}>
              <button
                type="button"
                aria-label={t('share.inheritedWhy', { name, role: t(`role.${e.role}`) })}
                className="inline-flex size-6 items-center justify-center rounded-xs text-tertiary hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
              >
                <Info aria-hidden size={14} />
              </button>
            </Tooltip>
          )}
        </span>
      )}
    </li>
  );
}
