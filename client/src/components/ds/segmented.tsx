import { useState, type ReactNode } from 'react';
import { choiceLabel, choiceMarker, choiceTrack } from '@/components/ui/collection-styles';
import { useSelectionTravel } from '@/components/ui/sliding-highlight';
import { cn } from '@/lib/utils';

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: ReactNode;
  /** For icon-only controls or to announce the active sort direction. */
  ariaLabel?: string;
  count?: number;
  disabled?: boolean;
  testId?: string;
}

export interface SegmentedProps<T extends string = string> {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  'aria-label': string;
  /** Full width on phones (default); false keeps the natural label widths. */
  fill?: boolean;
  /** Compact for dense filters, icon for a pair of view controls. */
  size?: 'default' | 'compact' | 'icon';
  className?: string;
  testId?: string;
}

/**
 * Choose one filter or sort. Keep pressed buttons keyboard-accessible, including
 * re-selecting the current column to reverse sorting. For separate content
 * panels use Tabs, which uses the same appearance and marker travel.
 */
export function Segmented<T extends string = string>({
  options, value, onChange, fill = true, size = 'default', className, testId, ...rest
}: SegmentedProps<T>) {
  const [node, root] = useState<HTMLDivElement | null>(null);
  useSelectionTravel(node, value);
  return (
    <div
      ref={root}
      role="group"
      aria-label={rest['aria-label']}
      className={cn(
        'relative isolate inline-flex max-w-full overflow-x-auto no-scrollbar', choiceTrack,
        fill && 'max-md:flex max-md:w-full', className,
      )}
      data-testid={testId}
      data-slot="segmented"
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            aria-label={o.ariaLabel}
            title={size === 'icon' ? o.ariaLabel : undefined}
            disabled={o.disabled}
            onClick={() => onChange(o.value)}
            data-testid={o.testId}
            className={cn(
              'relative inline-flex min-h-8 items-center justify-center py-0', choiceLabel,
              'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50',
              size === 'icon' ? 'size-10 shrink-0 sm:size-8' : 'flex-auto',
              size === 'default' && 'px-2.5 max-[360px]:px-1.5',
              size === 'compact' && 'px-2 max-[360px]:px-1',
              on ? 'text-ink' : 'text-ink-muted hover:text-ink',
            )}
          >
            <span
              aria-hidden
              data-glass-highlight={on ? '' : undefined}
              className={cn('pointer-events-none absolute inset-0 rounded-[inherit]', choiceMarker, !on && 'invisible')}
            />
            <span className="relative z-20 inline-flex items-center justify-center gap-1.5 [&>svg]:size-4 [&>svg]:shrink-0">
              {o.label}
              {o.count != null && <span className="tabular-nums">{o.count}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}
