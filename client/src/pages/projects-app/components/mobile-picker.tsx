import { useState, useRef, useEffect, useCallback } from "react";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/pages/projects-app/components/ui/drawer";
import { Check } from "lucide-react";

interface PickerOption {
  label: string;
  value: string;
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
  const selectedRef = useRef<HTMLButtonElement>(null);
  const [internalOpen, setInternalOpen] = useState(open);
  const pendingValue = useRef<string | null>(null);

  useEffect(() => {
    if (open) {
      setInternalOpen(true);
    }
  }, [open]);

  useEffect(() => {
    if (internalOpen && selectedRef.current) {
      setTimeout(() => {
        selectedRef.current?.scrollIntoView({ block: "center", behavior: "instant" });
      }, 100);
    }
  }, [internalOpen]);

  const handleClose = useCallback(() => {
    setInternalOpen(false);
    setTimeout(() => {
      if (pendingValue.current !== null) {
        onSelect(pendingValue.current);
        pendingValue.current = null;
      }
      onOpenChange(false);
    }, 300);
  }, [onSelect, onOpenChange]);

  return (
    <Drawer
      open={internalOpen}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          handleClose();
        }
      }}
    >
      <DrawerContent className="z-[10000]" overlayClassName="z-[10000]">
        <DrawerHeader className="pb-2">
          <DrawerTitle>{title}</DrawerTitle>
        </DrawerHeader>
        <div className="max-h-[50dvh] overflow-y-auto pb-8">
          {options.map((opt) => {
            const isSelected = value?.toLowerCase() === opt.value.toLowerCase();
            return (
              <button
                key={opt.value}
                ref={isSelected ? selectedRef : undefined}
                className={`w-full flex items-center gap-3 px-6 py-3.5 text-left active:bg-muted/80 transition-colors ${
                  isSelected ? "bg-muted/50" : ""
                }`}
                onClick={() => {
                  pendingValue.current = opt.value;
                  handleClose();
                }}
                data-testid={`picker-option-${opt.value}`}
              >
                {opt.icon && <span className="shrink-0">{opt.icon}</span>}
                <span className={`text-base flex-1 ${opt.className || ""}`}>
                  {opt.label}
                </span>
                {isSelected && (
                  <Check className="h-5 w-5 text-primary shrink-0" />
                )}
              </button>
            );
          })}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
