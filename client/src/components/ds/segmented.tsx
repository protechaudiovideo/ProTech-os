// Segmented (docs/design-system/component-Segmented.md): switches between two to four views of the same list
// (Active / Delivered / Returns, Cards / List). Lives under the page title, full width on phones. More than four
// options, or options that are different places: use the page's tabs or a filter sheet instead.
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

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
  return (
    <div
      role="group"
      aria-label={rest['aria-label']}
      className={cn('inline-flex gap-[2px] rounded-xl bg-surface-sunk p-[3px]', fill && 'max-md:flex max-md:w-full', className)}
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
              'inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-4 text-[13px] font-medium leading-[18px]',
              'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand',
              on ? 'bg-surface text-ink shadow-card dark:bg-line' : 'text-ink-muted hover:text-ink',
            )}
          >
            {o.label}
            {o.count != null && <span className={cn('tabular-nums', on ? 'text-ink-muted' : 'opacity-80')}>{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
