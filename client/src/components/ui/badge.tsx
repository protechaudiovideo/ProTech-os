import * as React from 'react';
import { cn } from '@/lib/utils';
import { cva, type VariantProps } from 'class-variance-authority';

/** Shared by Badge, StatusBadge and compact Tag. Short statuses stay together.
 *  Use wrap for explanatory copy or labels supplied by the user. */
const badgeBase = 'inline-flex items-center gap-1 rounded-[6px] font-medium [&_svg]:size-3 [&_svg]:shrink-0';
const shapeVariants = {
  density: {
    // Keep leading after font size so cn() preserves the 16px line box.
    regular: 'px-2 py-0.5 text-[12px] leading-4',
    compact: 'px-1.5 py-px text-[11px] leading-4',
  },
  wrap: {
    true: 'min-w-0 max-w-full whitespace-normal [overflow-wrap:anywhere]',
    false: 'shrink-0 whitespace-nowrap',
  },
};
const shapeDefaults = { density: 'regular', wrap: false } as const;
export const badgeShape = cva(badgeBase, { variants: shapeVariants, defaultVariants: shapeDefaults });

const badgeVariants = cva(
  [badgeBase, 'border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring hover-elevate'],
  {
    variants: {
      ...shapeVariants,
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
      ...shapeDefaults,
      variant: 'default',
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, density, wrap, ...props }: BadgeProps) {
  return (
    <div data-slot="badge" className={cn(badgeVariants({ variant, density, wrap }), className)} {...props} />
  );
}

export { Badge, badgeVariants };
