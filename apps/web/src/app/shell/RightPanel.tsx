import { IconButton } from '@libro/ui';
import { X } from 'lucide-react';
import { useCallback, useEffect, useRef } from 'react';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { useModalFocus } from '../../lib/useModalFocus';
import { t } from '../../i18n';
import { composing } from '../../lib/keys';
import { PageInfoPanel } from '../../features/pages/PageInfoPanel';
import { usePanelSlot } from '../../stores/chrome';
import { useCurrentPage } from '../../stores/tree';
import { useUi } from '../../stores/ui';

/** 06 §4.1 우측 패널 360px: 열리면 본문이 밀린다(덮지 않음). 768px 미만은 전체 화면 시트. 댓글·버전·정보가 들어올 자리 */
export function RightPanel() {
  const panel = useUi((s) => s.rightPanel);
  const setPanel = useUi((s) => s.setRightPanel);
  const ref = useRef<HTMLElement>(null);
  const pageId = useCurrentPage((s) => s.pageId);
  // 767px 이하는 전체 화면 시트 → 모달처럼(포커스 가두기·Esc·복귀). 넓으면 본문 옆 패널(포커스만 옮김)
  const sheet = !useMediaQuery('(min-width: 768px)');
  const close = useCallback(() => setPanel(null), [setPanel]);
  // 패널을 닫으면 연 곳(트리거)으로 포커스를 돌려준다 (M2 검토 H5). 포커스를 옮기는 효과보다 먼저 기억한다
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (panel) {
      const a = document.activeElement as HTMLElement | null;
      if (a && a !== document.body && !ref.current?.contains(a)) opener.current = a;
    } else if (opener.current) {
      const o = opener.current;
      opener.current = null;
      if (o.isConnected) o.focus();
    }
  }, [panel]);
  useModalFocus(ref, !!panel && sheet, close);
  useEffect(() => {
    if (panel && !sheet) ref.current?.focus();
  }, [panel, sheet]);
  if (!panel) return null;
  return (
    <aside
      ref={ref}
      tabIndex={-1}
      aria-labelledby="right-panel-title"
      role={sheet ? 'dialog' : undefined}
      aria-modal={sheet ? true : undefined}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !composing(e)) setPanel(null);
      }}
      className="fixed inset-0 z-30 flex flex-col bg-canvas outline-none md:static md:z-auto md:w-[360px] md:shrink-0 md:border-l md:border-line"
    >
      <div className="flex h-11 shrink-0 items-center justify-between bg-subtle px-4">
        <h2 id="right-panel-title" className="text-ui-body font-semibold text-primary">
          {panel === 'comments'
            ? t('comment.panel')
            : panel === 'versions'
              ? t('version.title')
              : pageId
                ? t('page.info')
                : t('shell.rightPanel')}
        </h2>
        <IconButton
          label={t('shell.closeRightPanel')}
          icon={<X size={18} strokeWidth={1.75} />}
          onClick={() => setPanel(null)}
        />
      </div>
      {panel === 'comments' || panel === 'versions' ? (
        <div
          ref={(el) => usePanelSlot.setState({ el })}
          className="min-h-0 flex-1 overflow-y-auto"
        />
      ) : pageId ? (
        <PageInfoPanel pageId={pageId} />
      ) : (
        <div className="p-4 text-ui-body text-tertiary">{t('shell.rightPanelEmpty')}</div>
      )}
    </aside>
  );
}
