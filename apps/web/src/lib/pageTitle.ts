import type { PageSummary } from '@libro/shared';
import { t } from '../i18n';

/** DB-06 DB 행은 "DB 이름 › 행 제목"으로 보인다 (서버 PageSummary.database). 그 밖은 제목(없으면 "제목 없음") */
export function dbPrefix(page: Pick<PageSummary, 'database'>): string {
  return page.database ? `${page.database.title || t('db.untitledDb')} › ` : '';
}
export function pageTitleText(page: Pick<PageSummary, 'title' | 'database'>): string {
  return `${dbPrefix(page)}${page.title || t('page.untitled')}`;
}
