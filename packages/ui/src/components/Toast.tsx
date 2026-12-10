import { X } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { cn } from '../cn.js';

export interface ToastInput {
  message: string;
  tone?: 'default' | 'danger';
  /** 되돌리기 등 (누르면 닫힌다) */
  action?: { label: string; onClick: () => void };
  /** 기본 4000ms (06 §5.1) */
  durationMs?: number;
}
interface ToastItem extends ToastInput {
  id: number;
}

interface ToastApi {
  show: (t: ToastInput) => number;
  dismiss: (id: number) => void;
}
const Ctx = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const api = useContext(Ctx);
  if (!api) throw new Error('useToast는 ToastProvider 안에서 씁니다');
  return api;
}

export interface ToastProviderProps {
  children: ReactNode;
  /** 닫기 버튼 라벨 (i18n) */
  closeLabel: string;
  /** 알림 영역 라벨 (i18n) */
  regionLabel: string;
}

/**
 * 06 §5.1 Toast: 화면 아래 가운데, 4초. aria-live 영역에 넣어 스크린리더가 읽는다.
 * 마우스가 올라가 있거나 포커스가 있으면 닫히지 않는다(WCAG 2.2.1)
 */
export function ToastProvider({ children, closeLabel, regionLabel }: ToastProviderProps) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const show = useCallback((t: ToastInput) => {
    const id = ++seq.current;
    setItems((xs) => [...xs.slice(-2), { ...t, id }]);
    return id;
  }, []);
  const api = useMemo(() => ({ show, dismiss }), [show, dismiss]);
  return (
    <Ctx.Provider value={api}>
      {children}
      <section
        aria-label={regionLabel}
        className="pointer-events-none fixed inset-x-0 bottom-6 z-[60] flex flex-col items-center gap-2 px-4"
      >
        <div aria-live="polite" role="status" className="flex flex-col items-center gap-2">
          {items.map((t) => (
            <ToastView key={t.id} item={t} onClose={() => dismiss(t.id)} closeLabel={closeLabel} />
          ))}
        </div>
      </section>
    </Ctx.Provider>
  );
}

function ToastView({
  item,
  onClose,
  closeLabel,
}: {
  item: ToastItem;
  onClose: () => void;
  closeLabel: string;
}) {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused) return;
    const h = setTimeout(onClose, item.durationMs ?? 4000);
    return () => clearTimeout(h);
  }, [paused, item.durationMs, onClose]);
  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={cn(
        'pointer-events-auto flex min-h-10 max-w-[480px] items-center gap-3 rounded-lg border border-line-floating bg-tooltip py-2 pr-2 pl-4 text-ui-body text-on-tooltip shadow-menu',
      )}
    >
      {item.tone === 'danger' && (
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-action-danger" />
      )}
      <span className="flex-1">{item.message}</span>
      {item.action && (
        <button
          type="button"
          onClick={() => {
            item.action?.onClick();
            onClose();
          }}
          className="rounded-sm px-2 py-1 font-semibold underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-focus"
        >
          {item.action.label}
        </button>
      )}
      <button
        type="button"
        aria-label={closeLabel}
        onClick={onClose}
        className="inline-flex size-7 items-center justify-center rounded-sm opacity-80 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-focus"
      >
        <X size={16} aria-hidden />
      </button>
    </div>
  );
}
