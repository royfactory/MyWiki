import type {
  DatabaseDto,
  DbViewDto,
  FilterCondition,
  ViewConfig,
  ViewFilter,
} from '@libro/shared';
import { IconButton, Menu, Skeleton, useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Database, MoreHorizontal } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../../api/client';
import {
  exportCsv,
  flattenRows,
  rememberDatabase,
  useDatabase,
  useRows,
} from '../../api/databases';
import { qk } from '../../api/keys';
import { errorText, t } from '../../i18n';
import { useJobs } from '../../lib/jobs';
import { subscribePages } from '../../realtime/useRealtimeConnection';
import { BoardView } from './BoardView';
import { CsvImportDialog } from './CsvDialogs';
import { useOpenRow } from './RowPeek';
import { NewRowButton } from './RowTemplates';
import { useViewOverrides, wireCellFocus } from './store';
import { TableView } from './TableView';
import { useDbActions } from './useDbActions';
import { FilterChips, ViewTabs, ViewToolbarControls } from './ViewToolbar';
import { PageIconGlyph } from '../pages/PageIconGlyph';

// DB-01·03~05 데이터베이스 보기 (06 §5.6). 전체 페이지 DB(PageScreen 본문 자리)와 인라인 DB 블록(노드 뷰)이 같이 쓴다.
// 서버 데이터는 TanStack Query, 실시간 db.* 이벤트는 realtime/handlers → api/databases 캐시 도우미

export interface DatabaseViewProps {
  databaseId: string;
  /** 인라인 DB 블록 */
  inline?: boolean;
  viewId?: string | null;
  onViewChange?: (viewId: string) => void;
}

export function DatabaseView({ databaseId, inline, viewId, onViewChange }: DatabaseViewProps) {
  const q = useDatabase(databaseId);
  useEffect(() => subscribePages([databaseId]), [databaseId]);
  useEffect(() => {
    if (q.data && !q.data.isInline) rememberDatabase(databaseId);
  }, [q.data, databaseId]);
  useEffect(() => {
    wireCellFocus();
  }, []);
  if (q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 403))
    return (
      <div className="flex h-9 items-center gap-1.5 rounded-sm border border-line px-3 text-ui-body text-tertiary">
        <Database size={14} aria-hidden />
        {t('db.unavailable')}
      </div>
    );
  if (q.isError) return <p className="text-ui-body text-danger">{errorText(q.error)}</p>;
  if (!q.data)
    return (
      <div aria-busy="true" className="flex flex-col gap-2 py-2">
        <span className="sr-only" role="status">
          {t('app.loading')}
        </span>
        <Skeleton width="30%" height={24} />
        <Skeleton width="100%" height={36} />
        <Skeleton width="100%" height={36} />
      </div>
    );
  if (!q.data.views.length) return <p className="text-ui-body text-tertiary">{t('db.noViews')}</p>;
  return (
    <DatabaseBody
      db={q.data}
      inline={!!inline}
      initialViewId={viewId ?? null}
      {...(onViewChange ? { onViewChange } : {})}
    />
  );
}

const isGroup = (c: ViewFilter['conditions'][number]) => 'conditions' in c;

/** 제목 검색을 필터에 더한다 (1단계 그룹까지만 — 더 깊어지면 검색을 쓰지 않는다) */
export function withSearch(
  base: ViewFilter | null | undefined,
  titleId: string,
  q: string,
): ViewFilter | null | undefined {
  if (!q) return base;
  const cond: FilterCondition = {
    propertyId: titleId,
    operator: 'contains',
    value: q.slice(0, 500),
  };
  if (!base || !base.conditions.length) return { op: 'and', conditions: [cond] };
  if (base.op === 'and') return { op: 'and', conditions: [...base.conditions, cond] };
  if (!base.conditions.some(isGroup))
    return {
      op: 'and',
      conditions: [{ op: 'or', conditions: base.conditions as FilterCondition[] }, cond],
    };
  return base;
}

