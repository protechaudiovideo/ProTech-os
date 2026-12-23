import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useListDocuments, getListDocumentsQueryKey, DocumentStatus } from "@/pages/sign/lib/api";
import { FilePlus2, FileText, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyState, ErrorState, PageHeader } from "@/pages/sign/components/states";
import { StatusBadge } from "@/pages/sign/components/status-badge";
import { fmtDate } from "@/pages/sign/lib/helpers";

type Sort = "updated" | "created" | "title" | "status";

export default function Documents() {
  const q = useListDocuments({ query: { queryKey: getListDocumentsQueryKey(), refetchInterval: 20000 } });
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [sort, setSort] = useState<Sort>("updated");

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    const list = (q.data ?? []).filter((d) => (status === "all" || d.status === status) &&
      (!s || d.title.toLowerCase().includes(s) || d.recipients.some((r) => r.name.toLowerCase().includes(s) || r.email.toLowerCase().includes(s))));
    return [...list].sort((a, b) => {
      if (sort === "title") return a.title.localeCompare(b.title);
      if (sort === "status") return a.status.localeCompare(b.status);
      if (sort === "created") return b.createdAt.localeCompare(a.createdAt);
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [q.data, search, status, sort]);

  return (
    <div className="@container">
      <PageHeader title="Documents" description="Find a document or signer."
        actions={<Button size="sm" asChild><Link href="/sign/documents/new" data-testid="link-new-document"><FilePlus2 />New document</Link></Button>} />
      {/* Size controls and columns against the space remaining beside the sidebar. */}
      <div className="mb-4 grid grid-cols-2 gap-2 @[38rem]:flex">
        <div className="relative col-span-2 @[38rem]:flex-1">
          <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search documents" placeholder="Search documents" className="h-9 bg-surface pl-8 text-base md:text-sm" data-testid="input-search" />
        </div>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger aria-label="Filter by status" className="h-9 min-w-0 bg-surface text-[13px] @max-[22rem]:gap-1 @max-[22rem]:px-2 @[38rem]:w-44" data-testid="select-status"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            {Object.values(DocumentStatus).map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={sort} onValueChange={(v) => setSort(v as Sort)}>
          <SelectTrigger aria-label="Sort documents" className="h-9 min-w-0 bg-surface text-[13px] @max-[22rem]:gap-1 @max-[22rem]:px-2 @[38rem]:w-44" data-testid="select-sort">
            <SelectValue>{sort === "updated" ? <><span className="@max-[22rem]:hidden">Recently updated</span><span className="@[22rem]:hidden">Updated</span></> : undefined}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="updated">Recently updated</SelectItem>
            <SelectItem value="created">Newest first</SelectItem>
            <SelectItem value="title">Title A–Z</SelectItem>
            <SelectItem value="status">Status</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? (
        <div className="space-y-2">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-16" />)}</div>
      ) : !q.data?.length ? (
        <EmptyState icon={<FileText className="h-5 w-5" />} title="No documents yet" description="Upload a PDF or Word file and place fields for your signers."
          action={<Button asChild><Link href="/sign/documents/new">Upload a document</Link></Button>} />
      ) : !rows.length ? (
        <EmptyState icon={<Search className="h-5 w-5" />} title="No matches" description="Try a different search or clear the status filter."
          action={<Button variant="outline" onClick={() => { setSearch(""); setStatus("all"); }}>Clear filters</Button>} />
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
          <div className="hidden grid-cols-[minmax(0,1fr)_180px_140px_120px] gap-4 border-b border-line px-4 py-2 text-xs font-medium text-ink-muted @[44rem]:grid">
            <span>Title</span><span>Recipients</span><span>Status</span><span className="text-right">Updated</span>
          </div>
          <ul className="divide-y divide-line">
            {rows.map((d) => (
              <li key={d.id}>
                {/* Narrow layouts: title and status on the first line, recipients · pages · fields · date under it. */}
                <Link href={`/sign/documents/${d.id}`} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 px-3.5 py-2.5 hover:bg-surface-sunk/60 @[44rem]:grid-cols-[minmax(0,1fr)_180px_140px_120px] @[44rem]:items-center @[44rem]:gap-4 @[44rem]:px-4" data-testid={`row-document-${d.id}`}>
                  <div className="min-w-0">
                    <div className="break-words text-[14px] font-medium leading-[19px] text-ink">{d.title}</div>
                    <div className="text-xs text-ink-muted @max-[44rem]:hidden">{d.pageCount} {d.pageCount === 1 ? "page" : "pages"} · {d.fields.length} {d.fields.length === 1 ? "field" : "fields"}<span className="@[44rem]:hidden"> · {fmtDate(d.updatedAt)}</span></div>
                  </div>
                  <div className="col-span-2 row-start-2 truncate text-sm text-ink-muted @[44rem]:col-span-1 @[44rem]:row-start-auto @[44rem]:text-sm">{d.recipients.map((r) => r.name).join(", ") || "—"}</div>
                  <div className="col-span-2 row-start-3 text-xs text-ink-muted @[44rem]:hidden">{fmtDate(d.updatedAt)} · {d.pageCount} {d.pageCount === 1 ? "page" : "pages"} · {d.fields.length} {d.fields.length === 1 ? "field" : "fields"}</div>
                  <div className="col-start-2 row-start-1 @[44rem]:col-start-auto @[44rem]:row-start-auto"><StatusBadge status={d.status} portalManaged={d.portalManaged} /></div>
                  <div className="hidden text-sm text-ink-muted @[44rem]:block @[44rem]:text-right">{fmtDate(d.updatedAt)}</div>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
