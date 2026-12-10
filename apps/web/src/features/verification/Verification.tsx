import type { PageDto, VerificationDto } from '@libro/shared';
import { Avatar, Button, Dialog, Select, Tooltip, useToast, cn } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, BadgeCheck, PencilLine, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useBootstrap } from '../../api/queries';
import { unverifyPage, verifyPage } from '../../api/verification';
import { errorText, LOCALE, t } from '../../i18n';
import { avatarSrc } from '../../lib/basePath';
import { useSession } from '../../stores/session';
import { SubjectSearch, type PickedSubject } from '../sharing/SubjectSearch';

// VRF-01~03 문서 검증: 제목 옆 배지(검증됨 · 검토 필요 · 검증 후 수정됨), 검증·해제 대화상자

const day = (iso: string) =>
  new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium' }).format(new Date(iso));

/** 배지 글자 (색만으로 구분하지 않게 늘 글자 포함) */
export function verificationLabel(v: VerificationDto): string {
  if (v.status === 'expired') return t('verify.expired');
  if (v.modifiedAfter) return t('verify.modified');
  if (v.status === 'expiring')
    return t('verify.expiring', { date: v.expiresAt ? day(v.expiresAt) : '' });
  return v.expiresAt ? t('verify.verifiedUntil', { date: day(v.expiresAt) }) : t('verify.verified');
}

export function VerificationBadge({ v }: { v: VerificationDto }) {
  const warn = v.status !== 'verified' || v.modifiedAfter;
  const Icon = v.status === 'expired' ? AlertTriangle : v.modifiedAfter ? PencilLine : BadgeCheck;
  const tip = [
    v.verifiedBy
      ? t('verify.by', { name: v.verifiedBy.name, date: day(v.verifiedAt) })
      : day(v.verifiedAt),
    v.modifiedAfter ? t('verify.modifiedTip') : '',
    v.expiresAt ? t('verify.until', { date: day(v.expiresAt) }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Tooltip content={tip}>
      {/* M3 검토 M2: span의 aria-label은 읽히지 않을 수 있다 → 보이는 글자 + sr-only 설명 */}
      <span
        tabIndex={0}
        className={cn(
          'inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 text-ui-caption font-semibold focus-visible:outline-2 focus-visible:outline-focus',
          warn
            ? 'bg-status-review-bg text-status-review'
            : 'bg-status-verified-bg text-status-verified',
        )}
      >
        <Icon aria-hidden size={12} />
        {verificationLabel(v)}
        <span className="sr-only"> · {tip}</span>
      </span>
    </Tooltip>
  );
}

/** "검증됨으로 표시": 검증자(기본 나)·기간(1·3·6·12개월, 기본 워크스페이스 값) */
export function VerifyDialog({ page, onClose }: { page: PageDto; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const me = useSession((s) => s.me);
  const months = useBootstrap().data?.workspace.settings.reviewMonths ?? 6;
  const [period, setPeriod] = useState(String([1, 3, 6, 12].includes(months) ? months : 6));
  const [verifier, setVerifier] = useState<PickedSubject | null>(null);
  const [busy, setBusy] = useState(false);
  // M3 검토 H5: 고르면 검색창이 사라진다 → "선택 취소"로, 취소하면 검색창(autoFocus)으로
  const unpickRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (verifier) unpickRef.current?.focus();
  }, [verifier]);
  const save = () => {
    setBusy(true);
    verifyPage(qc, page.id, {
      expiresInMonths: Number(period) as 1 | 3 | 6 | 12,
      ...(verifier && verifier.id !== me?.id ? { verifierId: verifier.id } : {}),
    })
      .then(() => {
        toast.show({ message: t('verify.done') });
        onClose();
      })
      .catch((e: unknown) => toast.show({ message: errorText(e), tone: 'danger' }))
      .finally(() => setBusy(false));
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('verify.title')}
      description={t('verify.desc')}
      closeLabel={t('common.close')}
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={busy} onClick={save}>
            {t('verify.mark')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <span className="text-ui-body-sm font-semibold text-primary">{t('verify.verifier')}</span>
          {verifier ? (
            <div className="flex h-8 items-center gap-2 rounded-sm border border-line-strong px-2">
              <Avatar
                userId={verifier.id}
                name={verifier.name}
                src={avatarSrc(verifier.avatarUrl)}
                size={20}
              />
              <span className="min-w-0 flex-1 truncate text-ui-body">{verifier.name}</span>
              <button
                ref={unpickRef}
                type="button"
                aria-label={t('share.unpick', { name: verifier.name })}
                onClick={() => setVerifier(null)}
                className="inline-flex size-6 items-center justify-center rounded-xs text-tertiary hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
              >
                <X aria-hidden size={14} />
              </button>
            </div>
          ) : (
            <>
              <SubjectSearch
                label={t('verify.verifier')}
                placeholder={t('verify.verifierPlaceholder', { name: me?.name ?? '' })}
                groups={false}
                onPick={setVerifier}
                autoFocus
              />
              <p className="m-0 text-ui-caption text-tertiary">{t('verify.verifierHint')}</p>
            </>
          )}
        </div>
        <Select
          label={t('verify.period')}
          value={period}
          onChange={(e) => setPeriod(e.target.value)}
          options={[1, 3, 6, 12].map((m) => ({
            value: String(m),
            label: t('verify.months', { count: m }),
          }))}
        />
      </div>
    </Dialog>
  );
}

export function useUnverify(page: PageDto) {
  const qc = useQueryClient();
  const toast = useToast();
  return () =>
    void unverifyPage(qc, page.id)
      .then(() => toast.show({ message: t('verify.removed') }))
      .catch((e: unknown) => toast.show({ message: errorText(e), tone: 'danger' }));
}
