import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { motionStyle } from '@/components/ds/motion';
import { cn } from '@/lib/utils';
import { X } from 'lucide-react';
import { useOverlayLayers } from '@/components/ui/overlay-layers';
import { GlassSurfaceLayer, useGlassPane } from '@/components/ui/glass';
import { paneClass, paneCloseClass, paneDescriptionClass, paneFooterClass, paneHeaderClass, paneTitleClass } from '@/components/ui/kit-styles';

const Dialog = DialogPrimitive.Root;

const DialogTrigger = DialogPrimitive.Trigger;

const DialogPortal = DialogPrimitive.Portal;

const DialogClose = DialogPrimitive.Close;

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    data-covers-bar=""
    ref={ref}
    // The glass of the pane pictures the page as it is, not its dim.
    data-glass-skip=""
    className={cn(
      'fixed inset-0 z-50 bg-black/60 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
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

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & { overlayClassName?: string; motionPreset?: 'centered' }
>(({ className, children, overlayClassName, motionPreset, style, ...props }, ref) => {
  const layers = useOverlayLayers();
  const timing = motionPreset && motionStyle(motionPreset);
  const contentStyle = timing ? { ...timing, ...style } : style;
  const fit = useVisualViewportFit(!!layers.fitVisualViewport);
  // Liquid Glass (D-46): a frosted glass pane while its content fits; a dialog that scrolls (a long form) stays solid.
  const glass = useGlassPane<HTMLDivElement>(ref, className, fit ? { ...contentStyle, top: fit.top + fit.height / 2, maxHeight: Math.max(0, fit.height - 24) } : contentStyle);
  return (
    <DialogPortal>
      <DialogOverlay style={timing} className={cn(motionPreset && 'pt-motion-pair', overlayClassName)} />
      <DialogPrimitive.Content
        ref={glass.ref}
        className={cn(
          // Design system: a 16px-cornered pane inset from the phone's edges (kit-styles paneClass), 20px padding.
          paneClass,
          'fixed left-[50%] top-[50%] z-50 grid w-[calc(100%-2rem)] max-w-lg max-h-[calc(100dvh-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 overflow-y-auto overscroll-contain rounded-2xl p-5',
          motionPreset ? 'pt-motion-pair pt-motion-center' : 'duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%] data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%]',
          layers.dialog,
          className,
        )}
        {...glass.props}
        {...props}
      >
        {glass.on && <GlassSurfaceLayer />}
        {children}
        <DialogPrimitive.Close className={paneCloseClass}>
          <X strokeWidth={2.25} />
          <span className="sr-only">Close</span>
        </DialogPrimitive.Close>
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
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(paneFooterClass, className)}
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
