import { ChoiceItems } from '@/components/ui/choice-items';
import { useState, type ReactNode } from 'react';
import { choiceFrame, choiceLabel, choiceMarker, choiceTrack } from '@/components/ui/collection-styles';
import { peerRow } from '@/components/ui/peer-row';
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
  /** Context that already appears above the filter, alongside the phone reset. */
  mobileSummary?: ReactNode;
  /** A directory scope can be an ordinary option even when its value is all. */
  allPlacement?: 'summary' | 'inline';
  /** Fill available space for separate phone filters. Joined text choices fit their labels. */
  fill?: boolean;
  /** Let long directories flow into aligned rows. */
  wrap?: boolean;
  /** Counted filters stack totals under their labels on phones. Icon sizes for view switches, including dense folder toolbars. */
  size?: 'default' | 'compact' | 'counted' | 'icon' | 'icon-compact';
  className?: string;
  testId?: string;
}

/**
 * Choose one filter or sort. Keep pressed buttons keyboard-accessible, including
 * re-selecting the current column to reverse sorting. For separate content
 * panels use Tabs, which shares the same responsive choice row.
 */
export function Segmented<T extends string = string>({
  options, value, onChange, fill = true, wrap: allowWrap = false, size = 'default', className, testId, mobileSummary, allPlacement = 'summary', ...rest
}: SegmentedProps<T>) {
  const [node, root] = useState<HTMLDivElement | null>(null);
  useSelectionTravel(node, value);
  const iconOnly = size === 'icon' || size === 'icon-compact';
  // Small directories are ordinary joined switches, even when a caller
  // supports multiple rows for a longer list.
  const wrap = allowWrap && options.length >= 4;
  const dense = !iconOnly && !wrap && options.length >= 4;
  const allIndex = allPlacement === 'inline' ? -1 : options.findIndex(o => o.value === 'all');
  const narrow = dense && options.length >= 5;
  return (
    <div
      ref={root}
      role="group"
      aria-label={rest['aria-label']}
      className={cn(
        'relative isolate max-w-full overflow-x-auto no-scrollbar', iconOnly || wrap ? choiceFrame : choiceTrack,
        wrap ? [peerRow('directory'), 'auto-rows-fr'] : peerRow('fit'),
        fill && !iconOnly && 'max-md:w-full',
        className, 'grid',
      )}
      data-testid={testId}
      data-slot="segmented"
    >
      <ChoiceItems allIndex={allIndex} value={value} detail={mobileSummary}>
        {options.map((o) => {
          const on = o.value === value;
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={on}
              aria-label={o.ariaLabel}
              title={iconOnly ? o.ariaLabel : undefined}
              disabled={o.disabled}
              tabIndex={o.tabIndex}
              onClick={() => onChange(o.value)}
              data-testid={o.testId}
              className={cn(
                'relative inline-flex min-h-8 items-center justify-center py-0', choiceLabel,
                'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50',
                size === 'icon' ? 'size-10 shrink-0 sm:size-8' :
                  size === 'icon-compact' ? 'size-control-standard shrink-0 sm:size-7 sm:min-h-7' : 'min-w-0 whitespace-normal text-center',
                size === 'default' && 'px-2.5 max-[360px]:px-1.5',
                size === 'default' && !fill && options.length === 3 && 'max-[360px]:px-0.5',
                size === 'compact' && 'px-2 max-[360px]:px-1',
                size === 'compact' && options.length >= 3 && 'sm:max-lg:px-1',
                size === 'counted' && 'px-0.5 max-sm:min-h-control-standard sm:px-2',
                dense && 'max-sm:px-0.5',
                narrow && 'max-sm:px-0 sm:max-lg:px-1',
                on ? 'text-ink' : 'text-ink-muted hover:text-ink',
              )}
            >
              <span
                aria-hidden
                data-glass-highlight={on ? '' : undefined}
                className={cn('pointer-events-none absolute inset-0 rounded-[inherit]', choiceMarker, !on && 'invisible')}
              />
              <span className={cn(
                'relative z-20 inline-flex max-w-full items-center justify-center gap-1.5 [&>svg]:size-4 [&>svg]:shrink-0',
                dense && 'min-[360px]:max-sm:text-small max-[360px]:text-label',
                narrow && 'min-[360px]:max-sm:text-label min-[360px]:max-sm:tracking-tight max-[360px]:tracking-tighter sm:max-lg:text-small',
                !iconOnly && 'max-sm:leading-4',
                dense && allIndex >= 0 && 'max-md:[overflow-wrap:anywhere]',
                wrap && 'max-lg:text-small max-lg:tracking-tight max-lg:flex-col max-lg:gap-0 max-lg:leading-4',
                (size === 'counted' || (dense && o.count != null)) && 'max-sm:flex-col max-sm:gap-0',
              )}>
                {o.label}
                {o.count != null && <span className={cn('tabular-nums', size === 'counted' && 'text-label leading-3.5')}>{o.count}</span>}
              </span>
            </button>
          );
        })}
      </ChoiceItems>
    </div>
  );
}
