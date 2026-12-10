import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { qk } from '../api/keys';
import { t } from '../i18n';

/** 06 §11.1 웹 페이지 제목: "페이지 제목 - 세아리브로", 안 읽은 알림이 있으면 "(3) …" */
export function formatDocumentTitle(title: string | null, unread = 0): string {
  const base = title ? `${title} - ${t('app.name')}` : t('app.name');
  return unread > 0 ? `(${unread}) ${base}` : base;
}

/** 탭 제목: 안 읽은 알림 수는 캐시(qk.unread)에서 — 화면마다 넘기지 않아도 된다 */
export function useDocumentTitle(title: string | null, unreadOverride?: number, enabled = true) {
  const cached = useQuery({ queryKey: qk.unread, enabled: false, queryFn: () => 0 }).data;
  const unread = unreadOverride ?? cached;
  useEffect(() => {
    if (enabled) document.title = formatDocumentTitle(title, unread);
  }, [title, unread, enabled]);
}
