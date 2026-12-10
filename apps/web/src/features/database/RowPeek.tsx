import { cn, IconButton, Menu, Skeleton } from '@libro/ui';
import { ChevronDown, ChevronUp, Maximize2, PanelRight, SquareStack, X } from 'lucide-react';
import { useCallback, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { usePage } from '../../api/pages';
import { t } from '../../i18n';
import { composing } from '../../lib/keys';
import { ignoreEscape, useModalFocus } from '../../lib/useModalFocus';
import { PageScreen } from '../pages/PageView';
import { closePeek, openPeek, useDbPrefs, usePeek, type OpenMode } from './store';

// DB-06 행 열기: 옆 패널(기본, 폭 min(640px, 50%)) · 가운데 창 · 전체 페이지. 사용자별 기억(서버 설정).
// 상단 "전체 페이지로 열기" "↑↓ 이전·다음 행", 아래는 행 페이지(속성 + 본문 편집기)

/** 보기에서 행을 연다 (기억한 방식으로) */
export function useOpenRow() {
  const nav = useNavigate();
  const mode = useDbPrefs((s) => s.openMode);
  return useCallback(
    (dbId: string, rowId: string, rowIds: string[]) => {
      if (mode === 'full') nav(`/p/${rowId}`);
      else
        openPeek({
          dbId,
          rowId,
          rowIds,
          mode,
          opener: document.activeElement as HTMLElement | null,
        });
    },
    [mode, nav],
  );
}

export function RowPeekHost() {
  const peek = usePeek((s) => s.peek);
  useEffect(() => () => closePeek(), []);
  if (!peek) return null;
  // 방식을 바꾸면 틀(옆 패널·가운데 창)이 바뀐다. 연 요소는 openPeek 때 store에 있어 다시 그려도 잃지 않는다 (H5)
  return <RowPeek key={peek.mode} />;
}

/** H5 닫으면 연 요소로 (없어졌으면 같은 행의 셀·카드로) */
function returnFocus(opener: HTMLElement | null, rowId: string | null) {
  requestAnimationFrame(() => {
    if (opener?.isConnected) return opener.focus();
    const alt =
      (rowId &&
        document.querySelector<HTMLElement>(
          `[data-cell^="${rowId}:"], [data-card-id="${rowId}"]`,
        )) ||
      document.querySelector<HTMLElement>('main h1, h1');
    alt?.focus();
  });
}

function RowPeek() {
  const peek = usePeek((s) => s.peek)!;
  const nav = useNavigate();
  const setMode = useDbPrefs((s) => s.setOpenMode);
  const title = usePage(peek.rowId).data?.title;
  const ref = useRef<HTMLDivElement>(null);
  const center = peek.mode === 'center';
  const i = peek.rowIds.indexOf(peek.rowId);
  const hasPrev = i > 0;
  const hasNext = i >= 0 && i < peek.rowIds.length - 1;
  const go = (d: -1 | 1) => {
    const next = peek.rowIds[i + d];
    if (next) openPeek({ ...peek, rowId: next });
  };
  const close = useCallback(() => {
    const p = usePeek.getState().peek;
    closePeek();
    returnFocus(p?.opener ?? null, p?.rowId ?? null);
  }, []);
  // 가운데 창은 포커스를 가둔다. 옆 패널은 안으로 옮기기만 (뒤의 표를 계속 쓸 수 있다)
  useModalFocus(ref, center, close);
  useEffect(() => {
    if (!center) ref.current?.focus();
  }, [center]);
  const choose = (m: OpenMode) => {
    setMode(m);
    if (m === 'full') {
      closePeek();
      nav(`/p/${peek.rowId}`);
    } else openPeek({ ...peek, mode: m });
  };
  const nameOf = title === undefined ? '' : title || t('page.untitled');
  const body = (
    <div
      ref={ref}
      role="dialog"
      aria-modal={center || undefined}
      aria-label={nameOf ? t('db.peekLabelNamed', { title: nameOf }) : t('db.peekLabel')}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (composing(e) || center) return; // 가운데 창은 useModalFocus가 Esc를 맡는다
        if (e.key === 'Escape' && !ignoreEscape(e)) {
          e.preventDefault();
          close();
        }
      }}
      className={cn(
        'flex flex-col bg-canvas text-primary outline-none',
        center
          ? 'fixed top-1/2 left-1/2 z-50 h-[85vh] w-peek-dialog -translate-x-1/2 -translate-y-1/2 rounded-xl shadow-modal'
          : 'fixed inset-y-0 right-0 z-30 w-full border-l border-line shadow-modal md:w-peek',
      )}
    >
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-line px-2">
        <IconButton label={t('common.close')} icon={<X size={16} aria-hidden />} onClick={close} />
        <IconButton
          label={t('db.peekFull')}
          icon={<Maximize2 size={15} aria-hidden />}
          onClick={() => {
            closePeek();
            nav(`/p/${peek.rowId}`);
          }}
        />
        {/* 끝 행에서 사라지지(disabled) 않고 aria-disabled — 포커스가 그 자리에 남는다 */}
        <IconButton
          label={t('db.peekPrev')}
          icon={<ChevronUp size={16} aria-hidden />}
          aria-disabled={!hasPrev || undefined}
          className={hasPrev ? undefined : 'opacity-50'}
          onClick={() => hasPrev && go(-1)}
        />
        <IconButton
          label={t('db.peekNext')}
          icon={<ChevronDown size={16} aria-hidden />}
          aria-disabled={!hasNext || undefined}
          className={hasNext ? undefined : 'opacity-50'}
          onClick={() => hasNext && go(1)}
        />
        <span className="flex-1" />
        <Menu
          label={t('db.openMode')}
          align="end"
          trigger={
            <IconButton
              label={t('db.openMode')}
              icon={
                center ? (
                  <SquareStack size={15} aria-hidden />
                ) : (
                  <PanelRight size={15} aria-hidden />
                )
              }
            />
          }
          items={[
            {
              radio: t('db.openMode'),
              value: peek.mode,
              onValueChange: (m) => choose(m as OpenMode),
              options: (['side', 'center', 'full'] as const).map((m) => ({
                value: m,
                label: t(`db.openMode.${m}`),
              })),
            },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <PeekPage key={peek.rowId} rowId={peek.rowId} />
      </div>
    </div>
  );
  return center ? (
    <>
      <div aria-hidden className="fixed inset-0 z-40 bg-overlay" onClick={close} />
      {body}
    </>
  ) : (
    body
  );
}

function PeekPage({ rowId }: { rowId: string }) {
  const page = usePage(rowId);
  if (page.isError)
    return (
      <p role="alert" className="p-6 text-ui-body text-secondary">
        {t('db.rowUnavailable')}
      </p>
    );
  if (!page.data)
    return (
      <div className="p-8" aria-busy="true">
        <p role="status" className="sr-only">
          {t('db.rowLoading')}
        </p>
        <Skeleton width="50%" height={32} />
      </div>
    );
  return <PageScreen key={page.data.id} page={page.data} embedded />;
}
