import { listSurface, rowDividers, rowPad } from '@/components/ui/collection-styles';
// Page-level layout pieces for the money, service, purchasing, parking, auto SMS and admin screens: grouped sections
// in the iOS Settings manner (a small muted title over a plain white group with hairline dividers, no card chrome),
// a slim inline row of headline numbers instead of stat tiles, and a one-row scrolling filter bar instead of filter
// boxes that wrap. Built from the design-system tokens (docs/design-system/README.md); components/ds stays untouched.
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** A grouped section: an optional small title (and an action at its right), then a white group. */
export function Section({ title, action, children, className, bodyClassName, testId, bodyTestId, plain }: {
  title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string; testId?: string; bodyTestId?: string;
  /** No white group: the children sit straight on the page (for tables that bring their own surface). */
  plain?: boolean;
}) {
  return (
    <section className={cn('min-w-0', className)} data-testid={testId}>
      {(title || action) && (
        <div className="flex min-h-7 flex-wrap items-end justify-between gap-x-3 gap-y-1 px-1 pb-1.5">
          {title && <h2 className="text-[13px] font-semibold leading-[18px] text-ink-muted">{title}</h2>}
          {action && <div className="flex flex-wrap items-center gap-1.5">{action}</div>}
        </div>
      )}
      <div className={cn(!plain && listSurface, bodyClassName)} data-testid={bodyTestId}>{children}</div>
    </section>
  );
}

/** Padded content inside a Section. */
export function Pad({ children, className, testId }: { children: ReactNode; className?: string; testId?: string }) {
  return <div className={cn('space-y-3 px-4 py-3 text-sm', className)} data-testid={testId}>{children}</div>;
}

/** Rows with hairlines between them, inside a Section. */
export const rows = rowDividers;
/** One row: text at the left, value or controls at the right. */
export const row = 'flex min-h-11 w-full min-w-0 items-center justify-between gap-3 text-left text-sm ' + rowPad;
/** A row that opens something. */
export const rowLink = `${row} text-inherit no-underline hover:bg-surface-sunk/60 active:bg-surface-sunk`;

export interface Stat { label: ReactNode; value: ReactNode; testId?: string; tone?: 'bad' | 'warn' | 'good' }

/** Headline numbers in one slim row (number over label, hairlines between); scrolls sideways when it does not fit. */
export function StatLine({ items, className, wrap = false }: { wrap?: boolean; items: ReadonlyArray<Stat>; className?: string }) {
  return (
    <div className={cn('no-scrollbar -mx-4 mb-4 overflow-x-auto px-4 sm:mx-0 sm:px-0', wrap && 'max-lg:mb-2', className)}>
      <dl className={cn('flex w-max min-w-full divide-x divide-line rounded-xl bg-surface py-2 ring-1 ring-line/70',
        wrap && 'max-lg:grid max-lg:w-full max-lg:grid-cols-2 max-lg:gap-y-1 max-lg:divide-x-0 max-lg:[&_*]:whitespace-normal max-lg:[overflow-wrap:anywhere]')}>
        {items.map((s, i) => (
          <div key={i} className={cn('min-w-0 flex-1 px-3',
            wrap && i === items.length - 1 && items.length % 2 === 1 && 'max-lg:col-span-2 max-lg:flex max-lg:flex-wrap max-lg:items-baseline max-lg:gap-x-2')}>
            <dd className={cn('whitespace-nowrap text-[15px] font-semibold leading-5 tabular-nums', s.tone === 'bad' ? 'text-danger' : s.tone === 'warn' ? 'text-warn' : s.tone === 'good' ? 'text-ok' : 'text-ink')} data-testid={s.testId}>{s.value}</dd>
            <dt className="whitespace-nowrap text-[11px] leading-4 text-ink-muted">{s.label}</dt>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** One row of filters that scrolls sideways on phones instead of wrapping into boxes. */
export function FilterBar({ children, className, testId, wrap = false }: { wrap?: boolean; children: ReactNode; className?: string; testId?: string }) {
  return (
    <div className={cn('no-scrollbar -mx-4 mb-3 overflow-x-auto px-4 sm:mx-0 sm:px-0', className)}>
      <div className={cn('flex w-max min-w-full items-center gap-1.5 [&>*]:shrink-0',
        wrap && 'max-lg:grid max-lg:w-full max-lg:grid-cols-2 max-lg:[&>label]:h-9 max-lg:[&>label]:min-w-0 max-lg:[&>label]:px-1.5 max-sm:[&_select]:pr-5! max-sm:[&_select]:bg-[position:right_0_center]! max-lg:[&>label>:last-child]:flex-1 max-lg:[&>label:focus-within]:ring-1 max-lg:[&>label:focus-within]:ring-ring')} data-testid={testId}>{children}</div>
    </div>
  );
}

/** A filter control's pill (a select, a date, a search box): soft grey, 32px tall, label inside at the left. */
export const pill = 'inline-flex h-8 items-center gap-1.5 rounded-lg bg-surface-sunk px-2.5 text-[13px] text-ink';
/** The control inside a pill (select or input): no chrome of its own. */
export const pillControl = 'h-8 min-w-0 bg-transparent text-[13px] font-medium text-ink outline-none focus-visible:outline-none';
/** A native select styled as a compact pill. */
export const pillSelect = `${pill} cursor-pointer appearance-none pr-6 font-medium bg-[length:12px] bg-[right_8px_center] bg-no-repeat bg-[url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%238b949e' stroke-width='2.5'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E")] focus-visible:outline-2 focus-visible:outline-brand`;
/** A search input styled as a pill. */
export const pillInput = `${pill} w-44 min-w-0 font-normal placeholder:text-ink-muted outline-none focus-visible:outline-2 focus-visible:outline-brand`;

/** A toned-down status pill: small, soft, 11px text. */
export function Tag({ tone = 'muted', children, testId, className, ...rest }: { tone?: 'muted' | 'warn' | 'bad' | 'good' | 'info' | 'violet' | 'indigo' | 'teal'; children: ReactNode; testId?: string; className?: string; 'data-testid'?: string }) {
  return <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-px text-[11px] font-medium leading-4 [&_svg]:size-3', TAG[tone], className)} data-testid={testId ?? rest['data-testid']}>{children}</span>;
}

export const TAG = {
  muted: 'bg-surface-sunk text-ink-muted',
  warn: 'bg-warn-soft text-warn',
  bad: 'bg-danger-soft text-danger',
  good: 'bg-ok-soft text-ok',
  info: 'bg-brand-soft text-brand-ink',
  violet: 'bg-violet-500/10 text-violet-700 dark:text-violet-300',
  indigo: 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300',
  teal: 'bg-teal-500/10 text-teal-700 dark:text-teal-300',
} as const;

/** A compact field: small label over the control. */
export function Field({ label, htmlFor, children, className }: { label: ReactNode; htmlFor?: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('grid gap-1', className)}>
      <label htmlFor={htmlFor} className="text-[12px] font-medium leading-4 text-ink-muted">{label}</label>
      {children}
    </div>
  );
}

/** Native select in forms (compact, matches inputs). */
export const formSelect = 'h-9 w-full rounded-lg border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
