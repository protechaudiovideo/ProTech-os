import * as React from 'react';
import { cn } from '@/lib/utils';
import { cva, type VariantProps } from 'class-variance-authority';

const badgeVariants = cva(
  // Design system: small and calm, like StatusBadge (components/ds/status-badge.tsx): 12px medium text on a soft
  // ground, 6px corners, never wraps. The four variants keep their names; their colours are toned down.
  'whitespace-nowrap inline-flex shrink-0 items-center gap-1 rounded-[6px] border px-2 py-0.5 text-[12px] font-medium leading-4 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3 [&_svg]:shrink-0' +
    ' hover-elevate ',
  {
    variants: {
      variant: {
        // Soft brand (was solid blue): information, counts, "new".
        default: 'border-transparent bg-brand-soft text-brand-ink',
        // Neutral grey.
        secondary: 'border-transparent bg-secondary text-ink-muted',
        // Soft red (was solid red): a problem.
        destructive: 'border-transparent bg-danger-soft text-danger',
        // A hairline edge only, for labels people make up.
        outline: 'border-line text-ink-muted',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <div className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}

export { Badge, badgeVariants };
