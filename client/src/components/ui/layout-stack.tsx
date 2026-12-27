import { forwardRef, type ComponentPropsWithoutRef } from 'react';
import { cn } from '@/lib/utils';

// The parent owns the space between visible siblings. A conditional child can
// disappear without taking its neighbour's margin with it.
const gaps = { tight: 'gap-1', related: 'gap-2', group: 'gap-3', section: 'gap-4' } as const;
type LayoutProps = ComponentPropsWithoutRef<'div'> & { space?: keyof typeof gaps };

export const LayoutStack = forwardRef<HTMLDivElement, LayoutProps>(
  function LayoutStack({ space = 'group', className, ...rest }, ref) {
    return <div ref={ref} {...rest} data-layout-stack={space}
      className={cn('flex min-w-0 flex-col [&>[data-page-header]]:mb-0', gaps[space], className)} />;
  },
);

export const LayoutRow = forwardRef<HTMLDivElement, LayoutProps & { wrap?: boolean }>(
  function LayoutRow({ space = 'related', wrap = true, className, ...rest }, ref) {
    return <div ref={ref} {...rest} data-layout-row={space}
      className={cn('flex min-w-0 items-center', wrap && 'flex-wrap', gaps[space], className)} />;
  },
);
