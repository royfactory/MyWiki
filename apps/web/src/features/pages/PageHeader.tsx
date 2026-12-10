import type { PageCover as Cover, PageDto, PageIcon } from '@libro/shared';
import { Button, cn, Popover, Tabs, TabsContent, TabsList, TabsTrigger, useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { ImageIcon, Lock, MessageSquare, Smile } from 'lucide-react';
import { VerificationBadge } from '../verification/Verification';
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { fileUrl, uploadFile } from '../../api/files';
import { qk } from '../../api/keys';
import { updatePage } from '../../api/pages';
import { patchPageEverywhere } from '../../api/tree-cache';
import { errorText, t } from '../../i18n';
import { useCommentsUi } from '../comments/store';
import { fmtDate } from '../../lib/format';
import { PageIconGlyph } from './PageIconGlyph';
import { shortcutLabel } from '../../lib/keys';

// PAGE-02 페이지 머리 (06 §5.4): 커버 220px(위치 조정), 아이콘 72px(커버에 -36px 겹침), 제목 위 호버 버튼 줄, 메타 줄

/** 커버 프리셋: 블록 배경색 토큰 조합 (자체 제작, 06 §2.5) */
export const COVER_PRESETS: Record<string, [string, string]> = {
  'blue-purple': ['blue', 'purple'],
  'green-blue': ['green', 'blue'],
  'yellow-orange': ['yellow', 'orange'],
  'pink-red': ['pink', 'red'],
  'gray-brown': ['gray', 'brown'],
};
const presetStyle = (id: string) => {
  const [a, b] = COVER_PRESETS[id] ?? ['gray', 'blue'];
  return { background: `linear-gradient(135deg, var(--block-${a}-bg), var(--block-${b}-bg))` };
};

const PAGE_EMOJI = [
  '📝',
  '📄',
  '📌',
  '📊',
  '📅',
  '📚',
  '💡',
  '✅',
  '🚀',
  '🧵',
  '👕',
  '🏭',
  '📦',
  '🔧',
  '🎯',
  '📣',
  '🗂️',
  '🧪',
  '🌏',
  '⭐',
];

/** 페이지 표시 값 바꾸기 (UX-06 낙관적, 실패하면 되돌림) */
export function usePatchPage(page: PageDto) {
  const qc = useQueryClient();
  const toast = useToast();
  return async (body: Parameters<typeof updatePage>[1]) => {
    const prev = qc.getQueryData<PageDto>(qk.page(page.id));
    // 잠금은 서버가 {at, by}를 채우므로 낙관적으로 바꾸지 않는다
    const { locked: _locked, ...display } = body;
    qc.setQueryData<PageDto>(qk.page(page.id), (p) => (p ? ({ ...p, ...display } as PageDto) : p));
    if ('icon' in body) patchPageEverywhere(qc, page.id, { icon: body.icon ?? null });
    try {
      const res = await updatePage(page.id, body);
      qc.setQueryData<PageDto>(qk.page(page.id), (p) => (p ? { ...p, ...res.page } : p));
    } catch (e) {
      qc.setQueryData(qk.page(page.id), prev);
      if ('icon' in body) patchPageEverywhere(qc, page.id, { icon: prev?.icon ?? null });
      toast.show({ message: errorText(e), tone: 'danger' });
    }
  };
}

const ICON_MIME = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/**
 * PAGE-02 아이콘 고르기: 탭 "이모지" · "이미지 올리기"(파일 선택·붙여넣기·끌어 놓기 → FILE-01 업로드 → `{type:'file'}`),
 * 바닥 "아이콘 없애기"(아이콘이 있을 때)
 */
export function IconPicker({
  pageId,
  onPick,
  onRemove,
}: {
  pageId: string;
  onPick: (icon: PageIcon) => void;
  onRemove?: () => void;
}) {
  const [tab, setTab] = useState('emoji');
  const [state, setState] = useState<{ kind: 'idle' | 'uploading' | 'error'; text?: string }>({
    kind: 'idle',
  });
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const upload = (f: File | null | undefined) => {
    if (!f) return;
    if (!ICON_MIME.includes(f.type)) {
      setState({ kind: 'error', text: t('page.iconImageOnly') });
      return;
    }
    const ac = new AbortController();
    abort.current = ac;
    setState({ kind: 'uploading' });
    uploadFile(pageId, f, () => {}, ac.signal)
      .then((dto) => {
        setState({ kind: 'idle' });
        onPick({ type: 'file', fileId: dto.id });
      })
      .catch((e: unknown) => {
        if ((e as { name?: string })?.name === 'AbortError') return;
        setState({ kind: 'error', text: errorText(e) });
      });
  };
  const busy = state.kind === 'uploading';
  return (
    <div className="w-[272px] p-2">
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList label={t('page.iconPicker')} className="-mx-1 px-0">
          <TabsTrigger value="emoji">{t('page.iconTabEmoji')}</TabsTrigger>
          <TabsTrigger value="upload">{t('page.iconTabUpload')}</TabsTrigger>
        </TabsList>
        <TabsContent value="emoji" className="pt-2">
          <div role="group" aria-label={t('page.iconTabEmoji')} className="grid grid-cols-8 gap-1">
            {PAGE_EMOJI.map((e) => (
              <button
                key={e}
                type="button"
                aria-label={e}
                onClick={() => onPick({ type: 'emoji', value: e })}
                className="inline-flex size-7 items-center justify-center rounded-sm text-ui-icon hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
              >
                {e}
              </button>
            ))}
          </div>
        </TabsContent>
        <TabsContent value="upload" className="flex flex-col gap-2 pt-2">
          <input
            ref={input}
            type="file"
            accept={ICON_MIME.join(',')}
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => {
              upload(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <Button size="sm" disabled={busy} onClick={() => input.current?.click()}>
            {t('page.iconChooseFile')}
          </Button>
          {/* 붙여넣기·끌어 놓기 자리: 포커스를 두고 Ctrl+V */}
          <div
            tabIndex={0}
            role="button"
            aria-label={t('page.iconPasteArea')}
            aria-disabled={busy || undefined}
            onPaste={(e) => {
              const f = [...e.clipboardData.files].find((x) => x.type.startsWith('image/'));
              if (f) {
                e.preventDefault();
                if (!busy) upload(f);
              }
            }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (!busy) upload(e.dataTransfer.files?.[0]);
            }}
            className="flex h-16 items-center justify-center rounded-md border border-dashed border-line-strong px-3 text-center text-ui-caption text-secondary focus-visible:outline-2 focus-visible:outline-focus"
          >
            {t('page.iconPasteHint', { key: shortcutLabel('Ctrl+V') })}
          </div>
          <p className="m-0 text-ui-caption text-tertiary">{t('page.iconUploadHint')}</p>
          <p
            role="status"
            tabIndex={-1}
            className={cn(
              'm-0 text-ui-caption',
              state.kind === 'error' ? 'text-danger' : 'text-secondary',
            )}
          >
            {busy ? t('page.iconUploading') : (state.text ?? '')}
          </p>
        </TabsContent>
      </Tabs>
      {onRemove && (
        <Button size="sm" variant="ghost" className="mt-2" onClick={onRemove}>
          {t('page.removeIcon')}
        </Button>
      )}
    </div>
  );
}

export function PageIconView({ page, editable }: { page: PageDto; editable: boolean }) {
  const patch = usePatchPage(page);
  const [open, setOpen] = useState(false);
  if (!page.icon) return null;
  // 06 §5.4 아이콘 72px (업로드 이미지는 72px 정사각)
  const glyph = <PageIconGlyph icon={page.icon} size={72} emojiClass="text-[72px]" />;
  return (
    <div className={page.cover ? 'relative -mt-9 mb-2' : 'mb-2'}>
      {editable ? (
        <Popover
          label={t('page.iconPicker')}
          open={open}
          onOpenChange={setOpen}
          trigger={
            <button
              type="button"
              aria-label={t('page.changeIcon')}
              className="inline-flex rounded-md hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
            >
              {glyph}
            </button>
          }
        >
          <IconPicker
            pageId={page.id}
            onPick={(icon) => {
              setOpen(false);
              void patch({ icon });
            }}
            onRemove={() => {
              setOpen(false);
              void patch({ icon: null });
            }}
          />
        </Popover>
      ) : (
        <span aria-hidden className="inline-flex">
          {glyph}
        </span>
      )}
    </div>
  );
}

/** 제목 위 호버 버튼 줄 (28px ghost): 아이콘 추가 · 커버 추가 · 댓글 추가(M2) */
export function PageHeaderButtons({ page, editable }: { page: PageDto; editable: boolean }) {
  const patch = usePatchPage(page);
  const [open, setOpen] = useState(false);
  if (!editable && !page.allowedActions.includes('comment.create')) return null;
  return (
    <div className="mb-1 flex h-7 gap-1 opacity-0 transition-opacity group-focus-within/head:opacity-100 group-hover/head:opacity-100">
      {!page.icon && (
        <Popover
          label={t('page.iconPicker')}
          open={open}
          onOpenChange={setOpen}
          trigger={
            <Button size="sm" variant="ghost">
              <Smile aria-hidden size={14} />
              {t('page.addIcon')}
            </Button>
          }
        >
          <IconPicker
            pageId={page.id}
            onPick={(icon) => {
              setOpen(false);
              void patch({ icon });
            }}
          />
        </Popover>
      )}
      {!page.cover && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            void patch({
              cover: {
                type: 'preset',
                id: Object.keys(COVER_PRESETS)[Math.floor(Math.random() * 5)]!,
              },
            })
          }
        >
          <ImageIcon aria-hidden size={14} />
          {t('page.addCover')}
        </Button>
      )}
      {page.allowedActions.includes('comment.create') && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => useCommentsUi.getState().startDraft(page.id, { kind: 'page' })}
        >
          <MessageSquare aria-hidden size={14} />
          {t('page.addComment')}
        </Button>
      )}
    </div>
  );
}

