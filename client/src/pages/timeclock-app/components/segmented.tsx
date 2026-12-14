// A small one-row segmented control for the Time Clock pages (D-48 clean-up): Week / Day, Clock-In / Clock-Out
// requests and the like. 32px tall, 14px icons; the chosen segment is raised like the clock-in location choices.
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cn } from "@/pages/timeclock-app/lib/utils";

export function Segmented({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <div role="group" aria-label={label} className={cn("inline-flex min-w-0 gap-0.5 rounded-[10px] bg-surface-sunk p-0.5", className)}>
      {children}
    </div>
  );
}

interface SegmentProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  active: boolean;
}

export function Segment({ active, className, children, ...props }: SegmentProps) {
  return (
    <button
      type="button"
      aria-pressed={active}
      className={cn(
        "inline-flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[13px] font-medium transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5 [&_svg]:shrink-0",
        active
          ? "bg-surface text-ink shadow-[0_1px_2px_rgba(0,0,0,0.10),0_0_0_0.5px_rgba(0,0,0,0.05)] dark:bg-line dark:shadow-none"
          : "text-ink-muted hover:text-ink",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}
