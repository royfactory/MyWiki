import { LOCALE } from '../i18n';
import { useSession } from '../stores/session';

// 날짜·시각 표시와 날짜 필터는 사용자 프로필 시간대(AUTH-04 me.timezone)로 (ADM·M5 검토 L14).
// 브라우저 시간대와 다를 수 있다(해외 법인·출장). 시간대를 모르면 브라우저 기본

/** 지금 사용자 시간대 (없거나 잘못된 값이면 undefined = 브라우저) */
export function userTimeZone(): string | undefined {
  const tz = useSession.getState().me?.timezone;
  if (!tz) return undefined;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
}

const cache = new Map<string, Intl.DateTimeFormat>();
function formatter(opts: Intl.DateTimeFormatOptions, timeZone = userTimeZone()) {
  const key = `${timeZone ?? ''}|${JSON.stringify(opts)}`;
  let f = cache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(LOCALE, { ...opts, ...(timeZone ? { timeZone } : {}) });
    cache.set(key, f);
  }
  return f;
}

type When = string | number | Date;
const asDate = (v: When) => (v instanceof Date ? v : new Date(v));

/** 2026. 12. 10. 오후 4:30 */
export const fmtDateTime = (v: When | null | undefined) =>
  v === null || v === undefined
    ? '—'
    : formatter({ dateStyle: 'medium', timeStyle: 'short' }).format(asDate(v));
/** 2026. 12. 10. */
export const fmtDate = (v: When | null | undefined) =>
  v === null || v === undefined ? '—' : formatter({ dateStyle: 'medium' }).format(asDate(v));

/** 사용자 시간대에서 그 순간의 UTC 오프셋(ms) */
function offsetMs(utcMs: number, timeZone: string | undefined): number {
  if (!timeZone) return -new Date(utcMs).getTimezoneOffset() * 60_000;
  const parts = formatter(
    {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    },
    timeZone,
  ).formatToParts(new Date(utcMs));
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/**
 * 날짜 필터: 'yyyy-mm-dd'(사용자 시간대의 그 날 0시) → ISO. plusDays=1이면 다음 날 0시(기간 끝, 미포함)
 */
export function zonedDayStartIso(day: string, plusDays = 0, timeZone = userTimeZone()): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const wall = Date.UTC(y, m - 1, d + plusDays);
  // 오프셋은 그 날 0시 기준으로 두 번 맞춘다(서머타임 경계)
  let utc = wall - offsetMs(wall, timeZone);
  utc = wall - offsetMs(utc, timeZone);
  return new Date(utc).toISOString();
}