/** 커버 (06 §5.4): 전체 폭 220px, object-fit cover, 호버 시 오른쪽 아래 "커버 바꾸기 · 위치 조정" */
export function PageCover({ page, editable }: { page: PageDto; editable: boolean }) {
  const patch = usePatchPage(page);
  const toast = useToast();
  const cover = page.cover;
  const [src, setSrc] = useState<string | null>(null);
  const [adjust, setAdjust] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (cover?.type !== 'file') return;
    let alive = true;
    void fileUrl(cover.fileId, 'thumb1200')
      .then((u) => alive && setSrc(u))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [cover]);
  if (!cover) return null;
  const offset = adjust ?? (cover.type === 'file' ? cover.offsetY : 50);
  const setCover = (c: Cover | null) => {
    setOpen(false);
    void patch({ cover: c });
  };
  const upload = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/jpeg,image/png,image/webp,image/gif';
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return;
      uploadFile(page.id, f)
        .then((dto) => setCover({ type: 'file', fileId: dto.id, offsetY: 50 }))
        .catch((e: unknown) => toast.show({ message: errorText(e), tone: 'danger' }));
    };
    input.click();
  };
  const onAdjustKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      setAdjust((v) => Math.min(100, Math.max(0, (v ?? offset) + (e.key === 'ArrowUp' ? -5 : 5))));
    } else if (e.key === 'Enter' || e.key === 'Escape') {
      if (e.key === 'Enter' && cover.type === 'file' && adjust !== null)
        void patch({ cover: { ...cover, offsetY: adjust } });
      setAdjust(null);
    }
  };
  return (
    <div
      ref={box}
      className="group/cover relative h-[220px] w-full overflow-hidden bg-subtle"
      style={cover.type === 'preset' ? presetStyle(cover.id) : undefined}
    >
      {cover.type === 'file' && src && (
        <img
          src={src}
          alt=""
          draggable={false}
          className="size-full object-cover"
          style={{ objectPosition: `center ${offset}%` }}
        />
      )}
      {editable && (
        <div className="absolute right-4 bottom-3 flex gap-1 opacity-0 transition-opacity group-focus-within/cover:opacity-100 group-hover/cover:opacity-100">
          <Popover
            label={t('page.changeCover')}
            open={open}
            onOpenChange={setOpen}
            align="end"
            trigger={<Button size="sm">{t('page.changeCover')}</Button>}
          >
            <div className="flex w-[240px] flex-col gap-2 p-2">
              <div
                role="group"
                aria-label={t('page.coverPresets')}
                className="grid grid-cols-5 gap-1"
              >
                {Object.keys(COVER_PRESETS).map((id) => (
                  <button
                    key={id}
                    type="button"
                    aria-label={t(`page.coverPreset.${id}` as 'page.coverPreset.blue-purple')}
                    onClick={() => setCover({ type: 'preset', id })}
                    className="h-8 rounded-sm border border-line focus-visible:outline-2 focus-visible:outline-focus"
                    style={presetStyle(id)}
                  />
                ))}
              </div>
              <Button size="sm" onClick={upload}>
                {t('page.uploadCover')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setCover(null)}>
                {t('page.removeCover')}
              </Button>
            </div>
          </Popover>
          {cover.type === 'file' && (
            <button
              type="button"
              onClick={() => setAdjust(offset)}
              onKeyDown={onAdjustKey}
              aria-pressed={adjust !== null}
              aria-describedby="cover-adjust-hint"
              className="h-7 rounded-sm border border-line-strong bg-canvas px-2.5 text-ui-body-sm font-semibold text-primary hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
            >
              {t('page.adjustCover')}
            </button>
          )}
          <span id="cover-adjust-hint" className="sr-only">
            {t('page.adjustCoverHint')}
          </span>
        </div>
      )}
    </div>
  );
}