function DatabaseBody({
  db,
  inline,
  initialViewId,
  onViewChange,
}: {
  db: DatabaseDto;
  inline: boolean;
  initialViewId: string | null;
  onViewChange?: (viewId: string) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const actions = useDbActions(db);
  const openRow = useOpenRow();
  const [viewId, setViewId] = useState(initialViewId);
  const view: DbViewDto = db.views.find((v) => v.id === viewId) ?? db.views[0]!;
  const temp = useViewOverrides((s) => s.byView[view.id]);
  const resetTemp = useViewOverrides((s) => s.reset);
  const [search, setSearch] = useState('');
  const [searchQ, setSearchQ] = useState('');
  useEffect(() => {
    const h = setTimeout(() => setSearchQ(search.trim()), 250);
    return () => clearTimeout(h);
  }, [search]);
  const [csv, setCsv] = useState({ open: false, n: 0 });
  const titleId = db.properties.find((p) => p.type === 'title')?.id ?? '';
  const overrides: ViewConfig | undefined = useMemo(() => {
    if (!temp && !searchQ) return undefined;
    const base = { ...view.config, ...(temp ?? {}) };
    const filter = withSearch(base.filter, titleId, searchQ);
    return { ...(temp ?? {}), ...(searchQ ? { filter: filter ?? null } : {}) };
  }, [temp, searchQ, view.config, titleId]);
  const cfg: ViewConfig = useMemo(() => ({ ...view.config, ...(temp ?? {}) }), [view.config, temp]);
  const onConfig = (patch: Partial<ViewConfig>) => void actions.setViewConfig(view, patch);
  const select = (id: string) => {
    setViewId(id);
    onViewChange?.(id);
  };

  // DB-02 타입 변환이 끝나면 알린다 (job.completed, 본인)
  const jobs = useJobs((s) => s.jobs);
  const told = useRef(new Set<string>());
  useEffect(() => {
    for (const j of Object.values(jobs)) {
      if (j.kind !== 'db.convert_property' || !j.done || told.current.has(j.jobId)) continue;
      told.current.add(j.jobId);
      toast.show(
        typeof j.result?.error === 'string'
          ? { message: t('db.convertFailed'), tone: 'danger' }
          : { message: t('db.convertDoneShort') },
      );
      void qc.invalidateQueries({ queryKey: qk.database(db.id) });
      void qc.invalidateQueries({ queryKey: qk.dbRowsOf(db.id) });
    }
  }, [jobs, toast, qc, db.id]);

  const table = useRows(db.id, view, {
    ...(overrides ? { overrides } : {}),
    enabled: view.type === 'table',
  });
  const flat = useMemo(() => flattenRows(table.data), [table.data]);
  const rowIds = useMemo(() => flat.rows.map((r) => r.id), [flat.rows]);
  const temporary = !!temp && Object.keys(temp).length > 0;

  return (
    <section
      aria-label={db.title || t('db.untitledDb')}
      className="flex min-w-0 flex-col"
      data-database={db.id}
    >
      {inline && (
        <Link
          to={`/p/${db.id}`}
          className="mb-1 inline-flex items-center gap-1.5 self-start rounded-sm px-1 text-ui-title font-semibold text-primary hover:bg-muted focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
        >
          <PageIconGlyph
            icon={db.icon}
            size={18}
            fallback={<Database size={16} aria-hidden className="text-secondary" />}
          />
          {db.title || t('db.untitledDb')}
        </Link>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line">
        <ViewTabs db={db} current={view} onSelect={select} />
        <div className="flex items-center gap-1 pb-1">
          <ViewToolbarControls
            db={db}
            view={view}
            cfg={cfg}
            temporary={temporary}
            onConfig={onConfig}
            onReset={() => resetTemp(view.id)}
            search={search}
            onSearch={setSearch}
          />
          <Menu
            label={t('db.moreMenu')}
            align="end"
            trigger={
              <IconButton
                size={28}
                label={t('db.moreMenu')}
                icon={<MoreHorizontal size={15} aria-hidden />}
              />
            }
            items={[
              ...(db.canEdit
                ? [
                    {
                      key: 'import',
                      label: t('db.csvImportAppendShort'),
                      onSelect: () => setCsv((c) => ({ open: true, n: c.n + 1 })),
                    },
                  ]
                : []),
              {
                key: 'export',
                label: t('db.csvExport'),
                onSelect: () =>
                  void exportCsv(db.id, view.id, db.title || t('db.untitledDb')).catch(
                    (e: unknown) => toast.show({ message: errorText(e), tone: 'danger' }),
                  ),
              },
            ]}
          />
          {db.canEdit && (
            <NewRowButton
              db={db}
              variant="primary"
              onCreate={async (templateId) => {
                const r = await actions.addRow({
                  viewId: view.id,
                  ...(templateId !== undefined ? { templateId } : {}),
                });
                if (r) openRow(db.id, r.id, [...rowIds, r.id]);
              }}
            />
          )}
        </div>
      </div>
      <FilterChips db={db} cfg={cfg} onConfig={onConfig} />
      {temporary && !db.canEdit && (
        <p className="py-1 text-ui-caption text-tertiary">{t('db.temporaryHint')}</p>
      )}
      {view.type === 'table' ? (
        <TableView
          db={db}
          view={view}
          cfg={cfg}
          rows={flat.rows}
          users={flat.users}
          total={flat.total}
          groups={flat.groups}
          calcs={flat.calcs}
          hasMore={!!table.hasNextPage || table.isPending}
          loadingMore={table.isFetchingNextPage || table.isPending}
          loadMore={() => void (table.hasNextPage && table.fetchNextPage())}
          onConfig={onConfig}
          onOpenRow={(rowId) => openRow(db.id, rowId, rowIds)}
          inline={inline}
        />
      ) : (
        <div className="pt-2">
          <BoardView
            db={db}
            view={view}
            cfg={cfg}
            overrides={overrides}
            onConfig={onConfig}
            onOpenRow={(rowId, ids) => openRow(db.id, rowId, ids)}
            inline={inline}
          />
        </div>
      )}
      {csv.n > 0 && (
        <CsvImportDialog
          key={csv.n}
          open={csv.open}
          target={{ mode: 'append', db }}
          onClose={() => setCsv((c) => ({ ...c, open: false }))}
        />
      )}
    </section>
  );
}
