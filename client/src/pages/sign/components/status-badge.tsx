import { cn } from "@/lib/utils";

const STYLES: Record<string, string> = {
  Draft: "bg-muted text-muted-foreground border-border",
  Sent: "bg-[hsl(205_60%_45%/0.1)] text-[hsl(205_60%_30%)] border-[hsl(205_60%_45%/0.3)]",
  Viewed: "bg-[hsl(205_60%_45%/0.1)] text-[hsl(205_60%_30%)] border-[hsl(205_60%_45%/0.3)]",
  "Partially Signed": "bg-[hsl(42_75%_48%/0.14)] text-[hsl(36_70%_28%)] border-[hsl(42_75%_48%/0.35)]",
  Completed: "bg-[hsl(160_40%_36%/0.12)] text-[hsl(160_45%_22%)] border-[hsl(160_40%_36%/0.3)]",
  Signed: "bg-[hsl(160_40%_36%/0.12)] text-[hsl(160_45%_22%)] border-[hsl(160_40%_36%/0.3)]",
  Declined: "bg-destructive/10 text-destructive border-destructive/30",
  Expired: "bg-muted text-muted-foreground border-border line-through decoration-1",
  Voided: "bg-muted text-muted-foreground border-border line-through decoration-1",
};

export function StatusBadge({ status, className, portalManaged }: { status?: string | null; className?: string; portalManaged?: boolean }) {
  const s = status || "Pending";
  return (
    <span data-testid={`status-${s}`} className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-[6px] border border-transparent px-1.5 py-px text-[11px] font-medium leading-4", STYLES[s] ?? "bg-secondary text-secondary-foreground border-border", className)}>
      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-60" />
      {portalManaged && s === 'Sent' ? 'Awaiting signature' : s}
    </span>
  );
}
