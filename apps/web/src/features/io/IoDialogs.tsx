import { ExportDialog } from './ExportDialog';
import { ImportDialog } from './ImportDialog';
import { useIoDialogs } from './common';

/** 앱 셸에 하나: 어디서 열어도(사이드바·페이지 메뉴·빈 페이지) 같은 대화상자 */
export function IoDialogs() {
  const dialog = useIoDialogs((s) => s.dialog);
  const close = useIoDialogs((s) => s.close);
  if (!dialog) return null;
  if (dialog.kind === 'import') return <ImportDialog entry={dialog.entry} onClose={close} />;
  return <ExportDialog pageId={dialog.pageId} title={dialog.title} onClose={close} />;
}
