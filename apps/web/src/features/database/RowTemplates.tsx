import { LibroEditor, type Editor } from '@libro/editor/react';
import type { CellValue, DatabaseDto, DbPropertyDto, RowTemplateDto } from '@libro/shared';
import {
  Button,
  Checkbox,
  cn,
  Dialog,
  Input,
  Menu,
  Select,
  Switch,
  useToast,
  type MenuEntry,
} from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown, FileText, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  createRowTemplate,
  deleteRowTemplate,
  updateRowTemplate,
  useRowTemplates,
} from '../../api/databases';
import { qk } from '../../api/keys';
import { errorText, t } from '../../i18n';
import { useReadOnlyServices } from '../pages/editorServices';
import { ignoreEscape } from '../../lib/useModalFocus';
import { isReadonlyType, options } from './format';

// TPL-03 DB 행 템플릿: 여러 개, 기본 1개(새 행에 자동 적용), 속성 기본값(선택, 사람 = 나, 날짜 = 오늘), 본문

type DefaultValue = RowTemplateDto['defaultValues'][string];

/** 편집 권한이 없으면 템플릿 만들기·편집 항목을 뺀다 */
const isManageItem = (i: MenuEntry) =>
  typeof i === 'object' && 'key' in i && (i.key === 'new' || i.key.startsWith('edit-'));

/** "+ 새 행"(표 하단·보드 열) 또는 "새로 만들기"(도구 줄, primary 28px) + 옆에 템플릿 고르기 */
export function NewRowButton({
  db,
  variant,
  onCreate,
  label,
}: {
  db: DatabaseDto;
  variant: 'row' | 'primary';
  /** undefined = 기본 템플릿(서버), null = 빈 행, id = 그 템플릿 */
  onCreate: (templateId: string | null | undefined) => void | Promise<void>;
  label?: string;
}) {
  const templates = useRowTemplates(db.id).data ?? [];
  // M9 대화상자는 open으로 열고 닫는다(닫을 때 연 메뉴 트리거로 포커스가 돌아가게 계속 그려 둔다)
  const [dialog, setDialog] = useState<{
    open: boolean;
    template: RowTemplateDto | null;
    n: number;
  }>({
    open: false,
    template: null,
    n: 0,
  });
  const setEditing = (tp: RowTemplateDto | 'new') =>
    setDialog((d) => ({ open: true, template: tp === 'new' ? null : tp, n: d.n + 1 }));
  const items: MenuEntry[] = [
    { group: t('db.templates') },
    { key: 'blank', label: t('db.templateBlank'), onSelect: () => void onCreate(null) },
    ...templates.map((tp) => ({
      key: tp.id,
      label: tp.isDefault ? `${tp.name} · ${t('db.templateDefault')}` : tp.name,
      icon: tp.isDefault ? <Star size={14} /> : <FileText size={14} />,
      onSelect: () => void onCreate(tp.id),
    })),
    'separator',
    {
      key: 'new',
      label: t('db.templateNew'),
      icon: <Plus size={14} />,
      onSelect: () => setEditing('new'),
    },
    ...templates.map((tp) => ({
      key: `edit-${tp.id}`,
      label: t('db.templateEdit', { name: tp.name }),
      icon: <Pencil size={14} />,
      onSelect: () => setEditing(tp),
    })),
  ];
  const text = label ?? (variant === 'row' ? t('db.newRow') : t('db.new'));
  return (
    <div className={cn('flex items-center', variant === 'row' ? 'h-full w-full' : '')}>
      {variant === 'row' ? (
        <button
          type="button"
          onClick={() => void onCreate(undefined)}
          className="flex h-full flex-1 items-center gap-1.5 px-2 text-ui-body text-tertiary hover:bg-muted hover:text-secondary focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
        >
          <Plus size={15} aria-hidden />
          {text}
        </button>
      ) : (
        <Button
          variant="primary"
          size="sm"
          className="rounded-r-none"
          onClick={() => void onCreate(undefined)}
        >
          {text}
        </Button>
      )}
      <Menu
        label={t('db.templatePick')}
        align="end"
        width={240}
        trigger={
          <button
            type="button"
            aria-label={t('db.templatePick')}
            className={cn(
              'inline-flex items-center justify-center focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus',
              variant === 'row'
                ? 'h-full w-8 text-tertiary hover:bg-muted'
                : 'h-7 w-6 rounded-r-sm border-l border-action-primary-active bg-action-primary text-on-brand hover:bg-action-primary-hover',
            )}
          >
            <ChevronDown size={14} aria-hidden />
          </button>
        }
        items={db.canEdit ? items : items.filter((i) => !isManageItem(i))}
      />
      {dialog.n > 0 && (
        <TemplateDialog
          key={dialog.n}
          open={dialog.open}
          db={db}
          template={dialog.template}
          onClose={() => setDialog((d) => ({ ...d, open: false }))}
        />
      )}
    </div>
  );
}

