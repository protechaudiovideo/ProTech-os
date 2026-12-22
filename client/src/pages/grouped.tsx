// Grouped sections (iOS Settings style) for Today, My day, Inbox, Notifications and the Customers screens: a small
// muted header above one plain surface with hairlines between rows, instead of a boxed card that carries its own
// big heading. Same look as the design system's ListGroup, for content that is not a list of ListRows.
import { Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import type { ChangeEventHandler, ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function Group({
  title, aside, children, className, bodyClassName, testId, divided = true, as: Tag = 'section',
}: {
  title?: ReactNode;
  /** At the right of the header: a count, a short status or a small ghost action. */
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  testId?: string;
  /** Hairlines between the direct children (default on). */
  divided?: boolean;
  as?: 'section' | 'div';
}) {
  return (
    <Tag className={cn('min-w-0', className)} data-testid={testId}>
      {(title || aside) && (
        <div className="flex min-h-7 items-end justify-between gap-3 px-1 pb-1.5">
          {title && <h2 className="min-w-0 text-small font-semibold text-ink-muted">{title}</h2>}
          {aside && <div className="flex shrink-0 items-center gap-2 text-small text-ink-muted">{aside}</div>}
        </div>
      )}
      <div data-glass-off="" className={cn('overflow-hidden rounded-xl border border-line bg-surface', divided && 'divide-y divide-line', bodyClassName)}>
        {children}
      </div>
    </Tag>
  );
}

/** A label on the left and its value on the right (wraps under it when long), as in iOS Settings. */
export function FactRow({ label, children, testId }: { label: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <div className="flex min-h-11 flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-4 py-2.5 text-[15px] leading-[22px]" data-testid={testId}>
      <dt className="shrink-0 text-ink-muted">{label}</dt>
      <dd className="min-w-0 break-words text-right text-ink">{children}</dd>
    </div>
  );
}

/** A plain muted line inside a group (empty states, notes). */
export function GroupNote({ children, className, testId }: { children: ReactNode; className?: string; testId?: string }) {
  return <p className={cn('px-4 py-3 text-small text-ink-muted', className)} data-testid={testId}>{children}</p>;
}

/**
 * A page's row of secondary actions under its title: small solid buttons that wrap onto a second line when they
 * don't fit (instead of stacks of big buttons). They never scroll off screen, so every action stays visible (D-48).
 */
export const actionRow = cn(
  'mb-4 flex flex-wrap items-center gap-1.5',
  '[&>*]:shrink-0 [&_:is(a,button)]:min-h-8 [&_:is(a,button)]:rounded-lg [&_:is(a,button)]:px-3 [&_:is(a,button)]:py-1 [&_:is(a,button)]:text-[13px] [&_svg]:size-3.5',
);

/**
 * A filter as a small segmented switch (instead of a select box), for a page's one-line filter bar. Several sit in a
 * `filterBar` row that scrolls sideways on phones.
 */
export function FilterSwitch<T extends string>({ value, onChange, options, label, testId }: {
  value: T; onChange: (v: T) => void; options: ReadonlyArray<{ value: T; label: string; testId?: string }>; label: string; testId?: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex shrink-0 gap-[2px] rounded-[10px] bg-surface-sunk p-[2px]" data-testid={testId}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            className={cn(
              'min-h-8 whitespace-nowrap rounded-lg px-3 text-[13px] font-medium leading-[18px] focus-visible:outline-2 focus-visible:outline-brand',
              on ? 'bg-surface text-ink shadow-card dark:bg-line' : 'text-ink-muted hover:text-ink',
            )}
            data-testid={o.testId}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export const filterBar = 'no-scrollbar -mx-4 flex items-center gap-2 overflow-x-auto px-4 md:mx-0 md:flex-wrap md:overflow-visible md:px-0';

// Keep directory filters visible together, even with four status choices and a stage picker.
export const directoryFilters = 'flex flex-col gap-2 max-md:[&>div>button]:h-11 max-md:[&>div>button]:flex-auto max-md:[&>div>button]:px-1 md:flex-row md:flex-wrap md:items-center';

export function DirectorySearch({ label, hint, value, onChange, testId, className }: {
  label: string; hint: string; value: string; onChange: ChangeEventHandler<HTMLInputElement>; testId: string; className?: string;
}) {
  return (
    <div className={cn('relative', className)}>
      <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input type="search" value={value} onChange={onChange} className="pl-8 max-md:h-11"
        placeholder={label} aria-label={label} title={hint} data-testid={testId} />
    </div>
  );
}
