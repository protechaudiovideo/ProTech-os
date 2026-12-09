import { useQuery } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/pages/sign/components/states";
import { fmtAgo } from "@/pages/sign/lib/helpers";
import { cn } from "@/lib/utils";

export type EmailEvent = {
  id: string; document_id: string | null; kind: string; recipient: string; status: string;
  attempts: number; provider_id: string | null; last_error: string | null; created_at: string; updated_at: string;
};

export const emailEventsKey = ["/api/email-events"] as const;

async function fetchEmailEvents(): Promise<EmailEvent[]> {
  const res = await fetch("/api/email-events", { credentials: "include" });
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try { const j = await res.json(); if (j?.error) msg = j.error; } catch { /* ignore */ }
    throw Object.assign(new Error(msg), { status: res.status });
  }
  return res.json();
}

export function EmailEvents({ documentId, limit = 25 }: { documentId?: string; limit?: number }) {
  const q = useQuery({ queryKey: emailEventsKey, queryFn: fetchEmailEvents, refetchInterval: 20000 });
  const rows = (q.data ?? []).filter((e) => !documentId || e.document_id === documentId).slice(0, limit);
  if (q.isLoading) return <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12" />)}</div>;
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} title="Email log unavailable." />;
  if (!rows.length) return <p className="rounded-xl border border-dashed p-5 text-sm text-muted-foreground">No email attempts recorded yet.</p>;
  return (
    <ul className="divide-y rounded-xl border bg-card">
      {rows.map((e) => {
        const failed = /fail|error|bounce|reject/i.test(e.status);
        return (
          <li key={e.id} className="flex flex-wrap items-start gap-x-4 gap-y-1 px-5 py-3 text-sm" data-testid={`email-event-${e.id}`}>
            <div className="min-w-0 flex-1">
              <div className="truncate"><span className="font-medium">{e.kind}</span> <span className="text-muted-foreground">to {e.recipient}</span></div>
              {e.last_error && <div className="mt-0.5 text-xs text-destructive">{e.last_error}</div>}
            </div>
            <span className={cn("rounded-full border px-2 py-0.5 font-mono text-[11px]", failed ? "border-destructive/30 text-destructive" : "text-muted-foreground")}>{e.status}</span>
            <span className="w-28 text-right font-mono text-[11px] text-muted-foreground">{e.attempts} {e.attempts === 1 ? "try" : "tries"} · {fmtAgo(e.updated_at)}</span>
          </li>
        );
      })}
    </ul>
  );
}
