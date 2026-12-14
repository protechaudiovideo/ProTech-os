import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cn } from '@/lib/utils';
import { cva, type VariantProps } from 'class-variance-authority';
import { GlassLayer, useGlassHost } from '@/components/ui/glass';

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
        // @replit changed sizes
        default: 'min-h-9 px-4 py-2',
        sm: 'min-h-8 rounded-lg px-3 text-[13px]',
        lg: 'min-h-10 rounded-lg px-6 text-[15px]',
        icon: 'h-9 w-9',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

/** Glass buttons answer the pointer themselves (they swell and grow): the plain CSS hover and press overlays are off. */
const GLASS_FEEDBACK = 'no-default-hover-elevate no-default-active-elevate';

/**
 * Liquid Glass (D-46, components/ui/glass.tsx): which buttons are glass. Each is tinted glass in its own fill colour
 * (the kit's `tinted` material reads the button's CSS background), so its text keeps the colour pairs of the
 * design system: primary in the brand blue, secondary in soft brand, outline in the neutral soft grey, destructive
 * in soft red. Ghost and link buttons stay plain CSS, and so do the small sizes (`sm`, `icon`): they sit in dense
 * toolbars and rows. A button inside a table row, a ListRow or `data-glass-off` stays plain too, so a long list never
 * carries a glass layer per row; `glass={false}` opts a single button out.
 */
const GLASS_VARIANTS = new Set(['default', 'destructive', 'outline', 'secondary']);
const GLASS_SIZES = new Set(['default', 'lg']);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  /** `false`: plain CSS even where the button would be glass. */
  glass?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, glass = true, children, ...props }, ref) => {
    const wanted = glass && GLASS_VARIANTS.has(variant ?? 'default') && GLASS_SIZES.has(size ?? 'default');
    const { on, ref: setRef, covered } = useGlassHost<HTMLButtonElement>(wanted, ref);
    const Comp = asChild ? Slot : 'button';
    // The glass layer must be the host's first child (on the slotted element with asChild).
    const layer = on ? <GlassLayer material="tinted" pull={false} disabled={covered} /> : null;
    let content: React.ReactNode;
    if (asChild && React.isValidElement<{ children?: React.ReactNode }>(children)) {
      content = React.cloneElement(children, undefined, layer, children.props.children);
    } else {
      content = (
        <>
          {layer}
          {children}
        </>
      );
    }
    return (
      <Comp
        className={cn(buttonVariants({ variant, size }), on && GLASS_FEEDBACK, className)}
        ref={setRef}
        data-glass-host={on ? '' : undefined}
        data-glass-button={on ? '' : undefined}
        {...props}
      >
        {content}
      </Comp>
    );
  },
);
Button.displayName = 'Button';

export { Button, buttonVariants };
