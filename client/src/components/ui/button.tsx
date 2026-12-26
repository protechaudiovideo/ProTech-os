import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cn } from '@/lib/utils';
import { cva, type VariantProps } from 'class-variance-authority';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg text-control font-semibold tracking-[-0.01em] transition-[background-color,box-shadow,filter] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-icon [&_svg]:shrink-0' +
    ' hover-elevate active-elevate-2',
  {
    variants: {
      variant: {
        // ProTech OS design system (D-45): Apple-style buttons. One solid blue primary per screen; secondary actions are
        // tinted (soft blue, or soft grey for neutral ones) with no outline; destructive is soft red. Buttons have capsule ends.
        default: 'btn-primary',
        destructive: 'bg-destructive/10 text-destructive dark:bg-destructive/20',
        // Neutral secondary (Cancel, filters, toolbar actions): soft grey fill, no outline.
        outline: 'bg-secondary text-secondary-foreground',
        // Secondary next to a primary: soft blue fill, blue text.
        secondary: 'bg-accent text-accent-foreground',
        // Keep photo controls legible over pale and dark images in either theme.
        media: 'bg-black/70 text-white hover:bg-black/80',
        ghost: 'bg-transparent hover:bg-surface-sunk',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'min-h-control-standard px-3 py-1.5',
        sm: 'min-h-control-compact px-3',
        // Short text actions beside a label or summary. Keep the shared type,
        // focus and touch behavior without reserving space for a filled button.
        inline: 'min-w-0 whitespace-normal p-0 [overflow-wrap:anywhere]',
        lg: 'min-h-control-prominent px-4',
        action: 'min-h-control-action whitespace-normal px-4 py-2 [overflow-wrap:anywhere]',
        icon: 'h-control-standard w-control-standard',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

// WebKit can skip implicit button stops when tabbing through a modal. Keep
// the surrounding app on the user's system defaults and preserve roving tabIndex.
export const DialogButtonScope = React.createContext(false);

export function useDialogTabIndex(asChild?: boolean) {
  const inDialog = React.useContext(DialogButtonScope);
  return inDialog && !asChild ? 0 : undefined;
}

/** Keep a single focusable target for buttons and links. */
export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  /** Use a square when the action shows only its icon. Labels retain their natural width. */
  iconOnly?: 'always' | 'below-sm' | 'dock';
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, iconOnly, asChild = false, children, ...props }, ref) => {
    const tabIndex = useDialogTabIndex(asChild);
    const Comp = asChild ? Slot : 'button';
    return (
      <Comp ref={ref} data-icon-layout={iconOnly ?? (size === 'icon' ? 'icon' : undefined)} tabIndex={tabIndex} data-clear-control={variant ?? 'default'}
        className={cn(buttonVariants({ variant, size }), className)} {...props}>
        {children}
      </Comp>
    );
  },
);
Button.displayName = 'Button';

export { Button, buttonVariants };
