import * as M from '@radix-ui/react-dropdown-menu';
import { Check } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { cn } from '../cn.js';

export interface MenuItem {
  key: string;
  label: string;
  onSelect: () => void;
  icon?: ReactNode;
  tone?: 'default' | 'danger';
  /** 값이 있으면 선택 항목(체크 표시) */
  checked?: boolean;
  disabled?: boolean;
  /** 단축키 표시 (예: "Ctrl+D") */
  shortcut?: string;
}
/**
 * 하나만 고르는 항목 묶음 (Radix RadioGroup → role=menuitemradio + aria-checked). 테마·언어·글꼴·여는 방식처럼
 * 여러 값 중 하나일 때. label은 묶음 제목(보이는 머리글 + 그룹 이름)
 */
export interface MenuRadioGroup {
  radio: string;
  value: string;
  onValueChange: (value: string) => void;
  options: { value: string; label: string; icon?: ReactNode; disabled?: boolean }[];
}
export type MenuEntry = MenuItem | MenuRadioGroup | 'separator' | { group: string };

export interface MenuProps {
  /** 트리거 버튼 하나. aria-haspopup/expanded는 Radix가 붙인다 */
  trigger: ReactNode;
  items: MenuEntry[];
  /** 메뉴의 접근 가능한 이름 */
  label: string;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'bottom' | 'left' | 'right';
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** 06 §5.3 블록 메뉴 260px. 기본 220px */
  width?: number;
}

// 06 §5.3 메뉴 공통 선택 항목: bg.selection + 왼쪽 2px action.primary 막대 (편집기 메뉴와 같은 규격)
const itemClass =
  'relative flex h-8 cursor-default select-none items-center gap-2 rounded-sm px-2 text-ui-body text-primary outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-selection data-[highlighted]:before:absolute data-[highlighted]:before:inset-y-1.5 data-[highlighted]:before:left-0 data-[highlighted]:before:w-0.5 data-[highlighted]:before:rounded-full data-[highlighted]:before:bg-action-primary';

/** 06 §5.1 Menu (Radix): 모서리 10px, shadow.menu, 방향키·Enter·Esc, 닫히면 트리거로 포커스 복귀 */
export function Menu({
  trigger,
  items,
  label,
  align = 'start',
  side = 'bottom',
  open,
  onOpenChange,
  width = 220,
}: MenuProps) {
  const menuId = useId();
  return (
    <M.Root
      modal={false}
      {...(open !== undefined ? { open } : {})}
      {...(onOpenChange ? { onOpenChange } : {})}
    >
      <M.Trigger asChild>{trigger}</M.Trigger>
      <M.Portal>
        <M.Content
          aria-label={label}
          // Radix는 트리거로 이름을 붙인다(aria-labelledby) → 메뉴 자체 이름(label)이 이기게
          aria-labelledby={undefined}
          align={align}
          side={side}
          sideOffset={4}
          collisionPadding={8}
          style={{ minWidth: width }}
          className="z-50 rounded-lg bg-canvas p-1 text-primary shadow-menu"
        >
          {items.map((e, i) => {
            if (e === 'separator')
              return <M.Separator key={`sep-${i}`} className="my-1 h-px bg-line" />;
            if ('radio' in e) {
              const gid = `${menuId}-r${i}`;
              return (
                <div key={`r-${i}`}>
                  <M.Label
                    id={gid}
                    className="px-2 pt-2 pb-1 text-ui-caption font-semibold text-tertiary"
                  >
                    {e.radio}
                  </M.Label>
                  <M.RadioGroup
                    value={e.value}
                    onValueChange={e.onValueChange}
                    aria-labelledby={gid}
                  >
                    {e.options.map((o) => (
                      <M.RadioItem
                        key={o.value}
                        value={o.value}
                        disabled={o.disabled}
                        className={cn(itemClass, 'pl-8')}
                      >
                        <M.ItemIndicator className="absolute left-2 inline-flex">
                          <Check size={15} aria-hidden />
                        </M.ItemIndicator>
                        {o.icon && (
                          <span aria-hidden className="inline-flex text-secondary">
                            {o.icon}
                          </span>
                        )}
                        <span className="flex-1 truncate">{o.label}</span>
                      </M.RadioItem>
                    ))}
                  </M.RadioGroup>
                </div>
              );
            }
            if ('group' in e)
              return (
                <M.Label
                  key={`g-${i}`}
                  className="px-2 pt-2 pb-1 text-ui-caption font-semibold text-tertiary"
                >
                  {e.group}
                </M.Label>
              );
            const content = (
              <>
                {e.icon && (
                  <span aria-hidden className="inline-flex text-secondary">
                    {e.icon}
                  </span>
                )}
                <span className="flex-1 truncate">{e.label}</span>
                {e.shortcut && (
                  <kbd className="font-sans text-ui-caption text-tertiary">{e.shortcut}</kbd>
                )}
              </>
            );
            return e.checked !== undefined ? (
              <M.CheckboxItem
                key={e.key}
                checked={e.checked}
                disabled={e.disabled}
                onSelect={e.onSelect}
                className={cn(itemClass, 'pl-8')}
              >
                <M.ItemIndicator className="absolute left-2 inline-flex">
                  <Check size={15} aria-hidden />
                </M.ItemIndicator>
                {content}
              </M.CheckboxItem>
            ) : (
              <M.Item
                key={e.key}
                disabled={e.disabled}
                onSelect={e.onSelect}
                className={cn(itemClass, e.tone === 'danger' && 'text-danger')}
              >
                {content}
              </M.Item>
            );
          })}
        </M.Content>
      </M.Portal>
    </M.Root>
  );
}
