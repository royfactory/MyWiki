import { create } from 'zustand';

/** FILE-02 라이트박스 */
export const useLightbox = create<{ image: { fileId: string; alt: string } | null }>(() => ({
  image: null,
}));
