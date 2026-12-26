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
  /** Explicit focus stops for button groups in WebKit dialogs. */
  tabIndex?: number;
  testId?: string;
}

export interface SegmentedProps<T extends string = string> {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  'aria-label': string;
  /** Full width on phones (default); false keeps the natural label widths. */
  fill?: boolean;
  /** Counted filters stack totals under their labels on phones. Icon sizes for view switches, including dense folder toolbars. */
  size?: 'default' | 'compact' | 'counted' | 'icon' | 'icon-compact';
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
        fill && 'max-md:flex max-md:w-full',
        size === 'counted' && 'min-w-0 flex-wrap overflow-visible', className,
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
            title={size === 'icon' || size === 'icon-compact' ? o.ariaLabel : undefined}
            disabled={o.disabled}
            tabIndex={o.tabIndex}
            onClick={() => onChange(o.value)}
            data-testid={o.testId}
            className={cn(
              'relative inline-flex min-h-8 items-center justify-center py-0', choiceLabel,
              'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50',
              size === 'icon' ? 'size-10 shrink-0 sm:size-8' :
                size === 'icon-compact' ? 'size-control-standard shrink-0 sm:size-7 sm:min-h-7' : 'flex-auto',
              size === 'default' && 'px-2.5 max-[360px]:px-1.5',
              size === 'compact' && 'px-2 max-[360px]:px-1',
              size === 'counted' && 'px-0.5 max-sm:min-h-control-standard sm:px-2',
              on ? 'text-ink' : 'text-ink-muted hover:text-ink',
            )}
          >
            <span
              aria-hidden
              data-glass-highlight={on ? '' : undefined}
              className={cn('pointer-events-none absolute inset-0 rounded-[inherit]', choiceMarker, !on && 'invisible')}
            />
            <span className={cn(
              'relative z-20 inline-flex items-center justify-center gap-1.5 [&>svg]:size-4 [&>svg]:shrink-0',
              size === 'counted' && 'max-sm:flex-col max-sm:gap-0 max-sm:leading-4',
            )}>
              {o.label}
              {o.count != null && <span className={cn('tabular-nums', size === 'counted' && 'text-label leading-3.5')}>{o.count}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}
