import { DialogButtonScope } from './button';
import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { motionStyle } from '@/components/ds/motion';
import { cn } from '@/lib/utils';
import { X } from 'lucide-react';
import { useOverlayLayers } from '@/components/ui/overlay-layers';
import { useDialogReturnFocus } from './dialog-focus';
import { paneClass, paneCloseClass, paneDescriptionClass, paneFooterClass, paneHeaderClass, paneTitleClass } from '@/components/ui/kit-styles';

const Dialog = DialogPrimitive.Root;

const DialogTrigger = DialogPrimitive.Trigger;

const DialogPortal = DialogPrimitive.Portal;

const DialogClose = DialogPrimitive.Close;

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, style, ...props }, ref) => (
  <DialogPrimitive.Overlay
    data-covers-bar=""
    style={{ ...motionStyle('centered'), ...style }}
    ref={ref}
    data-glass-skip=""
    className={cn(
      'fixed inset-0 z-50 bg-black/60 pt-motion-pair',
      useOverlayLayers().overlay,
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

/** Phones: the visible part of the screen while the on-screen keyboard is open (null on wider screens). */
function useVisualViewportFit(enabled: boolean) {
  const [fit, setFit] = React.useState<{ top: number; height: number } | null>(null);
  React.useEffect(() => {
    if (!enabled) return;
    const viewport = window.visualViewport;
    let frame = 0;
    const update = () => {
      if (window.innerWidth >= 640) {
        setFit(null);
        return;
      }
      setFit({ top: viewport?.offsetTop ?? 0, height: viewport?.height ?? window.innerHeight });
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active instanceof HTMLElement && active.closest('[role="dialog"]')) {
          active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      });
    };
    update();
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      cancelAnimationFrame(frame);
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [enabled]);
  return fit;
}

// Constrain scrolling forms to a stable viewport, and editors to the current visible
// window. The keyboard-aware inline fit still takes precedence when supplied.
const dialogViewport = {
  preview: 'h-[92dvh]', // design-exception: Keep document previews at a stable height during loading and zoom.
  small: 'max-h-[90svh]', // design-exception: Existing forms retain headroom with mobile browser controls expanded.
  dynamic: 'max-h-[90dvh]', // design-exception: Resizable forms follow the available viewport.
  compact: 'max-h-[88dvh]', // design-exception: Retain the larger outside inset for compact review dialogs.
} as const;

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    overlayClassName?: string;
    /** Keep dismissal first in keyboard order when the alternatives launch tools. */
    closeFirst?: boolean;
    viewport?: keyof typeof dialogViewport;
    inset?: 'none' | 'compact';
  }
>(({ className, children, viewport, inset, closeFirst, overlayClassName, style, onOpenAutoFocus, onCloseAutoFocus, ...props }, ref) => {
  const layers = useOverlayLayers();
  const focus = useDialogReturnFocus();
  const closeButton = (
    <DialogPrimitive.Close tabIndex={0} className={paneCloseClass}>
      <X strokeWidth={2.25} />
      <span className="sr-only">Close</span>
    </DialogPrimitive.Close>
  );
  const contentStyle = { ...motionStyle('centered'), ...style };
  const fit = useVisualViewportFit(!!layers.fitVisualViewport);
  return (
    <DialogPortal>
      <DialogOverlay className={overlayClassName} />
      <DialogPrimitive.Content
        ref={ref}
        onOpenAutoFocus={event => {
          focus.remember();
          onOpenAutoFocus?.(event);
        }}
        onCloseAutoFocus={onCloseAutoFocus ?? focus.restore}
        className={cn(
          // Design system: a 16px-cornered pane inset from the phone's edges (kit-styles paneClass), 20px padding.
          paneClass,
          'fixed left-[50%] top-[50%] z-50 grid w-[calc(100%-2rem)] max-w-lg max-h-[calc(100dvh-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 overflow-y-auto overscroll-contain rounded-2xl p-5',
          'pt-motion-pair pt-motion-center',
          layers.dialog,
          viewport && dialogViewport[viewport],
          inset === 'none' && 'p-0',
          inset === 'compact' && 'p-4',
          className,
        )}
        style={fit ? { ...contentStyle, top: fit.top + fit.height / 2, maxHeight: Math.max(0, fit.height - 24) } : contentStyle}
        {...props}
      >
        {closeFirst && closeButton}
        <DialogButtonScope.Provider value>{children}</DialogButtonScope.Provider>
        {!closeFirst && closeButton}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
});
DialogContent.displayName = DialogPrimitive.Content.displayName;

const DialogHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(paneHeaderClass, 'pr-8', className)}
    {...props}
  />
);
DialogHeader.displayName = 'DialogHeader';

const DialogFooter = ({
  layout = 'stacked',
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { layout?: 'stacked' | 'compact' }) => (
  <div
    data-dialog-actions={layout}
    className={cn(layout === 'compact' ? 'flex flex-wrap items-center justify-end gap-2 [&>button]:max-w-full [&>button]:whitespace-normal [&>button]:h-auto [&>button]:min-h-control-standard' : paneFooterClass, className)}
    {...props}
  />
);
DialogFooter.displayName = 'DialogFooter';

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn(paneTitleClass, className)}
    {...props}
  />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn(paneDescriptionClass, className)}
    {...props}
  />
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
};
