import { cn, IconButton, Menu, Skeleton } from '@libro/ui';
import { ChevronDown, ChevronUp, Maximize2, PanelRight, SquareStack, X } from 'lucide-react';
import { useCallback, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { usePage } from '../../api/pages';
import { t } from '../../i18n';
import { composing } from '../../lib/keys';
import { useModalFocus } from '../../lib/useModalFocus';
import { PageScreen } from '../pages/PageView';
import { closePeek, openPeek, useDbPrefs, usePeek, type OpenMode } from './store';

// DB-06 행 열기: 사이드 피크(기본, 폭 min(640px, 50%)) · 가운데 모달 · 전체 페이지. 사용자별 기억.
// 상단 "전체 페이지로 열기" "↑↓ 이전·다음 행", 아래는 행 페이지(속성 + 본문 편집기)

/** 보기에서 행을 연다 (기억한 방식으로) */
export function useOpenRow() {
  const nav = useNavigate();
  const mode = useDbPrefs((s) => s.openMode);
  return useCallback(
    (dbId: string, rowId: string, rowIds: string[]) => {
      if (mode === 'full') nav(`/p/${rowId}`);
      else openPeek({ dbId, rowId, rowIds, mode });
    },
    [mode, nav],
  );
}

export function RowPeekHost() {
  const peek = usePeek((s) => s.peek);
  useEffect(() => () => closePeek(), []);
  if (!peek) return null;
  return <RowPeek key={peek.mode} />;
}

function RowPeek() {
  const peek = usePeek((s) => s.peek)!;
  const nav = useNavigate();
  const setMode = useDbPrefs((s) => s.setOpenMode);
  const ref = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const center = peek.mode === 'center';
  const i = peek.rowIds.indexOf(peek.rowId);
  const go = (d: -1 | 1) => {
    const next = peek.rowIds[i + d];
    if (next) openPeek({ ...peek, rowId: next });
  };
  const close = useCallback(() => {
    closePeek();
    const o = opener.current;
    if (o?.isConnected) o.focus();
  }, []);
  // 가운데 모달은 포커스를 가둔다. 사이드 피크는 안으로 옮기기만 (뒤의 표를 계속 쓸 수 있다)
  useModalFocus(ref, center, close);
  useEffect(() => {
    opener.current = document.activeElement as HTMLElement | null;
    if (!center) ref.current?.focus();
  }, [center]);
  const choose = (m: OpenMode) => {
    setMode(m);
    if (m === 'full') {
      closePeek();
      nav(`/p/${peek.rowId}`);
    } else openPeek({ ...peek, mode: m });
  };
  const body = (
    <div
      ref={ref}
      role="dialog"
      aria-modal={center || undefined}
      aria-label={t('db.peekLabel')}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (composing(e)) return;
        if (
          e.key === 'Escape' &&
          !center &&
          !(e.target as HTMLElement).closest('.ProseMirror, input, textarea, [role="combobox"]')
        ) {
          e.preventDefault();
          close();
        }
      }}
      className={cn(
        'flex flex-col bg-canvas text-primary outline-none',
        center
          ? 'fixed top-1/2 left-1/2 z-50 h-[85vh] w-[min(960px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-xl shadow-modal'
          : 'fixed inset-y-0 right-0 z-30 w-full border-l border-line shadow-modal md:w-[min(640px,50%)]',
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
        <IconButton
          label={t('db.peekPrev')}
          icon={<ChevronUp size={16} aria-hidden />}
          disabled={i <= 0}
          onClick={() => go(-1)}
        />
        <IconButton
          label={t('db.peekNext')}
          icon={<ChevronDown size={16} aria-hidden />}
          disabled={i < 0 || i >= peek.rowIds.length - 1}
          onClick={() => go(1)}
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
          items={(['side', 'center', 'full'] as const).map((m) => ({
            key: m,
            label: t(`db.openMode.${m}`),
            checked: peek.mode === m,
            onSelect: () => choose(m),
          }))}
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
  if (page.isError) return <p className="p-6 text-sm text-secondary">{t('db.rowUnavailable')}</p>;
  if (!page.data)
    return (
      <div className="p-8" aria-busy="true">
        <Skeleton width="50%" height={32} />
      </div>
    );
  return <PageScreen key={page.data.id} page={page.data} embedded />;
}
