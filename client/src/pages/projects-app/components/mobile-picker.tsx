import { Button } from '@/components/ui/button';
import { useCallback, useState } from "react";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Check } from "lucide-react";

interface PickerOption {
  label: string;
  value: string;
  disabled?: boolean;
  icon?: React.ReactNode;
  className?: string;
}

interface MobilePickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  options: PickerOption[];
  value?: string | null;
  onSelect: (value: string) => void;
}

export function MobilePicker({
  open,
  onOpenChange,
  title,
  options,
  value,
  onSelect,
}: MobilePickerProps) {
  const [closing, setClosing] = useState(false);
  // Center the current option when the drawer mounts, without a delayed
  // scroll or moving the project behind it.
  const centerOption = useCallback((button: HTMLButtonElement | null) => {
    const list = button?.parentElement;
    if (!button || !list) return;
    list.scrollTop += button.getBoundingClientRect().top - list.getBoundingClientRect().top
      - (list.clientHeight - button.offsetHeight) / 2;
  }, []);

  return (
    <Drawer open={open && !closing} onOpenChange={(next) => setClosing(!next)}>
      <DrawerContent
        className="z-[10000]"
        overlayClassName="z-[10000]"
        // The table unmounts this picker on close. Let the portal finish
        // restoring focus before releasing it, without delaying the selection.
        onCloseAutoFocus={() => { if (closing) onOpenChange(false); }}
      >
        <DrawerHeader className="pb-2">
          <DrawerTitle>{title}</DrawerTitle>
        </DrawerHeader>
        <div className="max-h-[50dvh] overflow-y-auto pb-8">
          {options.map((opt) => {
            const isSelected = value?.toLowerCase() === opt.value.toLowerCase();
            return (
              <Button surface="directory-row"
                key={opt.value}
                type="button"
                aria-pressed={isSelected}
                disabled={closing || opt.disabled}
                ref={isSelected ? centerOption : undefined}
                onClick={() => {
                  setClosing(true);
                  onSelect(opt.value);
                }}
                data-testid={`picker-option-${opt.value}`}
              >
                {opt.icon && <span className="shrink-0">{opt.icon}</span>}
                <span className={`min-w-0 flex-1 text-control [overflow-wrap:anywhere] ${opt.className || ""}`}>
                  {opt.label}
                </span>
                {isSelected && (
                  <Check className="h-4 w-4 text-primary shrink-0" />
                )}
              </Button>
            );
          })}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
