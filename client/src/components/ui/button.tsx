import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cn } from '@/lib/utils';
import { cva, type VariantProps } from 'class-variance-authority';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-[14px] font-semibold tracking-[-0.01em] transition-[background-color,box-shadow,filter] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0' +
    ' hover-elevate active-elevate-2',
  {
    variants: {
      variant: {
        // ProTech OS design system (D-45): Apple-style buttons. One solid blue primary per screen; secondary actions are
        // tinted (soft blue, or soft grey for neutral ones) with no outline; destructive is soft red. Corners are 12px
        // (rounded-lg is var(--radius)).
        default: 'btn-primary',
        destructive: 'bg-destructive/10 text-destructive dark:bg-destructive/20',
        // Neutral secondary (Cancel, filters, toolbar actions): soft grey fill, no outline.
        outline: 'bg-secondary text-secondary-foreground',
        // Secondary next to a primary: soft blue fill, blue text.
        secondary: 'bg-accent text-accent-foreground',
        ghost: 'border border-transparent',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'min-h-9 px-4 py-2',
        sm: 'min-h-8 rounded-lg px-3 text-[13px]',
        lg: 'min-h-10 rounded-lg px-6 text-[15px]',
        action: 'min-h-12 whitespace-normal px-4 py-2 text-base [overflow-wrap:anywhere]',
        icon: 'h-9 w-9',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

/** Action buttons always use solid design tokens, including links rendered through Slot. */
export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return <Comp ref={ref} className={cn(buttonVariants({ variant, size }), className)} {...props} />;
  },
);
Button.displayName = 'Button';

export { Button, buttonVariants };
