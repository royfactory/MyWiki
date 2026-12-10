import type { TemplateDto } from '@libro/shared';
import {
  Button,
  Dialog,
  Input,
  Select,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  cn,
  useToast,
} from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { LayoutTemplate } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useBootstrap } from '../../api/queries';
import {
  applyTemplate,
  deleteTemplate,
  updateTemplate,
  useTemplate,
  useTemplates,
  type TemplateTab,
} from '../../api/templates';
import { errorText, t } from '../../i18n';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { ReadOnlyDoc } from '../pages/ReadOnlyDoc';
import { PageIconGlyph } from '../pages/PageIconGlyph';

// TPL-01·02 템플릿 갤러리: 범위 탭 · 목록 · 미리 보기 · 사용(빈 페이지면 채우기, 아니면 새 페이지) · 관리(편집·삭제)

const TABS: TemplateTab[] = ['all', 'builtin', 'workspace', 'teamspace', 'user'];

export function TemplatesPage() {
  useDocumentTitle(t('shell.templates'));
  const [params] = useSearchParams();
  const forPage = params.get('for');
  const [tab, setTab] = useState<TemplateTab>('all');
  const list = useTemplates(tab);
  const [selected, setSelected] = useState<string | null>(null);
  const items = list.data ?? [];
  useEffect(() => {
    if (items.length && !items.some((x) => x.id === selected)) setSelected(items[0]!.id);
  }, [items, selected]);
  const current = items.find((x) => x.id === selected) ?? null;
  const body = (
    <div className="flex min-h-105 gap-6 max-md:flex-col">
      <div className="w-70 shrink-0 max-md:w-full">
        {list.isPending ? (
          <div aria-busy="true" className="flex flex-col gap-2">
            <Skeleton height={56} />
            <Skeleton height={56} />
          </div>
        ) : list.isError ? (
          <p role="alert" className="text-ui-body text-danger">
            {errorText(list.error)}
          </p>
        ) : !items.length ? (
          <p className="text-ui-body text-tertiary">{t('template.empty')}</p>
        ) : (
          // M3 검토 M3: option 안에 button을 두지 않는다 → ul + button + aria-current
          <ul aria-label={t('template.list')} className="m-0 flex list-none flex-col gap-1 p-0">
            {items.map((x) => (
              <li key={x.id}>
                <button
                  type="button"
                  aria-current={x.id === selected ? 'true' : undefined}
                  onClick={() => setSelected(x.id)}
                  className={cn(
                    'flex w-full items-start gap-2 rounded-sm px-2 py-2 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus',
                    x.id === selected && 'menu-selected',
                  )}
                >
                  <span
                    aria-hidden
                    className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center text-tertiary"
                  >
                    <PageIconGlyph
                      icon={x.icon}
                      size={18}
                      fallback={<LayoutTemplate size={16} />}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-ui-body font-semibold text-primary">
                      {x.name}
                    </span>
                    <span
                      className={cn(
                        'block truncate text-ui-caption',
                        x.id === selected ? 'text-secondary' : 'text-tertiary',
                      )}
                    >
                      {t(`template.tab.${x.scope}`)}
                      {x.description ? ` · ${x.description}` : ''}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <section
        aria-label={t('template.preview')}
        className="min-w-0 flex-1 rounded-xl border border-line p-6"
      >
        {current ? <TemplatePreview tpl={current} forPage={forPage} /> : null}
      </section>
    </div>
  );
  return (
    <div className="mx-auto flex w-full max-w-280 flex-col px-6 py-10">
      <h1 className="m-0 text-ui-title-lg font-bold text-primary">{t('shell.templates')}</h1>
      <p className="mt-1 text-ui-body-sm text-secondary">
        {forPage ? t('template.forPage') : t('template.desc')}
      </p>
      {/* M3 검토 M3: 탭의 aria-controls가 가리키는 패널(TabsContent)을 둔다. 활성 탭 것만 그린다 */}
      <Tabs value={tab} onValueChange={(v) => setTab(v as TemplateTab)} className="mt-4">
        {/* M8: 360px에서 잘리지 않게 좁으면 줄바꿈 */}
        <TabsList label={t('template.scope')} className="max-sm:flex-wrap">
          {TABS.map((s) => (
            <TabsTrigger key={s} value={s}>
              {t(`template.tab.${s}`)}
            </TabsTrigger>
          ))}
        </TabsList>
        {TABS.map((s) => (
          <TabsContent key={s} value={s}>
            {s === tab && body}
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}

function TemplatePreview({ tpl, forPage }: { tpl: TemplateDto; forPage: string | null }) {
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const boot = useBootstrap().data;
  const detail = useTemplate(tpl.id);
  const [params] = useSearchParams();
  const [where, setWhere] = useState(params.get('ts') ? `ts:${params.get('ts')}` : 'private');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const fail = (e: unknown) => toast.show({ message: errorText(e), tone: 'danger' });
  const places = [
    { value: 'private', label: t('shell.private') },
    ...(boot?.teamspaces ?? [])
      .filter((x) => x.myRole && !x.archived)
      .map((x) => ({ value: `ts:${x.id}`, label: x.name })),
  ];
  const use = () => {
    setBusy(true);
    const body = forPage
      ? { pageId: forPage }
      : where === 'private'
        ? { private: true as const }
        : { teamspaceId: where.slice(3) };
    applyTemplate(qc, tpl.id, body)
      .then((r) => {
        const id = r.mode === 'filled' ? r.pageId : r.created.page.id;
        toast.show({ message: r.mode === 'filled' ? t('template.filled') : t('template.created') });
        nav(`/p/${id}`);
      })
      .catch(fail)
      .finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="m-0 text-ui-title font-semibold text-primary">{tpl.name}</h2>
          {tpl.description && (
            <p className="m-0 mt-1 text-ui-body-sm text-secondary">{tpl.description}</p>
          )}
        </div>
        {!forPage && (
          <Select
            label={t('template.where')}
            value={where}
            onChange={(e) => setWhere(e.target.value)}
            options={places}
            className="w-44"
          />
        )}
        <Button variant="primary" loading={busy} onClick={use}>
          {t('template.use')}
        </Button>
        {tpl.canManage && (
          <>
            <Button onClick={() => setEditing(true)}>{t('template.edit')}</Button>
            <Button variant="ghost" onClick={() => setDeleting(true)}>
              {t('template.delete')}
            </Button>
          </>
        )}
      </div>
      <p className="m-0 text-ui-caption text-tertiary">{t('template.variables')}</p>
      <div className="rounded-lg bg-subtle p-4">
        <h3 className="m-0 mb-3 text-doc-h1 font-bold text-primary">
          {tpl.title || t('page.untitled')}
        </h3>
        {detail.data ? (
          <ReadOnlyDoc
            pageId={tpl.id}
            content={detail.data.contentJson}
            label={t('template.previewLabel', { name: tpl.name })}
          />
        ) : (
          <Skeleton height={120} />
        )}
      </div>
      {editing && (
        <EditTemplateDialog
          tpl={tpl}
          onClose={() => setEditing(false)}
          onSave={(name, description) =>
            void updateTemplate(qc, tpl.id, { name, description: description || null })
              .then(() => {
                toast.show({ message: t('template.saved') });
                setEditing(false);
              })
              .catch(fail)
          }
        />
      )}
      {deleting && (
        <Dialog
          open
          onOpenChange={(o) => !o && setDeleting(false)}
          title={t('template.deleteTitle', { name: tpl.name })}
          description={t('template.deleteDesc')}
          closeLabel={t('common.close')}
          size="sm"
          footer={
            <>
              <Button onClick={() => setDeleting(false)}>{t('common.cancel')}</Button>
              <Button
                variant="danger"
                onClick={() =>
                  void deleteTemplate(qc, tpl.id)
                    .then(() => {
                      setDeleting(false);
                      toast.show({ message: t('template.deleted') });
                    })
                    .catch(fail)
                }
              >
                {t('template.delete')}
              </Button>
            </>
          }
        >
          {null}
        </Dialog>
      )}
    </div>
  );
}

function EditTemplateDialog({
  tpl,
  onClose,
  onSave,
}: {
  tpl: TemplateDto;
  onClose: () => void;
  onSave: (name: string, description: string) => void;
}) {
  const [name, setName] = useState(tpl.name);
  const [desc, setDesc] = useState(tpl.description ?? '');
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('template.edit')}
      closeLabel={t('common.close')}
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            disabled={!name.trim()}
            onClick={() => onSave(name.trim(), desc.trim())}
          >
            {t('template.saveEdit')}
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
      </div>
    </Dialog>
  );
}
