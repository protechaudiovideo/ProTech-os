import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

type DisclosureSummaryProps = ComponentPropsWithoutRef<'summary'> & {
  /** Inline follows the surrounding type. Row is for standalone entries in a list. */
  density?: 'standard' | 'inline' | 'row';
  contentClassName?: string;
  secondary?: ReactNode;
};

/** Use as the first child of <details>. The native element owns focus, activation
 *  and expanded state. Only the immediate parent controls this indicator. */
export function DisclosureSummary({ children, className, contentClassName, secondary, density = 'standard', ...props }: DisclosureSummaryProps) {
  return (
    <summary
      data-slot="disclosure-summary"
      className={cn(
        'flex min-w-0 cursor-pointer list-none flex-col justify-center gap-0.5 rounded-md [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-brand [&::-webkit-details-marker]:hidden',
        density !== 'inline' && 'text-sm font-medium leading-5',
        density === 'standard' && 'py-1.5',
        density === 'row' && 'min-h-control-row py-2.5',
        className,
      )}
      {...props}
    >
      <DisclosureLabel contentClassName={contentClassName} secondary={secondary}>{children}</DisclosureLabel>
    </summary>
  );
}

type DisclosureButtonProps = ComponentPropsWithoutRef<'button'> & {
  expanded: boolean;
  secondary?: ReactNode;
};

/** Controlled sections, including those that a neighboring switch can open. */
export function DisclosureButton({ expanded, secondary, children, className, ...props }: DisclosureButtonProps) {
  return (
    <button
      type="button" aria-expanded={expanded}
      className={cn('group min-w-0 cursor-pointer rounded-md text-left outline-none! forced-colors:focus-visible:outline-auto!', className)}
      {...props}
    >
      <DisclosureLabel secondary={secondary} contentClassName="flex-initial font-medium group-focus-visible:underline group-focus-visible:underline-offset-4">
        {children}
      </DisclosureLabel>
    </button>
  );
}

function DisclosureLabel({ children, secondary, contentClassName }: Pick<DisclosureSummaryProps, 'children' | 'secondary' | 'contentClassName'>) {
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className={cn('min-w-0 flex-1 [overflow-wrap:anywhere]', contentClassName)}>{children}</span>
        <ChevronRight
          aria-hidden
          data-slot="disclosure-chevron"
          className="size-4 shrink-0 text-ink-muted motion-safe:transition-transform motion-safe:duration-150 [details[open]>summary>span>&]:rotate-90 [button[aria-expanded=true]>span>&]:rotate-90"
        />
      </span>
      {secondary != null && <span className="block text-xs font-normal text-ink-muted">{secondary}</span>}
    </>
  );
}
