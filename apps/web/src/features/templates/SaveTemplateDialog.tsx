import type { PageDto } from '@libro/shared';
import { Button, Dialog, Input, Select, useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useBootstrap } from '../../api/queries';
import { createTemplate } from '../../api/templates';
import { errorText, t } from '../../i18n';

/** TPL-02 "템플릿으로 저장": 그 시점 복사본. 범위 = 나만 · 이 팀스페이스(멤버) · 워크스페이스(관리자) */
export function SaveTemplateDialog({ page, onClose }: { page: PageDto; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const boot = useBootstrap().data;
  const ts = boot?.teamspaces.find((x) => x.id === page.teamspaceId);
  const admin = boot?.me.role === 'owner' || boot?.me.role === 'admin';
  const [name, setName] = useState(page.title || '');
  const [desc, setDesc] = useState('');
  const [scope, setScope] = useState<'user' | 'teamspace' | 'workspace'>('user');
  const [busy, setBusy] = useState(false);
  const options = [
    { value: 'user', label: t('template.scopeUser') },
    ...(ts?.myRole
      ? [{ value: 'teamspace', label: t('template.scopeTeamspace', { name: ts.name }) }]
      : []),
    ...(admin ? [{ value: 'workspace', label: t('template.scopeWorkspace') }] : []),
  ];
  const save = () => {
    setBusy(true);
    createTemplate(qc, {
      fromPageId: page.id,
      scope,
      ...(scope === 'teamspace' && ts ? { teamspaceId: ts.id } : {}),
      name: name.trim(),
      ...(desc.trim() ? { description: desc.trim() } : {}),
    })
      .then(() => {
        onClose();
        toast.show({
          message: t('template.savedFromPage'),
          action: { label: t('template.goGallery'), onClick: () => nav('/templates') },
        });
      })
      .catch((e: unknown) => toast.show({ message: errorText(e), tone: 'danger' }))
      .finally(() => setBusy(false));
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('template.saveTitle')}
      description={t('template.saveDesc')}
      closeLabel={t('common.close')}
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={busy} disabled={!name.trim()} onClick={save}>
            {t('template.saveAction')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Input
          label={t('template.name')}
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
        />
        <Input
          label={t('template.description')}
          value={desc}
          maxLength={300}
          onChange={(e) => setDesc(e.target.value)}
        />
        <Select
          label={t('template.scope')}
          value={scope}
          onChange={(e) => setScope(e.target.value as typeof scope)}
          options={options}
        />
      </div>
    </Dialog>
  );
}
