// BottomSheet (docs/design-system/component-Sheet.md): choices and short forms. On phones it slides up from the
// bottom (vaul: drag down or tap outside to close) with a grip, a title that names the action, one line of context,
// then the content and the actions as full-width buttons, the confirming one primary and last (nearest the thumb).
// On desktop the same content is a centred dialog. Long forms open as a full screen instead, not a sheet.
// Destructive confirms say what is lost: "Delete 3 packages? Their photos are deleted too."
import { useRef, type ReactNode } from 'react';
import { Drawer } from 'vaul';
import { DialogButtonScope } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { paneDescriptionClass, paneTitleClass, paneTitleFocusClass } from '@/components/ui/kit-styles';
import { useDialogReturnFocus } from '@/components/ui/dialog-focus';
import { useIsPhone } from './use-phone';

export interface BottomSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Names the action ("Mark delivered", "Delete 3 packages?"). */
  title: ReactNode;
  /** One line of context under the title. */
  description?: ReactNode;
  children?: ReactNode;
  /** The actions, as Buttons: the confirming one primary and last. Stacked full width on phones. */
  footer?: ReactNode;
  /** An element that opens the sheet (optional; most pages control `open` themselves). */
  trigger?: ReactNode;
  className?: string;
  testId?: string;
}

export function BottomSheet(props: BottomSheetProps) {
  const phone = useIsPhone();
  if (phone) return <PhoneSheet {...props} />;
  const { open, onOpenChange, title, description, children, footer, trigger, className, testId } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
      <DialogContent className={cn('gap-0 rounded-2xl border-line bg-surface text-ink sm:rounded-2xl', className)} data-testid={testId}>
        <DialogTitle className={cn(paneTitleClass, 'pr-8')}>{title}</DialogTitle>
        {description ? <DialogDescription className={cn(paneDescriptionClass, 'mt-1')}>{description}</DialogDescription> : <DialogDescription className="sr-only">{title}</DialogDescription>}
        {children && <div className="mt-4">{children}</div>}
        {footer && <div className="mt-6 flex flex-wrap justify-end gap-2">{footer}</div>}
      </DialogContent>
    </Dialog>
  );
}

function PhoneSheet({ open, onOpenChange, title, description, children, footer, trigger, className, testId }: BottomSheetProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const focus = useDialogReturnFocus();
  return (
      <Drawer.Root open={open} onOpenChange={onOpenChange}>
        {trigger && <Drawer.Trigger asChild>{trigger}</Drawer.Trigger>}
        <Drawer.Portal>
          <Drawer.Overlay data-covers-bar="" data-glass-skip="" className="fixed inset-0 z-50 bg-black/40" />
          <Drawer.Content
            onOpenAutoFocus={event => {
              focus.remember();
              event.preventDefault();
              // Move focus into the sheet without bringing up the software keyboard.
              heading.current?.focus({ preventScroll: true });
            }}
            onCloseAutoFocus={focus.restore}
            className={cn(
              'fixed inset-x-0 bottom-0 z-50 flex max-h-[92dvh] flex-col rounded-t-2xl bg-surface text-ink shadow-sheet outline-none',
              'px-4 pt-2 pb-[calc(24px+env(safe-area-inset-bottom))]',
              className,
            )}
            data-testid={testId}
          >
            <div aria-hidden className="mx-auto mb-3 h-[5px] w-9 shrink-0 rounded-full bg-line" />
            <Drawer.Title ref={heading} tabIndex={-1} className={cn(paneTitleClass, paneTitleFocusClass)}>{title}</Drawer.Title>
            {description ? <Drawer.Description className={cn(paneDescriptionClass, 'mt-1')}>{description}</Drawer.Description> : <Drawer.Description className="sr-only">{title}</Drawer.Description>}
            <DialogButtonScope.Provider value>
              {children && <div className="mt-4 min-h-0 overflow-y-auto overscroll-contain">{children}</div>}
              {footer && <div className="mt-4 flex shrink-0 flex-col gap-2 [&>*]:w-full [&>*]:min-h-10">{footer}</div>}
            </DialogButtonScope.Provider>
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer.Root>
  );
}