function DefaultEditor({
  prop,
  value,
  onChange,
}: {
  prop: DbPropertyDto;
  value: DefaultValue | undefined;
  onChange: (v: DefaultValue | undefined) => void;
}) {
  const label = prop.name;
  switch (prop.type) {
    case 'person':
      return (
        <Select
          label={label}
          hideLabel
          value={value === '$me' ? '$me' : ''}
          options={[
            { value: '', label: t('db.templateNone') },
            { value: '$me', label: t('db.templateMe') },
          ]}
          onChange={(e) => onChange(e.target.value ? '$me' : undefined)}
        />
      );
    case 'date':
      return (
        <div className="flex gap-1.5">
          <Select
            label={label}
            hideLabel
            value={value === '$today' ? '$today' : value ? 'fixed' : ''}
            options={[
              { value: '', label: t('db.templateNone') },
              { value: '$today', label: t('db.templateToday') },
              { value: 'fixed', label: t('db.templateFixedDate') },
            ]}
            onChange={(e) =>
              onChange(
                e.target.value === '$today'
                  ? '$today'
                  : e.target.value === 'fixed'
                    ? { start: new Date().toISOString().slice(0, 10) }
                    : undefined,
              )
            }
            className="flex-1"
          />
          {value && typeof value === 'object' && !Array.isArray(value) && (
            <input
              type="date"
              aria-label={label}
              value={value.start.slice(0, 10)}
              onChange={(e) => onChange(e.target.value ? { start: e.target.value } : undefined)}
              className="h-8 rounded-sm border border-line-strong bg-canvas px-2 text-ui-body"
            />
          )}
        </div>
      );
    case 'select':
    case 'status':
      return (
        <Select
          label={label}
          hideLabel
          value={typeof value === 'string' ? value : ''}
          options={[
            { value: '', label: t('db.templateNone') },
            ...options(prop).map((o) => ({ value: o.id, label: o.name })),
          ]}
          onChange={(e) => onChange(e.target.value || undefined)}
        />
      );
    case 'multi_select':
      return (
        <fieldset className="m-0 flex flex-wrap gap-2 border-0 p-0">
          <legend className="sr-only">{label}</legend>
          {options(prop).map((o) => {
            const ids = Array.isArray(value) ? value : [];
            return (
              <Checkbox
                key={o.id}
                label={o.name}
                checked={ids.includes(o.id)}
                onCheckedChange={(c) => {
                  const next = c ? [...ids, o.id] : ids.filter((x) => x !== o.id);
                  onChange(next.length ? next : undefined);
                }}
              />
            );
          })}
        </fieldset>
      );
    case 'checkbox':
      return (
        <Checkbox
          ariaLabel={label}
          checked={value === true}
          onCheckedChange={(c) => onChange(c ? true : undefined)}
        />
      );
    case 'number':
      return (
        <Input
          label={label}
          hideLabel
          inputMode="decimal"
          value={typeof value === 'number' ? String(value) : ''}
          onChange={(e) => {
            const n = Number(e.target.value);
            onChange(e.target.value.trim() && Number.isFinite(n) ? n : undefined);
          }}
        />
      );
    default:
      return (
        <Input
          label={label}
          hideLabel
          value={typeof value === 'string' ? value : ''}
          maxLength={prop.type === 'url' ? 2048 : 10_000}
          onChange={(e) => onChange(e.target.value || undefined)}
        />
      );
  }
}

