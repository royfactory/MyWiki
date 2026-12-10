import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { onSession } from './api/client';
import { queryClient } from './api/queries';
import { App } from './app/App';
import { startFirstScreen } from './lib/firstScreen';
import { clearLocalDocs } from './lib/localDocs';
import { startThemeSync } from './lib/theme';
import { startSession } from './stores/session';
import './styles.css';

startThemeSync();
// NFR-01 /p/:id로 들어왔으면 편집기 청크와 페이지 데이터를 bootstrap과 동시에 받는다
startFirstScreen(queryClient, startSession());
// 로그아웃·세션 만료: 이 사용자의 캐시를 비운다
onSession((s) => {
  if (s) return;
  queryClient.clear();
  // 04 §6.6 로그아웃하면 이 브라우저의 로컬 문서(IndexedDB)를 지운다(공용 PC 대비)
  void clearLocalDocs().catch(() => {});
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
