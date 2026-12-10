import type { DatabaseDto, DbPropertyType } from '@libro/shared';
import { Button, Input, Select, useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { addProperty, patchPropertyLocal } from '../../api/databases';
import { errorText, t } from '../../i18n';
import { composing } from '../../lib/keys';
import { defaultConfig, typeOptions } from './PropertyMenu';

/** DB-02 표 머리 오른쪽 "+": 이름 + 타입으로 속성 추가 */
export function QuickAddProperty({ db, onDone }: { db: DatabaseDto; onDone?: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [type, setType] = useState<DbPropertyType>('text');
  const [busy, setBusy] = useState(false);
  const create = async () => {
    const n = name.trim();
    if (!n || busy) return;
    setBusy(true);
    try {
      const cfg = defaultConfig(type);
      const res = await addProperty(db.id, {
        name: n,
        type: type as Exclude<DbPropertyType, 'title'>,
        ...(cfg ? { config: cfg } : {}),
        afterPropertyId: db.properties.at(-1)?.id ?? null,
      });
      patchPropertyLocal(qc, db.id, res.property);
      setName('');
      onDone?.();
    } catch (e) {
      toast.show({ message: errorText(e), tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex w-[260px] flex-col gap-2 p-3">
      <Input
        label={t('db.propertyName')}
        value={name}
        maxLength={100}
        autoFocus
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (!composing(e) && e.key === 'Enter') void create();
        }}
      />
      <Select
        label={t('db.propertyType')}
        value={type}
        options={typeOptions()}
        onChange={(e) => setType(e.target.value as DbPropertyType)}
      />
      <Button
        variant="primary"
        size="sm"
        loading={busy}
        disabled={!name.trim()}
        onClick={() => void create()}
      >
        {t('db.propertyAdd')}
      </Button>
    </div>
  );
}
