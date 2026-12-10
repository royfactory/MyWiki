import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { onSession } from './api/client';
import { queryClient } from './api/queries';
import { App } from './app/App';
import { clearLocalDocs } from './lib/localDocs';
import { startThemeSync } from './lib/theme';
import { startSession } from './stores/session';
import './styles.css';

startThemeSync();
startSession();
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
