import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

type DisclosureSummaryProps = ComponentPropsWithoutRef<'summary'> & {
  contentClassName?: string;
  secondary?: ReactNode;
};

/** Use as the first child of <details>. The native element owns focus, activation
 *  and expanded state. Only the immediate parent controls this indicator. */
export function DisclosureSummary({ children, className, contentClassName, secondary, ...props }: DisclosureSummaryProps) {
  return (
    <summary
      data-slot="disclosure-summary"
      className={cn(
        'flex min-w-0 cursor-pointer list-none flex-col justify-center gap-0.5 rounded-md py-1.5 text-sm font-medium leading-5 [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-brand [&::-webkit-details-marker]:hidden',
        className,
      )}
      {...props}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span className={cn('min-w-0 flex-1', contentClassName)}>{children}</span>
        <ChevronRight
          aria-hidden
          data-slot="disclosure-chevron"
          className="size-4 shrink-0 text-ink-muted motion-safe:transition-transform motion-safe:duration-150 [details[open]>summary>span>&]:rotate-90"
        />
      </span>
      {secondary != null && <span className="text-xs font-normal text-ink-muted">{secondary}</span>}
    </summary>
  );
}
