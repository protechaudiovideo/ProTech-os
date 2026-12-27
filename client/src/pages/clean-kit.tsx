import { FieldStack } from '@/components/ui/field-stack';
import { badgeShape } from '@/components/ui/badge';
import { toneClasses } from '@/components/ds/status-badge';
import { rowDividers, rowPad } from '@/components/ui/collection-styles';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export { GroupSection as Section } from '@/components/ds/list';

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
export function StatLine({ items, className, wrap = false }: { wrap?: boolean | 'narrow'; items: ReadonlyArray<Stat>; className?: string }) {
  return (
    <div className={cn('no-scrollbar -mx-4 mb-4 overflow-x-auto px-4 sm:mx-0 sm:px-0', wrap && 'max-lg:mb-2', wrap === 'narrow' && '@container', className)}>
      <dl className={cn('flex w-max min-w-full divide-x divide-line rounded-xl bg-surface py-2 ring-1 ring-line/70',
        wrap === 'narrow' && 'max-sm:grid max-sm:w-full max-sm:grid-cols-4 max-sm:@max-xs:grid-cols-2 max-sm:gap-y-1 max-sm:@max-xs:divide-x-0 max-sm:[&_dd]:whitespace-normal max-sm:[&_dd]:[overflow-wrap:anywhere] max-sm:[&>div]:px-1.5',
        wrap === true && 'max-lg:grid max-lg:w-full max-lg:grid-cols-2 max-lg:gap-y-1 max-lg:divide-x-0 max-lg:[&_*]:whitespace-normal max-lg:[overflow-wrap:anywhere]')}>
        {items.map((s, i) => (
          <div key={i} className={cn('min-w-0 flex-1 px-3',
            wrap === true && i === items.length - 1 && items.length % 2 === 1 && 'max-lg:col-span-2 max-lg:flex max-lg:flex-wrap max-lg:items-baseline max-lg:gap-x-2')}>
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
export const pill = 'kit-filter inline-flex h-8 min-w-0 items-center gap-1.5 px-2.5 text-sm text-ink';

/** Compact status, category or free-form label within a dense row. */
export function Tag({ tone = 'muted', children, testId, className, ...rest }: { tone?: keyof typeof TAG; children: ReactNode; testId?: string; className?: string; 'data-testid'?: string }) {
  return <span data-slot="badge" className={cn(badgeShape({ density: 'compact', wrap: true }), 'shrink-0', TAG[tone], className)} data-testid={testId ?? rest['data-testid']}>{children}</span>;
}

export const TAG = {
  muted: toneClasses.neutral,
  warn: toneClasses.warn,
  bad: toneClasses.danger,
  good: toneClasses.ok,
  info: toneClasses.info,
  violet: 'bg-violet-500/10 text-violet-700 dark:text-violet-300',
  indigo: 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300',
  teal: 'bg-teal-500/10 text-teal-700 dark:text-teal-300',
} as const;

/** A compact field: small label over the control. */
export function Field({ label, htmlFor, children, className }: { label: ReactNode; htmlFor?: string; children: ReactNode; className?: string }) {
  return (
    <FieldStack className={className}>
      <label htmlFor={htmlFor} className="text-label text-ink-muted">{label}</label>
      {children}
    </FieldStack>
  );
}
