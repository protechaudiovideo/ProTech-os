import { Link } from "wouter";
import { useGetDashboard, getGetDashboardQueryKey } from "@/pages/sign/lib/api";
import { ChevronRight, Download, FilePlus2, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState, PageHeader } from "@/pages/sign/components/states";
import { StatusBadge } from "@/pages/sign/components/status-badge";
import { fmtAgo } from "@/pages/sign/lib/helpers";

export default function Dashboard() {
  const q = useGetDashboard({ query: { queryKey: getGetDashboardQueryKey(), refetchInterval: 15000 } });
  const d = q.data;
  const stats = [
    { label: "Awaiting signature", value: d?.awaiting, accent: true },
    { label: "Completed", value: d?.completed },
    { label: "Drafts", value: d?.drafts },
    { label: "All documents", value: d?.total },
  ];
  return (
    <div>
      <PageHeader title="Overview" description="What's out for signature, what came back, and what still needs preparing."
        actions={<>
          <Button size="sm" asChild><Link href="/sign/documents/new" data-testid="link-new-document"><FilePlus2 />New document</Link></Button>
          <details><summary className="cursor-pointer px-2 py-2 text-sm">More</summary>
          <Button variant="outline" size="sm" asChild><a href="/api/sign/export" download data-testid="link-export"><Download />Download records</a></Button>
          </details>
        </>} />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (
        <>
          {/* A slim stats row: number over label, hairlines between, no tiles. */}
          <div className="grid grid-cols-4 divide-x divide-line rounded-xl border border-line bg-surface py-2.5 shadow-card">
            {stats.map((s) => (
              <div key={s.label} className="min-w-0 px-2 text-center sm:px-4 sm:text-left">
                {q.isLoading ? <Skeleton className="mx-auto h-6 w-8 sm:mx-0" /> :
                  <div className={`text-title tabular-nums ${s.accent ? "text-brand" : "text-ink"}`} data-testid={`stat-${s.label}`}>{s.value ?? 0}</div>}
                <div className="text-[11px] leading-[14px] text-ink-muted sm:text-xs">{s.label}</div>
              </div>
            ))}
          </div>

          <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[1.4fr_1fr]">
            <section>
              <div className="mb-1.5 flex items-center justify-between px-1">
                <h2 className="text-small font-semibold text-ink-muted">Recent documents</h2>
                <Link href="/sign/documents" className="text-small font-medium text-brand">View all</Link>
              </div>
              {q.isLoading ? <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16" />)}</div> :
                !d?.recentDocuments.length ? (
                  <EmptyState icon={<FileText className="h-5 w-5" />} title="Nothing on the desk yet" description="Upload a PDF or Word file to prepare your first agreement."
                    action={<Button asChild><Link href="/sign/documents/new">Upload a document</Link></Button>} />
                ) : (
                  <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-card">
                    {d.recentDocuments.map((doc) => (
                      <li key={doc.id}>
                        <Link href={`/sign/documents/${doc.id}`} className="group flex items-center gap-3 px-3.5 py-2.5 hover:bg-surface-sunk/60" data-testid={`row-recent-${doc.id}`}>
                          <div className="min-w-0 flex-1">
                            <div className="break-words text-[14px] font-medium leading-[19px] text-ink">{doc.title}</div>
                            <div className="mt-0.5 truncate text-xs text-ink-muted">{doc.recipients.map((r) => r.name).join(", ") || "No recipients yet"} · updated {fmtAgo(doc.updatedAt)}</div>
                          </div>
                          <StatusBadge status={doc.status} portalManaged={doc.portalManaged} />
                          <ChevronRight className="size-4 shrink-0 text-ink-muted opacity-60" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
            </section>
            <section>
              <h2 className="mb-1.5 px-1 text-small font-semibold text-ink-muted">Activity</h2>
              {q.isLoading ? <div className="space-y-3">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-10" />)}</div> :
                !d?.activity.length ? <p className="rounded-xl border border-dashed border-line p-5 text-small text-ink-muted">Activity from signers and your own actions will appear here.</p> : (
                  <ol className="relative ml-1 space-y-3.5 border-l border-line pl-4">
                    {d.activity.map((a) => (
                      <li key={a.id} className="relative" data-testid={`activity-${a.id}`}>
                        <span className="absolute -left-[20.5px] top-1.5 h-2 w-2 rounded-full bg-primary ring-4 ring-background" />
                        <div className="text-sm"><span className="font-medium">{a.actor}</span> <span className="text-muted-foreground">{a.action}</span></div>
                        <Link href={`/sign/documents/${a.documentId}`} className="text-sm text-foreground/80 underline-offset-2 hover:underline touch:inline-flex touch:items-center">{a.documentTitle}</Link>
                        <div className="text-xs text-muted-foreground">{fmtAgo(a.createdAt)}</div>
                      </li>
                    ))}
                  </ol>
                )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
