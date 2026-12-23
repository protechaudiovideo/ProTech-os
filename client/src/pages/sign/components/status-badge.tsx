import { cn } from "@/lib/utils";

const STYLES: Record<string, string> = {
  Draft: "bg-muted text-muted-foreground border-border",
  Sent: "bg-brand-soft text-brand-ink",
  Viewed: "bg-brand-soft text-brand-ink",
  "Partially Signed": "bg-warn-soft text-warn",
  Completed: "bg-ok-soft text-ok",
  Signed: "bg-ok-soft text-ok",
  Declined: "bg-danger-soft text-danger",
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
