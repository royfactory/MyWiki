import en from './en.json';
import ko from './ko.json';

// UX-02 문구는 키로만(07 §3 `<기능>.<요소>`). 한국어 기본, 영어는 같은 키를 모두 갖는다(i18n.test.ts)
export type MessageKey = keyof typeof ko;
export type Language = 'ko' | 'en';

const DICTS: Record<Language, Record<string, string>> = { ko, en };
const LOCALES: Record<Language, string> = { ko: 'ko-KR', en: 'en-US' };
export const LANGUAGE_KEY = 'libro.lang';

export function readLanguage(): Language {
  try {
    const v = globalThis.localStorage?.getItem(LANGUAGE_KEY);
    if (v === 'ko' || v === 'en') return v;
  } catch {
    // 저장소를 못 쓰면 기본값
  }
  return 'ko';
}

/** 앱을 불러올 때 정한다. 바꾸면 다시 불러온다(모듈 상수·Intl 포맷이 새 언어를 쓰게) */
export const LANGUAGE: Language = readLanguage();
export const LOCALE = LOCALES[LANGUAGE];
const messages = DICTS[LANGUAGE];

export function setLanguage(lang: Language) {
  try {
    localStorage.setItem(LANGUAGE_KEY, lang);
  } catch {
    // 이번 세션만
  }
}

const numberFormat = new Intl.NumberFormat(LOCALE);

const pluralRules = new Intl.PluralRules(LOCALE);

/** 영어 복수형: count가 있으면 `키_one` 등 범주별 문구를 먼저 찾는다(한국어는 기본 문구 하나) */
function pick(key: string, vars?: Record<string, string | number>): string {
  if (vars && typeof vars.count === 'number') {
    const form = messages[`${key}_${pluralRules.select(vars.count)}`];
    if (form !== undefined) return form;
  }
  return messages[key] ?? (ko as Record<string, string>)[key] ?? key;
}

export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const s = pick(key, vars);
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = vars[k];
    if (v === undefined) return `{${k}}`;
    return typeof v === 'number' ? numberFormat.format(v) : v;
  });
}

/** 서버 오류 코드 → 사용자 문구. 서버 원문(message)은 보여주지 않는다 */
export function errorText(err: unknown): string {
  const e = err as { code?: string; details?: Record<string, unknown> } | null;
  const code = e?.code;
  const key = `error.${code}`;
  const retryAfter = e?.details?.retryAfter;
  if ((code === 'RATE_LIMITED' || code === 'JOB_LIMIT') && typeof retryAfter === 'number')
    return t('error.retryAfter', { sec: Math.ceil(retryAfter) });
  if (code && key in messages) {
    const count = e?.details?.count;
    return t(key as MessageKey, typeof count === 'number' ? { count } : undefined);
  }
  return code && code !== 'INTERNAL' ? t('common.errorWithCode', { code }) : t('common.error');
}

if (typeof document !== 'undefined') document.documentElement.lang = LANGUAGE;
