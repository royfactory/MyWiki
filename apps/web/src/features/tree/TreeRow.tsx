import { cn } from '@libro/ui';
import { ChevronRight, EyeOff, Lock } from 'lucide-react';
import type { DragEvent, ReactNode } from 'react';
import { useTreeDnd, type DropPos } from './dnd';

export interface TreeRowProps {
  level: number;
  label: string;
  icon: ReactNode;
  /** 펼칠 수 있는가 (자식이 있거나 있을 수 있음). false면 화살표 자리만 비운다(06 §5.2) */
  expandable: boolean;
  expanded: boolean;
  onToggle: () => void;
  onActivate: () => void;
  /** 현재 페이지 (06 §5.2 bg.sidebar-active + 흰 막대 3px) */
  current?: boolean;
  locked?: boolean;
  /** PERM-03 자물쇠의 뜻(스크린리더용, 제목 뒤 "(제한된 페이지)"). 행의 이름(aria-label)에도 같이 넣는다 */
  lockLabel?: string;
  /** 숨긴 팀스페이스를 "숨긴 것 보기"로 다시 보일 때 (M3 검토 M5) */
  hiddenMark?: string;
  /** 호버 시 오른쪽 `…` `+` (20px IconButton) */
  actions?: ReactNode;
  /** 이 행을 끌 수 있는가 (페이지만) */
  dragId?: string;
  dropKey: string;
  /** 위·아래에 놓을 수 있는가 (팀스페이스 루트는 안쪽만) */
  allowSiblings: boolean;
  onDragStart?: (e: DragEvent) => void;
  onDragOver?: (e: DragEvent<HTMLDivElement>) => void;
  onDrop?: (e: DragEvent<HTMLDivElement>) => void;
  expandLabel: string;
  collapseLabel: string;
}

/** PERM-03 페이지 행의 자물쇠 뜻: 상속 끊김 → 제한된 페이지, 잠금(PAGE-09) → 잠긴 페이지 */
export function pageLockLabels(
  item: { inherit: boolean; locked: boolean },
  t: (k: 'share.restricted' | 'page.lockedPage') => string,
): string | undefined {
  const parts = [!item.inherit && t('share.restricted'), item.locked && t('page.lockedPage')];
  const s = parts.filter(Boolean).join(', ');
  return s || undefined;
}

/** 트리 항목 이름: 제목 + 스크린리더용 표시("(제한된 페이지)") */
export const treeItemName = (title: string, mark?: string) => (mark ? `${title} (${mark})` : title);

/** 06 §5.2 트리 행: 30px, 왼쪽 패딩 8 + 16×깊이, 아이콘 18px, 제목 한 줄 말줄임 */
export function TreeRow(p: TreeRowProps) {
  const target = useTreeDnd((s) => (s.target?.key === p.dropKey ? s.target.pos : null));
  return (
    <div
      className={cn(
        'tree-row group/row relative flex h-[30px] items-center gap-1 rounded-sm pr-1 text-ui-body font-medium text-on-sidebar select-none hover:bg-sidebar-hover',
        p.current &&
          'bg-sidebar-active font-semibold text-on-brand before:absolute before:inset-y-1 before:left-0 before:w-[3px] before:rounded-full before:bg-on-brand-fill hover:bg-sidebar-active',
        target === 'inside' && 'bg-drop-inside ring-1 ring-focus ring-inset',
        target === 'denied' && 'cursor-no-drop opacity-60 ring-1 ring-action-danger ring-inset',
      )}
      style={{ paddingLeft: 8 + 16 * (p.level - 1) }}
      draggable={!!p.dragId}
      onDragStart={p.onDragStart}
      onDragOver={p.onDragOver}
      onDrop={p.onDrop}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('button,[role=menu]')) return;
        p.onActivate();
      }}
    >
      {(target === 'before' || target === 'after') && <DropLine pos={target} />}
      <button
        type="button"
        tabIndex={-1}
        aria-label={p.expanded ? p.collapseLabel : p.expandLabel}
        aria-hidden={!p.expandable}
        disabled={!p.expandable}
        onClick={p.onToggle}
        className={cn(
          'inline-flex size-4 shrink-0 items-center justify-center rounded-xs hover:bg-sidebar-hover',
          p.current ? 'text-on-brand' : 'text-on-sidebar-muted hover:text-on-sidebar',
          !p.expandable && 'invisible',
        )}
      >
        <ChevronRight
          aria-hidden
          size={14}
          className={cn(
            'transition-transform duration-[var(--motion-fast)]',
            p.expanded && 'rotate-90',
          )}
        />
      </button>
      <span aria-hidden className="inline-flex size-[18px] shrink-0 items-center justify-center">
        {p.icon}
      </span>
      <span className="min-w-0 flex-1 truncate">
        {p.label}
        {p.hiddenMark && <span className="sr-only"> ({p.hiddenMark})</span>}
        {p.locked && p.lockLabel && <span className="sr-only"> ({p.lockLabel})</span>}
      </span>
      {p.hiddenMark && (
        <EyeOff
          aria-hidden
          size={12}
          className={cn('shrink-0', p.current ? 'text-on-brand' : 'text-on-sidebar-muted')}
        />
      )}
      {p.locked && (
        <Lock
          aria-hidden
          size={12}
          className={cn('shrink-0', p.current ? 'text-on-brand' : 'text-on-sidebar-muted')}
        />
      )}
      {p.actions && (
        <span className="flex shrink-0 items-center gap-0.5 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 [[role=treeitem]:focus-visible>&]:opacity-100 has-[[aria-expanded=true]]:opacity-100">
          {p.actions}
        </span>
      )}
    </div>
  );
}

function DropLine({ pos }: { pos: Exclude<DropPos, 'inside'> }) {
  return (
    <span
      aria-hidden
      className={cn(
        'pointer-events-none absolute right-1 left-2 h-0.5 rounded-full bg-drop-indicator',
        pos === 'before' ? '-top-px' : '-bottom-px',
      )}
    />
  );
}
