import { peerRow } from '@/components/ui/peer-row';
import { Segmented } from '@/components/ds/segmented';
import { GroupSection, type GroupSectionProps } from '@/components/ds/list';
import { Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import type { ChangeEventHandler, ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Grouped detail rows default to hairlines and may have a muted trailing label. */
export function Group({ aside, divided = true, ...props }: Omit<GroupSectionProps, 'action' | 'bodyAs'> & { aside?: ReactNode }) {
  const action = aside && <div className="flex min-w-0 flex-wrap items-center gap-2 text-small text-ink-muted">{aside}</div>;
  return <GroupSection {...props} action={action} divided={divided} />;
}

/** A label on the left and its value on the right (wraps under it when long), as in iOS Settings. */
export function FactRow({ label, children, testId }: { label: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <div className="flex min-h-11 flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-3 py-2 text-sm" data-testid={testId}>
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
  peerRow('commands'),
  'mb-4 gap-1.5 max-md:grid-cols-2 md:max-lg:grid-cols-4 [&>details]:col-span-full [&>span]:col-span-full',
  '[&_:is(a,button)]:min-w-0 [&_:is(a,button)]:min-h-8 [&_:is(a,button)]:[--control-leading:var(--text-label--line-height)] [&_:is(a,button)]:whitespace-normal [&_:is(a,button)]:px-1 [&_:is(a,button)]:py-0',
);

/**
 * A filter as a small segmented switch (instead of a select box), for a page's one-line filter bar. Several sit in a
 * `filterBar` row that scrolls sideways on phones.
 */
export function FilterSwitch<T extends string>({ value, onChange, options, label, testId, mobileSummary }: {
  mobileSummary?: ReactNode;
  value: T; onChange: (v: T) => void; options: ReadonlyArray<{ value: T; label: string; testId?: string }>; label: string; testId?: string;
}) {
  return (
    <Segmented mobileSummary={mobileSummary} aria-label={label} value={value} onChange={onChange} options={options} testId={testId}
      fill={false} className="flex shrink-0" />
  );
}

export const filterBar = 'no-scrollbar -mx-4 flex items-center gap-2 overflow-x-auto px-4 md:mx-0 md:flex-wrap md:overflow-visible md:px-0';

// Keep directory filters visible together, even with four status choices and a stage picker.
export const directoryFilters = 'flex flex-col gap-2 max-md:[&>div]:w-full md:flex-row md:flex-wrap md:items-center';

export function DirectorySearch({ label, hint, value, onChange, testId, className }: {
  label: string; hint: string; value: string; onChange: ChangeEventHandler<HTMLInputElement>; testId: string; className?: string;
}) {
  return (
    <div className={cn('relative flex min-w-0 flex-1 items-center', className)}>
      <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input type="search" value={value} onChange={onChange} leadingIconInset
        placeholder={label} aria-label={label} title={hint} data-testid={testId} />
    </div>
  );
}
