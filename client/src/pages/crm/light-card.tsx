// The Customers and job screens' cards, toned down (Ben, Dec 14): the same Card, CardHeader, CardTitle and
// CardContent the screens already use, drawn as a flat grouped surface (hairline, 12px corners, no shadow, tighter
// padding) so a page reads as clean grouped sections instead of a stack of heavy boxes. The shared kit
// (components/ui/card) is unchanged; only these screens import this.
import * as React from 'react';
import { cn } from '@/lib/utils';

export const Card = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(({ className, ...props }, ref) => (
  <div ref={ref} data-glass-off="" className={cn('min-w-0 rounded-xl border border-line bg-surface text-ink', className)} {...props} />
));
Card.displayName = 'Card';

export const CardHeader = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(({ className, ...props }, ref) => (
  <div ref={ref} className={cn('flex flex-col space-y-1 px-4 pb-2 pt-3', className)} {...props} />
));
CardHeader.displayName = 'CardHeader';

export const CardTitle = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(({ className, ...props }, ref) => (
  <div ref={ref} className={cn('text-[15px] font-semibold leading-5 text-ink', className, 'text-[15px]')} {...props} />
));
CardTitle.displayName = 'CardTitle';

export const CardDescription = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(({ className, ...props }, ref) => (
  <div ref={ref} className={cn('text-small text-ink-muted', className)} {...props} />
));
CardDescription.displayName = 'CardDescription';

export const CardContent = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(({ className, ...props }, ref) => (
  <div ref={ref} className={cn('px-4 pb-3.5 pt-0', className)} {...props} />
));
CardContent.displayName = 'CardContent';
