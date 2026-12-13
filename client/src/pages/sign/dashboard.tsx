import { Link } from "wouter";
import { useGetDashboard, getGetDashboardQueryKey } from "@/pages/sign/lib/api";
import { ArrowUpRight, Download, FilePlus2, FileText } from "lucide-react";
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
          <Button variant="outline" asChild><a href="/api/sign/export" download data-testid="link-export"><Download className="mr-2 h-4 w-4" />Download records</a></Button>
          <Button asChild><Link href="/sign/documents/new" data-testid="link-new-document"><FilePlus2 className="mr-2 h-4 w-4" />New document</Link></Button>
        </>} />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (
        <>
          <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border lg:grid-cols-4">
            {stats.map((s) => (
              <div key={s.label} className="bg-card p-4 sm:p-5">
                <div className="text-xs text-muted-foreground">{s.label}</div>
                {q.isLoading ? <Skeleton className="mt-3 h-10 w-16" /> :
                  <div className={`mt-2 text-3xl font-semibold tnum ${s.accent ? "text-primary" : ""}`} data-testid={`stat-${s.label}`}>{s.value ?? 0}</div>}
              </div>
            ))}
          </div>

          <div className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-[1.4fr_1fr]">
            <section>
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-sm font-semibold">Recent documents</h2>
                <Link href="/sign/documents" className="text-sm text-muted-foreground hover:text-foreground">View all</Link>
              </div>
              {q.isLoading ? <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16" />)}</div> :
                !d?.recentDocuments.length ? (
                  <EmptyState icon={<FileText className="h-5 w-5" />} title="Nothing on the desk yet" description="Upload a PDF or Word file to prepare your first agreement."
                    action={<Button asChild><Link href="/sign/documents/new">Upload a document</Link></Button>} />
                ) : (
                  <ul className="divide-y rounded-xl border bg-card">
                    {d.recentDocuments.map((doc) => (
                      <li key={doc.id}>
                        <Link href={`/sign/documents/${doc.id}`} className="group flex items-center gap-4 px-5 py-4 hover:bg-secondary/50" data-testid={`row-recent-${doc.id}`}>
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium">{doc.title}</div>
                            <div className="mt-0.5 truncate text-xs text-muted-foreground">{doc.recipients.map((r) => r.name).join(", ") || "No recipients yet"} · updated {fmtAgo(doc.updatedAt)}</div>
                          </div>
                          <StatusBadge status={doc.status} />
                          <ArrowUpRight className="h-4 w-4 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
            </section>
            <section>
              <h2 className="mb-4 text-sm font-semibold">Activity</h2>
              {q.isLoading ? <div className="space-y-3">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-10" />)}</div> :
                !d?.activity.length ? <p className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">Activity from signers and your own actions will appear here.</p> : (
                  <ol className="relative space-y-5 border-l pl-5">
                    {d.activity.map((a) => (
                      <li key={a.id} className="relative" data-testid={`activity-${a.id}`}>
                        <span className="absolute -left-[25px] top-1.5 h-2 w-2 rounded-full bg-primary ring-4 ring-background" />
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
