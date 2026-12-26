// StatusBadge (docs/design-system/component-Badge.md): one to three words of status. Each tone has one meaning across
// the whole app, so a colour never says two things. Labels people make up (customer names, vendor tags) are neutral.
// At most one badge per row; a second fact goes in the row's meta line.
import type { HTMLAttributes, ReactNode } from 'react';
import { badgeShape } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export type StatusTone = 'ok' | 'warn' | 'danger' | 'info' | 'neutral';

/** What each tone means (component-Badge.md); the /design page lists these. */
export const STATUS_TONE_MEANING: Record<StatusTone, string> = {
  ok: 'Done, good: Delivered, Paid, In stock, Signed',
  warn: 'Waiting, needs a look soon: Waiting on vendor, Due Friday, Low stock',
  danger: 'Problem, late, failed: Overdue, Exception, Failed',
  info: 'Moving, in progress: In transit, Scheduled, Sent',
  neutral: 'Not started, inactive: Draft, Pending, Archived',
};

/** Ground and text for each tone; also used for list-row lead icons. */
export const toneClasses: Record<StatusTone, string> = {
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  danger: 'bg-danger-soft text-danger',
  info: 'bg-brand-soft text-brand-ink',
  neutral: 'bg-surface-sunk text-ink-muted',
};

/** Text colour alone for a tone (headline numbers, icons on surface). */
export const toneText: Record<StatusTone, string> = {
  ok: 'text-ok',
  warn: 'text-warn',
  danger: 'text-danger',
  info: 'text-brand-ink',
  neutral: 'text-ink-muted',
};

export interface StatusBadgeProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  tone?: StatusTone;
  density?: 'regular' | 'compact';
  children: ReactNode;
  /** The small dot before the label (on by default, as in components.css). */
  dot?: boolean;
  /** Allow long descriptive states to reflow on narrow screens. */
  wrap?: boolean;
  testId?: string;
}

export function StatusBadge({ tone = 'neutral', children, dot = true, density, wrap, className, testId, ...rest }: StatusBadgeProps) {
  return (
    <span
      {...rest}
      data-slot="badge"
      data-tone={tone}
      data-testid={testId}
      className={cn(badgeShape({ density, wrap }), toneClasses[tone], className)}
    >
      {dot && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />}
      {children}
    </span>
  );
}
