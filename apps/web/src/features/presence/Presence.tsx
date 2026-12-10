import { Avatar, Tooltip, useToast } from '@libro/ui';
import { t } from '../../i18n';
import type { Peer } from '../pages/useCollab';

// COL-02 프레즌스: 상단 협업자 아바타 24px 겹침(-6px) 최대 5 + "+N", 누르면 그 사람 커서로. 스크린리더에는 "지금 보는 사람: …" 글자

const label = (p: Peer) => (p.otherTab ? `${p.name} (${t('presence.otherTab')})` : p.name);

export function peersText(peers: Peer[]): string {
  if (!peers.length) return '';
  if (peers.length === 1) return t('presence.one', { a: label(peers[0]!) });
  return t('presence.many', { a: label(peers[0]!), count: peers.length - 1 });
}

/** 그 사람의 커서(편집기 안 협업자 커서)로 스크롤. 커서가 없으면(보기만 하는 사람) false */
export function scrollToPeer(id: string): boolean {
  const el = document.querySelector<HTMLElement>(
    `.libro-doc .collaboration-carets__caret[data-user-id="${id}"]`,
  );
  if (!el) return false;
  // 움직임 줄이기 설정이면 바로 이동 (L2)
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
  return true;
}

export function PresenceAvatars({ peers }: { peers: Peer[] }) {
  const toast = useToast();
  if (!peers.length) return null;
  const shown = peers.slice(0, 5);
  const more = peers.length - shown.length;
  return (
    <div role="group" aria-label={peersText(peers)} className="flex shrink-0 items-center">
      {shown.map((p, i) => (
        <Tooltip key={p.otherTab ? 'self' : p.id} content={label(p)}>
          <button
            type="button"
            aria-label={t('presence.goto', { name: label(p) })}
            onClick={() => {
              // 커서가 없으면(보기만 하는 중) 그렇다고 알린다
              if (!scrollToPeer(p.id))
                toast.show({ message: t('presence.viewingOnly', { name: p.name }) });
            }}
            className="rounded-full ring-2 ring-canvas focus-visible:outline-2 focus-visible:outline-focus"
            style={{ marginLeft: i ? -6 : 0 }}
          >
            <Avatar userId={p.id} name={p.name} size={24} />
          </button>
        </Tooltip>
      ))}
      {more > 0 && (
        <span className="ml-1 text-ui-caption text-tertiary" aria-hidden>
          +{more}
        </span>
      )}
    </div>
  );
}

/** 06 §9 협업자 커서는 스크린리더에서 숨기고, 대신 이 글자를 읽힌다 */
export function PresenceText({ peers }: { peers: Peer[] }) {
  return (
    <p className="sr-only" aria-live="polite">
      {peersText(peers)}
    </p>
  );
}
