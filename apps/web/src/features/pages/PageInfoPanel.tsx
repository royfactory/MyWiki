import { usePage } from '../../api/pages';
import { VerificationBadge } from '../verification/Verification';
import { avatarSrc } from '../../lib/basePath';
import { Avatar } from '@libro/ui';
import { usePageInfo } from '../../api/pages';
import { errorText, LOCALE, t } from '../../i18n';
import { fmtDateTime } from '../../lib/format';
import { PageActivity } from './PageActivity';

const dt = (iso: string) => fmtDateTime(iso);
const num = (n: number) => new Intl.NumberFormat(LOCALE).format(n);

/** PAGE-06 페이지 정보: 만든 사람·때, 마지막 편집, 글자 수(공백 포함/제외), 블록 수 */
export function PageInfoPanel({ pageId }: { pageId: string }) {
  const q = usePageInfo(pageId);
  const verification = usePage(pageId).data?.verification ?? null;
  if (q.isPending) return <p className="p-4 text-ui-body text-tertiary">{t('app.loading')}</p>;
  if (q.isError) return <p className="p-4 text-ui-body text-danger">{errorText(q.error)}</p>;
  const i = q.data;
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex gap-3 py-2">
      <dt className="w-24 shrink-0 text-ui-caption text-secondary">{label}</dt>
      <dd className="m-0 min-w-0 flex-1 text-ui-body text-primary">{value}</dd>
    </div>
  );
  const who = (u: { id: string; name: string; avatarUrl: string | null } | null, at: string) => (
    <span className="inline-flex items-center gap-1.5">
      {u && <Avatar userId={u.id} name={u.name} src={avatarSrc(u.avatarUrl)} size={20} />}
      <span>{u?.name ?? t('page.unknownUser')}</span>
      <span className="text-ui-caption text-tertiary">{dt(at)}</span>
    </span>
  );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <dl className="m-0 divide-y divide-line px-4">
        {row(t('info.createdBy'), who(i.createdBy, i.createdAt))}
        {row(t('info.updatedBy'), who(i.updatedBy, i.updatedAt))}
        {row(
          t('info.chars'),
          t('info.charsValue', { n: num(i.charCount), m: num(i.charCountWithSpaces) }),
        )}
        {row(t('info.blocks'), num(i.blockCount))}
        {/* QA B8 · VRF-01 검증 상태 */}
        {row(
          t('verify.row'),
          verification ? (
            <span className="flex flex-col items-start gap-1">
              <VerificationBadge v={verification} />
              {verification.verifiedBy && (
                <span className="text-ui-caption text-tertiary">
                  {t('verify.by', {
                    name: verification.verifiedBy.name,
                    date: dt(verification.verifiedAt),
                  })}
                </span>
              )}
            </span>
          ) : (
            <span className="text-tertiary">{t('verify.count.unverified')}</span>
          ),
        )}
      </dl>
      {/* VRF-01 활동 기록 (검증·해제·잠금·이동·권한·복원·휴지통·가져오기·내보내기) */}
      <PageActivity pageId={pageId} />
    </div>
  );
}
