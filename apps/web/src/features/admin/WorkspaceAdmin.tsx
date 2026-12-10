import type { AdminWorkspaceDto, UpdateAdminWorkspaceBody } from '@libro/shared';
import { Button, Input, Select, Skeleton, Switch, useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import {
  applyWorkspace,
  deleteLogo,
  LOGO_MAX_BYTES,
  LOGO_MIME_TYPES,
  updateAdminWorkspace,
  uploadLogo,
  useAdminWorkspace,
} from '../../api/admin';
import { t } from '../../i18n';
import { viaBasePath } from '../../lib/basePath';
import { BrandSymbol } from '../../app/BrandSymbol';
import { adminError, ConfirmDialog } from './common';

// ADM-03 워크스페이스 설정: 이름·로고, 팀스페이스 생성 권한, 파일 크기 상한, 휴지통 보관(7~90일), 기본 검토 주기, 이메일 기본값

export function WorkspaceAdmin() {
  const q = useAdminWorkspace();
  if (q.isPending) return <Skeleton height={240} />;
  if (q.isError)
    return (
      <p role="alert" className="text-ui-body text-danger">
        {adminError(q.error)}
      </p>
    );
  return <WorkspaceForm ws={q.data} />;
}

type Draft = {
  name: string;
  teamspaceCreation: 'all' | 'admins';
  maxFileMb: string;
  trashDays: string;
  reviewMonths: string;
  emailDefault: boolean;
};

const RANGES = { maxFileMb: [1, 2048], trashDays: [7, 90], reviewMonths: [1, 36] } as const;

function WorkspaceForm({ ws }: { ws: AdminWorkspaceDto }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [d, setD] = useState<Draft>(() => draftOf(ws));
  const [busy, setBusy] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);
  const [removingLogo, setRemovingLogo] = useState(false);
  const [confirmLogo, setConfirmLogo] = useState(false);
  // ADM·M5 검토 M4: 저장 뒤 폼을 다시 그리지 않고(포커스 유지) 서버 값으로 draft만 맞추고, 결과는 상태 문장으로
  const [status, setStatus] = useState('');
  const statusRef = useRef<HTMLParagraphElement>(null);
  const logoBtnRef = useRef<HTMLButtonElement>(null);
  const announce = (msg: string) => {
    setStatus(msg);
    // 확인창이 닫히며 포커스를 돌려준 뒤에 옮긴다
    setTimeout(() => statusRef.current?.focus(), 60);
  };
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));

  const numError = (k: keyof typeof RANGES) => {
    const n = Number(d[k]);
    const [min, max] = RANGES[k];
    return Number.isInteger(n) && n >= min && n <= max ? null : t('admin.ws.range', { min, max });
  };
  const nameError = d.name.trim() && d.name.trim().length <= 80 ? null : t('admin.ws.nameRule');
  const invalid = !!(
    nameError ||
    numError('maxFileMb') ||
    numError('trashDays') ||
    numError('reviewMonths')
  );

  /** 바뀐 값만 보낸다(감사 로그에 바뀐 것만 남게) */
  const diff = (): UpdateAdminWorkspaceBody | null => {
    const s: NonNullable<UpdateAdminWorkspaceBody['settings']> = {};
    if (d.teamspaceCreation !== ws.settings.teamspaceCreation)
      s.teamspaceCreation = d.teamspaceCreation;
    if (Number(d.maxFileMb) !== ws.settings.maxFileMb) s.maxFileMb = Number(d.maxFileMb);
    if (Number(d.trashDays) !== ws.settings.trashDays) s.trashDays = Number(d.trashDays);
    if (Number(d.reviewMonths) !== ws.settings.reviewMonths)
      s.reviewMonths = Number(d.reviewMonths);
    if (d.emailDefault !== ws.settings.emailDefault) s.emailDefault = d.emailDefault;
    const name = d.name.trim() !== ws.name ? d.name.trim() : undefined;
    if (!name && !Object.keys(s).length) return null;
    return { ...(name ? { name } : {}), ...(Object.keys(s).length ? { settings: s } : {}) };
  };
  const changes = diff();

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (invalid || !changes) return;
    setBusy(true);
    updateAdminWorkspace(changes)
      .then((w) => {
        applyWorkspace(qc, w);
        setD(draftOf(w));
        setBusy(false);
        announce(t('admin.ws.saved'));
      })
      .catch((err: unknown) => {
        setBusy(false);
        toast.show({ message: adminError(err), tone: 'danger' });
      });
  };

  const pickLogo = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = LOGO_MIME_TYPES.join(',');
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return;
      if (f.size > LOGO_MAX_BYTES || !(LOGO_MIME_TYPES as readonly string[]).includes(f.type)) {
        toast.show({ message: t('admin.ws.logoRule'), tone: 'danger' });
        return;
      }
      setLogoBusy(true);
      uploadLogo(f)
        .then((w) => {
          applyWorkspace(qc, w);
          announce(t('admin.ws.logoSaved'));
        })
        .catch((err: unknown) => toast.show({ message: adminError(err), tone: 'danger' }))
        .finally(() => setLogoBusy(false));
    };
    input.click();
  };

  return (
    <form className="flex max-w-xl flex-col gap-6" onSubmit={onSubmit} noValidate>
      <section aria-labelledby="ws-basic" className="flex flex-col gap-4">
        <h2 id="ws-basic" className="m-0 text-ui-title font-semibold text-primary">
          {t('admin.ws.basic')}
        </h2>
        <Input
          label={t('admin.ws.name')}
          value={d.name}
          maxLength={80}
          onChange={(e) => set('name', e.target.value)}
          error={nameError}
        />
        <div className="flex flex-col gap-2">
          <span className="text-ui-body-sm font-semibold text-primary">{t('admin.ws.logo')}</span>
          <div className="flex items-center gap-4">
            <span className="inline-flex size-16 items-center justify-center overflow-hidden rounded-lg border border-line bg-subtle text-brand">
              {ws.logoUrl ? (
                <img
                  src={viaBasePath(ws.logoUrl)}
                  alt={t('admin.ws.logoAlt')}
                  className="size-full object-contain"
                />
              ) : (
                <BrandSymbol size={32} />
              )}
            </span>
            <div className="flex gap-2">
              <Button ref={logoBtnRef} type="button" onClick={pickLogo} loading={logoBusy}>
                {ws.logoUrl ? t('admin.ws.logoChange') : t('admin.ws.logoUpload')}
              </Button>
              {ws.logoUrl && (
                <Button type="button" variant="ghost" onClick={() => setConfirmLogo(true)}>
                  {t('admin.ws.logoRemove')}
                </Button>
              )}
            </div>
          </div>
          <p className="m-0 text-ui-caption text-tertiary">{t('admin.ws.logoRule')}</p>
        </div>
      </section>

      <section aria-labelledby="ws-policy" className="flex flex-col gap-4">
        <h2 id="ws-policy" className="m-0 text-ui-title font-semibold text-primary">
          {t('admin.ws.policy')}
        </h2>
        <Select
          label={t('admin.ws.teamspaceCreation')}
          hint={t('admin.ws.teamspaceCreationHint')}
          value={d.teamspaceCreation}
          onChange={(e) => set('teamspaceCreation', e.target.value as 'all' | 'admins')}
          options={[
            { value: 'all', label: t('admin.ws.creationAll') },
            { value: 'admins', label: t('admin.ws.creationAdmins') },
          ]}
          className="max-w-sm"
        />
        <Input
          label={t('admin.ws.maxFileMb')}
          type="number"
          inputMode="numeric"
          min={1}
          max={2048}
          value={d.maxFileMb}
          onChange={(e) => set('maxFileMb', e.target.value)}
          error={numError('maxFileMb')}
          hint={t('admin.ws.maxFileMbHint')}
          className="max-w-48"
        />
        <Input
          label={t('admin.ws.trashDays')}
          type="number"
          inputMode="numeric"
          min={7}
          max={90}
          value={d.trashDays}
          onChange={(e) => set('trashDays', e.target.value)}
          error={numError('trashDays')}
          hint={t('admin.ws.trashDaysHint')}
          className="max-w-48"
        />
        <Input
          label={t('admin.ws.reviewMonths')}
          type="number"
          inputMode="numeric"
          min={1}
          max={36}
          value={d.reviewMonths}
          onChange={(e) => set('reviewMonths', e.target.value)}
          error={numError('reviewMonths')}
          hint={t('admin.ws.reviewMonthsHint')}
          className="max-w-48"
        />
        <Switch
          label={t('admin.ws.emailDefault')}
          description={t('admin.ws.emailDefaultHint')}
          checked={d.emailDefault}
          onCheckedChange={(v) => set('emailDefault', v)}
          className="max-w-xl"
        />
      </section>
      <div className="flex items-center gap-3">
        <Button type="submit" variant="primary" loading={busy} disabled={invalid || !changes}>
          {t('common.save')}
        </Button>
        {changes && !invalid && (
          <span className="text-ui-caption text-tertiary">{t('admin.ws.unsaved')}</span>
        )}
        <p
          ref={statusRef}
          role="status"
          tabIndex={-1}
          className="m-0 text-ui-body-sm text-secondary outline-none"
        >
          {status}
        </p>
      </div>
      <ConfirmDialog
        open={confirmLogo}
        danger
        busy={removingLogo}
        title={t('admin.ws.logoRemoveTitle')}
        description={t('admin.ws.logoRemoveDesc')}
        confirmLabel={t('admin.ws.logoRemove')}
        onClose={() => setConfirmLogo(false)}
        onConfirm={() => {
          setRemovingLogo(true);
          deleteLogo()
            .then((w) => {
              applyWorkspace(qc, w);
              setConfirmLogo(false);
              announce(t('admin.ws.logoRemoved'));
            })
            .catch((err: unknown) => toast.show({ message: adminError(err), tone: 'danger' }))
            .finally(() => setRemovingLogo(false));
        }}
      />
    </form>
  );
}

function draftOf(ws: AdminWorkspaceDto): Draft {
  return {
    name: ws.name,
    teamspaceCreation: ws.settings.teamspaceCreation,
    maxFileMb: String(ws.settings.maxFileMb),
    trashDays: String(ws.settings.trashDays),
    reviewMonths: String(ws.settings.reviewMonths),
    emailDefault: ws.settings.emailDefault,
  };
}
