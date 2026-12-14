// The Clock-in home's location-type choices (D-47 clean-up): a tight two-column segmented control, small 16px icons,
// the selected type raised in the brand colour. Used by the clock-in form and by "Switch activity" while clocked in.
import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/pages/timeclock-app/lib/utils";

export function LocationChoices({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <div role="group" aria-label={label} className={cn("grid grid-cols-2 gap-1 rounded-xl bg-surface-sunk p-1", className)}>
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
        "flex h-9 min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 text-[13px] font-medium transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        selected
          ? "bg-surface text-brand-ink shadow-[0_1px_2px_rgba(0,0,0,0.10),0_0_0_0.5px_rgba(0,0,0,0.05)] dark:bg-line dark:shadow-none"
          : "text-ink hover:bg-surface/70 disabled:opacity-50 dark:hover:bg-line/60",
        className,
      )}
      {...props}
    >
      <Icon className={cn("h-4 w-4 shrink-0", selected ? "text-brand" : "text-ink-muted")} />
      <span className="truncate">{label}</span>
    </button>
  );
}

/** Small section label above a group (Apple-style grouped list header). */
export function SectionLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("mb-1.5 text-[12px] font-medium leading-4 text-ink-muted", className)}>{children}</p>;
}
