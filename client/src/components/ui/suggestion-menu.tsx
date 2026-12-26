import { useLayoutEffect, useRef, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { Button, type ButtonProps } from './button';
import { Popover, PopoverAnchor, PopoverContent } from './popover';
import { menuLabelClass } from './kit-styles';

interface SuggestionMenuProps {
  anchor: ReactElement;
  open: boolean;
  onDismiss: () => void;
  id: string;
  label: string;
  activeId?: string;
  testId?: string;
  children: ReactNode;
}

/** Results for an editable combobox. The field keeps DOM focus and each
 * caller owns fetching, eligibility, and what accepting a result means. */
export function SuggestionMenu({ anchor, open, onDismiss, id, label, activeId, testId, children }: SuggestionMenuProps) {
  const host = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = viewport.current;
    if (!open || !list || !activeId) return;
    const active = document.getElementById(activeId);
    if (!active || !list.contains(active)) return;
    // Scroll just the suggestions. scrollIntoView can shift the page and the field.
    const reveal = () => {
      const row = active.getBoundingClientRect();
      const bounds = list.getBoundingClientRect();
      if (row.top < bounds.top) list.scrollTop -= bounds.top - row.top;
      else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeId, open]);

  return (
    <Popover open={open} onOpenChange={value => { if (!value) onDismiss(); }}>
      <PopoverAnchor asChild ref={host}>{anchor}</PopoverAnchor>
      <PopoverContent
        id={id} role="listbox" aria-label={label} data-testid={testId}
        align="start" collisionPadding={8} inset="none"
        className="w-[var(--radix-popover-trigger-width)]"
        onOpenAutoFocus={e => e.preventDefault()}
        onCloseAutoFocus={e => e.preventDefault()}
        onInteractOutside={e => { if (host.current?.contains(e.target as Node)) e.preventDefault(); }}
      >
        <div ref={viewport} className="max-h-[var(--radix-popover-content-available-height)] overflow-y-auto overscroll-contain p-1">
          {children}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function SuggestionLabel({ children }: { children: ReactNode }) {
  return <div className={menuLabelClass}>{children}</div>;
}

type OptionProps = Pick<ButtonProps, 'id' | 'onClick' | 'onMouseMove'> & {
  active: boolean;
  leading?: ReactNode;
  detail?: ReactNode;
  trailing?: ReactNode;
  children: ReactNode;
};

export function SuggestionOption({ active, leading, detail, trailing, children, ...props }: OptionProps) {
  return (
    <Button {...props} surface="result" type="button" role="option" tabIndex={-1}
      data-highlighted={active ? '' : undefined} aria-selected={active}
      onMouseDown={e => e.preventDefault()}>
      {leading}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className="block font-medium">{children}</span>
        {detail && <span className="block text-label text-ink-muted">{detail}</span>}
      </span>
      {trailing && <span className="max-w-[40%] text-end tabular-nums">{trailing}</span>}
    </Button>
  );
}

export function navigateSuggestions(
  event: KeyboardEvent<HTMLInputElement>, index: number, count: number,
  highlight: (next: number) => void, accept: (index: number) => void,
) {
  if (!count || event.nativeEvent.isComposing) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    highlight((index + (event.key === 'ArrowUp' ? -1 : 1) + count) % count);
  } else if (event.key === 'Enter' && index >= 0 && index < count) {
    event.preventDefault();
    accept(index);
  }
}
