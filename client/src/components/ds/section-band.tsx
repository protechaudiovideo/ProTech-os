// SectionBand and BandStack (docs/design-system/component-SectionBand.md): how a detail page (a job, a customer, a
// package) is divided. On phones, full-width white bands separated by an 8px surface-sunk gap, each with a title, an
// optional short status at its right ("12 of 14 on site") and an optional ghost action. On desktop the same bands are
// cards in two columns. One topic per band: Instructions, Equipment, Schedule, Photos, Money, History.
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface BandStackProps {
  children: ReactNode;
  /** Run the bands edge to edge on phones (out of the shell's 16px gutter). On by default. */
  bleed?: boolean;
  /** One column on desktop too (for narrow pages). */
  single?: boolean;
  className?: string;
  testId?: string;
}

export function BandStack({ children, bleed = true, single = false, className, testId }: BandStackProps) {
  return (
    <div
      className={cn(
        'grid grid-cols-1 gap-2 bg-surface-sunk md:gap-4 md:bg-transparent',
        bleed && 'max-md:-mx-4',
        !single && 'md:grid-cols-2 md:items-start',
        className,
      )}
      data-testid={testId}
    >
      {children}
    </div>
  );
}

export interface SectionBandProps {
  title: ReactNode;
  /** Short status at the right of the title ("12 of 14 on site"). */
  status?: ReactNode;
  /** A ghost action at the right ("Add", "View all"). */
  action?: ReactNode;
  children?: ReactNode;
  /** Spans both desktop columns. */
  wide?: boolean;
  className?: string;
  testId?: string;
}

export function SectionBand({ title, status, action, children, wide, className, testId }: SectionBandProps) {
  return (
    <section
      className={cn('min-w-0 bg-surface p-4 md:rounded-xl md:border md:border-line md:p-5 md:shadow-card', wide && 'md:col-span-2', className)}
      data-testid={testId}
    >
      <div className="mb-2 flex min-h-8 items-center justify-between gap-3">
        <h2 className="truncate text-heading text-ink">{title}</h2>
        {(status || action) && (
          <div className="flex shrink-0 items-center gap-2">
            {status && <span className="text-small text-ink-muted">{status}</span>}
            {action}
          </div>
        )}
      </div>
      {children}
    </section>
  );
}
