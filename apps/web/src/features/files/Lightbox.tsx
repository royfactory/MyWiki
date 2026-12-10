import { Dialog } from '@libro/ui';
import { useEffect, useState } from 'react';
import { fileUrl } from '../../api/files';
import { t } from '../../i18n';
import { useLightbox } from '../../stores/lightbox';

/** FILE-02 이미지 크게 보기: 원본, Esc로 닫고 연 자리로 포커스 복귀(Dialog) */
export function Lightbox() {
  const image = useLightbox((s) => s.image);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    setSrc(null);
    if (!image) return;
    let alive = true;
    void fileUrl(image.fileId, 'original').then((u) => alive && setSrc(u));
    return () => {
      alive = false;
    };
  }, [image]);
  if (!image) return null;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && useLightbox.setState({ image: null })}
      title={image.alt || t('file.image')}
      closeLabel={t('common.close')}
      size="lg"
    >
      {src ? (
        <img src={src} alt={image.alt} className="mx-auto max-h-[70vh] max-w-full rounded-xs" />
      ) : (
        <p className="text-ui-body text-tertiary">{t('app.loading')}</p>
      )}
    </Dialog>
  );
}