/** 제목 아래 메타 줄: 잠금 표시, 읽기 전용 이유 (검증 배지는 M3) */
export function PageMeta({
  page,
  readOnly,
  collabReadOnly,
  tooLarge,
}: {
  page: PageDto;
  readOnly: boolean;
  collabReadOnly: boolean;
  tooLarge: boolean;
}) {
  const reason = tooLarge
    ? t('page.tooLarge')
    : page.readOnlyReason === 'locked'
      ? t('page.lockedReadOnly')
      : page.readOnlyReason === 'archived'
        ? t('page.archivedReadOnly')
        : readOnly || collabReadOnly
          ? t('page.viewOnly')
          : null;
  if (!page.locked && !reason && !page.verification) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-ui-caption text-tertiary">
      {/* VRF-01 검증 배지 */}
      {page.verification && <VerificationBadge v={page.verification} />}
      {page.locked && (
        <span className="inline-flex items-center gap-1 rounded-xs bg-subtle px-1.5 py-0.5 font-semibold text-status-locked">
          <Lock aria-hidden size={12} />
          {page.locked.by
            ? t('page.lockedBy', {
                name: page.locked.by.name,
                date: fmtDate(page.locked.at),
              })
            : t('page.locked')}
        </span>
      )}
      {reason && !page.locked && <span role="status">{reason}</span>}
    </div>
  );
}

export type { PageIcon };
