import { useQuery } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/pages/sign/components/states";
import { fmtAgo } from "@/pages/sign/lib/helpers";
import { cn } from "@/lib/utils";

// ProTech OS: the log lives at /api/sign/email-events, answers in camelCase and filters by document on the
// server (A-SGN-13).
export type EmailEvent = {
  id: string; documentId: string | null; kind: string; recipient: string; status: string;
  attempts: number; lastError: string | null; createdAt: string; updatedAt: string;
};

export const emailEventsKey = ["/api/sign/email-events"] as const;

async function fetchEmailEvents(documentId?: string): Promise<EmailEvent[]> {
  const res = await fetch(`/api/sign/email-events${documentId ? `?documentId=${encodeURIComponent(documentId)}` : ""}`, { credentials: "include" });
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try { const j = await res.json(); if (j?.error || j?.message) msg = j.error ?? j.message; } catch { /* ignore */ }
    throw Object.assign(new Error(msg), { status: res.status });
  }
  return res.json();
}

export function EmailEvents({ documentId, limit = 25 }: { documentId?: string; limit?: number }) {
  const q = useQuery({ queryKey: [...emailEventsKey, documentId ?? null], queryFn: () => fetchEmailEvents(documentId), refetchInterval: 20000 });
  const rows = (q.data ?? []).slice(0, limit);
  if (q.isLoading) return <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12" />)}</div>;
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} title="Email log unavailable." />;
  if (!rows.length) return <p className="rounded-xl border border-dashed border-line p-4 text-small text-ink-muted">No email attempts recorded yet.</p>;
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-card">
      {rows.map((e) => {
        const failed = /fail|error|bounce|reject/i.test(e.status);
        return (
          <li key={e.id} className="flex flex-wrap items-start gap-x-3 gap-y-0.5 px-3.5 py-2 text-sm" data-testid={`email-event-${e.id}`}>
            <div className="min-w-0 flex-1">
              <div className="truncate"><span className="font-medium">{e.kind}</span> <span className="text-muted-foreground">to {e.recipient}</span></div>
              {e.lastError && <div className="mt-0.5 text-xs text-destructive">{e.lastError}</div>}
            </div>
            <span className={cn("rounded-[6px] px-1.5 py-px font-mono text-[11px]", failed ? "bg-destructive/10 text-destructive" : "bg-surface-sunk text-ink-muted")}>{e.status}</span>
            <span className="w-28 text-right font-mono text-[11px] text-muted-foreground">{e.attempts} {e.attempts === 1 ? "try" : "tries"} · {fmtAgo(e.updatedAt)}</span>
          </li>
        );
      })}
    </ul>
  );
}
