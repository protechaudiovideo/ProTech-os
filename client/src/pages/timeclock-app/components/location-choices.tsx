import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/pages/timeclock-app/lib/utils";

export function LocationChoices({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  // On short phones, leave room for the selected job above the bottom bar.
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        "grid grid-cols-2 auto-rows-[minmax(44px,auto)] gap-2",
        "[@media(max-height:680px)]:auto-rows-[minmax(40px,auto)] [@media(max-height:680px)]:gap-1.5",
        className,
      )}
    >
      {children}
    </div>
  );
}

interface LocationChoiceProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: LucideIcon;
  label: string;
  selected: boolean;
}

export function LocationChoice({ icon: Icon, label, selected, className, ...props }: LocationChoiceProps) {
  return (
    <Button
      type="button"
      variant={selected ? "secondary" : "outline"}
      aria-pressed={selected}
      className={cn("min-w-0 whitespace-normal border px-1 only:col-span-2 no-hover-interaction-elevate no-active-interaction-elevate", className)}
      {...props}
    >
      <Icon aria-hidden />
      <span>{label}</span>
    </Button>
  );
}

/** Small section label above a group (Apple-style grouped list header). */
export function SectionLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("mb-1.5 text-[12px] font-medium leading-4 text-ink-muted", className)}>{children}</p>;
}