export function TemplateDialog({
  open,
  db,
  template,
  onClose,
}: {
  open: boolean;
  db: DatabaseDto;
  template: RowTemplateDto | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const services = useReadOnlyServices(db.id);
  const [name, setName] = useState(template?.name ?? t('db.templateDefaultName'));
  const [isDefault, setIsDefault] = useState(template?.isDefault ?? false);
  const [values, setValues] = useState<Record<string, DefaultValue>>(template?.defaultValues ?? {});
  const [busy, setBusy] = useState(false);
  const editor = useRef<Editor | null>(null);
  // H6 바꾼 것이 있으면 Esc·바깥 클릭·취소에 버릴지 묻는다
  const [bodyDirty, setBodyDirty] = useState(false);
  const initialBody = useRef<string | null>(null);
  const leaving = useRef(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const [ask, setAsk] = useState<'discard' | 'delete' | null>(null);
  const dirty =
    bodyDirty ||
    name !== (template?.name ?? t('db.templateDefaultName')) ||
    isDefault !== (template?.isDefault ?? false) ||
    JSON.stringify(values) !== JSON.stringify(template?.defaultValues ?? {});
  const requestClose = () => (dirty ? setAsk('discard') : onClose());
  const props = db.properties.filter((p) => p.type !== 'title' && !isReadonlyType(p.type));
  const save = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const body = {
        name: name.trim(),
        isDefault,
        defaultValues: values as Record<string, CellValue | '$me' | '$today'>,
        ...(editor.current ? { contentJson: editor.current.getJSON() as { type: 'doc' } } : {}),
      };
      if (template) await updateRowTemplate(db.id, template.id, body);
      else await createRowTemplate(db.id, body);
      void qc.invalidateQueries({ queryKey: qk.rowTemplates(db.id) });
      toast.show({ message: t('db.templateSaved') });
      onClose();
    } catch (e) {
      toast.show({ message: errorText(e), tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    leaving.current = true;
    setAsk(null);
    if (!template) return;
    try {
      await deleteRowTemplate(db.id, template.id);
      void qc.invalidateQueries({ queryKey: qk.rowTemplates(db.id) });
      onClose();
    } catch (e) {
      toast.show({ message: errorText(e), tone: 'danger' });
    }
  };
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(o) => !o && requestClose()}
        onEscapeKeyDown={(e) => {
          // 편집기 안 Esc(슬래시 메뉴 닫기·블록 선택)는 편집기 몫
          if (ignoreEscape(e)) e.preventDefault();
          else if (dirty) {
            e.preventDefault();
            setAsk('discard');
          }
        }}
        onInteractOutside={(e) => {
          if (dirty) {
            e.preventDefault();
            setAsk('discard');
          }
        }}
        size="lg"
        title={template ? t('db.templateEdit', { name: template.name }) : t('db.templateNew')}
        closeLabel={t('common.close')}
        footer={
          <>
            {template && (
              <Button
                variant="ghost"
                className="mr-auto text-danger"
                onClick={() => setAsk('delete')}
              >
                <Trash2 size={14} aria-hidden />
                {t('db.templateDelete')}
              </Button>
            )}
            <Button onClick={requestClose}>{t('common.cancel')}</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!name.trim()}
              onClick={() => void save()}
            >
              {t('db.save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Input
            ref={nameRef}
            label={t('db.templateName')}
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
          />
          <Switch
            label={t('db.templateSetDefault')}
            description={t('db.templateSetDefaultHint')}
            checked={isDefault}
            onCheckedChange={setIsDefault}
          />
          {props.length > 0 && (
            <fieldset className="flex flex-col gap-2">
              <legend className="pb-1 text-ui-body-sm font-semibold">
                {t('db.templateValues')}
              </legend>
              {props.map((p) => (
                <div key={p.id} className="flex items-center gap-3">
                  <span className="w-40 shrink-0 truncate text-ui-body text-secondary">
                    {p.name}
                  </span>
                  <div className="min-w-0 flex-1">
                    <DefaultEditor
                      prop={p}
                      value={values[p.id]}
                      onChange={(v) =>
                        setValues((cur) => {
                          const n = { ...cur };
                          if (v === undefined) delete n[p.id];
                          else n[p.id] = v;
                          return n;
                        })
                      }
                    />
                  </div>
                </div>
              ))}
            </fieldset>
          )}
          <div>
            <p className="pb-1 text-ui-body-sm font-semibold">{t('db.templateBody')}</p>
            <div className="min-h-40 rounded-sm border border-line px-3 py-2">
              {services && (
                <LibroEditor
                  services={services}
                  content={
                    template?.contentJson ?? { type: 'doc', content: [{ type: 'paragraph' }] }
                  }
                  editable
                  ariaLabel={t('db.templateBody')}
                  onReady={(e) => {
                    editor.current = e;
                    // blockId를 붙이는 첫 변경 뒤의 내용을 기준으로
                    setTimeout(() => (initialBody.current = JSON.stringify(e.getJSON())), 0);
                  }}
                  onUpdate={(e) =>
                    setBodyDirty(
                      initialBody.current !== null &&
                        JSON.stringify(e.getJSON()) !== initialBody.current,
                    )
                  }
                />
              )}
            </div>
          </div>
        </div>
      </Dialog>
      <Dialog
        open={ask !== null}
        onOpenChange={(o) => !o && setAsk(null)}
        // 버리기·삭제로 편집기까지 닫으면 포커스는 편집기 대화상자가 연 곳(메뉴 트리거)으로.
        // 계속 편집이면 템플릿 이름 입력으로
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (!leaving.current) nameRef.current?.focus();
        }}
        title={
          ask === 'delete'
            ? t('db.templateDeleteTitle', { name: template?.name ?? '' })
            : t('db.templateDiscardTitle')
        }
        closeLabel={t('common.close')}
        footer={
          <>
            <Button onClick={() => setAsk(null)}>
              {ask === 'delete' ? t('common.cancel') : t('db.templateKeepEditing')}
            </Button>
            {ask === 'delete' ? (
              <Button variant="danger" onClick={() => void remove()}>
                {t('db.templateDelete')}
              </Button>
            ) : (
              <Button
                variant="danger"
                onClick={() => {
                  leaving.current = true;
                  setAsk(null);
                  onClose();
                }}
              >
                {t('db.templateDiscard')}
              </Button>
            )}
          </>
        }
      >
        <p className="text-ui-body text-secondary">
          {ask === 'delete' ? t('db.templateDeleteBody') : t('db.templateDiscardBody')}
        </p>
      </Dialog>
    </>
  );
}
