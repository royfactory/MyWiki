import { IconButton, Tooltip } from '@libro/ui';
import { ChevronsRight, Menu as MenuIcon, PanelRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { t } from '../../i18n';
import { shortcutLabel } from '../../lib/keys';
import { useTopBarSlot } from '../../stores/chrome';
import { useUi } from '../../stores/ui';

export interface TopBarProps {
  wide: boolean;
  sidebarHidden: boolean;
  /** 이동 경로 자리 (06 §4.1). 화면이 정한다 */
  title?: ReactNode;
  /** 본문을 스크롤했으면 아래 선 (06 §4.1) */
  scrolled?: boolean;
}

/** 06 §4.1 상단 바 44px: 이동 경로 · 저장 상태 · 아바타 · 공유 · 💬 · ⏱ · … (기반 단계는 자리와 우측 패널 버튼) */
export function TopBar({ wide, sidebarHidden, title, scrolled }: TopBarProps) {
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  const panel = useUi((s) => s.rightPanel);
  const setPanel = useUi((s) => s.setRightPanel);
  return (
    <header
      aria-label={t('shell.topBar')}
      className={`flex h-11 shrink-0 items-center gap-1 border-b bg-canvas px-3 ${scrolled ? 'border-line' : 'border-transparent'}`}
    >
      {sidebarHidden && (
        <Tooltip content={t('shell.expandSidebar')} shortcut={shortcutLabel('Ctrl+\\')}>
          <IconButton
            label={t('shell.expandSidebar')}
            icon={
              wide ? (
                <ChevronsRight size={18} strokeWidth={1.75} />
              ) : (
                <MenuIcon size={18} strokeWidth={1.75} />
              )
            }
            onClick={() => toggleSidebar(wide)}
          />
        </Tooltip>
      )}
      <div
        ref={(el) => useTopBarSlot.setState({ el })}
        className="flex min-w-0 flex-1 items-center gap-2 px-1 text-ui-body text-secondary"
      >
        {title}
      </div>
      <Tooltip content={panel ? t('shell.closeRightPanel') : t('shell.openRightPanel')}>
        <IconButton
          label={panel ? t('shell.closeRightPanel') : t('shell.openRightPanel')}
          pressed={panel !== null}
          icon={<PanelRight size={18} strokeWidth={1.75} />}
          onClick={() => setPanel(panel ? null : 'info')}
        />
      </Tooltip>
    </header>
  );
}
