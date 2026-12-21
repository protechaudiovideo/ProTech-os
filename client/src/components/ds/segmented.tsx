// Segmented (docs/design-system/component-Segmented.md): switches between two to four views of the same list
// (Active / Delivered / Returns, Cards / List). Lives under the page title, full width on phones. More than four
// options, or options that are different places: use the page's tabs or a filter sheet instead.
//
// Filters use a solid sliding marker. The selected option keeps aria-pressed.
import { useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { useSelectionTravel } from '@/components/ui/sliding-highlight';

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: ReactNode;
  /** A count after the label ("Active 12"). */
  count?: number;
  testId?: string;
}

export interface SegmentedProps<T extends string = string> {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  /** What the switch chooses, for screen readers ("Package status"). */
  'aria-label': string;
  /** Full width on phones (default); `false` keeps it as wide as its labels. */
  fill?: boolean;
  className?: string;
  testId?: string;
}

export function Segmented<T extends string = string>({ options, value, onChange, fill = true, className, testId, ...rest }: SegmentedProps<T>) {
  if (import.meta.env.DEV && (options.length < 2 || options.length > 4)) {
    console.warn('Segmented: use 2 to 4 options; more than four belong in tabs or a filter sheet.');
  }
  const [node, root] = useState<HTMLDivElement | null>(null);
  useSelectionTravel(node, value);
  return (
    <div
      ref={root}
      role="group"
      aria-label={rest['aria-label']}
      className={cn('relative isolate inline-flex gap-[2px] rounded-xl bg-surface-sunk p-[3px]', fill && 'max-md:flex max-md:w-full', className)}
      data-testid={testId}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            data-testid={o.testId}
            className={cn(
              'inline-flex min-h-[38px] flex-1 items-stretch whitespace-nowrap rounded-lg p-0 text-[13px] font-medium leading-[18px]',
              'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand',
              on ? 'text-ink' : 'text-ink-muted hover:text-ink',
            )}
          >
            <span className="relative flex flex-1 items-center justify-center gap-1.5 rounded-[inherit] px-4">
              <span
                aria-hidden
                data-glass-highlight={on ? '' : undefined}
                className={cn('pointer-events-none absolute inset-0 rounded-[inherit] bg-surface shadow-card dark:bg-line', !on && 'invisible')}
              />
              <span className="relative z-20 inline-flex items-center gap-1.5">
                {o.label}
                {o.count != null && <span className={cn('tabular-nums', on ? 'text-ink-muted' : 'opacity-80')}>{o.count}</span>}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
