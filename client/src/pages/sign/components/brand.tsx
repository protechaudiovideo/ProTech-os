import { cn } from "@/lib/utils";

export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={cn("h-8 w-8", className)} aria-hidden>
      <rect width="40" height="40" rx="9" fill="hsl(222 40% 19%)" />
      <path d="M8 24c3 0 3.5-8 6-8s3 12 6 12 3.5-16 6-16 3 12 6 12" fill="none" stroke="hsl(19 72% 56%)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9 31h22" stroke="hsl(40 30% 92%)" strokeWidth="1.6" strokeLinecap="round" opacity=".7" />
    </svg>
  );
}

export function Brand({ light = false, className }: { light?: boolean; className?: string }) {
  return (
    <div className={cn("flex items-center gap-3", className)}>
      <BrandMark />
      <div className="leading-none">
        <div className={cn("text-[15px] font-semibold tracking-tight", light ? "text-sidebar-accent-foreground" : "text-foreground")}>ProTech Sign</div>
        <div className={cn("mt-1 text-[10.5px] uppercase tracking-[0.18em] font-mono", light ? "text-sidebar-foreground/60" : "text-muted-foreground")}>Audio &amp; Video</div>
      </div>
    </div>
  );
}
