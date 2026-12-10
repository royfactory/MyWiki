import { CsvImportDialog } from './CsvDialogs';
import { useDbDialogs } from './actions';

/** 셸에 한 번: 사이드바 메뉴에서 연 "CSV로 데이터베이스 만들기" (open으로 닫아 포커스를 메뉴 트리거로 돌린다, M9) */
export function DbDialogs() {
  const { csvNew, open, n } = useDbDialogs();
  if (!csvNew) return null;
  return (
    <CsvImportDialog
      key={n}
      open={open}
      target={{ mode: 'new', location: csvNew }}
      onClose={() => useDbDialogs.setState({ open: false })}
    />
  );
}
