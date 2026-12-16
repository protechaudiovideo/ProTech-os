
import { cn } from "@/lib/utils";

interface StatusBadgeProps {
  status: "optimal" | "safe" | "aboveTarget" | "high" | "risk" | "oversized" | "incompatible" | "warning" | "error" | string;
  className?: string;
}

export function StatusBadge({ status, className }: StatusBadgeProps) {
  let bg = "hsl(var(--foreground)/0.06)";
  let color = "hsl(var(--muted-foreground))";
  let label = status;

  if (status === "optimal") {
    bg = "hsl(var(--o-green)/0.12)";
    color = "hsl(var(--o-green))";
    label = "Optimal";
  } else if (status === "safe") {
    bg = "hsl(var(--primary)/0.12)";
    color = "hsl(var(--primary))";
    label = "Safe";
  } else if (status === "aboveTarget") {
    bg = "hsl(var(--o-orange)/0.12)";
    color = "hsl(var(--o-orange))";
    label = "Above Target";
  } else if (status === "high") {
    bg = "hsl(var(--o-orange)/0.12)";
    color = "hsl(var(--o-orange))";
    label = "High";
  } else if (status === "oversized" || status === "warning") {
    bg = "hsl(var(--o-orange)/0.12)";
    color = "hsl(var(--o-orange))";
    label = status === "oversized" ? "Oversized" : "Warning";
  } else if (["risk", "incompatible", "error"].includes(status)) {
    bg = "hsl(var(--o-red)/0.12)";
    color = "hsl(var(--o-red))";
    label = status.replace(/_/g, " ").replace(/\b\w/g, l => l.toUpperCase());
  }

  return (
    <span
      className={cn("inline-flex items-center px-2.5 py-1 rounded text-[11px] font-bold uppercase tracking-wider", className)}
      data-testid="badge-status"
      style={{ background: bg, color }}
    >
      {label}
    </span>
  );
}
