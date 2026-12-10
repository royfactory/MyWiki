import { LOCALE } from '../../i18n';

/** 버전 시각 (목록·배너 공용, 편집기 번들을 끌어오지 않게 따로) */
export const versionTime = (iso: string) =>
  new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  );
