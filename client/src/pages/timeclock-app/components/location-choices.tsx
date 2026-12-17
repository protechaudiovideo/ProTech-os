import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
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
    <button
      type="button"
      aria-pressed={selected}
      className={cn(
        "flex min-w-0 items-center justify-center gap-1.5 rounded-xl border px-1 text-sm font-medium transition-colors",
        "only:col-span-2 max-[360px]:text-[13px]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        selected
          ? "border-brand bg-brand-soft text-brand-ink"
          : "border-control-border/50 bg-surface-sunk/60 text-ink enabled:hover:border-control-border enabled:active:bg-brand-soft disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <Icon className={cn("size-[18px] shrink-0", selected ? "text-brand-ink" : "text-ink-muted")} />
      <span>{label}</span>
    </button>
  );
}

/** Small section label above a group (Apple-style grouped list header). */
export function SectionLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("mb-1.5 text-[12px] font-medium leading-4 text-ink-muted", className)}>{children}</p>;
}
