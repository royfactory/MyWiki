import type { BreadcrumbItem, Match } from '@libro/shared';
import { Fragment } from 'react';
import { t } from '../../i18n';

/** SRCH 강조: 서버가 준 [start, end) 오프셋으로 글자를 나눠 그린다 (HTML을 받지 않는다) */
export function Highlighted({ text, matches }: { text: string; matches: Match[] }) {
  if (!matches.length) return <>{text}</>;
  const parts: { s: string; hit: boolean }[] = [];
  let at = 0;
  for (const [a0, b0] of [...matches].sort((x, y) => x[0] - y[0])) {
    const a = Math.max(at, Math.min(a0, text.length));
    const b = Math.max(a, Math.min(b0, text.length));
    if (a > at) parts.push({ s: text.slice(at, a), hit: false });
    if (b > a) parts.push({ s: text.slice(a, b), hit: true });
    at = b;
  }
  if (at < text.length) parts.push({ s: text.slice(at), hit: false });
  return (
    <>
      {parts.map((p, i) =>
        p.hit ? (
          <mark key={i} className="rounded-xs bg-highlight font-semibold text-primary">
            {p.s}
          </mark>
        ) : (
          <Fragment key={i}>{p.s}</Fragment>
        ),
      )}
    </>
  );
}

/** 상위 경로 글자 (볼 수 없는 상위는 …) */
export const pathText = (path: BreadcrumbItem[], teamspace?: { name: string } | null) =>
  [
    ...(teamspace ? [teamspace.name] : []),
    ...path.map((p) => (p.hidden ? '…' : p.title || t('page.untitled'))),
  ].join(' / ');
