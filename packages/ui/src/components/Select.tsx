import { ChevronDown } from 'lucide-react';
import { forwardRef, useId, type ReactNode, type SelectHTMLAttributes } from 'react';
import { cn } from '../cn.js';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  /** 보기 글자의 언어가 화면 언어와 다를 때 (예: "English") */
  lang?: string;
  /** 이웃한 같은 group 보기를 <optgroup label>로 묶는다 */
  group?: string;
}
export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label: string;
  options: SelectOption[];
  hint?: ReactNode;
  hideLabel?: boolean;
}

const renderOption = (o: SelectOption) => (
  <option key={o.value} value={o.value} disabled={o.disabled} lang={o.lang}>
    {o.label}
  </option>
);
function groupOptions(options: SelectOption[]) {
  const out: { label: string | undefined; items: SelectOption[] }[] = [];
  for (const o of options) {
    const last = out.at(-1);
    if (last && last.label === o.group) last.items.push(o);
    else out.push({ label: o.group, items: [o] });
  }
  return out;
}

/**
 * 06 §5.1 Select (단일). 브라우저 기본 select 위에 토큰만 입힌다 —
 * 키보드·스크린리더·모바일 선택 화면이 그대로 동작한다(공유 대화상자 역할 선택 등)
 */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { label, options, hint, hideLabel, className, id, ...rest },
  ref,
) {
  const auto = useId();
  const selectId = id ?? auto;
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <label
        htmlFor={selectId}
        className={hideLabel ? 'sr-only' : 'text-ui-body-sm font-semibold text-primary'}
      >
        {label}
      </label>
      <div className="relative flex items-center">
        <select
          ref={ref}
          id={selectId}
          aria-describedby={hint ? `${selectId}-hint` : undefined}
          className="h-8 w-full appearance-none rounded-sm border border-line-strong bg-canvas pr-8 pl-2.5 text-ui-body text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus disabled:opacity-50"
          {...rest}
        >
          {groupOptions(options).map((g, i) =>
            g.label === undefined ? (
              g.items.map(renderOption)
            ) : (
              <optgroup key={`g${i}`} label={g.label}>
                {g.items.map(renderOption)}
              </optgroup>
            ),
          )}
        </select>
        <ChevronDown
          aria-hidden
          size={16}
          strokeWidth={1.75}
          className="pointer-events-none absolute right-2 text-tertiary"
        />
      </div>
      {hint && (
        <p id={`${selectId}-hint`} className="text-ui-caption text-tertiary">
          {hint}
        </p>
      )}
    </div>
  );
});
