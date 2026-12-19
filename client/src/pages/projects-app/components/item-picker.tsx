import { useRef, type ReactElement } from "react";
import { useIsPhone } from "@/components/ds/use-phone";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

interface ItemPickerProps {
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactElement;
  children: ReactElement;
  popoverClassName: string;
  align?: "start" | "center";
}

export function ItemPicker({ title, trigger, children, popoverClassName, align, ...state }: ItemPickerProps) {
  const phone = useIsPhone();
  const heading = useRef<HTMLHeadingElement>(null);
  if (!phone) {
    return (
      <Popover modal {...state}>
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        <PopoverContent className={popoverClassName} align={align}>{children}</PopoverContent>
      </Popover>
    );
  }

  // The dialog tracks the visual viewport. Keep search available without opening
  // the keyboard on entry, and let only the results scroll as the viewport shrinks.
  return (
    <Dialog {...state}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        aria-describedby={undefined}
        overlayClassName="bg-black/65"
        onOpenAutoFocus={event => {
          event.preventDefault();
          heading.current?.focus({ preventScroll: true });
        }}
        style={{ top: "calc(var(--vv-top, 0px) + (var(--vv-height, 100dvh) + env(safe-area-inset-top) - env(safe-area-inset-bottom)) / 2)" }}
        className="flex flex-col gap-0 overflow-hidden! p-3 pt-0
          [&_[cmdk-root]]:h-auto [&_[cmdk-root]]:min-h-0 [&_[cmdk-root]]:bg-transparent
          [&_[cmdk-input-wrapper]]:mx-1 [&_[cmdk-input-wrapper]]:my-1 [&_[cmdk-input-wrapper]]:shrink-0
          [&_[cmdk-input-wrapper]]:rounded-xl [&_[cmdk-input-wrapper]]:border [&_[cmdk-input-wrapper]]:border-line
          [&_[cmdk-input-wrapper]]:bg-muted [&_[cmdk-input-wrapper]:focus-within]:border-ring
          [&_[cmdk-input]]:bg-transparent! [&_[cmdk-input]]:min-w-0 [&_[cmdk-input]]:outline-none! [&_[cmdk-input]]:ring-0!
          [&_[cmdk-list]]:min-h-0 [&_[cmdk-list]]:max-h-[52dvh] [&_[cmdk-list]]:overscroll-contain
          [&_[cmdk-item]]:min-h-[44px]! [&_[cmdk-item]]:rounded-lg [&_[cmdk-item]]:text-base"
      >
        <DialogTitle ref={heading} tabIndex={-1} className="shrink-0 px-1 pt-4 pb-3 pr-10 outline-none!">
          {title}
        </DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}
