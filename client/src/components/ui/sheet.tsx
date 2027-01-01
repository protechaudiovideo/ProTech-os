'use client';

import * as React from 'react';
import * as SheetPrimitive from '@radix-ui/react-dialog';
import { motionStyle } from '@/components/ds/motion';
import { cn } from '@/lib/utils';
import { cva, type VariantProps } from 'class-variance-authority';
import { X } from 'lucide-react';
import { useOverlayLayers } from '@/components/ui/overlay-layers';
import { useDialogReturnFocus } from './dialog-focus';
import { paneCloseClass, paneDescriptionClass, paneFooterClass, paneHeaderClass, paneTitleClass } from '@/components/ui/kit-styles';

const Sheet = SheetPrimitive.Root;

const SheetTrigger = SheetPrimitive.Trigger;

const SheetClose = SheetPrimitive.Close;

const SheetPortal = SheetPrimitive.Portal;

const SheetOverlay = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Overlay>
>(({ className, style, ...props }, ref) => (
  <SheetPrimitive.Overlay
    data-covers-bar=""
    style={{ ...motionStyle('panel'), ...style }}
    className={cn(
      'fixed inset-0 z-50 bg-black/60 pt-motion-pair',
      useOverlayLayers().overlay,
      className,
    )}
    {...props}
    ref={ref}
  />
));
SheetOverlay.displayName = SheetPrimitive.Overlay.displayName;

const sheetVariants = cva(
  'fixed z-50 min-w-0 [overflow-wrap:anywhere] [&>*]:min-w-0 gap-4 border-line bg-surface p-5 text-ink shadow-lg pt-motion-pair',
  {
    variants: {
      side: {
        top: 'inset-x-0 top-0 rounded-b-2xl border-b pt-[calc(var(--top-row-center)-0.5rem)]',
        bottom:
          'inset-x-0 bottom-0 rounded-t-2xl border-t pb-[calc(1.25rem+env(safe-area-inset-bottom))]',
        left: 'inset-y-0 left-0 h-full w-3/4 border-r pt-[calc(var(--top-row-center)-0.5rem)] pb-[calc(1.25rem+env(safe-area-inset-bottom))]',
        right:
          'inset-y-0 right-0 h-full w-3/4 border-l pt-[calc(var(--top-row-center)-0.5rem)] pb-[calc(1.25rem+env(safe-area-inset-bottom))]',
      },
    },
    defaultVariants: {
      side: 'right',
    },
  },
);

interface SheetContentProps
  extends React.ComponentPropsWithoutRef<typeof SheetPrimitive.Content>,
    VariantProps<typeof sheetVariants> {
  /** False for a sheet without the dimmed backdrop (ProTrack's non-modal package sheet draws its own). */
  showOverlay?: boolean;
  /** Center a bottom sheet above phone widths without remounting its form on resize. */
  centeredFromSm?: boolean;
  /** A solid dark panel over media, independent of the user's app theme. */
  tone?: 'media';
}

const SheetContent = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Content>,
  SheetContentProps
>(({ side = 'right', className, children, showOverlay = true, centeredFromSm, tone, style, onOpenAutoFocus, onCloseAutoFocus, ...props }, ref) => {
  const focus = useDialogReturnFocus();
  return (
    <SheetPortal>
      {showOverlay && <SheetOverlay className={tone === 'media' ? 'print:hidden' : undefined} />}
      <SheetPrimitive.Content
        ref={ref}
        onOpenAutoFocus={event => {
          focus.remember();
          onOpenAutoFocus?.(event);
        }}
        onCloseAutoFocus={onCloseAutoFocus ?? focus.restore}
        data-pt-side={side ?? 'right'}
        style={{ ...motionStyle('panel'), ...style }}
        className={cn(sheetVariants({ side }), useOverlayLayers().dialog,
          centeredFromSm && side === 'bottom' && 'mx-auto max-w-xl sm:bottom-auto sm:top-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:border',
          tone === 'media' && 'dark bg-(--menu-surface-dark) print:hidden', className)}
        {...props}
      >
        <SheetPrimitive.Close className={cn(paneCloseClass, (side === 'left' || side === 'right' || side === 'top') && 'top-[calc(var(--top-row-center)-1rem)]')}>
          <X strokeWidth={2.25} />
          <span className="sr-only">Close</span>
        </SheetPrimitive.Close>
        {children}
      </SheetPrimitive.Content>
    </SheetPortal>
  );
});
SheetContent.displayName = SheetPrimitive.Content.displayName;

const SheetHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(paneHeaderClass, 'pr-8', className)}
    {...props}
  />
);
SheetHeader.displayName = 'SheetHeader';

const SheetFooter = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(paneFooterClass, className)}
    {...props}
  />
);
SheetFooter.displayName = 'SheetFooter';

const SheetTitle = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Title>
>(({ className, ...props }, ref) => (
  <SheetPrimitive.Title
    ref={ref}
    className={cn(paneTitleClass, className)}
    {...props}
  />
));
SheetTitle.displayName = SheetPrimitive.Title.displayName;

const SheetDescription = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Description>
>(({ className, ...props }, ref) => (
  <SheetPrimitive.Description
    ref={ref}
    className={cn(paneDescriptionClass, className)}
    {...props}
  />
));
SheetDescription.displayName = SheetPrimitive.Description.displayName;

export {
  Sheet,
  SheetPortal,
  SheetOverlay,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
};
