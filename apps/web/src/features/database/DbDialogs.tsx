import { CsvImportDialog } from './CsvDialogs';
import { useDbDialogs } from './actions';

/** 셸에 한 번: 사이드바 메뉴에서 연 "CSV로 데이터베이스 만들기" */
export function DbDialogs() {
  const to = useDbDialogs((s) => s.csvNew);
  if (!to) return null;
  return (
    <CsvImportDialog
      target={{ mode: 'new', location: to }}
      onClose={() => useDbDialogs.setState({ csvNew: null })}
    />
  );
}
