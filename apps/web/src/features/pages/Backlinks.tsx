import { ChevronRight, Link2 } from 'lucide-react';
import { Fragment, useState } from 'react';
import { Link } from 'react-router';
import { useBacklinks } from '../../api/mentions';
import { t } from '../../i18n';
import { PageIconGlyph } from './PageIconGlyph';

/** LINK-04 백링크: 페이지 아래 "이 페이지를 언급한 곳 N" — 구절·경로·개수 (볼 수 없는 곳은 서버가 뺀다) */
export function Backlinks({ pageId }: { pageId: string }) {
  const q = useBacklinks(pageId);
  const [open, setOpen] = useState(false);
  const total = q.data?.total ?? 0;
  if (!total) return null;
  return (
    <section aria-labelledby="backlinks-title" className="mt-12 border-t border-line pt-4">
      <h2 id="backlinks-title" className="m-0">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="inline-flex items-center gap-1.5 rounded-sm px-1 py-0.5 text-ui-body font-semibold text-secondary hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
        >
          <ChevronRight aria-hidden size={14} className={open ? 'rotate-90' : ''} />
          <Link2 aria-hidden size={14} />
          {t('backlinks.title', { count: total })}
        </button>
      </h2>
      {open && (
        <ul className="mt-2 flex list-none flex-col gap-3 p-0">
          {q.data!.items.map((b) => (
            <li key={b.page.id} className="rounded-lg border border-line p-3">
              <Link
                to={`/p/${b.page.id}`}
                className="text-ui-body font-semibold text-page-link underline decoration-[var(--text-page-link-underline)] underline-offset-2 focus-visible:outline-2 focus-visible:outline-focus"
              >
                <PageIconGlyph icon={b.page.icon} size={16} className="mr-1 align-[-2px]" />
                {b.page.title || t('page.untitled')}
              </Link>
              {b.path.length > 0 && (
                <p className="mt-0.5 truncate text-ui-caption text-tertiary">
                  {b.path.map((p, i) => (
                    <Fragment key={i}>
                      {i > 0 && ' / '}
                      {p.hidden ? (
                        // L6 가려진 상위 페이지: 눈에는 …, 스크린리더에는 이유
                        <>
                          <span aria-hidden>…</span>
                          <span className="sr-only">{t('backlinks.hiddenPath')}</span>
                        </>
                      ) : (
                        p.title || t('page.untitled')
                      )}
                    </Fragment>
                  ))}
                </p>
              )}
              <ul className="mt-1 flex list-none flex-col gap-1 p-0">
                {b.snippets.map((sn) => (
                  <li key={sn.blockId}>
                    <Link
                      to={`/p/${b.page.id}#b-${sn.blockId}`}
                      className="block truncate rounded-xs px-1 text-ui-body-sm text-secondary hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
                    >
                      {sn.text}
                    </Link>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
