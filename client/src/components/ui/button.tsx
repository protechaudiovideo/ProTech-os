import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cn } from '@/lib/utils';
import { actionSurfaceClass, type ActionSurface } from './action-surface';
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
        // Existing action rows line up with fixed row links, including on coarse pointers.
        row: 'min-h-control-row! px-3 whitespace-normal [overflow-wrap:anywhere]',
        action: 'min-h-control-action whitespace-normal px-4 py-2 [overflow-wrap:anywhere]',
        // Existing in-row +/- controls and inline help icon. Do not use for toolbar actions.
        // Captioned options share the row width and shrink equally on narrow phones.
        tile: 'w-20 min-w-0 aspect-square flex-col p-0 [&_svg]:size-6',
        step: 'min-h-0 size-7 p-0 max-md:size-control-prominent shrink-0',
        micro: 'min-h-0 size-6 p-0 shrink-0',
        icon: 'h-control-standard w-control-standard shrink-0',
      },
      // Tight groups keep the same height and type scale as their peers.
      inset: { standard: 'px-3', compact: 'px-2', tight: 'px-1', flush: 'px-0' },
      // Label emphasis on ghost actions is independent of the button surface.
      tone: {
        muted: 'text-ink-muted',
        'quiet-delete': 'text-ink-muted hover:text-destructive',
        brand: 'text-brand',
        destructive: 'text-destructive',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

// Keep either axis from collapsing when the sibling is a long name or a search field.
// Responsive actions keep their label and the responsive rule in clear-control.css.
const iconBox = {
  sm: 'size-control-compact',
  default: 'size-control-standard',
  icon: 'size-control-standard',
  lg: 'size-control-prominent',
  row: 'size-control-row',
  action: 'size-control-action',
  inline: undefined,
  tile: undefined,
  step: undefined,
  micro: undefined,
} satisfies Record<NonNullable<VariantProps<typeof buttonVariants>['size']>, string | undefined>;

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
  /** Structural controls inherit their host's geometry instead of a standalone button shape. */
  surface?: ActionSurface;
  /** Use a square when the action shows only its icon. Labels retain their natural width. */
  iconOnly?: 'always' | 'below-sm';
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, inset, tone, iconOnly, surface, asChild = false, children, ...props }, ref) => {
    const tabIndex = useDialogTabIndex(asChild);
    const Comp = asChild ? Slot : 'button';
    if (surface) {
      return (
        <Comp ref={ref} tabIndex={tabIndex} data-action-surface={surface}
          className={cn(actionSurfaceClass(surface, size), className)} {...props}>
          {children}
        </Comp>
      );
    }
    return (
      <Comp ref={ref} data-icon-layout={iconOnly ?? (size === 'icon' ? 'icon' : undefined)} tabIndex={tabIndex} data-clear-control={variant ?? 'default'}
        className={cn(buttonVariants({ variant, size, inset, tone }), iconOnly === 'always' && iconBox[size ?? 'default'], className)} {...props}>
        {children}
      </Comp>
    );
  },
);
Button.displayName = 'Button';

export { Button, buttonVariants };
